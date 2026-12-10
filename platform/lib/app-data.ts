import 'server-only';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { isValidSlug } from '@/lib/generated-projects';
import { ACCOUNT_DELETING_MESSAGE, isAccountDeleting } from '@/lib/account-marker';
import { crossSiteProblem } from '@/lib/dashboard-guards';

// The dashboard's view of an app's own data, platform side. Modelled on
// lib/device-link.ts: every database operation runs in the generator CLI
// generator/scripts/app-data-admin.js, which holds the apps database
// connection (APPS_DATABASE_URL) and keeps every query inside the app's own
// tables. This side checks, on every request and BEFORE the child runs, that
// the signed-in user owns the project (appDataRouteContext); the child gets
// only the slug that check returned, never a table prefix or SQL.
// Nothing here logs the CLI's output (it carries app data); failures are
// logged by error code only.

const GENERATOR_DIR = path.join(process.cwd(), '..', 'generator');
const MAX_CONCURRENT_RUNS = 3;
const WAIT_MS = 8_000;
const RUN_TIMEOUT_MS = 25_000;

const CHILD_ENV_NAMES = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ', 'NODE_ENV', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'GENERATED_PROJECTS_DIR'];
const CHILD_ENV_PREFIXES = ['APPS_', 'PG'];

function childEnv(): NodeJS.ProcessEnv {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (CHILD_ENV_NAMES.includes(name) || CHILD_ENV_PREFIXES.some((p) => name.startsWith(p))) env[name] = value;
  }
  return env as NodeJS.ProcessEnv;
}

let running = 0;
const waiters: (() => void)[] = [];

function acquireSlot(): Promise<boolean> {
  if (running < MAX_CONCURRENT_RUNS) {
    running++;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const grant = () => {
      clearTimeout(timer);
      running++;
      resolve(true);
    };
    const timer = setTimeout(() => {
      const i = waiters.indexOf(grant);
      if (i >= 0) waiters.splice(i, 1);
      resolve(false);
    }, WAIT_MS);
    waiters.push(grant);
  });
}

function releaseSlot() {
  running--;
  const next = waiters.shift();
  if (next) next();
}

export type AppDataResult = { ok: true; data: Record<string, unknown> } | { ok: false; code: string };

/** Run the CLI (the script name arrives as a parameter, as in device-link.ts, for Turbopack). */
async function runAdmin(script: string, args: string[], timeoutMs = RUN_TIMEOUT_MS): Promise<AppDataResult> {
  if (!fs.existsSync(path.join(GENERATOR_DIR, script))) return { ok: false, code: 'config' };
  if (!(await acquireSlot())) return { ok: false, code: 'busy' };
  return new Promise((resolve) => {
    try {
      execFile('node', [script, ...args], { cwd: GENERATOR_DIR, env: childEnv(), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        releaseSlot();
        const line = String(stdout ?? '')
          .split('\n')
          .reverse()
          .find((l) => l.startsWith('RESULT_JSON:'));
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = line ? (JSON.parse(line.slice('RESULT_JSON:'.length)) as Record<string, unknown>) : null;
        } catch {
          parsed = null;
        }
        if (parsed?.ok === true && !err) {
          const { ok: _ok, ...data } = parsed;
          void _ok;
          return resolve({ ok: true, data });
        }
        const code = typeof parsed?.error === 'string' ? parsed.error : (err as { killed?: boolean } | null)?.killed ? 'unreachable' : 'internal';
        console.error(`[platform] app-data-admin ${args[0]} failed: ${code}`);
        resolve({ ok: false, code });
      });
    } catch {
      releaseSlot();
      resolve({ ok: false, code: 'internal' });
    }
  });
}

export const appDataAdmin = (args: string[]) => runAdmin('scripts/app-data-admin.js', args);

/** remake-data: may rewrite the data spec with the spec model first (up to three attempts); up to five minutes. */
export const appDataAdminLong = (args: string[]) => runAdmin('scripts/app-data-admin.js', args, 300_000);

/** The dashboard proposal (one Claude call, or the schema fallback); up to two minutes. */
export const dashboardPropose = (args: string[]) => runAdmin('scripts/dashboard-propose.js', args, 120_000);

/** Korean message and HTTP status for a failed CLI call. */
export function appDataError(code: string): { status: number; message: string } {
  switch (code) {
    case 'config':
      return { status: 503, message: '앱 데이터를 볼 수 있게 서버 설정이 아직 끝나지 않았어요. 운영자가 설정을 마치면 볼 수 있어요.' };
    case 'unreachable':
      return { status: 503, message: '앱 데이터가 있는 곳에 지금 연결되지 않아요. 잠시 후 다시 시도해주세요.' };
    case 'busy':
    case 'timeout':
      return { status: 503, message: '지금 요청이 많아서 끝내지 못했어요. 잠시 후 다시 시도해주세요.' };
    case 'rule_checked':
      return { status: 409, message: '이 앱은 이 데이터를 앱 안의 규칙으로만 바꾸게 되어 있어요. 앱에서 바꿔 주세요.' };
    case 'project_missing':
      return { status: 404, message: '프로젝트를 찾을 수 없어요.' };
    case 'no_table':
      return { status: 404, message: '이 앱에 그런 종류의 데이터가 없어요. 새로 불러와 주세요.' };
    case 'no_key':
      return { status: 400, message: '이 종류의 항목은 하나씩 구별할 방법이 없어서 여기서 고치거나 지울 수 없어요.' };
    case 'not_found':
      return { status: 404, message: '이 항목이 이미 없어요. 새로 불러와 주세요.' };
    case 'changed':
      return { status: 409, message: '그 사이에 이 항목이 바뀌었거나 지워졌어요. 아무것도 바꾸지 않았어요. 새로 불러와서 다시 해 주세요.' };
    case 'not_editable':
      return { status: 400, message: '이 칸은 여기서 고칠 수 없어요.' };
    case 'bad_value':
    case 'out_of_range':
      return { status: 400, message: '넣은 값이 이 칸에 맞지 않아요. 글자, 숫자, 예/아니요 중 맞는 것으로 넣어주세요.' };
    case 'in_use':
      return { status: 409, message: '다른 항목이 이 항목을 쓰고 있어서 지울 수 없어요. 아무것도 지우지 않았어요.' };
    case 'duplicate':
      return { status: 409, message: '같은 값을 가진 항목이 이미 있어서 바꿀 수 없어요.' };
    case 'rule':
    case 'required':
      return { status: 400, message: '이 앱의 규칙에 맞지 않는 값이라 바꾸지 않았어요.' };
    default:
      return { status: 502, message: '앱 데이터를 처리하지 못했어요. 잠시 후 다시 시도해주세요.' };
  }
}

// Per-user request budget (each call may start a process and a database
// connection): reads are page loads and clicks, actions are rarer.
const WINDOW_MS = 60_000;
const BUDGET = { read: 40, action: 15 } as const;
const recent = new Map<string, number[]>();

function allow(userId: string, kind: keyof typeof BUDGET, now = Date.now()): boolean {
  if (recent.size > 1000) for (const [key, list] of recent) if (!list.some((t) => now - t < WINDOW_MS)) recent.delete(key);
  const key = `${kind}:${userId}`;
  const list = (recent.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length >= BUDGET[kind]) {
    recent.set(key, list);
    return false;
  }
  list.push(now);
  recent.set(key, list);
  return true;
}

export type AppDataContext = { userId: string; slug: string; appName: string | null };

/**
 * The checks every dashboard route makes before anything else runs: slug
 * shape, signed in, account not being deleted, ownership through RLS with
 * the user's own session (someone else's slug returns no row), and a
 * per-user request budget.
 */
export async function appDataRouteContext(
  slug: string,
  kind: keyof typeof BUDGET
): Promise<{ ok: true; ctx: AppDataContext } | { ok: false; response: NextResponse }> {
  const fail = (status: number, error: string) => ({ ok: false as const, response: NextResponse.json({ error }, { status, headers: NO_STORE }) });
  if (!isValidSlug(slug)) return fail(400, '잘못된 프로젝트 주소예요.');
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return fail(401, '로그인이 필요해요. 다시 로그인해주세요.');
  const userId = userData.user.id;
  if (isAccountDeleting(userId)) return fail(409, ACCOUNT_DELETING_MESSAGE);
  const { data: project } = await supabase.from('platform_projects').select('slug, app_name, user_id').eq('slug', slug).maybeSingle();
  if (!project || project.user_id !== userId) return fail(404, '프로젝트를 찾을 수 없어요.');
  if (!allow(userId, kind)) return fail(429, '요청을 너무 자주 보냈어요. 1분쯤 뒤에 다시 시도해주세요.');
  return { ok: true, ctx: { userId, slug: project.slug as string, appName: (project.app_name as string | null) ?? null } };
}

export const NO_STORE = { 'Cache-Control': 'private, no-store' };

/**
 * For the state-changing dashboard routes: refuse a request that is not a
 * JSON request from the platform's own pages (lib/dashboard-guards.ts), on
 * top of the SameSite session cookie. Null when the request may proceed.
 */
export function refuseCrossSite(request: Request): NextResponse | null {
  const problem = crossSiteProblem({
    contentType: request.headers.get('content-type'),
    origin: request.headers.get('origin'),
    secFetchSite: request.headers.get('sec-fetch-site'),
    host: request.headers.get('host'),
    platformOrigin: process.env.PLATFORM_ORIGIN ?? null,
  });
  if (!problem) return null;
  console.error(`[platform] dashboard request refused: ${problem}`);
  return NextResponse.json({ error: '이 화면에서 보낸 요청이 아니라서 처리하지 않았어요. 대시보드를 새로 고친 뒤 다시 시도해주세요.' }, { status: 403, headers: NO_STORE });
}
