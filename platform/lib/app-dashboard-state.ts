import 'server-only';
import fs from 'fs';
import path from 'path';
import { dashboardStatePath } from '@/lib/generated-projects';
import { parseDashboardState, type DashboardLogEntry, type DashboardState } from '@/lib/dashboard-guards';

// What the dashboard keeps about an app on this host, in one file per
// project under STATE_DIR/dashboard/ (removed with the project's other state
// files, lib/generated-projects.ts projectStateFiles):
//   pausedAt - set while the owner has paused the app: the preview route then
//              serves a "paused" page instead of the app.
//   log      - what the owner changed from the dashboard (rows deleted or
//              edited, pause / resume), newest first, at most MAX_LOG entries.
// Not in platform_projects.spec: a chat turn replaces spec wholesale, which
// would silently resume a paused app and drop its history.
// Same single-process assumption as lib/device-link.ts (writes are
// serialised per project in memory).

const MAX_LOG = 100;

export type { DashboardLogEntry, DashboardState };

/** The state, or `corrupt` when the file exists but cannot be read or parsed. */
type ReadResult = { state: DashboardState; corrupt: boolean };

function read(slug: string): ReadResult {
  const empty = { state: { pausedAt: null, log: [] }, corrupt: false };
  const file = dashboardStatePath(slug);
  if (!file) return empty;
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return empty;
    return { state: { pausedAt: null, log: [] }, corrupt: true };
  }
  const parsed = parseDashboardState(text);
  return parsed.ok ? { state: parsed.state, corrupt: false } : { state: { pausedAt: null, log: [] }, corrupt: true };
}

export function readDashboardState(slug: string): ReadResult {
  return read(slug);
}

/**
 * Whether the preview must not serve the app: paused by the owner, or the
 * state file exists but cannot be read (fails closed until the owner pauses
 * or resumes again, which rewrites it).
 */
export function isAppPaused(slug: string): boolean {
  const { state, corrupt } = read(slug);
  return corrupt || state.pausedAt !== null;
}

const writes = new Map<string, Promise<unknown>>();

/**
 * Read-modify-write, one at a time per project. On a corrupt file only an
 * explicit pause / resume (`overwriteCorrupt`) may replace it; anything else
 * is refused, so a log entry can never silently resume a paused app.
 */
function update(slug: string, fn: (s: DashboardState) => DashboardState, overwriteCorrupt = false): Promise<DashboardState | null> {
  const previous = writes.get(slug) ?? Promise.resolve();
  const run = previous.then(() => {
    const file = dashboardStatePath(slug);
    if (!file) return null;
    const { state, corrupt } = read(slug);
    if (corrupt && !overwriteCorrupt) return null;
    const next = fn(state);
    next.log = next.log.slice(0, MAX_LOG);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return next;
  });
  const tail = run.catch(() => undefined);
  writes.set(slug, tail);
  void tail.then(() => {
    if (writes.get(slug) === tail) writes.delete(slug);
  });
  return run;
}

export function setPaused(slug: string, paused: boolean): Promise<DashboardState | null> {
  const at = new Date().toISOString();
  return update(
    slug,
    (s) => ({
      pausedAt: paused ? s.pausedAt ?? at : null,
      log: (s.pausedAt !== null) === paused ? s.log : [{ at, text: paused ? '앱을 잠시 멈췄어요.' : '앱을 다시 시작했어요.' }, ...s.log],
    }),
    true
  );
}

export function appendDashboardLog(slug: string, text: string): Promise<DashboardState | null> {
  return update(slug, (s) => ({ ...s, log: [{ at: new Date().toISOString(), text: text.slice(0, 300) }, ...s.log] }));
}

/** Served by the preview route while the app is paused. */
export function pausedPreviewPage(): string {
  return (
    '<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>잠시 멈춘 앱이에요</title></head>' +
    '<body style="margin:0;min-height:100vh;display:grid;place-items:center;font-family:-apple-system,\'Apple SD Gothic Neo\',\'Noto Sans KR\',sans-serif;background:#f3f2ef;color:#282a30">' +
    '<main style="max-width:320px;padding:24px;text-align:center"><h1 style="font-size:20px;margin:0 0 8px">잠시 멈춘 앱이에요</h1>' +
    '<p style="margin:0;color:#5d6069;line-height:1.6">만든 사람이 이 앱을 잠시 멈춰 두었어요. 다시 시작하면 같은 주소로 열 수 있어요.</p></main></body></html>'
  );
}
