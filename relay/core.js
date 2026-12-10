// The relay: ONE service for the whole platform (never one per app). This file
// is its whole logic, with no dependencies: the database client (anything with
// query(text, values)) and fetch are passed in. Entry points: relay/server.js
// (standalone HTTP server, Dockerfile for Cloud Run), generator/scripts/
// relay-admin.js (spawned by the platform route on the laptop),
// generator/lib/shared-data/local-stack.js (local stand-in).
// Design: docs/research/data-spec-design.md F-1; security review 2026-12-10 F1-F5.
//
// A shared-data app NEVER holds a session of the shared apps project (B): every
// account action goes through here, and the relay talks to B's auth server
// (GoTrue) itself.
//   signUp / signIn   e-mail + password -> GoTrue; the app gets a HANDLE and,
//                     when the account is a member, an app token
//   refresh           handle -> GoTrue refresh -> new handle + app token
//                     (join: true enrols a non-member first)
//   signOut           handle -> GoTrue logout
//   claimOwner        handle + the creator's owner code -> the owner role
// The handle is stateless: AES-256-GCM over { app, sub, GoTrue refresh token },
// keyed by a key derived from APPS_JWT_SECRET, so it opens only here and only
// for the app it was issued to. The app token is { role: app_builder_member,
// sub, app, exp: 10 min } signed HS256 with APPS_JWT_SECRET (B's PostgREST
// accepts it: relay-jwt-probe.js, 2026-12-10). app_builder_member is a role
// of its own (migration): it reaches shared-data apps' tables only, behind the
// wall on the `app` claim, and nothing of the older private-per-user apps.
// Enrolment calls public.app_builder_enrol as that role with the verified user
// and the app as the request claims, exactly as the migration defines it.
//
// claimOwner: the owner code is an HMAC of the app and the day (key derived
// from APPS_JWT_SECRET), shown on the platform to the project's creator only;
// the owner role has max 1, so once an account holds it the code is spent.
const crypto = require('crypto');

const PREFIX = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const CREDENTIAL = /^ab_[0-9a-f]{64}$/;
const EMAIL = /^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,63}$/;
const TOKEN_TTL_SEC = 600;
const HANDLE_TTL_SEC = 60 * 24 * 3600;
const OWNER_ROLE = 'owner';
const API_ROLE = 'app_builder_member';
const RELAY_ISSUER = 'app-builder-relay';

class RelayError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
function signHs256(payload, secret) {
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const body = b64url(payload);
  return `${head}.${body}.${crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')}`;
}
const subKey = (secret, label) => crypto.createHmac('sha256', secret).update(label).digest();

// ---- handles -------------------------------------------------------------------------------------------------
function sealHandle(secret, { app, sub, refreshToken }) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', subKey(secret, 'app-builder relay handle v1'), iv);
  c.setAAD(Buffer.from(`handle:${app}`));
  const ct = Buffer.concat([c.update(JSON.stringify({ a: app, s: sub, r: refreshToken, i: Math.floor(Date.now() / 1000) })), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}
function openHandle(secret, app, handle) {
  if (typeof handle !== 'string' || handle.length < 40 || handle.length > 4096) throw new RelayError('bad_request');
  try {
    const raw = Buffer.from(handle, 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', subKey(secret, 'app-builder relay handle v1'), raw.subarray(0, 12));
    d.setAAD(Buffer.from(`handle:${app}`));
    d.setAuthTag(raw.subarray(12, 28));
    const p = JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'));
    if (p.a !== app || typeof p.s !== 'string' || typeof p.r !== 'string') throw new Error('mismatch');
    if (Math.floor(Date.now() / 1000) - p.i > HANDLE_TTL_SEC) throw new RelayError('session_expired', 401);
    return { sub: p.s, refreshToken: p.r };
  } catch (e) {
    if (e instanceof RelayError) throw e;
    throw new RelayError('session_expired', 401);          // another app's handle, a forged or a damaged one
  }
}

// ---- owner code ------------------------------------------------------------------------------------------------
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const dayIndex = (t = Date.now()) => Math.floor(t / 86400000);
function codeFor(secret, app, day) {
  const mac = crypto.createHmac('sha256', subKey(secret, 'app-builder owner-seat v1')).update(`${app}:${day}`).digest();
  let out = '';
  for (let i = 0; i < 12; i++) out += CODE_ALPHABET[mac[i] % CODE_ALPHABET.length];
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8)}`;
}
/** The owner code for app P today (platform side: shown only to the project's creator). */
const ownerCodeFor = (secret, app) => codeFor(secret, app, dayIndex());
function ownerCodeValid(secret, app, code) {
  const norm = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const today = dayIndex();
  return [today, today - 1].some((d) => {
    const want = codeFor(secret, app, d).replace(/-/g, '');
    return norm.length === want.length && crypto.timingSafeEqual(Buffer.from(norm), Buffer.from(want));
  });
}

// ---- GoTrue (B's auth server), server side only -------------------------------------------------------------
async function gotrue(auth, path, body, bearer) {
  let res;
  try {
    res = await fetch(`${auth.url}/auth/v1${path}`, {
      method: 'POST',
      headers: { apikey: auth.anonKey, authorization: `Bearer ${bearer || auth.anonKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new RelayError('unavailable', 503);
  }
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json: json || {} };
}

const claimsOf = (jwt) => { try { return JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString('utf8')); } catch { return null; } };

// F4: only a real GoTrue session counts (never a relay-minted token, never a token without a session).
function sessionUser(session) {
  const c = claimsOf(session && session.access_token);
  if (!c || c.iss === RELAY_ISSUER || !c.session_id || c.role !== 'authenticated' || c.is_anonymous === true) throw new RelayError('not_signed_in', 401);
  const u = session.user || {};
  if (typeof u.id !== 'string' || u.id !== c.sub || typeof session.refresh_token !== 'string') throw new RelayError('not_signed_in', 401);
  return { id: u.id, email: typeof u.email === 'string' ? u.email : null };
}

// N5: a wrong password, an unconfirmed address and an account of another app all answer 'bad_login' (one message in the app:
// "이메일 또는 비밀번호가 맞지 않거나, 메일 확인을 아직 하지 않았어요"), so the answer does not tell whether an address exists.
function authError(status, json) {
  const code = String(json.error_code || json.code || json.error || '');
  if (/email_not_confirmed/.test(code) || /not confirmed/i.test(String(json.msg || json.error_description || ''))) return new RelayError('bad_login', 400);
  if (/invalid_credentials|invalid_grant/.test(code)) return new RelayError('bad_login', 400);
  if (/user_already_exists|email_exists/.test(code)) return new RelayError('email_unavailable', 400);
  if (/weak_password/.test(code)) return new RelayError('weak_password', 400);
  if (/over_.*rate_limit/.test(code) || status === 429) return new RelayError('rate_limited', 429);
  if (/refresh_token/.test(code)) return new RelayError('session_expired', 401);
  if (status === 422 || status === 400) return new RelayError('bad_request', 400);
  return new RelayError('unavailable', 503);
}

// ---- database ------------------------------------------------------------------------------------------------
async function tx(db, fn) {
  for (let attempt = 0; ; attempt++) {
    await db.query('begin isolation level serializable');
    try {
      const out = await fn();
      await db.query('commit');
      return out;
    } catch (err) {
      await db.query('rollback').catch(() => {});
      if (err.code === '40001' && attempt < 5) continue;
      throw err;
    }
  }
}
async function credentialOk(db, app, credential) {
  return (await db.query('select app_builder.check_app_credential($1, $2) as ok', [app, credential])).rows[0].ok === true;
}
async function memberStatus(db, app, uid) {
  return (await db.query('select status from public.app_builder_app_users where app_prefix = $1 and user_id = $2', [app, uid])).rows[0]?.status || null;
}
async function enrolAs(db, app, user, proof) {
  const claims = JSON.stringify({ role: API_ROLE, aud: 'authenticated', sub: user.id, app, ...(user.email ? { email: user.email } : {}) });
  return tx(db, async () => {
    await db.query(`select set_config('role', '${API_ROLE}', true), set_config('request.jwt.claims', $1, true)`, [claims]);
    return (await db.query('select public.app_builder_enrol($1, $2::jsonb) as r', [app, JSON.stringify(proof)])).rows[0].r;
  });
}
// N1: every account a shared-data app uses belongs to ONE app. It is bound on its first CONFIRMED sign-in (GoTrue refuses
// unconfirmed sign-ins), not at sign-up: a sign-up whose bind failed cannot strand the address, two apps signing the same address
// up at once both get B's ordinary answer and the first confirmed sign-in decides, and an address somebody else signed up but
// never confirmed is not tied to their app. Which accounts may be bound: those created through the relay (user_metadata
// SIGNUP_MARK, set by GoTrue in the same step as the account); accounts of the older private apps have none and are refused.
const SIGNUP_MARK = 'app_builder_relay';
async function accountIn(db, app, uid, session) {
  if ((await db.query('select app_builder.account_in($1, $2) as ok', [uid, app])).rows[0].ok === true) return true;
  const meta = session && session.user && session.user.user_metadata;
  if (!meta || meta[SIGNUP_MARK] !== true) return false;
  // binds only when the account has no app yet (first confirmed sign-in wins; a concurrent one for another app gets false)
  // in its own transaction, re-run on a serialization failure (two apps binding the same account at once: one wins, the other gets false)
  return tx(db, async () => (await db.query('select app_builder.bind_account($1, $2) as ok', [uid, app])).rows[0].ok === true);
}

async function rolesOf(db, app, uid) {
  return (await db.query('select role from public.app_builder_app_roles where app_prefix = $1 and user_id = $2 order by role', [app, uid])).rows.map((r) => r.role);
}

// ---- input --------------------------------------------------------------------------------------------------
function checkApp(input) {
  if (!input || typeof input !== 'object') throw new RelayError('bad_request');
  if (typeof input.app !== 'string' || input.app.length > 30 || !PREFIX.test(input.app)) throw new RelayError('bad_request');
  if (typeof input.credential !== 'string' || !CREDENTIAL.test(input.credential)) throw new RelayError('bad_request');
}
function checkLogin(input) {
  if (typeof input.email !== 'string' || input.email.length > 254 || !EMAIL.test(input.email.trim())) throw new RelayError('bad_email');
  if (typeof input.password !== 'string' || input.password.length < 6 || input.password.length > 128) throw new RelayError('bad_password');
}
function cleanProof(proof) {
  if (proof === undefined || proof === null) return {};
  if (typeof proof !== 'object' || Array.isArray(proof)) throw new RelayError('bad_request');
  const out = {};
  if (proof.code !== undefined) {
    if (typeof proof.code !== 'string' || proof.code.length > 40) throw new RelayError('bad_request');
    out.code = proof.code;
  }
  return out;
}

// ---- the session answer ------------------------------------------------------------------------------------------
async function finish(ctx, app, session, { join = false, proof = {} } = {}) {
  const { db, jwtSecret, limit } = ctx;
  const user = sessionUser(session);
  if (limit && !limit(`sub:${user.id}`)) throw new RelayError('rate_limited', 429);
  if (!(await accountIn(db, app, user.id, session))) throw new RelayError('bad_login', 400);
  let status = await memberStatus(db, app, user.id);
  let joinError = null;
  if (status !== 'active' && join) {
    const r = await enrolAs(db, app, user, proof);
    if (!r || r.ok !== true) joinError = (r && r.error) || 'rejected';
    status = await memberStatus(db, app, user.id);
  }
  const out = { ok: true, user: { id: user.id, email: user.email }, handle: sealHandle(jwtSecret, { app, sub: user.id, refreshToken: session.refresh_token }), member: status === 'active', roles: [] };
  if (status === 'active') {
    const now = Math.floor(Date.now() / 1000);
    out.token = signHs256({ aud: 'authenticated', role: API_ROLE, sub: user.id, app, iat: now, exp: now + TOKEN_TTL_SEC, iss: RELAY_ISSUER, is_anonymous: false,
      ...(user.email ? { email: user.email } : {}) }, jwtSecret);
    out.expiresIn = TOKEN_TTL_SEC;
    out.roles = await rolesOf(db, app, user.id);
  } else if (status === 'suspended') joinError = 'suspended';
  if (joinError) out.joinError = joinError;
  return out;
}

async function guarded(ctx, input, fn) {
  try {
    if (!ctx.jwtSecret || ctx.jwtSecret.length < 32) throw new RelayError('unavailable', 503);
    checkApp(input);
    if (!(await credentialOk(ctx.db, input.app, input.credential))) throw new RelayError('rejected', 403);
    return await fn();
  } catch (err) {
    if (err instanceof RelayError) return { ok: false, error: err.code, status: err.status, ...(err.code === 'session_expired' ? { signedOut: true } : {}) };
    throw err;
  }
}

// N5: failed logins are counted per e-mail AND client address (ctx.failures), so a third party cannot lock a victim out.
const failKey = (ctx, input) => `${input.email.trim().toLowerCase()}|${ctx.address || '?'}`;
function noteFailure(ctx, input, err) {
  if (ctx.failures && err instanceof RelayError && ['bad_login', 'email_unavailable'].includes(err.code)) ctx.failures.record(failKey(ctx, input));
  throw err;
}

/**
 * e-mail + password -> a new account in B, marked as made through the relay (bound to an app on its first confirmed sign-in).
 * Confirmation on: { ok, needsConfirmation: true } - also for an address that already exists (B answers the same way; no mail is
 * sent then), so it does not enumerate. Confirmation off and an existing address: 'email_unavailable'
 * ("이 이메일로는 가입할 수 없어요. 다른 이메일을 써 주세요").
 */
const signUp = (ctx, input) => guarded(ctx, input, async () => {
  checkLogin(input);
  if (ctx.failures && ctx.failures.blocked(failKey(ctx, input))) throw new RelayError('rate_limited', 429);
  try {
    const { status, json } = await gotrue(ctx.auth, '/signup', { email: input.email.trim(), password: input.password, data: { [SIGNUP_MARK]: true } });
    if (status >= 300) throw authError(status, json);
    if (json.access_token) return await finish(ctx, input.app, json);        // confirmation off: this is the first confirmed sign-in
    return { ok: true, needsConfirmation: true };
  } catch (err) {
    return noteFailure(ctx, input, err);
  }
});

const signIn = (ctx, input) => guarded(ctx, input, async () => {
  checkLogin(input);
  if (ctx.failures && ctx.failures.blocked(failKey(ctx, input))) throw new RelayError('rate_limited', 429);
  try {
    const { status, json } = await gotrue(ctx.auth, '/token?grant_type=password', { email: input.email.trim(), password: input.password });
    if (status >= 300) throw authError(status, json);
    return await finish(ctx, input.app, json);       // an account of another app (or of an older app) -> 'bad_login', like a wrong password
  } catch (err) {
    return noteFailure(ctx, input, err);
  }
});

async function refreshSession(ctx, input) {
  const { sub, refreshToken } = openHandle(ctx.jwtSecret, input.app, input.handle);
  if (ctx.limit && !ctx.limit(`sub:${sub}`)) throw new RelayError('rate_limited', 429);
  const { status, json } = await gotrue(ctx.auth, '/token?grant_type=refresh_token', { refresh_token: refreshToken });
  if (status >= 300) throw authError(status, json);
  if (!json.user || json.user.id !== sub) throw new RelayError('session_expired', 401);
  return json;
}

/** handle -> new handle + app token; join: true enrols a non-member first. */
const refresh = (ctx, input) => guarded(ctx, input, async () => {
  const join = input.join === true;
  const proof = cleanProof(input.proof);
  return finish(ctx, input.app, await refreshSession(ctx, input), { join, proof });
});

const signOut = (ctx, input) => guarded(ctx, input, async () => {
  const session = await refreshSession(ctx, input);
  await gotrue(ctx.auth, '/logout?scope=local', {}, session.access_token).catch(() => {});
  return { ok: true };
});

/** The creator's owner code -> the owner role for the account of this handle. */
const claimOwner = (ctx, input) => guarded(ctx, input, async () => {
  if (typeof input.code !== 'string' || input.code.length > 40) throw new RelayError('bad_request');
  if (!ownerCodeValid(ctx.jwtSecret, input.app, input.code)) throw new RelayError('bad_code', 403);
  // N5: single use - once the app has a creator (set by the first successful claim) the code is spent, even if the owner role is revoked later
  if ((await ctx.db.query('select creator_id is not null as taken from public.app_builder_apps where app_prefix = $1', [input.app])).rows[0]?.taken !== false) throw new RelayError('owner_taken', 403);
  const session = await refreshSession(ctx, input);
  const user = sessionUser(session);
  if (!(await accountIn(ctx.db, input.app, user.id, session))) throw new RelayError('bad_login', 400);
  if ((await memberStatus(ctx.db, input.app, user.id)) !== 'active') {
    const r = await enrolAs(ctx.db, input.app, user, {});
    if (!r || r.ok !== true) return { ok: false, error: (r && r.error) || 'rejected', status: 403, handle: sealHandle(ctx.jwtSecret, { app: input.app, sub: user.id, refreshToken: session.refresh_token }) };
  }
  const res = await tx(ctx.db, async () => {
    const r = (await ctx.db.query('select app_builder.admin_grant_role($1, $2, $3) as r', [input.app, user.id, OWNER_ROLE])).rows[0].r;
    // the owner becomes the app's creator too (creator-only roster RPCs), once, when it has none (migration admin_set_creator)
    if (r === null) await ctx.db.query('select app_builder.admin_set_creator($1, $2)', [input.app, user.id]);
    return r;
  });
  const out = await finish(ctx, input.app, session);
  if (res !== null) return { ...out, ok: false, error: res === 'role_full' ? 'owner_taken' : 'rejected', status: 403 };
  return out;
});

const COMMANDS = { signup: signUp, signin: signIn, refresh, signout: signOut, claim: claimOwner };
const ROUTES = { '/v1/auth/signup': 'signup', '/v1/auth/signin': 'signin', '/v1/auth/signout': 'signout', '/v1/session/refresh': 'refresh', '/v1/owner/claim': 'claim' };

module.exports = { COMMANDS, ROUTES, signUp, signIn, refresh, signOut, claimOwner, ownerCodeFor, signHs256, sealHandle, openHandle, OWNER_ROLE, API_ROLE, TOKEN_TTL_SEC, RELAY_ISSUER };
