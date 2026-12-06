import 'server-only';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isValidSlug, STATE_DIR } from '@/lib/generated-projects';

// Device link ("기기 연결", docs/research/device-link-design.md), platform side.
//
// Every device operation goes through the generator's CLI,
// generator/scripts/device-admin.js, which owns the apps database connection
// and the hashing. Its contract (header of that file): one stdout line
// `RESULT_JSON:{...}`; the device key is passed ONLY through the environment
// (APP_BUILDER_DEVICE_KEY), never argv.
//
// Secrets: a device key and a connection code exist in clear only in the
// CLI's answer to provision / rotate-key / rotate-code (and in the guide's
// sketch and curl line, which embed the key). They are handed to the browser
// once in a response body and never written to the platform database, never
// logged, and never put in a URL. Nothing in this file logs a CLI's stdout
// or stderr; failures are logged by error code only.
//
// What the platform keeps about a device feed lives in platform_projects.spec
// (an existing internal JSON column, not readable by signed-in users):
//   spec.deviceFeed = { contract, provisionedAt?, pushUrl?, payloadRules? }
// None of it is secret: the contract is the payload shape, pushUrl the public
// RPC address, payloadRules the CLI's fixed Korean rules list.
//
// Missing apps-database tables (migration not applied), a missing
// APPS_DATABASE_URL or a missing script all count as "unavailable" for
// showing: the routes answer DEVICE_UNAVAILABLE_MESSAGE plus a plain reason
// and nothing crashes. Removal is stricter (removeProjectDevices): only "the
// tables are not there" proves that no device row can exist.
//
// Processes: at most MAX_CONCURRENT_RUNS device-admin children at once. A
// call waits for a slot (FIFO per priority, with a deadline) instead of
// failing at once. Reads (status, info) are low priority and never take the
// last slot, so provisioning after a paid build and removal at deletion time
// always find one; status answers are also cached per project for a few
// seconds, so open panels do not spawn one process per poll each.

const GENERATOR_DIR = path.join(process.cwd(), '..', 'generator');
const MAX_CONCURRENT_RUNS = 4;
const LOW_PRIORITY_SLOTS = MAX_CONCURRENT_RUNS - 1;
const WAIT_MS = { high: 20_000, low: 5_000 } as const;
const LOW_PRIORITY_COMMANDS = new Set(['status', 'info']);

/** Per-call timeout; APP_BUILDER_DEVICE_TIMEOUT_MS overrides the 30 s default. */
function runTimeoutMs(): number {
  const n = Number(process.env.APP_BUILDER_DEVICE_TIMEOUT_MS);
  return Number.isInteger(n) && n > 0 ? n : 30_000;
}

export const DEVICE_UNAVAILABLE_MESSAGE = '기기 연결을 아직 사용할 수 없어요. 준비되면 이 칸에서 바로 쓸 수 있어요.';
export const DEVICE_FAILED_MESSAGE = '기기 연결 작업을 하지 못했어요. 잠시 후 다시 시도해주세요.';
export const DEVICE_BUSY_MESSAGE = '요청이 많아요. 잠시 후 다시 시도해주세요.';
export const DEVICE_RATE_MESSAGE = '요청을 너무 자주 보냈어요. 1분쯤 뒤에 다시 시도해주세요.';
export const NO_FEED_MESSAGE = '이 앱은 기기 값을 쓰지 않아요.';
/** Why the panel cannot work yet, in plain words (shown under DEVICE_UNAVAILABLE_MESSAGE). */
export const REASON_SERVER_SETUP = '플랫폼 서버 설정이 아직 끝나지 않았어요. 운영자가 설정을 마치면 바로 쓸 수 있어요.';
const REASON_NOT_CONFIGURED = '기기 값을 받을 서버 주소가 아직 설정되지 않았어요.';
const REASON_NOT_INSTALLED = '기기 값을 담을 저장소가 아직 만들어지지 않았어요.';
const REASON_NO_PERMISSION = '기기 값을 담을 저장소에 접근할 권한이 아직 설정되지 않았어요.';

// Postgres codes in device-admin's stderr line `device-admin failed (<code>)`
// that mean "the device tables / functions / grants are not there yet".
const UNAVAILABLE_PG_CODES = new Set(['42P01', '42883', '3F000', '42501']);
// ... of which only these prove that no device row can exist.
const NOTHING_STORED_PG_CODES = new Set(['42P01', '3F000']);

export type DeviceAdminResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; code: string; unavailable: boolean; pgCode?: string };

// The environment a device-admin child gets: what node, pg and the CLI
// need, never the platform's own secrets (service-role key, model keys...).
const CHILD_ENV_NAMES = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ', 'NODE_ENV', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
const CHILD_ENV_PREFIXES = ['APPS_', 'PG'];

function childEnv(deviceKey?: string): NodeJS.ProcessEnv {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined || name === 'APP_BUILDER_DEVICE_KEY') continue;
    if (CHILD_ENV_NAMES.includes(name) || CHILD_ENV_PREFIXES.some((p) => name.startsWith(p))) env[name] = value;
  }
  if (deviceKey) env.APP_BUILDER_DEVICE_KEY = deviceKey;
  return env as NodeJS.ProcessEnv;
}

type Priority = keyof typeof WAIT_MS;
type Waiter = { priority: Priority; grant: () => void };
let running = 0;
const waiters: Waiter[] = [];

function pump() {
  for (;;) {
    const high = waiters.findIndex((w) => w.priority === 'high');
    if (high >= 0) {
      if (running >= MAX_CONCURRENT_RUNS) return;
      running++;
      waiters.splice(high, 1)[0].grant();
      continue;
    }
    if (waiters.length === 0 || running >= LOW_PRIORITY_SLOTS) return;
    running++;
    waiters.shift()!.grant();
  }
}

/** Wait for a process slot; false when none freed up before the deadline. */
function acquireSlot(priority: Priority): Promise<boolean> {
  return new Promise((resolve) => {
    const waiter: Waiter = {
      priority,
      grant: () => {
        clearTimeout(timer);
        resolve(true);
      },
    };
    const timer = setTimeout(() => {
      const i = waiters.indexOf(waiter);
      if (i >= 0) {
        waiters.splice(i, 1);
        resolve(false);
      }
    }, WAIT_MS[priority]);
    waiters.push(waiter);
    pump();
  });
}

function releaseSlot() {
  running--;
  pump();
}

/**
 * Run `node scripts/device-admin.js <args...>` in the generator directory.
 * `deviceKey` goes into the child's environment only; the child gets an
 * allow-listed environment (childEnv), so neither a key set for the
 * platform process nor the platform's own secrets reach it.
 * The script name arrives as a parameter (Turbopack folds literal script
 * paths in child_process calls into module resolution and fails the build).
 */
export async function runDeviceAdmin(script: string, args: string[], deviceKey?: string): Promise<DeviceAdminResult> {
  if (!fs.existsSync(path.join(GENERATOR_DIR, script))) return { ok: false, code: 'config', unavailable: true };
  const priority: Priority = LOW_PRIORITY_COMMANDS.has(args[0]) ? 'low' : 'high';
  if (!(await acquireSlot(priority))) {
    console.error(`[platform] device-admin ${args[0]} failed: busy`);
    return { ok: false, code: 'busy', unavailable: false };
  }
  return new Promise((resolve) => {
    try {
    execFile(
      'node',
      [script, ...args],
      { cwd: GENERATOR_DIR, env: childEnv(deviceKey), timeout: runTimeoutMs(), maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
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
        const code = typeof parsed?.error === 'string' ? parsed.error : err && (err as { killed?: boolean }).killed ? 'timeout' : 'internal';
        const pgCode = /device-admin failed \(([0-9A-Z]{5})\)/.exec(String(stderr ?? ''))?.[1];
        const unavailable = code === 'config' || (code === 'internal' && !!pgCode && UNAVAILABLE_PG_CODES.has(pgCode));
        // The command name and error code only - never the output.
        console.error(`[platform] device-admin ${args[0]} failed: ${code}${pgCode ? ` (${pgCode})` : ''}`);
        resolve({ ok: false, code, unavailable, ...(pgCode ? { pgCode } : {}) });
      }
    );
    } catch {
      // execFile throws synchronously on a bad argument (e.g. a NUL byte):
      // the callback never runs, so the slot is released here.
      releaseSlot();
      console.error(`[platform] device-admin ${args[0]} failed: internal (spawn)`);
      resolve({ ok: false, code: 'internal', unavailable: false });
    }
  });
}

/** Run the CLI through the one script it has. */
export const deviceAdmin = (args: string[], deviceKey?: string) => runDeviceAdmin('scripts/device-admin.js', args, deviceKey);

/** Plain reason for an unavailable result (shown under DEVICE_UNAVAILABLE_MESSAGE). */
export function unavailableReason(res: Extract<DeviceAdminResult, { ok: false }>): string {
  if (res.code === 'config') return REASON_NOT_CONFIGURED;
  if (res.pgCode === '42501') return REASON_NO_PERMISSION;
  return REASON_NOT_INSTALLED;
}

// Status answers per project, shared by every open panel for STATUS_TTL_MS
// (in-flight calls are shared too). Actions on a project drop its entry.
const STATUS_TTL_MS = 10_000;
const statusCache = new Map<string, { at: number; result: Promise<DeviceAdminResult> }>();

function pruneCache<T extends { at: number }>(cache: Map<string, T>, ttl: number, now: number) {
  if (cache.size < 500) return;
  for (const [key, entry] of cache) if (now - entry.at >= ttl) cache.delete(key);
}

export function deviceStatus(slug: string, now = Date.now()): Promise<DeviceAdminResult> {
  const hit = statusCache.get(slug);
  if (hit && now - hit.at < STATUS_TTL_MS) return hit.result;
  pruneCache(statusCache, STATUS_TTL_MS, now);
  const entry = {
    at: now,
    result: deviceAdmin(['status', slug]).then((res) => {
      // A call that never ran (or timed out) is not an answer worth sharing.
      if (!res.ok && (res.code === 'busy' || res.code === 'timeout') && statusCache.get(slug) === entry) statusCache.delete(slug);
      return res;
    }),
  };
  statusCache.set(slug, entry);
  return entry.result;
}

export function forgetDeviceStatus(slug: string) {
  statusCache.delete(slug);
}

// ---------------------------------------------------------------- contract

export const FIELD_TYPES = ['number', 'integer', 'string', 'boolean', 'object', 'array'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export type ContractField = { name: string; type: FieldType; meaning: string; values?: string[]; example?: unknown };
export type DeviceContract = { fields: ContractField[]; accounts: boolean; staleAfterSeconds: number };
export type DeviceFeed = {
  contract: DeviceContract;
  /** Written under the issuing lock BEFORE device-admin provision runs: a device may exist from here on. */
  provisionStartedAt?: string;
  /** Written under the issuing lock once provision succeeded (or found the device). */
  provisionedAt?: string;
  pushUrl?: string;
  payloadRules?: string[];
  /** When the panel last sent a test value (send-test), kept apart from what the device sends. */
  lastTestAt?: string;
};

const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;

/**
 * The contract as the platform keeps and shows it, or null. The generator
 * validated it already (lib/device-feed.js validateContract); this only
 * keeps the known keys and drops anything malformed, so the panel never
 * renders something the generator would not have produced.
 */
export function sanitizeContract(raw: unknown): DeviceContract | null {
  const r = raw as { fields?: unknown; accounts?: unknown; staleAfterSeconds?: unknown } | null;
  if (!r || typeof r !== 'object' || !Array.isArray(r.fields) || r.fields.length === 0 || r.fields.length > 30) return null;
  const fields: ContractField[] = [];
  for (const f of r.fields as Record<string, unknown>[]) {
    if (!f || typeof f !== 'object') return null;
    if (typeof f.name !== 'string' || !FIELD_NAME.test(f.name)) return null;
    if (!FIELD_TYPES.includes(f.type as FieldType)) return null;
    if (typeof f.meaning !== 'string') return null;
    const field: ContractField = { name: f.name, type: f.type as FieldType, meaning: f.meaning.slice(0, 300) };
    // A list of allowed values exists only on a string field (as the
    // generator's validateContract requires); anywhere else it is dropped.
    if (field.type === 'string' && Array.isArray(f.values) && f.values.length > 0 && f.values.every((v) => typeof v === 'string')) {
      field.values = (f.values as string[]).slice(0, 30);
    }
    if (f.example !== undefined) field.example = f.example;
    fields.push(field);
  }
  const stale = typeof r.staleAfterSeconds === 'number' && Number.isInteger(r.staleAfterSeconds) ? r.staleAfterSeconds : 15;
  return { fields, accounts: r.accounts === true, staleAfterSeconds: stale };
}

/** spec.deviceFeed, sanitized, or null. */
export function deviceFeedOf(spec: unknown): DeviceFeed | null {
  const feed = (spec as { deviceFeed?: Record<string, unknown> } | null)?.deviceFeed;
  if (!feed || typeof feed !== 'object') return null;
  const contract = sanitizeContract(feed.contract);
  if (!contract) return null;
  const out: DeviceFeed = { contract };
  if (typeof feed.provisionStartedAt === 'string') out.provisionStartedAt = feed.provisionStartedAt;
  if (typeof feed.provisionedAt === 'string') out.provisionedAt = feed.provisionedAt;
  if (typeof feed.lastTestAt === 'string') out.lastTestAt = feed.lastTestAt;
  if (typeof feed.pushUrl === 'string' && /^https:\/\//.test(feed.pushUrl)) out.pushUrl = feed.pushUrl;
  if (Array.isArray(feed.payloadRules) && feed.payloadRules.every((s) => typeof s === 'string')) out.payloadRules = feed.payloadRules as string[];
  return out;
}

/**
 * Whether the app may hold a device in the apps database. Devices are only
 * created by issueDevice, which records provisionStartedAt before it runs
 * provision, so a feed without either marker has no device to remove.
 */
export function mayHaveDevice(feed: DeviceFeed | null): boolean {
  return !!feed && !!(feed.provisionedAt || feed.provisionStartedAt);
}

/** What the browser may see of a feed (all of it is public; listed explicitly anyway). */
export function publicFeed(feed: DeviceFeed) {
  return { contract: feed.contract, pushUrl: feed.pushUrl ?? null, payloadRules: feed.payloadRules ?? null };
}

/** Read a project's spec through the writer (spec is not granted to signed-in users). */
export async function readProjectSpec(db: SupabaseClient, userId: string, slug: string): Promise<{ spec: Record<string, unknown> | null; found: boolean }> {
  const { data, error } = await db.from('platform_projects').select('spec').eq('slug', slug).eq('user_id', userId).maybeSingle();
  if (error || !data) return { spec: null, found: false };
  const spec = data.spec && typeof data.spec === 'object' ? (data.spec as Record<string, unknown>) : null;
  return { spec, found: true };
}

// Every read-modify-write of a project's spec.deviceFeed from this file runs
// one at a time per project, so two of them cannot overwrite each other's
// keys (the provision marks above all). Same single-process assumption as
// the issuing lock below.
const feedWrites = new Map<string, Promise<unknown>>();

function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = feedWrites.get(key) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const tail = run.catch(() => undefined);
  feedWrites.set(key, tail);
  void tail.then(() => {
    if (feedWrites.get(key) === tail) feedWrites.delete(key);
  });
  return run;
}

/**
 * Merge into spec.deviceFeed (a key patched to undefined is dropped). When
 * the row has no feed yet (a first build, whose final write comes later),
 * `base` is the feed to start from. Returns whether a row was written (false
 * when the project no longer exists).
 *
 * `background`: a write outside the chat turn and the issuing lock (the
 * status poll's address, the test time). It is skipped while a chat turn
 * holds the project - the turn's final write replaces spec, and a stale copy
 * written in between would revert it.
 */
export function saveDeviceFeed(
  db: SupabaseClient,
  userId: string,
  slug: string,
  patch: Partial<DeviceFeed>,
  base?: DeviceFeed,
  { background = false }: { background?: boolean } = {}
): Promise<boolean> {
  return serialized(slug, async () => {
    const { data, error: readError } = await db
      .from('platform_projects')
      .select('spec, progress_stage')
      .eq('slug', slug)
      .eq('user_id', userId)
      .maybeSingle();
    if (readError || !data) return false;
    if (background && data.progress_stage !== null) return false;
    const spec = data.spec && typeof data.spec === 'object' ? (data.spec as Record<string, unknown>) : null;
    const stored = deviceFeedOf(spec) ? (spec?.deviceFeed as object) : base;
    if (!stored) return false;
    const merged: Record<string, unknown> = { ...stored, ...patch };
    for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
    const next = { ...(spec ?? {}), deviceFeed: merged };
    let update = db.from('platform_projects').update({ spec: next }).eq('slug', slug).eq('user_id', userId);
    if (background) update = update.is('progress_stage', null);
    const { data: written, error } = await update.select('slug');
    if (error) console.error(`[platform] device feed of ${slug} not saved: ${error.code ?? 'error'}`);
    return !error && Array.isArray(written) && written.length > 0;
  });
}

// ---------------------------------------------------------------- send-test payload

const MAX_PAYLOAD_BYTES = 2048;

function matchesType(value: unknown, type: FieldType): boolean {
  switch (type) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'object':
      return !!value && typeof value === 'object' && !Array.isArray(value);
    case 'array':
      return Array.isArray(value);
  }
}

function badNumber(value: unknown): boolean {
  if (typeof value === 'number') {
    const a = Math.abs(value);
    return !Number.isFinite(value) || a > 1e15 || (a !== 0 && a < 1e-15);
  }
  if (Array.isArray(value)) return value.some(badNumber);
  if (value && typeof value === 'object') return Object.values(value).some(badNumber);
  return false;
}

/**
 * A test value from the panel, checked against the contract: an object with
 * only contract fields, each of its declared type (and one of its values,
 * when it has a list), numbers within the push RPC's range, at most 2 KB.
 * Returns a Korean problem or null. device-admin checks size and numbers
 * again exactly as the RPC does.
 */
export function checkTestPayload(payload: unknown, contract: DeviceContract): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return '보낼 값은 이름과 값의 묶음이어야 해요.';
  const entries = Object.entries(payload as Record<string, unknown>);
  if (entries.length === 0) return '보낼 값을 하나 이상 넣어주세요.';
  for (const [name, value] of entries) {
    const field = contract.fields.find((f) => f.name === name);
    if (!field) return `"${name}"은(는) 이 기기가 보내는 값이 아니에요.`;
    if (!matchesType(value, field.type)) return `"${name}"의 값 종류가 맞지 않아요.`;
    if (field.values && !field.values.includes(value as string)) return `"${name}"은(는) ${field.values.join(', ')} 중 하나여야 해요.`;
  }
  if (badNumber(payload)) return '숫자가 너무 크거나 너무 작아요. (1e15 이하, 0이 아니면 1e-15 이상)';
  if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PAYLOAD_BYTES) return '보낼 값이 2048바이트를 넘어요.';
  return null;
}

// ---------------------------------------------------------------- limits

export function maxDevicesPerUser(): number {
  const n = Number(process.env.APP_BUILDER_MAX_DEVICES_PER_USER);
  return Number.isInteger(n) && n >= 0 ? n : 3;
}

// Per-user request budget for the device routes (they may spawn a process
// and open a database connection; nothing here is paid, so an in-memory
// window is enough - the same single-process assumption as
// lib/generator-runs.ts). Status is polled by the panel; actions are clicks.
const WINDOW_MS = 60_000;
const BUDGET = { status: 30, action: 10 } as const;
const recent = new Map<string, number[]>();

export function allowDeviceRequest(userId: string, kind: keyof typeof BUDGET, now = Date.now()): boolean {
  if (recent.size > 1000) {
    for (const [key, list] of recent) if (!list.some((t) => now - t < WINDOW_MS)) recent.delete(key);
  }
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

// One issuing operation per user at a time (the next one waits), held until
// the result is persisted in spec.deviceFeed, so two parallel provisions
// cannot both pass the device cap. Project and account deletion take the
// same lock, so a deletion never reads a spec while a provision is between
// its cap check and its recorded outcome.
const issuing = new Map<string, Promise<void>>();

/** Wait for the user's issuing lock; call the returned function to release it. */
export async function acquireIssuingLock(userId: string): Promise<() => void> {
  const previous = issuing.get(userId) ?? Promise.resolve();
  let release!: () => void;
  const mine = previous.then(() => new Promise<void>((resolve) => (release = resolve)));
  issuing.set(userId, mine);
  await previous;
  return () => {
    release();
    if (issuing.get(userId) === mine) issuing.delete(userId);
  };
}

export async function withIssuingLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const release = await acquireIssuingLock(userId);
  try {
    return await fn();
  } finally {
    release();
  }
}

const hasActiveDevice = (res: Extract<DeviceAdminResult, { ok: true }>) =>
  Array.isArray(res.data.devices) && (res.data.devices as Record<string, unknown>[]).some((d) => !d.revokedAt);

/**
 * Devices this user holds, other than `exceptSlug`'s, counted up to `max`.
 * A feed with provisionedAt counts. A feed with only provisionStartedAt
 * (provision ran but its outcome was not recorded) is asked of the apps
 * database itself - the source of truth - and the answer recorded; if that
 * cannot be answered it counts, to stay on the safe side of the cap.
 */
async function devicesHeld(db: SupabaseClient, userId: string, exceptSlug: string, max: number): Promise<number | null> {
  const { data, error } = await db.from('platform_projects').select('slug, spec').eq('user_id', userId);
  if (error || !data) return null;
  let held = 0;
  const unsure: { slug: string; feed: DeviceFeed }[] = [];
  for (const row of data) {
    const feed = deviceFeedOf(row.spec);
    if (row.slug === exceptSlug || !feed) continue;
    if (feed.provisionedAt) held++;
    else if (feed.provisionStartedAt) unsure.push({ slug: row.slug as string, feed });
  }
  for (const { slug, feed } of unsure) {
    if (held >= max) break;
    const res = await deviceStatus(slug);
    if (res.ok) {
      if (hasActiveDevice(res)) {
        held++;
        await saveDeviceFeed(db, userId, slug, { provisionedAt: new Date().toISOString() }, feed);
      } else {
        await saveDeviceFeed(db, userId, slug, { provisionStartedAt: undefined }, feed);
      }
    } else if (!(res.code === 'internal' && res.pgCode && NOTHING_STORED_PG_CODES.has(res.pgCode))) {
      held++;
    }
  }
  return held;
}

// ---------------------------------------------------------------- issuing

export type DeviceGuide = { sketch: string; curl: string; pushUrl: string; payloadRules: string[]; payloadExample: unknown };
export type IssuedSecrets = {
  deviceId: string;
  deviceKey?: string;
  claimCode?: string;
  claimCodeExpiresAt?: string | null;
  guide?: DeviceGuide | null;
};
export type IssueOutcome =
  | { kind: 'issued'; secrets: IssuedSecrets; feedPatch: Partial<DeviceFeed> }
  | { kind: 'exists' | 'cap' | 'unavailable' | 'busy' | 'failed'; message: string; reason?: string; feedPatch?: Partial<DeviceFeed> };

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

function guideOf(data: Record<string, unknown>): DeviceGuide | null {
  if (typeof data.sketch !== 'string' || typeof data.curl !== 'string' || typeof data.pushUrl !== 'string') return null;
  const rules = Array.isArray(data.payloadRules) ? data.payloadRules.filter((s): s is string => typeof s === 'string') : [];
  return { sketch: data.sketch, curl: data.curl, pushUrl: data.pushUrl, payloadRules: rules, payloadExample: data.payloadExample ?? null };
}

/** The sketch and curl line for a key just issued (null if the guide failed). */
async function guideFor(slug: string, contract: DeviceContract, deviceKey: string): Promise<DeviceGuide | null> {
  const res = await deviceAdmin(['guide', slug, JSON.stringify(contract)], deviceKey);
  return res.ok ? guideOf(res.data) : null;
}

// Keyless address and rules (device-admin `info`: no key, no database),
// cached per project like status, failures included, so a panel without a
// stored address does not run it on every poll.
const INFO_TTL_MS = 60_000;
const infoCache = new Map<string, { at: number; result: Promise<Partial<DeviceFeed> | null> }>();

/** { pushUrl, payloadRules } for the feed, without any key, or null. */
export function feedInfo(slug: string, contract: DeviceContract, now = Date.now()): Promise<Partial<DeviceFeed> | null> {
  const hit = infoCache.get(slug);
  if (hit && now - hit.at < INFO_TTL_MS) return hit.result;
  pruneCache(infoCache, INFO_TTL_MS, now);
  const result = deviceAdmin(['info', slug, JSON.stringify(contract)]).then((res) => {
    if (!res.ok || typeof res.data.pushUrl !== 'string' || !/^https:\/\//.test(res.data.pushUrl)) return null;
    const rules = Array.isArray(res.data.payloadRules) ? res.data.payloadRules.filter((s): s is string => typeof s === 'string') : [];
    return { pushUrl: res.data.pushUrl, payloadRules: rules };
  });
  infoCache.set(slug, { at: now, result });
  return result;
}

/** Address and rules for the feed patch: from the guide when there is one, else from `info`. */
async function addressPatch(slug: string, contract: DeviceContract, guide: DeviceGuide | null): Promise<Partial<DeviceFeed>> {
  if (guide) return { pushUrl: guide.pushUrl, payloadRules: guide.payloadRules };
  return (await feedInfo(slug, contract)) ?? {};
}

function failure(res: Extract<DeviceAdminResult, { ok: false }>): IssueOutcome {
  if (res.unavailable) return { kind: 'unavailable', message: DEVICE_UNAVAILABLE_MESSAGE, reason: unavailableReason(res) };
  if (res.code === 'busy') return { kind: 'busy', message: DEVICE_BUSY_MESSAGE };
  return { kind: 'failed', message: DEVICE_FAILED_MESSAGE };
}

/**
 * Register the app's device (one per app), under the per-user issuing lock:
 * checks the device cap, records provisionStartedAt, provisions with a
 * 24-hour code, builds the guide with the new key, and records the outcome
 * in spec.deviceFeed (`feed` is the starting point when the row has none
 * yet). The returned feedPatch is what was recorded, for a caller that
 * writes the feed again (the chat's final write); `secrets` go to the
 * browser once.
 */
export async function issueDevice(db: SupabaseClient, userId: string, slug: string, feed: DeviceFeed): Promise<IssueOutcome> {
  return withIssuingLock(userId, async () => {
    const contract = feed.contract;
    const max = maxDevicesPerUser();
    const held = await devicesHeld(db, userId, slug, max);
    if (held === null) return { kind: 'failed', message: DEVICE_FAILED_MESSAGE };
    if (held >= max) {
      return { kind: 'cap', message: `기기는 계정당 ${max}대까지 연결할 수 있어요. 다른 프로젝트를 지우면 다시 연결할 수 있어요.` };
    }
    // From here a device may exist; without this mark, deletion could skip it.
    const started: Partial<DeviceFeed> = { provisionStartedAt: new Date().toISOString() };
    if (!(await saveDeviceFeed(db, userId, slug, started, feed))) return { kind: 'failed', message: DEVICE_FAILED_MESSAGE };
    const res = await deviceAdmin(['provision', slug, '--code-ttl-hours=24']);
    forgetDeviceStatus(slug);
    if (!res.ok) {
      let patch: Partial<DeviceFeed>;
      let outcome: IssueOutcome;
      if (res.code === 'device_exists') {
        patch = { ...started, provisionedAt: new Date().toISOString(), ...(feed.pushUrl ? {} : await addressPatch(slug, contract, null)) };
        outcome = { kind: 'exists', message: '이 앱에는 이미 기기가 등록돼 있어요. 열쇠가 필요하면 "열쇠 다시 발급"을 눌러주세요.', feedPatch: patch };
      } else {
        // Nothing was created when the CLI never ran (busy) or the device
        // tables / configuration are not there; a timeout or an internal
        // error may have created it, so the mark stays.
        const nothingCreated = res.code === 'busy' || res.unavailable;
        patch = { ...(nothingCreated ? { provisionStartedAt: undefined } : started), ...(feed.pushUrl ? {} : await addressPatch(slug, contract, null)) };
        outcome = { ...failure(res), feedPatch: patch };
      }
      await saveDeviceFeed(db, userId, slug, patch, feed);
      return outcome;
    }
    const deviceId = str(res.data.deviceId) ?? '';
    const deviceKey = str(res.data.deviceKey);
    const feedPatch: Partial<DeviceFeed> = { ...started, provisionedAt: new Date().toISOString() };
    if (!(await saveDeviceFeed(db, userId, slug, feedPatch, feed))) {
      // The project row is gone (or cannot be written): a key handed out now
      // would belong to a device no platform row tracks - outside deletion
      // and the cap. Remove the device instead and withhold the secrets.
      const removed = await removeProjectDevices(slug);
      console.error(`[platform] device of ${slug} provisioned but not recorded; ${removed ? 'removed again' : 'removal failed, left for the sweep'}`);
      if (!removed) recordOrphanDevice(slug);
      return { kind: 'failed', message: DEVICE_FAILED_MESSAGE, feedPatch: removed ? { provisionStartedAt: undefined } : started };
    }
    const guide = deviceKey ? await guideFor(slug, contract, deviceKey) : null;
    const address = await addressPatch(slug, contract, guide);
    if (Object.keys(address).length) await saveDeviceFeed(db, userId, slug, address, feed);
    Object.assign(feedPatch, address);
    return {
      kind: 'issued',
      secrets: { deviceId, deviceKey, claimCode: str(res.data.claimCode), claimCodeExpiresAt: str(res.data.claimCodeExpiresAt) ?? null, guide },
      feedPatch,
    };
  });
}

/** New device key (the old one stops at once) plus its guide. */
export async function rotateDeviceKey(slug: string, contract: DeviceContract): Promise<IssueOutcome> {
  const res = await deviceAdmin(['rotate-key', slug]);
  forgetDeviceStatus(slug);
  if (!res.ok) return res.code === 'no_device' || res.code === 'revoked' ? { kind: 'failed', message: NO_DEVICE_MESSAGE } : failure(res);
  const deviceKey = str(res.data.deviceKey);
  const guide = deviceKey ? await guideFor(slug, contract, deviceKey) : null;
  return { kind: 'issued', secrets: { deviceId: str(res.data.deviceId) ?? '', deviceKey, guide }, feedPatch: await addressPatch(slug, contract, guide) };
}

export const NO_DEVICE_MESSAGE = '이 앱에 등록된 기기가 없어요. 먼저 기기를 등록해주세요.';

/** Korean message for a failed CLI call outside issuing. */
export function deviceErrorMessage(res: Extract<DeviceAdminResult, { ok: false }>): { status: number; message: string; unavailable?: true; reason?: string } {
  if (res.unavailable) return { status: 503, message: DEVICE_UNAVAILABLE_MESSAGE, unavailable: true, reason: unavailableReason(res) };
  switch (res.code) {
    case 'busy':
      return { status: 429, message: DEVICE_BUSY_MESSAGE };
    case 'no_device':
    case 'not_found':
    case 'revoked':
      return { status: 409, message: NO_DEVICE_MESSAGE };
    case 'invalid_payload':
      return { status: 400, message: '보낼 값이 기기 값의 규칙에 맞지 않아요. 크기(2048바이트)와 숫자 범위를 확인해주세요.' };
    case 'rate_limited':
      return { status: 429, message: '값을 너무 자주 보냈어요. 잠시 후 다시 보내주세요.' };
    default:
      return { status: 502, message: DEVICE_FAILED_MESSAGE };
  }
}

/**
 * Remove every device of a project (project and account deletion). True
 * only when nothing is left behind: removed, or the device tables / schema
 * do not exist (42P01 / 3F000: no row can exist). Anything else - missing
 * configuration, permission denied, a timeout, busy - is a failure, and the
 * caller keeps the project (or the account's tombstone) for a retry.
 */
export async function removeProjectDevices(slug: string): Promise<boolean> {
  const res = await deviceAdmin(['remove', slug]);
  forgetDeviceStatus(slug);
  return res.ok || (res.code === 'internal' && !!res.pgCode && NOTHING_STORED_PG_CODES.has(res.pgCode));
}

// ---------------------------------------------------------------- orphans

// A device whose project row is gone and whose removal failed (issueDevice's
// compensation): one file per slug, retried by the account-deletion sweep
// (lib/account-deletion.ts, and scripts/sweep-account-deletions.mjs, which
// must use the same directory) until `remove` succeeds.
export const ORPHAN_DEVICE_DIR = path.join(STATE_DIR, 'orphan-devices');

export function recordOrphanDevice(slug: string) {
  if (!isValidSlug(slug)) return;
  try {
    fs.mkdirSync(ORPHAN_DEVICE_DIR, { recursive: true, mode: 0o700 });
    const file = path.join(ORPHAN_DEVICE_DIR, `${slug}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ slug, createdAt: new Date().toISOString() }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    console.error(`[platform] orphan device of ${slug} not recorded: ${(err as NodeJS.ErrnoException).code ?? 'error'}`);
  }
}

/** Retry the removal of every recorded orphan device. Returns how many are still left. */
export async function retryOrphanDevices(): Promise<number> {
  let names: string[];
  try {
    names = fs.readdirSync(ORPHAN_DEVICE_DIR).filter((n) => n.endsWith('.json'));
  } catch {
    return 0;
  }
  let left = 0;
  for (const name of names) {
    const slug = name.slice(0, -'.json'.length);
    if (!isValidSlug(slug)) continue;
    if (await removeProjectDevices(slug)) fs.rmSync(path.join(ORPHAN_DEVICE_DIR, name), { force: true });
    else left++;
  }
  return left;
}
