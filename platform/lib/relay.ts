import 'server-only';
import { execFile } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { NextResponse, type NextRequest } from 'next/server';
import { getPreviewConfig } from '@/lib/preview-origin';

// The relay on the laptop: the platform's own route for generated shared-data
// apps (no platform session - end users of generated apps call it): sign-up,
// sign-in, sign-out, session refresh, owner claim (relay/README.md). The logic
// is relay/core.js; this route spawns generator/scripts/relay-admin.js through
// a small queue, which owns the apps database connection and B's JWT secret
// (like device-admin.js).
// The same logic runs as a standalone service (relay/server.js); apps reach
// whichever RELAY_BASE_URL names. Nothing here logs a token or the CLI output.

const GENERATOR_DIR = path.join(process.cwd(), '..', 'generator');
const SCRIPT = 'scripts/relay-admin.js';
const MAX_BODY = 16 * 1024;
const MAX_CONCURRENT = 4;
const CHILD_ENV_NAMES = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ', 'NODE_ENV', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
const CHILD_ENV_PREFIXES = ['APPS_', 'PG'];

const COMMANDS: Record<string, string> = {
  '/v1/auth/signup': 'signup', '/v1/auth/signin': 'signin', '/v1/auth/signout': 'signout', '/v1/session/refresh': 'refresh', '/v1/owner/claim': 'claim',
};

// A small queue (security review F5): at most MAX_CONCURRENT relay processes, at most MAX_WAITING requests waiting
// (each for at most WAIT_MS); everything beyond is refused with 'busy' instead of spawning more.
const MAX_WAITING = 24;
const WAIT_MS = 10_000;
let running = 0;
const waiting: Array<() => void> = [];
function acquire(): Promise<boolean> {
  if (running < MAX_CONCURRENT) {
    running++;
    return Promise.resolve(true);
  }
  if (waiting.length >= MAX_WAITING) return Promise.resolve(false);
  return new Promise((resolve) => {
    const grant = () => {
      clearTimeout(timer);
      running++;
      resolve(true);
    };
    const timer = setTimeout(() => {
      const i = waiting.indexOf(grant);
      if (i >= 0) waiting.splice(i, 1);
      resolve(false);
    }, WAIT_MS);
    waiting.push(grant);
  });
}
function release() {
  running--;
  const next = waiting.shift();
  if (next) next();
}

// Rate limits (F5): per client address, per e-mail (sign-in / sign-up), and per verified account. The account of a handle is
// learnt from the relay's own answers (user.id, verified by B's auth server), so a known handle is limited before a process starts.
const hits = new Map<string, { n: number; reset: number }>();
function allow(key: string, max: number): boolean {
  const now = Date.now();
  const e = hits.get(key);
  if (!e || e.reset < now) {
    if (hits.size > 50_000) hits.clear();
    hits.set(key, { n: 1, reset: now + 60_000 });
    return true;
  }
  e.n += 1;
  return e.n <= max;
}
const subOfHandle = new Map<string, string>();
const loginFailures = new Map<string, { n: number; reset: number }>();
const handleKey = (h: string) => createHash('sha256').update(h).digest('base64url');

// The client address: the entry the nearest proxy appended (the last one), never the first (client-supplied) one.
function clientAddress(request: NextRequest): string {
  const list = (request.headers.get('x-forwarded-for') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return list.length ? list[list.length - 1] : 'local';
}

function childEnv(): NodeJS.ProcessEnv {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (CHILD_ENV_NAMES.includes(name) || CHILD_ENV_PREFIXES.some((p) => name.startsWith(p))) env[name] = value;
  }
  return env as NodeJS.ProcessEnv;
}

// Browsers: the platform's own origin and the preview origin(s). Native apps send no Origin.
function originAllowed(request: NextRequest, origin: string | null): boolean {
  if (!origin) return true;
  if (origin === request.nextUrl.origin) return true;
  const extra = (process.env.RELAY_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (extra.includes(origin)) return true;
  const config = getPreviewConfig();
  if (config.mode !== 'separate') return false;
  try {
    const u = new URL(origin);
    if (config.fixed) return u.origin === config.fixed.origin;
    return !!config.hostSuffix && u.protocol === config.protocol && u.host.endsWith(config.hostSuffix) && (u.port || '') === (config.port || '');
  } catch {
    return false;
  }
}

function corsHeaders(origin: string | null): Record<string, string> {
  const h: Record<string, string> = { 'cache-control': 'no-store', vary: 'origin' };
  if (origin) {
    h['access-control-allow-origin'] = origin;
    h['access-control-allow-methods'] = 'POST, OPTIONS';
    h['access-control-allow-headers'] = 'content-type';
    h['access-control-max-age'] = '600';
  }
  return h;
}

export function relayOptions(request: NextRequest): NextResponse {
  const origin = request.headers.get('origin');
  if (!originAllowed(request, origin)) return new NextResponse(null, { status: 403 });
  return new NextResponse(null, { status: 204, headers: corsHeaders(origin) });
}

function runCli(command: string, input: string): Promise<{ body: Record<string, unknown>; status: number }> {
  return new Promise((resolve) => {
    const child = execFile('node', [SCRIPT, command], { cwd: GENERATOR_DIR, env: childEnv(), timeout: 20_000, maxBuffer: 256 * 1024 }, (err, stdout) => {
      const line = String(stdout ?? '').split('\n').reverse().find((l) => l.startsWith('RESULT_JSON:'));
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = line ? (JSON.parse(line.slice('RESULT_JSON:'.length)) as Record<string, unknown>) : null;
      } catch {
        parsed = null;
      }
      if (!parsed) {
        console.error(`[platform] relay ${command} failed: ${err && (err as { killed?: boolean }).killed ? 'timeout' : 'internal'}`);
        return resolve({ body: { ok: false, error: 'unavailable' }, status: 503 });
      }
      const { status, ...body } = parsed;
      resolve({ body, status: body.ok === true ? 200 : typeof status === 'number' ? status : 400 });
    });
    child.stdin?.end(input);
  });
}

export async function relayPost(request: NextRequest, route: string): Promise<NextResponse> {
  const origin = request.headers.get('origin');
  if (!originAllowed(request, origin)) return NextResponse.json({ ok: false, error: 'origin_not_allowed' }, { status: 403 });
  const headers = corsHeaders(origin);
  const command = COMMANDS[route];
  if (!command) return NextResponse.json({ ok: false, error: 'not_found' }, { status: 404, headers });
  if (!allow(`ip|${clientAddress(request)}`, 30)) return NextResponse.json({ ok: false, error: 'rate_limited' }, { status: 429, headers });
  const text = await request.text();
  if (text.length > MAX_BODY) return NextResponse.json({ ok: false, error: 'bad_request' }, { status: 413, headers });
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'bad_request' }, { status: 400, headers });
  }
  if (!input || typeof input !== 'object' || typeof input.app !== 'string') return NextResponse.json({ ok: false, error: 'bad_request' }, { status: 400, headers });
  // N5: FAILED sign-ins / sign-ups per e-mail + client address (10 per 15 minutes), so a third party cannot lock a victim out
  const failKey = typeof input.email === 'string' ? `${input.email.trim().toLowerCase()}|${clientAddress(request)}` : null;
  if (failKey) {
    const f = loginFailures.get(failKey);
    if (f && f.reset > Date.now() && f.n >= 10) return NextResponse.json({ ok: false, error: 'rate_limited' }, { status: 429, headers });
  }
  const sub = typeof input.handle === 'string' ? subOfHandle.get(handleKey(input.handle)) : undefined;
  if (sub && !allow(`sub|${sub}`, 20)) return NextResponse.json({ ok: false, error: 'rate_limited' }, { status: 429, headers });
  if (!fs.existsSync(path.join(GENERATOR_DIR, SCRIPT))) return NextResponse.json({ ok: false, error: 'unavailable' }, { status: 503, headers });
  if (!(await acquire())) return NextResponse.json({ ok: false, error: 'busy' }, { status: 503, headers });
  try {
    const { body, status } = await runCli(command, text);
    if (failKey && (body.error === 'bad_login' || body.error === 'email_unavailable')) {
      const now = Date.now();
      const f = loginFailures.get(failKey);
      if (!f || f.reset < now) {
        if (loginFailures.size > 50_000) loginFailures.clear();
        loginFailures.set(failKey, { n: 1, reset: now + 15 * 60_000 });
      } else f.n += 1;
    }
    const user = body.user as { id?: unknown } | undefined;
    if (typeof body.handle === 'string' && user && typeof user.id === 'string') {
      if (subOfHandle.size > 50_000) subOfHandle.clear();
      subOfHandle.set(handleKey(body.handle), user.id);
      if (!sub) allow(`sub|${user.id}`, 20);
    }
    return NextResponse.json(body, { status, headers });
  } finally {
    release();
  }
}

/**
 * The owner code of a project's shared-data app, for the dashboard. The CALLER
 * must already have checked that the signed-in platform user is this
 * project's creator (owner-only route); the code is returned once in the
 * response body and never logged or stored. The creator types it in their
 * app ("사장님 인증" -> membership.claimOwner): the app account that presents
 * it becomes the owner (role max 1). Valid for the day issued and the next.
 */
export function getOwnerCode(slug: string): Promise<{ ok: true; code: string; validUntil: string } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return resolve({ ok: false, error: 'bad_slug' });
    execFile('node', [SCRIPT, 'owner-code', slug], { cwd: GENERATOR_DIR, env: childEnv(), timeout: 15_000 }, (_err, stdout) => {
      const line = String(stdout ?? '').split('\n').reverse().find((l) => l.startsWith('RESULT_JSON:'));
      try {
        const r = line ? (JSON.parse(line.slice('RESULT_JSON:'.length)) as Record<string, unknown>) : null;
        if (r && r.ok === true && typeof r.code === 'string' && typeof r.validUntil === 'string') return resolve({ ok: true, code: r.code, validUntil: r.validUntil });
        resolve({ ok: false, error: typeof r?.error === 'string' ? r.error : 'unavailable' });
      } catch {
        resolve({ ok: false, error: 'unavailable' });
      }
    });
  });
}
