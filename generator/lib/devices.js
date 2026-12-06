// Device records for the device-link feature (docs/research/device-link-design.md):
// key / connection-code generation and hashing, and the admin operations the
// platform runs through scripts/device-admin.js.
//
// Secrets: the device key and the connection code are generated here with
// crypto.randomBytes, returned to the caller ONCE, and stored only as
// sha256 hashes. Nothing in this file logs a key, a code, a hash or a
// connection string.
//
// The SQL side is generator/apps-db/migrations/2026-12-04_device_link.sql
// (+ .notes.md, "Hash contract with the provisioning code"):
//   app_builder_devices(id uuid default gen_random_uuid(), app_slug text,
//     label text, key_hash bytea unique, claim_code_hash bytea unique-if-set,
//     claim_code_expires_at timestamptz, created_at, last_seen_at, revoked_at,
//     last_push_at, push_second_count, push_day date, push_day_count)
//   app_builder_device_viewers(device_id, user_id) - cascades from devices
//   app_builder_device_state(device_id uuid pk, payload jsonb, updated_at) - cascades
//   rpc app_builder_device_push(p_key text, p_payload jsonb) -> { ok, error? }
// key_hash = sha256(convert_to(key, 'UTF8')); claim_code_hash =
// sha256(convert_to(normaliseCode(code), 'UTF8')). anon / authenticated have
// no privilege on app_builder_devices; this file writes it over the
// privileged connection only.
const crypto = require('crypto');
const { assertValidSlug } = require('./slug');

// 32 symbols, no 0/O, 1/I: a random byte mod 32 is unbiased.
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
// 13 symbols = 65 bits (security review, 2026-12-04).
const CODE_LENGTH = 13;
// Every issued code expires (a CHECK in the migration requires an expiry);
// the migration leaves the 24-hour cap to the platform, enforced here.
const DEFAULT_CODE_TTL_HOURS = 24;
const MAX_CODE_TTL_HOURS = 24;
const KEY_BYTES = 32;
const MAX_PAYLOAD_BYTES = 2048;

/**
 * The ONE normalisation of a connection code, matching the SQL claim function
 * (upper(regexp_replace(p_code, '[[:space:]-]', '', 'g'))): remove ASCII
 * whitespace (space, tab, LF, VT, FF, CR - POSIX [[:space:]]) and
 * hyphen-minus (U+002D), then uppercase ASCII a-z. Identical to the SQL for
 * every input that can be a valid code (13 symbols of CODE_ALPHABET, all
 * ASCII); on non-ASCII input Postgres upper() / [[:space:]] may differ, and
 * such input can never match a code on either side.
 */
function normaliseCode(code) {
  return String(code)
    .replace(/[ \t\n\v\f\r-]/g, '')
    .replace(/[a-z]/g, (c) => c.toUpperCase());
}

/** sha256 of a string's UTF-8 bytes, as a Buffer (bytea). */
function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest();
}

/** A device key: 32 random bytes as 64 lowercase hex characters. */
function generateDeviceKey(randomBytes = crypto.randomBytes) {
  return randomBytes(KEY_BYTES).toString('hex');
}

/** A connection code: 13 symbols from CODE_ALPHABET (65 bits). */
function generateClaimCode(randomBytes = crypto.randomBytes) {
  const bytes = randomBytes(CODE_LENGTH);
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return code;
}

/** "ABCD-EFGHJ-KLMN" (4-5-4) for typing; normaliseCode undoes it. */
function formatClaimCode(code) {
  return `${code.slice(0, 4)}-${code.slice(4, 9)}-${code.slice(9)}`;
}

/** Code lifetime in hours: an integer 1..24, default 24. */
function codeTtlHours(value) {
  if (value === undefined || value === null) return DEFAULT_CODE_TTL_HOURS;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_CODE_TTL_HOURS) {
    throw new DeviceAdminError('invalid_ttl', `code lifetime must be a whole number of hours between 1 and ${MAX_CODE_TTL_HOURS}`);
  }
  return n;
}

/** A device label: printable, at most 60 characters. */
function cleanLabel(label) {
  const text = String(label ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60);
  return text || null;
}

/**
 * Bytes of a value in Postgres's jsonb text form, which the push RPC measures
 * (octet_length(p_payload::text) <= 2048): ", " and ": " separators, duplicate
 * keys collapsed. Numbers are written as JavaScript prints them, so a number
 * sent with extra digits (1.50) can be a few bytes longer on the server.
 */
function jsonbTextBytes(value) {
  const text = (v) => {
    if (Array.isArray(v)) return `[${v.map(text).join(', ')}]`;
    if (v !== null && typeof v === 'object') return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${text(x)}`).join(', ')}}`;
    if (typeof v === 'number') return positional(v);
    return JSON.stringify(v);
  };
  return Buffer.byteLength(text(value), 'utf8');
}

// jsonb prints numbers in positional form (1e-7 -> 0.0000001), JavaScript in
// exponent form below 1e-6 and from 1e21; count the positional form.
function positional(n) {
  if (!Number.isFinite(n)) return 'null';
  const s = String(n);
  const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (!m) return s;
  const [, sign, lead, frac = '', expText] = m;
  const exp = Number(expText);
  const digits = lead + frac;
  if (exp < 0) return `${sign}0.${'0'.repeat(-exp - 1)}${digits}`;
  return `${sign}${digits}${'0'.repeat(Math.max(0, exp - frac.length))}`;
}

// The push RPC rejects numbers whose jsonb text form would explode: |n| > 1e15,
// or non-zero |n| < 1e-15.
function badNumber(value) {
  if (typeof value === 'number') return Math.abs(value) > 1e15 || (value !== 0 && Math.abs(value) < 1e-15);
  if (value !== null && typeof value === 'object') return Object.values(value).some(badNumber);
  return false;
}

/** A payload the push RPC would accept: a JSON object of at most 2048 bytes (jsonb text form), sane numbers. */
function checkPayload(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return 'payload must be a JSON object';
  if (badNumber(payload)) return 'payload has a number above 1e15 or below 1e-15 in size (rejected by the push RPC)';
  const bytes = jsonbTextBytes(payload);
  if (bytes > MAX_PAYLOAD_BYTES) return `payload is ${bytes} bytes as stored; at most ${MAX_PAYLOAD_BYTES}`;
  return null;
}

class DeviceAdminError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// --- operations (a connected pg client; APPS_DATABASE_URL, privileged) -------------

async function inTransaction(client, fn) {
  await client.query('begin');
  try {
    const out = await fn();
    await client.query('commit');
    return out;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  }
}

/**
 * The app's one active (non-revoked) device, or the given one. Throws
 * DeviceAdminError no_device / ambiguous_device / not_found.
 */
async function findDevice(client, slug, deviceId = null) {
  assertValidSlug(slug);
  if (deviceId) {
    const { rows } = await client.query(
      'select id, label, created_at, last_seen_at, revoked_at from public.app_builder_devices where app_slug = $1 and id = $2',
      [slug, deviceId]
    );
    if (rows.length === 0) throw new DeviceAdminError('not_found', 'no such device for this app');
    return rows[0];
  }
  const { rows } = await client.query(
    'select id, label, created_at, last_seen_at, revoked_at from public.app_builder_devices where app_slug = $1 and revoked_at is null order by created_at',
    [slug]
  );
  if (rows.length === 0) throw new DeviceAdminError('no_device', 'this app has no active device');
  if (rows.length > 1) throw new DeviceAdminError('ambiguous_device', 'this app has several active devices; pass --device=<id>');
  return rows[0];
}

/**
 * New device. Returns { deviceId, deviceKey, claimCode, claimCodeExpiresAt } -
 * the only time key and code exist in clear. The code expires after ttlHours.
 */
async function provision(client, slug, label, { randomBytes, ttlHours } = {}) {
  assertValidSlug(slug);
  const hours = codeTtlHours(ttlHours);
  const deviceKey = generateDeviceKey(randomBytes);
  const claimCode = generateClaimCode(randomBytes);
  return inTransaction(client, async () => {
    // The one-active-device rule is the platform's (the SQL allows several):
    // a per-slug transaction lock serialises two provisions of a new app,
    // where FOR UPDATE below would find no row to lock.
    await client.query("select pg_advisory_xact_lock(hashtext('app_builder_device:' || $1))", [slug]);
    const { rows: active } = await client.query(
      'select id from public.app_builder_devices where app_slug = $1 and revoked_at is null for update',
      [slug]
    );
    if (active.length > 0) throw new DeviceAdminError('device_exists', 'this app already has an active device; rotate its key or code, or revoke it first');
    const { rows } = await client.query(
      `insert into public.app_builder_devices (app_slug, label, key_hash, claim_code_hash, claim_code_expires_at)
       values ($1, $2, $3, $4, now() + make_interval(hours => $5::int)) returning id, claim_code_expires_at`,
      [slug, cleanLabel(label), sha256(deviceKey), sha256(normaliseCode(claimCode)), hours]
    );
    return { deviceId: rows[0].id, deviceKey, claimCode: formatClaimCode(claimCode), claimCodeExpiresAt: rows[0].claim_code_expires_at };
  });
}

/** New device key; the old one stops working at once. */
async function rotateKey(client, slug, deviceId, { randomBytes } = {}) {
  const device = await findDevice(client, slug, deviceId);
  if (device.revoked_at) throw new DeviceAdminError('revoked', 'this device is revoked');
  const deviceKey = generateDeviceKey(randomBytes);
  const res = await client.query('update public.app_builder_devices set key_hash = $1 where id = $2 and revoked_at is null', [sha256(deviceKey), device.id]);
  // Revoked (or removed) between the lookup and the update: the new key was never stored.
  if (res.rowCount !== 1) throw new DeviceAdminError('revoked', 'this device was revoked or removed; no new key was issued');
  return { deviceId: device.id, deviceKey };
}

/**
 * New connection code (expiring after ttlHours); the old one stops working.
 * clearViewers also disconnects every phone. ONE transaction: lock the device
 * row FOR UPDATE, set the new code hash + expiry, delete the viewers, commit -
 * so no claim can slip in between the new code and the disconnect.
 */
async function rotateCode(client, slug, deviceId, { clearViewers = false, randomBytes, ttlHours } = {}) {
  const hours = codeTtlHours(ttlHours);
  const device = await findDevice(client, slug, deviceId);
  const claimCode = generateClaimCode(randomBytes);
  const out = await inTransaction(client, async () => {
    const { rows: locked } = await client.query(
      'select id, revoked_at from public.app_builder_devices where id = $1 and app_slug = $2 for update',
      [device.id, slug]
    );
    if (locked.length === 0) throw new DeviceAdminError('not_found', 'no such device for this app');
    if (locked[0].revoked_at) throw new DeviceAdminError('revoked', 'this device is revoked');
    const { rows } = await client.query(
      `update public.app_builder_devices set claim_code_hash = $1, claim_code_expires_at = now() + make_interval(hours => $2::int)
        where id = $3 returning claim_code_expires_at`,
      [sha256(normaliseCode(claimCode)), hours, device.id]
    );
    let viewersRemoved = 0;
    if (clearViewers) {
      const res = await client.query('delete from public.app_builder_device_viewers where device_id = $1', [device.id]);
      viewersRemoved = res.rowCount;
    }
    return { claimCodeExpiresAt: rows[0].claim_code_expires_at, viewersRemoved };
  });
  return { deviceId: device.id, claimCode: formatClaimCode(claimCode), ...out };
}

/**
 * Revoke: the key and the code stop working, and every phone loses the value
 * at once (state and viewer rows deleted). ONE transaction, in the order the
 * migration notes give ("Revoke a device"). The device row stays, so status
 * still answers.
 */
async function revoke(client, slug, deviceId) {
  const device = await findDevice(client, slug, deviceId);
  return inTransaction(client, async () => {
    const { rows } = await client.query('select id from public.app_builder_devices where id = $1 and app_slug = $2 for update', [device.id, slug]);
    if (rows.length === 0) throw new DeviceAdminError('not_found', 'no such device for this app');
    await client.query(
      'update public.app_builder_devices set revoked_at = coalesce(revoked_at, now()), claim_code_hash = null, claim_code_expires_at = null where id = $1',
      [device.id]
    );
    await client.query('delete from public.app_builder_device_state where device_id = $1', [device.id]);
    const viewers = await client.query('delete from public.app_builder_device_viewers where device_id = $1', [device.id]);
    return { deviceId: device.id, revoked: true, viewersRemoved: viewers.rowCount ?? 0 };
  });
}

/**
 * Status of every device of the app. Names its columns explicitly, so a hash
 * can never be selected. todayCount = push_day_count when push_day is today
 * (UTC), the push RPC's own day: pushes with a valid key counted by the RPC,
 * including ones refused as invalid_payload (not those refused by the limits).
 * claimCodeActive mirrors the claim function's condition (code set, not
 * expired, device not revoked); the CHECK guarantees an expiry with a code.
 */
async function status(client, slug) {
  assertValidSlug(slug);
  const { rows } = await client.query(
    `select d.id, d.label, d.created_at, d.last_seen_at, d.revoked_at, d.claim_code_expires_at,
            (d.claim_code_hash is not null and d.claim_code_expires_at > now() and d.revoked_at is null) as claim_code_active,
            case when d.push_day = (now() at time zone 'UTC')::date then d.push_day_count else 0 end as today_count,
            (select count(*)::int from public.app_builder_device_viewers v where v.device_id = d.id) as viewer_count,
            (select s.updated_at from public.app_builder_device_state s where s.device_id = d.id) as state_updated_at
       from public.app_builder_devices d
      where d.app_slug = $1
      order by d.created_at`,
    [slug]
  );
  return rows.map((r) => ({
    deviceId: r.id,
    label: r.label ?? null,
    createdAt: r.created_at ?? null,
    lastSeenAt: r.last_seen_at ?? null,
    revokedAt: r.revoked_at ?? null,
    claimCodeExpiresAt: r.claim_code_expires_at ?? null,
    claimCodeActive: r.claim_code_active === true,
    todayCount: Number(r.today_count) || 0,
    viewerCount: r.viewer_count,
    stateUpdatedAt: r.state_updated_at ?? null,
  }));
}

/**
 * The device key in hand must belong to an active device of THIS app (and of
 * --device, when given), so a stale or mixed-up key never pushes to, or
 * produces a guide for, another app's device. Compares hashes only.
 */
async function assertKeyForApp(client, slug, deviceKey, deviceId = null) {
  assertValidSlug(slug);
  const { rows } = await client.query(
    'select id from public.app_builder_devices where key_hash = $1 and app_slug = $2 and revoked_at is null',
    [sha256(deviceKey), slug]
  );
  if (rows.length !== 1 || (deviceId && rows[0].id !== deviceId)) {
    throw new DeviceAdminError('key_mismatch', 'APP_BUILDER_DEVICE_KEY is not the key of an active device of this app');
  }
  return rows[0].id;
}

/** Write the state row directly, as if the device had pushed (no key needed; privileged). */
async function sendTestDirect(client, slug, payload, deviceId) {
  const problem = checkPayload(payload);
  if (problem) throw new DeviceAdminError('invalid_payload', problem);
  const device = await findDevice(client, slug, deviceId);
  if (device.revoked_at) throw new DeviceAdminError('revoked', 'this device is revoked');
  const { rows } = await client.query(
    `insert into public.app_builder_device_state (device_id, payload, updated_at) values ($1, $2::jsonb, now())
     on conflict (device_id) do update set payload = excluded.payload, updated_at = excluded.updated_at
     returning updated_at`,
    [device.id, JSON.stringify(payload)]
  );
  return { deviceId: device.id, via: 'direct', updatedAt: rows[0].updated_at };
}

/**
 * Push through the same public RPC the device uses (proves key, RPC and
 * Realtime end to end). apiUrl / anonKey / deviceKey are values; never logged.
 */
async function sendTestRpc({ apiUrl, anonKey, deviceKey, payload, fetchImpl = fetch, timeoutMs = 10000 }) {
  const problem = checkPayload(payload);
  if (problem) throw new DeviceAdminError('invalid_payload', problem);
  const res = await fetchImpl(`${String(apiUrl).replace(/\/+$/, '')}/rest/v1/rpc/app_builder_device_push`, {
    method: 'POST',
    headers: { apikey: anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_key: deviceKey, p_payload: payload }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) throw new DeviceAdminError('http_error', `push RPC answered HTTP ${res.status}`);
  if (!body || body.ok !== true) throw new DeviceAdminError(typeof body?.error === 'string' ? body.error : 'rejected', 'push RPC did not accept the value');
  return { via: 'rpc' };
}

/**
 * Project deletion: every device of the app. The migration's foreign keys
 * cascade to app_builder_device_viewers and app_builder_device_state, so this
 * is the one statement the notes require of the deletion path.
 */
async function removeAll(client, slug) {
  assertValidSlug(slug);
  const res = await client.query('delete from public.app_builder_devices where app_slug = $1', [slug]);
  return { removed: res.rowCount ?? 0 };
}

module.exports = {
  CODE_ALPHABET,
  CODE_LENGTH,
  DEFAULT_CODE_TTL_HOURS,
  codeTtlHours,
  jsonbTextBytes,
  badNumber,
  KEY_BYTES,
  MAX_PAYLOAD_BYTES,
  DeviceAdminError,
  assertKeyForApp,
  normaliseCode,
  sha256,
  generateDeviceKey,
  generateClaimCode,
  formatClaimCode,
  cleanLabel,
  checkPayload,
  findDevice,
  provision,
  rotateKey,
  rotateCode,
  revoke,
  status,
  sendTestDirect,
  sendTestRpc,
  removeAll,
};
