import { spawn } from 'child_process';
import path from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';

const GENERATOR_DIR = path.join(process.cwd(), '..', 'generator');

// Cap on captured stdout. The old execFile call used maxBuffer: 50MB for the
// same purpose - spawn has no equivalent, so the bound has to be ours.
const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;

// How long a cancelled run gets to exit on SIGTERM before SIGKILL. The
// generator scripts DO have shutdown handlers: freeform.js / generate.js drop
// the tables a failed generation created (a database round trip), and the
// modification scripts restore the project's last commit with git - or, if
// their database change has already landed, finish the commit first
// (generator/lib/modification-guard.js). SIGKILL skips all of that, so the
// grace has to cover a slow database connection plus a commit.
//
// Nothing waits on this: the cancel route answers immediately, and the chat
// request (and its per-project lock) finishes when the child actually exits,
// which a resend meanwhile sees as a 409.
const KILL_GRACE_MS = 20_000;

/**
 * Thrown when a run was deliberately cancelled by the user, as opposed to
 * failing. The chat route has to tell these apart: a failure gets persisted
 * as status 'failed' with an error message in the conversation, while a
 * cancellation should leave the project exactly as it was.
 */
export class CancelledError extends Error {
  constructor() {
    super('Generation cancelled by user');
    this.name = 'CancelledError';
  }
}

/**
 * Thrown when a run exceeded the overall time limit (generatorTimeoutMs) and
 * was killed. Reported as a failure, not a cancel: the user did not ask for
 * it, and the conversation should say why nothing came of the turn. The
 * message is what lib/user-errors.ts matches on.
 */
export class GeneratorTimeoutError extends Error {
  stdout?: string;
  stderr?: string;
  constructor(minutes: number) {
    super(`Generator run timed out after ${minutes} minutes`);
    this.name = 'GeneratorTimeoutError';
  }
}

/**
 * Thrown when the generator process could not be started at all (spawn
 * failed). Nothing paid ran, so the chat route gives the usage event back -
 * unlike a generator failure or a cancel, which still count.
 */
export class GeneratorStartError extends Error {
  constructor(cause: unknown) {
    super(`Generator could not be started: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'GeneratorStartError';
  }
}

// Overall limit for one generator run. A hung child (stuck model call,
// stuck build) used to hold its project lock and its concurrency slot for
// good. Env APP_BUILDER_GENERATOR_TIMEOUT_MINUTES, default 45. A light app
// takes 1-2.5 minutes, but a heavy one does not fit in one model answer
// (measured 2026-12-06: 70-128k output tokens, ~15 minutes of streaming) and
// is written over several calls, so a run needs room for the discovery turn,
// the generation budget below, the build check and up to two repairs.
const DEFAULT_GENERATOR_TIMEOUT_MINUTES = 45;

// What the run limit leaves for the generator's own work after the model
// calls: the discovery turn that starts the build, the schema, and the
// tsc / export / load check. The generator's model calls (generation,
// continuations, repairs) get the rest as their build budget, so the two
// limits cannot drift apart: the budget is passed down as
// APP_BUILDER_BUILD_BUDGET_MS (generator/freeform.js).
const BUILD_BUDGET_RESERVE_MINUTES = 15;

// Clamped to [1, 120] minutes: a smaller value would kill healthy runs, a
// larger one (or a typo like 2000) defeats the point. Above 60 a run can
// outlive CHAT_LOCK_STALE_MS and have its lock taken over; the chat route's
// writes are conditional on the lock token, so its late result is dropped.
function generatorTimeoutMinutes(): number {
  const raw = process.env.APP_BUILDER_GENERATOR_TIMEOUT_MINUTES;
  const value = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  if (!Number.isFinite(value)) return DEFAULT_GENERATOR_TIMEOUT_MINUTES;
  return Math.min(120, Math.max(1, value));
}

type Run = {
  /** Who started it - account deletion cancels and waits for these. */
  ownerId: string;
  /** SIGTERM the process group (SIGKILL after KILL_GRACE_MS). False if the child had already exited. */
  kill: () => boolean;
  cancelled: boolean;
  timedOut: boolean;
  /** Resolves once the child has exited and its output is closed, however it ended. */
  done: Promise<void>;
};

/**
 * The generator run currently in flight for each project.
 *
 * Module-level state, which is sound here only because this server runs as a
 * single long-lived process - the same constraint that already rules out
 * serverless deployment (generated projects live on local disk, see
 * PROBLEM.md #27). If this ever runs behind more than one instance, a cancel
 * request could land on an instance that is not running the job, and this
 * needs to move to the database or a shared queue.
 *
 * An entry stays until its child has exited (also after a cancel), so
 * waitForUserRuns() can wait for the process to be really gone.
 */
const runs = new Map<string, Run>();

/**
 * Run one generator script to completion and return its RESULT_JSON payload.
 * `generationModel`: the catalogue id of the generation model to use (passed
 * as APP_BUILDER_GENERATION_MODEL), or null for the generator's default.
 *
 * spawn, not the promisified execFile this replaced, for one reason: a
 * cancellable run needs a handle on the child while it is running. Two
 * details matter beyond that:
 *
 * - `detached: true` puts the child in its own process group, so cancelling
 *   can signal the whole group with kill(-pid). That is what makes cancel
 *   actually work for freeform: freeform-analyze.js execs freeform.js as a
 *   grandchild, and killing only the direct child would leave the expensive
 *   half (the Gemini call and the Expo build) running to completion.
 * - argv array, never a shell string. The message is user input and the
 *   description passed to freeform.js is model output; both have already
 *   been a confirmed command-injection path here (PROBLEM.md #2 and #3).
 */
export function runGeneratorScript(
  script: string,
  slug: string,
  message: string,
  ownerId: string,
  generationModel: string | null = null,
  extraArgs: string[] = []
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('node', [script, slug, message, ...extraArgs, '--json'], {
        cwd: GENERATOR_DIR,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        // The creator's model choice (already validated against the
        // catalogue by the chat route). It reaches every model call of the
        // run: the scripts load generator/.env with dotenv, which never
        // overrides a variable that is already set, and they start their own
        // children (freeform-analyze.js -> freeform.js, analyze.js ->
        // generate.js) with execFileSync and no `env` option, which inherits
        // this environment. Absent: the child gets exactly this server's
        // environment, as before.
        env: {
          ...process.env,
          // An explicit APP_BUILDER_BUILD_BUDGET_MS of the server wins.
          APP_BUILDER_BUILD_BUDGET_MS:
            process.env.APP_BUILDER_BUILD_BUDGET_MS ?? String(Math.max(3, generatorTimeoutMinutes() - BUILD_BUDGET_RESERVE_MINUTES) * 60_000),
          ...(generationModel ? { APP_BUILDER_GENERATION_MODEL: generationModel } : {}),
        },
      });
    } catch (err) {
      reject(new GeneratorStartError(err));
      return;
    }

    // Set on 'exit', which comes before 'close' (that one also waits for the
    // output pipes). Between the two the pid can still be signalled - an
    // exited but not yet reaped child - so kill() must not treat a
    // successful signal as proof that something was still running.
    let exited = false;
    let started = false;
    let markDone: () => void = () => {};
    const done = new Promise<void>((r) => {
      markDone = r;
    });

    const signalGroup = (): boolean => {
      if (exited || child.pid === undefined) return false;
      try {
        // Negative pid: signal the whole process group created by
        // detached, not just the node process we spawned.
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        // Already gone - the run finished between the lookup and here.
        return false;
      }
      const timer = setTimeout(() => {
        try {
          if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* already exited */
        }
      }, KILL_GRACE_MS);
      timer.unref();
      return true;
    };

    const run: Run = {
      ownerId,
      cancelled: false,
      timedOut: false,
      done,
      kill: () => {
        if (run.cancelled) return !exited;
        // Only a signal that reached a live child makes this a cancel. If
        // the run had finished on its own, its result stands: reporting it
        // as cancelled would drop a turn the generator's session file keeps.
        if (!signalGroup()) return false;
        run.cancelled = true;
        return true;
      },
    };
    runs.set(slug, run);

    const minutes = generatorTimeoutMinutes();
    const timeout = setTimeout(() => {
      if (signalGroup()) run.timedOut = true;
    }, minutes * 60_000);
    timeout.unref();

    let stdout = '';
    let stderr = '';
    let truncated = false;

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length > MAX_OUTPUT_BYTES) {
        truncated = true;
        return;
      }
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length > MAX_OUTPUT_BYTES) return;
      stderr += chunk.toString('utf8');
    });

    const finish = () => {
      clearTimeout(timeout);
      // Only clear the registry entry if it is still OURS: a second run for
      // the same project would have replaced it, and deleting that one would
      // make the newer run uncancellable.
      if (runs.get(slug) === run) runs.delete(slug);
      markDone();
    };

    // An interrupted run that did not produce a durable result: a cancel is
    // a CancelledError (nothing persisted), a timeout a failure.
    const interrupted = () => {
      if (run.cancelled) return new CancelledError();
      const err = new GeneratorTimeoutError(minutes);
      err.stdout = stdout;
      err.stderr = stderr;
      return err;
    };

    child.on('spawn', () => {
      started = true;
    });
    child.on('exit', () => {
      exited = true;
    });

    child.on('error', (err) => {
      exited = true;
      finish();
      // 'error' before 'spawn' means the process never started.
      reject(started ? err : new GeneratorStartError(err));
    });

    child.on('close', (code, signal) => {
      exited = true;
      finish();
      const wasInterrupted = run.cancelled || run.timedOut;

      if (wasInterrupted && code !== 0) return reject(interrupted());

      if (code !== 0) {
        const err = new Error(
          `${script} exited with ${signal ? `signal ${signal}` : `code ${code}`}`
        ) as Error & { stdout?: string; stderr?: string };
        // Carried through so the chat route's diagnosticText() can still see
        // the generator's own output - that is where the real cause is.
        err.stdout = stdout;
        err.stderr = stderr;
        return reject(err);
      }

      const resultLine = stdout.split('\n').find((line) => line.startsWith('RESULT_JSON:'));
      if (!resultLine) {
        if (wasInterrupted) return reject(interrupted());
        const err = new Error(
          `No RESULT_JSON from ${script}${truncated ? ' (output truncated)' : ''}:\n${stdout}`
        ) as Error & { stdout?: string };
        err.stdout = stdout;
        return reject(err);
      }

      let result: Record<string, unknown>;
      try {
        result = JSON.parse(resultLine.slice('RESULT_JSON:'.length));
      } catch (parseErr) {
        if (wasInterrupted) return reject(interrupted());
        return reject(parseErr);
      }
      if (wasInterrupted && !isDurableResult(result)) return reject(interrupted());
      resolve(result);
    });
  });
}

/**
 * Whether a run's result is work that is already durably applied, and so
 * stands even if the run was cancelled or timed out. A signal landing after
 * that point lets the script finish and exit 0
 * (generator/lib/modification-guard.js, the `finished` flag in freeform.js /
 * generate.js). Everything else from an interrupted run - a question, a
 * declined or rolled-back modification, a generation that failed (possibly
 * because of the signal) - is a cancel (or a timeout), whatever the exit code.
 *   modify.js / freeform-modify.js: 'applied' stands; 'declined',
 *     'rolled_back' -> cancelled.
 *   analyze.js ('spec') / freeform-analyze.js ('freeform_discovery_complete'):
 *     stands only with generateOk === true; 'question' -> cancelled.
 */
function isDurableResult(result: Record<string, unknown>): boolean {
  return result.type === 'applied' || result.generateOk === true;
}

/**
 * Cancel the run in flight for this project. Returns true only if a running
 * process was actually signalled - false if there was none or it had
 * already exited.
 */
export function cancelGeneratorRun(slug: string): boolean {
  const run = runs.get(slug);
  if (!run) return false;
  return run.kill();
}

/** Cancel every run started by this user. Returns how many were signalled. */
export function cancelUserRuns(ownerId: string): number {
  let count = 0;
  for (const run of runs.values()) {
    if (run.ownerId === ownerId && run.kill()) count++;
  }
  return count;
}

/**
 * Wait until no run started by this user is left (each child has exited and
 * its output closed), or until `timeoutMs`. Returns whether they all ended.
 */
export async function waitForUserRuns(ownerId: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const pending = [...runs.values()].filter((run) => run.ownerId === ownerId).map((run) => run.done);
    if (pending.length === 0) return true;
    const left = deadline - Date.now();
    if (left <= 0) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(pending),
      new Promise((r) => {
        timer = setTimeout(r, left);
      }),
    ]);
    clearTimeout(timer);
  }
}

// Chat turns in flight on this server, for the concurrency caps
// (lib/usage-limits.ts): all users together, and per user. Every turn runs a
// model call and possibly an Expo build on this machine; without the per-user
// cap one account could hold every global slot with a message in each of a
// few projects. Same single-process assumption as `runs` above.
let activeTurns = 0;
const activeTurnsByUser = new Map<string, number>();

export type TurnSlot = { ok: true; release: () => void } | { ok: false; reason: 'server' | 'user' };

/**
 * Take a chat-turn slot for this user: one of `maxTotal` server-wide and one
 * of `maxPerUser` for the user. Both are checked and taken in one
 * synchronous step, so the check and the take cannot interleave with another
 * request. `release` gives both back and is safe to call more than once.
 */
export function reserveTurnSlot(userId: string, maxTotal: number, maxPerUser: number): TurnSlot {
  const mine = activeTurnsByUser.get(userId) ?? 0;
  if (mine >= maxPerUser) return { ok: false, reason: 'user' };
  if (activeTurns >= maxTotal) return { ok: false, reason: 'server' };
  activeTurns++;
  activeTurnsByUser.set(userId, mine + 1);
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      activeTurns--;
      const left = (activeTurnsByUser.get(userId) ?? 1) - 1;
      if (left > 0) activeTurnsByUser.set(userId, left);
      else activeTurnsByUser.delete(userId);
    },
  };
}

/** Chat turns this user has in flight (taken slots not yet released). */
export function activeTurnCount(userId: string): number {
  return activeTurnsByUser.get(userId) ?? 0;
}

// Minutes from an env var (positive number), else the default.
function minutesFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Per-project chat lock (see app/api/projects/[slug]/chat/route.ts): a
 * non-null progress_stage means a turn is in flight and updated_at is the
 * holder's token. A lock older than this is treated as abandoned (e.g. the
 * server restarted mid-run), so a project can never stay locked for good.
 * Every route that must not overlap a chat turn checks it the same way.
 *
 * 15 minutes (APP_BUILDER_CHAT_LOCK_STALE_MINUTES): it used to be 60, which
 * left a project whose server restarted mid-turn locked for an hour. A turn
 * can run longer than 15 minutes (a heavy build), so a lock whose generator
 * is still running in this process is never stale (chatLockFreeFilter).
 */
export const CHAT_LOCK_STALE_MS = minutesFromEnv('APP_BUILDER_CHAT_LOCK_STALE_MINUTES', 15) * 60 * 1000;

/** ISO timestamp before which a held chat lock is stale. */
export function chatLockStaleBefore(): string {
  return new Date(Date.now() - CHAT_LOCK_STALE_MS).toISOString();
}

/** Whether a generator run for this project is in flight in this process. */
export function runInFlight(slug: string): boolean {
  return runs.has(slug);
}

/**
 * PostgREST `or` filter: the chat lock is free (not held, or stale). With
 * `slug`: a lock whose generator is still running here is never stale.
 */
export function chatLockFreeFilter(slug?: string): string {
  if (slug && runInFlight(slug)) return 'progress_stage.is.null';
  return `progress_stage.is.null,updated_at.lt."${chatLockStaleBefore()}"`;
}

/**
 * How old a lock (a chat turn, or an APK build) must be before its owner
 * may release it by hand ("잠금 풀기"): younger, it is most likely just
 * working, and the button is not offered.
 */
export const UNLOCK_AFTER_MS = 3 * 60 * 1000;

/**
 * A 409 body for a turn refused because the project is locked: the message,
 * and when the lock was taken with whether the owner may release it now
 * (the workspace then offers "잠금 풀기", POST .../unlock).
 */
export async function lockRefusal(
  writer: SupabaseClient,
  userId: string,
  slug: string,
  error: string
): Promise<{ error: string; lock?: { since: string; unlockable: boolean } }> {
  const { data } = await writer
    .from('platform_projects')
    .select('progress_stage, status, updated_at')
    .eq('slug', slug)
    .eq('user_id', userId)
    .maybeSingle();
  const since = typeof data?.updated_at === 'string' ? data.updated_at : null;
  const locked = !!data && (data.progress_stage !== null || data.status === 'building_apk');
  if (!locked || !since) return { error };
  return { error, lock: { since, unlockable: Date.now() - Date.parse(since) >= UNLOCK_AFTER_MS } };
}

/**
 * Take the project lock (the same one a chat turn takes, see the chat route)
 * for a dashboard action that rewrites the project's files and its hosted
 * data (data-remake, login-method), so it never overlaps a turn, a build or
 * an APK build. Returns the lock token (release it with releaseProjectLock in
 * a `finally`), or null when the lock is held.
 */
export async function takeProjectLock(writer: SupabaseClient, userId: string, slug: string, stage: string): Promise<string | null> {
  const lockedAt = new Date().toISOString();
  const { data, error } = await writer
    .from('platform_projects')
    .update({ progress_stage: stage, updated_at: lockedAt })
    .eq('slug', slug)
    .eq('user_id', userId)
    .neq('status', 'building_apk')
    .or(chatLockFreeFilter(slug))
    .select('slug');
  if (error || !data || data.length !== 1 || runInFlight(slug)) {
    if (!error && data && data.length === 1) await releaseProjectLock(writer, userId, slug, lockedAt);
    return null;
  }
  return lockedAt;
}

/** Release a lock taken by takeProjectLock; a lock taken since by someone else is left alone. */
export async function releaseProjectLock(writer: SupabaseClient, userId: string, slug: string, lockedAt: string): Promise<void> {
  await writer
    .from('platform_projects')
    .update({ progress_stage: null })
    .eq('slug', slug)
    .eq('user_id', userId)
    .eq('updated_at', lockedAt);
}

/**
 * APK builds (app/api/projects/[slug]/apk) run detached; their pids are kept
 * here so that a build that is still running is never counted stale, and so
 * that "잠금 풀기" can stop it.
 */
const apkBuilds = new Map<string, number>();

export function trackApkBuild(slug: string, child: { pid?: number; once: (event: 'exit', fn: () => void) => unknown }) {
  if (child.pid === undefined) return;
  const pid = child.pid;
  apkBuilds.set(slug, pid);
  child.once('exit', () => {
    if (apkBuilds.get(slug) === pid) apkBuilds.delete(slug);
  });
}

function apkBuildAlive(slug: string): boolean {
  const pid = apkBuilds.get(slug);
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    apkBuilds.delete(slug);
    return false;
  }
}

export type UnlockOutcome = { ok: true; released: boolean } | { ok: false; status: 404 | 409; message: string };

/**
 * "잠금 풀기": the owner releases a lock older than UNLOCK_AFTER_MS - a chat
 * turn's (its generator, if still running here, is stopped first, exactly as
 * a cancel) or an APK build's (stopped and marked failed). Every write is
 * conditional on the lock token read here, so a newer lock is left alone.
 * The caller has established that `userId` owns `slug`.
 */
export async function unlockProject(writer: SupabaseClient, userId: string, slug: string): Promise<UnlockOutcome> {
  const { data } = await writer
    .from('platform_projects')
    .select('progress_stage, status, updated_at')
    .eq('slug', slug)
    .eq('user_id', userId)
    .maybeSingle();
  if (!data) return { ok: false, status: 404, message: '프로젝트를 찾지 못했어요.' };
  const token = data.updated_at as string;
  const chatLocked = data.progress_stage !== null;
  const apkLocked = data.status === 'building_apk';
  if (!chatLocked && !apkLocked) return { ok: true, released: false };
  if (Date.now() - Date.parse(token) < UNLOCK_AFTER_MS) {
    return { ok: false, status: 409, message: '방금 시작한 작업이라 아직 풀 수 없어요. 조금 더 기다려 주세요.' };
  }
  if (chatLocked) {
    const run = runs.get(slug);
    if (run) {
      run.kill();
      // The turn's own route releases its lock once the child has exited;
      // waited for (bounded) so the answer reflects it.
      await Promise.race([run.done, new Promise((r) => setTimeout(r, KILL_GRACE_MS + 5000))]);
    }
    await writer
      .from('platform_projects')
      .update({ progress_stage: null })
      .eq('slug', slug)
      .eq('user_id', userId)
      .eq('updated_at', token)
      .not('progress_stage', 'is', null);
  }
  if (apkLocked) {
    const pid = apkBuilds.get(slug);
    if (pid !== undefined && apkBuildAlive(slug)) {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
    await writer
      .from('platform_projects')
      .update({ status: 'apk_failed', last_error: 'FAILED_STAGE: apk\nAPK build stopped by the owner (잠금 풀기).' })
      .eq('slug', slug)
      .eq('user_id', userId)
      .eq('status', 'building_apk')
      .eq('updated_at', token);
  }
  return { ok: true, released: true };
}

/**
 * How long a project may sit in 'building_apk' before the build counts as
 * dead - unless its process is known to be still running here
 * (trackApkBuild). 60 minutes (APP_BUILDER_APK_LOCK_STALE_MINUTES; a build
 * can take 45, so 30 could expire a healthy one whose pid is not known
 * here, e.g. after a dev-server reload); the
 * text below is why it was 90 before, when the build's pid was not kept. build-apk-and-record.js runs detached and is the only writer of the
 * build's final status, so if it dies (host restart, crash) nothing else ever
 * moves the row on. build-apk.js itself polls EAS for up to 45 minutes after
 * its setup steps (dependency install, prebuild, upload - themselves several
 * minutes), so 90 minutes leaves a wide margin; at 60 a slow but healthy
 * build could be marked failed and a second one started. A liveness check
 * would need the build's pid recorded somewhere, which nothing does today.
 */
export const APK_BUILD_STALE_MS = minutesFromEnv('APP_BUILDER_APK_LOCK_STALE_MINUTES', 60) * 60 * 1000;

/** ISO timestamp before which a 'building_apk' row is stale. */
export function apkBuildStaleBefore(): string {
  return new Date(Date.now() - APK_BUILD_STALE_MS).toISOString();
}

/**
 * Mark this project's APK build failed if it has been 'building_apk' for
 * longer than APK_BUILD_STALE_MS. Conditional, so a build that reports in the
 * meantime wins. Returns whether the row was changed.
 *
 * `writer` is lib/supabase/admin.ts projectWriter(); the caller has already
 * established that `userId` owns the project.
 */
export async function expireStaleApkBuild(writer: SupabaseClient, userId: string, slug: string): Promise<boolean> {
  if (apkBuildAlive(slug)) return false;
  const { data } = await writer
    .from('platform_projects')
    .update({
      status: 'apk_failed',
      last_error: `FAILED_STAGE: time\nAPK build reported no result within ${APK_BUILD_STALE_MS / 60000} minutes; marked failed.`,
    })
    .eq('slug', slug)
    .eq('user_id', userId)
    .eq('status', 'building_apk')
    .lt('updated_at', apkBuildStaleBefore())
    .select('slug');
  return !!data && data.length === 1;
}
