// LOCAL ONLY: a small stand-in for the shared apps Supabase project (B), so the
// shared-data path (lib/shared-data) runs end to end without touching B:
//   - Postgres: the app-wall harness container (apps-db/harness), with the v2
//     migration (apps-db/migrations/2026-12-07_app_data_v2.sql) applied as the
//     non-superuser "postgres" role
//   - PostgREST: the real postgrest/postgrest:v12.2.12 image (pulled never),
//     on a private docker network next to the database
//   - Auth: a minimal GoTrue stand-in in this process (sign-up with
//     confirmation OFF, password sign-in, refresh, user, logout, and the admin
//     create-user call: service_role token only; confirmed only with
//     email_confirm: true; user_metadata and app_metadata kept, as GoTrue does). Users go into
//     auth.users; passwords are kept in memory only (scrypt), for this run.
//   - one HTTP endpoint on 127.0.0.1 that serves /auth/v1/* and proxies
//     /rest/v1/* to PostgREST, so supabase-js talks to it like to a project
//   - the relay (relay/server.js, the same code the platform runs) on its own
//     127.0.0.1 port, signing with this stand-in's JWT secret.
// Everything listens on 127.0.0.1 only and is removed by stop() / process exit.
// Nothing here reads .env or touches a real database.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawnSync } = require('child_process');
const { Client } = require('pg');
const { startHarness } = require('../../apps-db/harness/harness');

const PGRST_IMAGE = 'postgrest/postgrest:v12.2.12';
const MIGRATION = path.join(__dirname, '..', '..', 'apps-db', 'migrations', '2026-12-07_app_data_v2.sql');
const { createRelayServer } = require('../../../relay/server');

function docker(args) {
  const r = spawnSync('docker', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`docker ${args[0]} failed: ${(r.stderr || r.stdout || '').trim().slice(0, 400)}`);
  return r.stdout.trim();
}

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
function signJwt(payload, secret) {
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const body = b64url(payload);
  const sig = crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
function verifyJwt(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const sig = crypto.createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest('base64url');
  if (sig.length !== parts[2].length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(parts[2]))) return null;
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (payload.exp && payload.exp * 1000 < Date.now()) return null;
  return payload;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// requireConfirmation: sign-up returns no session until confirmEmail(email) (like B, where e-mail confirmation is on); an existing
// address is answered like GoTrue does then (200, an obfuscated user with no identities, nothing changed).
async function startLocalStack({ log = () => {}, beforeMigration = null, requireConfirmation = false } = {}) {
  const h = await startHarness({ log });
  const tag = crypto.randomBytes(4).toString('hex');
  const net = `zz-sdnet-${tag}`;
  const pgrstName = `zz-sdrest-${tag}`;
  const jwtSecret = crypto.randomBytes(32).toString('hex');
  let server = null;
  let relay = null;
  const cleanups = [];
  const stop = async () => {
    if (server) await new Promise((r) => server.close(() => r()));
    if (relay) await new Promise((r) => relay.close(() => r()));
    server = null;
    relay = null;
    for (const c of cleanups.splice(0).reverse()) { try { await c(); } catch { /* ignore */ } }
    spawnSync('docker', ['rm', '-f', pgrstName]);
    spawnSync('docker', ['network', 'rm', net]);
    await h.stop();
  };
  process.once('exit', () => { spawnSync('docker', ['rm', '-f', pgrstName]); spawnSync('docker', ['network', 'rm', net]); });

  try {
    // the migration as the project's admin role, as it would be applied to B (beforeMigration: set up what existed before, e.g. a private-per-user app)
    const admin = new Client({ connectionString: h.adminUrl });
    await admin.connect();
    if (beforeMigration) await beforeMigration(admin);
    await admin.query(fs.readFileSync(MIGRATION, 'utf8'));
    await admin.end();
    log('migration applied');

    const su = new Client({ connectionString: h.superUrl });
    su.on('error', () => {});
    await su.connect();
    cleanups.push(() => su.end());

    docker(['network', 'create', net]);
    docker(['network', 'connect', net, h.name]);
    const authPw = decodeURIComponent(new URL(h.authenticatorUrl).password);
    docker(['run', '-d', '--rm', '--pull', 'never', '--name', pgrstName, '--network', net,
      '-e', `PGRST_DB_URI=postgres://authenticator:${encodeURIComponent(authPw)}@${h.name}:5432/postgres`,
      '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=anon', '-e', `PGRST_JWT_SECRET=${jwtSecret}`,
      '-e', 'PGRST_DB_CHANNEL_ENABLED=true', '-p', '127.0.0.1::3000', PGRST_IMAGE]);
    const restPort = Number(docker(['port', pgrstName, '3000/tcp']).split('\n')[0].split(':').pop());
    const restBase = `http://127.0.0.1:${restPort}`;
    for (let i = 0; ; i++) {
      try { const r = await fetch(`${restBase}/`); if (r.status < 500) break; } catch { /* not yet */ }
      if (i > 60) throw new Error('PostgREST did not start');
      await sleep(500);
    }
    log(`PostgREST on ${restBase}`);

    const anonKey = signJwt({ role: 'anon', iss: 'local-stack', iat: Math.floor(Date.now() / 1000) }, jwtSecret);
    const serviceRoleKey = signJwt({ role: 'service_role', iss: 'local-stack', iat: Math.floor(Date.now() / 1000) }, jwtSecret);
    const passwords = new Map();                 // user id -> { salt, hash }
    const stats = { signups: 0, adminCreates: 0 }; // calls seen, for the probes
    const metadata = new Map();                  // user id -> user_metadata given at sign-up
    const appMetadata = new Map();               // user id -> app_metadata set through the admin API
    const refresh = new Map();                   // refresh token -> user id

    const hashPw = (pw, salt = crypto.randomBytes(16)) => ({ salt, hash: crypto.scryptSync(String(pw), salt, 32) });
    const userJson = (row) => ({ id: row.id, aud: 'authenticated', role: 'authenticated', email: row.email, email_confirmed_at: row.email_confirmed_at,
      confirmed_at: row.email_confirmed_at, created_at: row.created_at, updated_at: row.created_at, app_metadata: { provider: 'email', providers: ['email'], ...(appMetadata.get(row.id) || {}) },
      user_metadata: metadata.get(row.id) || {}, identities: [{ id: row.id, provider: 'email' }], is_anonymous: false });
    const session = (row) => {
      const now = Math.floor(Date.now() / 1000);
      const access = signJwt({ aud: 'authenticated', exp: now + 3600, iat: now, sub: row.id, email: row.email, role: 'authenticated', is_anonymous: false,
        session_id: crypto.randomUUID() }, jwtSecret);
      const rt = crypto.randomBytes(24).toString('hex');
      refresh.set(rt, row.id);
      return { access_token: access, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: rt, user: userJson(row) };
    };
    const createUser = async (email, password, data = {}, confirmed = true, appData = null) => {
      const e = String(email || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) || typeof password !== 'string' || password.length < 6) return { error: [422, 'validation_failed', 'email or password is not valid'] };
      const exists = await su.query('select 1 from auth.users where lower(email) = $1', [e]);
      if (exists.rowCount) return { error: [422, 'email_exists', 'A user with this email address has already been registered'] };
      const id = crypto.randomUUID();
      const row = (await su.query('insert into auth.users (id, email, email_confirmed_at) values ($1, $2, $3) returning *', [id, e, confirmed ? new Date() : null])).rows[0];
      passwords.set(id, hashPw(password));
      if (data && typeof data === 'object') metadata.set(id, { ...data });
      if (appData && typeof appData === 'object') appMetadata.set(id, { ...appData });
      return { row };
    };

    const readBody = (req) => new Promise((resolve) => { const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => resolve(Buffer.concat(parts))); });
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'access-control-expose-headers': 'content-range, x-supabase-api-version' };
    const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', ...cors }); res.end(body === undefined ? '' : JSON.stringify(body)); };
    const fail = (res, [status, code, msg]) => send(res, status, { code: status, error_code: code, msg, error: code, error_description: msg });

    server = http.createServer(async (req, res) => {
      try {
        if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
        const u = new URL(req.url, 'http://local');
        if (u.pathname.startsWith('/rest/v1/')) {
          const body = await readBody(req);
          const headers = { ...req.headers };
          delete headers.host; delete headers['content-length']; delete headers.connection;
          const r = await fetch(`${restBase}${u.pathname.slice('/rest/v1'.length)}${u.search}`, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body });
          const out = Buffer.from(await r.arrayBuffer());
          const keep = {};
          for (const k of ['content-type', 'content-range', 'preference-applied', 'location']) if (r.headers.get(k)) keep[k] = r.headers.get(k);
          res.writeHead(r.status, { ...keep, ...cors });
          return res.end(out);
        }
        if (!u.pathname.startsWith('/auth/v1/')) return send(res, 404, { message: 'not found' });
        const route = u.pathname.slice('/auth/v1'.length);
        const raw = await readBody(req);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        if (route === '/signup' && req.method === 'POST') {
          stats.signups += 1;
          const r = await createUser(body.email, body.password, body.data, !requireConfirmation);
          if (requireConfirmation) {
            if (r.error && r.error[1] === 'email_exists') return send(res, 200, { id: crypto.randomUUID(), aud: 'authenticated', role: '', email: String(body.email).trim().toLowerCase(), identities: [], user_metadata: {}, app_metadata: {} });
            return r.error ? fail(res, r.error) : send(res, 200, userJson(r.row));
          }
          return r.error ? fail(res, r.error) : send(res, 200, session(r.row));
        }
        if (route === '/token' && req.method === 'POST') {
          if (u.searchParams.get('grant_type') === 'password') {
            const row = (await su.query('select * from auth.users where lower(email) = $1', [String(body.email || '').trim().toLowerCase()])).rows[0];
            const pw = row && passwords.get(row.id);
            if (!pw || !crypto.timingSafeEqual(hashPw(body.password, pw.salt).hash, pw.hash)) return fail(res, [400, 'invalid_credentials', 'Invalid login credentials']);
            if (!row.email_confirmed_at) return fail(res, [400, 'email_not_confirmed', 'Email not confirmed']);
            return send(res, 200, session(row));
          }
          if (u.searchParams.get('grant_type') === 'refresh_token') {
            const id = refresh.get(body.refresh_token);
            refresh.delete(body.refresh_token);
            const row = id && (await su.query('select * from auth.users where id = $1', [id])).rows[0];
            return row ? send(res, 200, session(row)) : fail(res, [400, 'refresh_token_not_found', 'Invalid Refresh Token']);
          }
          return fail(res, [400, 'unsupported_grant_type', 'unsupported grant type']);
        }
        if (route === '/user' && req.method === 'GET') {
          const claims = verifyJwt(bearer, jwtSecret);
          const row = claims && claims.sub && (await su.query('select * from auth.users where id = $1', [claims.sub])).rows[0];
          return row ? send(res, 200, userJson(row)) : fail(res, [401, 'bad_jwt', 'invalid JWT']);
        }
        if (route === '/logout') { res.writeHead(204, cors); return res.end(); }
        if (route === '/admin/users' && req.method === 'POST') {
          const claims = verifyJwt(bearer, jwtSecret);
          if (!claims || claims.role !== 'service_role') return fail(res, [403, 'not_admin', 'User not allowed']);
          stats.adminCreates += 1;
          const r = await createUser(body.email, body.password, body.user_metadata, body.email_confirm === true, body.app_metadata);
          return r.error ? fail(res, r.error) : send(res, 200, userJson(r.row));
        }
        // GoTrue's admin update: app_metadata / user_metadata merged in (the relay writes its sign-up mark here after /signup);
        // an unknown id is 404, as GoTrue answers it.
        const adminUser = route.match(/^\/admin\/users\/([0-9a-f-]{36})$/);
        if (adminUser && req.method === 'PUT') {
          const claims = verifyJwt(bearer, jwtSecret);
          if (!claims || claims.role !== 'service_role') return fail(res, [403, 'not_admin', 'User not allowed']);
          const row = (await su.query('select * from auth.users where id = $1', [adminUser[1]])).rows[0];
          if (!row) return fail(res, [404, 'user_not_found', 'User not found']);
          if (body.app_metadata && typeof body.app_metadata === 'object') appMetadata.set(row.id, { ...(appMetadata.get(row.id) || {}), ...body.app_metadata });
          if (body.user_metadata && typeof body.user_metadata === 'object') metadata.set(row.id, { ...(metadata.get(row.id) || {}), ...body.user_metadata });
          return send(res, 200, userJson(row));
        }
        // The account holder's own update (GoTrue PUT /user { data }): user_metadata only, never app_metadata.
        if (route === '/user' && req.method === 'PUT') {
          const claims = verifyJwt(bearer, jwtSecret);
          const row = claims && claims.sub && (await su.query('select * from auth.users where id = $1', [claims.sub])).rows[0];
          if (!row) return fail(res, [401, 'bad_jwt', 'invalid JWT']);
          if (body.data && typeof body.data === 'object') metadata.set(row.id, { ...(metadata.get(row.id) || {}), ...body.data });
          return send(res, 200, userJson(row));
        }
        return fail(res, [404, 'not_found', `no route ${req.method} ${route}`]);
      } catch (err) {
        return send(res, 500, { message: String(err.message || err) });
      }
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}`;
    log(`local Supabase stand-in on ${url}`);

    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: h.adminUrl, max: 4 });
    pool.on('error', () => {});
    cleanups.push(() => pool.end());
    relay = createRelayServer({ pool, auth: { url, anonKey }, jwtSecret, trustedHops: 0, allowedOrigins: ['http://localhost:3000', 'http://localhost:8081'] });
    await new Promise((r) => relay.listen(0, '127.0.0.1', r));
    const relayUrl = `http://127.0.0.1:${relay.address().port}`;
    log(`relay on ${relayUrl}`);
    return {
      url, anonKey, serviceRoleKey, jwtSecret, relayUrl, databaseUrl: h.adminUrl, superUrl: h.superUrl, harness: h, stop, stats,
      confirmEmail: async (email) => { await su.query('update auth.users set email_confirmed_at = now() where lower(email) = $1', [String(email).toLowerCase()]); },
      // the names the generator reads for B (the real values live in generator/.env and app-template/.env)
      env: { APPS_DATABASE_URL: h.adminUrl, APPS_SUPABASE_URL: url, APPS_SUPABASE_ANON_KEY: anonKey, APPS_JWT_SECRET: jwtSecret, RELAY_BASE_URL: relayUrl },
    };
  } catch (err) {
    await stop();
    throw err;
  }
}

module.exports = { startLocalStack, signJwt, verifyJwt };
