// The relay as a small standalone HTTP service (one for the whole platform).
// Stateless: nothing is written to disk, no secret, token or handle is logged.
//
//   POST /v1/auth/signup     { app, credential, email, password }
//   POST /v1/auth/signin     { app, credential, email, password }
//   POST /v1/session/refresh { app, credential, handle, join?, proof? }
//   POST /v1/auth/signout    { app, credential, handle }
//   POST /v1/owner/claim     { app, credential, handle, code }
//   POST /v1/auth/device     { app, credential }       (apps whose login method is 'none' only)
//   POST /v1/auth/id         { app, credential, id }   (apps whose login method is 'id' only; no password)
//        -> 200 { ok: true, user, handle, member, token?, expiresIn?, roles } | 4xx/5xx { ok: false, error }
//   GET  /healthz            -> 200 ok
// (see core.js; no endpoint accepts a B access token from a client)
//
// Environment (secrets come from here only):
//   PORT                     listen port (Cloud Run sets it; default 8787)
//   APPS_DATABASE_URL        the shared apps database (B): credential check, roster, enrolment, owner grant
//   APPS_SUPABASE_URL        B's API URL (its auth server: sign-up, sign-in, refresh, logout)
//   APPS_SUPABASE_ANON_KEY   B's public anon key (sent to B's auth server)
//   APPS_JWT_SECRET          B's JWT secret: signs app tokens; keys for handles and owner codes are derived from it
//   RELAY_ALLOWED_ORIGINS    comma-separated browser origins allowed by CORS (the preview origins); requests
//                            without an Origin header (native apps) are always allowed
//   RELAY_TRUSTED_PROXY_HOPS how many proxies in front append to X-Forwarded-For (Cloud Run: 1, the default);
//                            the client address is the entry that many places from the end (0 = the socket)
// Limits (per instance, in memory): 30 requests / minute per client address; 10 FAILED sign-ins or sign-ups per 15 minutes
// per e-mail + client address; 20 / minute per verified account (sub); 20 NEW accounts (simple sign-ups, device and id accounts)
// per hour per client address and app, and 200 per hour per app in B (core.js). B's own auth and enrolment throttles apply on top.
const http = require('http');
const core = require('./core');

const MAX_BODY = 16 * 1024;

function limiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const e = hits.get(key);
    if (!e || e.reset < now) { hits.set(key, { n: 1, reset: now + windowMs }); if (hits.size > 50000) hits.clear(); return true; }
    e.n += 1;
    return e.n <= max;
  };
}

function clientAddress(req, hops) {
  if (!hops) return req.socket.remoteAddress || '?';
  const list = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
  return list.length >= hops ? list[list.length - hops] : req.socket.remoteAddress || '?';
}

function createRelayServer({ pool, auth, jwtSecret, allowedOrigins = [], trustedHops = 1, log = () => {} }) {
  // APP_BUILDER_DEV_MODE=on (core.devMode: never in production or on Cloud Run): no per-address limit here; core skips the others
  const dev = core.devMode();
  if (process.env.APP_BUILDER_DEV_MODE === 'on' && !dev) log('APP_BUILDER_DEV_MODE=on refused: production or Cloud Run');
  if (dev) log('development switch on: relay rate limits off');
  const perIp = dev ? () => true : limiter(30, 60_000);
  const perSub = limiter(20, 60_000);
  const limit = (key) => perSub(key);
  // N5: failed sign-ins / sign-ups per e-mail + client address: 10 per 15 minutes, then refused until the window ends
  const fails = new Map();
  const failures = {
    blocked: (key) => { const e = fails.get(key); return !!e && e.reset > Date.now() && e.n >= 10; },
    record: (key) => { const now = Date.now(); const e = fails.get(key); if (!e || e.reset < now) { if (fails.size > 50000) fails.clear(); fails.set(key, { n: 1, reset: now + 15 * 60_000 }); } else e.n += 1; },
  };
  // accounts the relay itself makes (login methods simple / none): 20 per hour per client address + app
  const made = new Map();
  const creations = {
    blocked: (key) => { const e = made.get(key); return !!e && e.reset > Date.now() && e.n >= 20; },
    record: (key) => { const now = Date.now(); const e = made.get(key); if (!e || e.reset < now) { if (made.size > 50000) made.clear(); made.set(key, { n: 1, reset: now + 60 * 60_000 }); } else e.n += 1; },
  };
  const allowed = new Set(allowedOrigins.filter(Boolean));
  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const corsOk = !origin || allowed.has(origin);
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', vary: 'origin' };
    if (origin && corsOk) Object.assign(headers, { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' });
    const send = (status, body) => { res.writeHead(status, headers); res.end(JSON.stringify(body)); };
    try {
      const path = (req.url || '').split('?')[0];
      if (req.method === 'GET' && path === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
      if (!corsOk) return send(403, { ok: false, error: 'origin_not_allowed' });
      if (req.method === 'OPTIONS') { res.writeHead(204, headers); return res.end(); }
      const command = core.ROUTES[path];
      if (!command || req.method !== 'POST') return send(404, { ok: false, error: 'not_found' });
      const address = clientAddress(req, trustedHops);
      if (!perIp(address)) return send(429, { ok: false, error: 'rate_limited' });
      const chunks = [];
      let size = 0;
      for await (const c of req) { size += c.length; if (size > MAX_BODY) return send(413, { ok: false, error: 'bad_request' }); chunks.push(c); }
      let input;
      try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400, { ok: false, error: 'bad_request' }); }
      const db = await pool.connect();
      let out;
      try {
        out = await core.COMMANDS[command]({ db, auth, jwtSecret, limit, failures, creations, address }, input);
      } finally {
        db.release();
      }
      const { status, ...body } = out;
      log(`${command} ${body.ok ? 'ok' : body.error}`);
      return send(body.ok ? 200 : status || 400, body);
    } catch (err) {
      log(`internal ${err && err.code ? err.code : ''}`);
      return send(500, { ok: false, error: 'unavailable' });
    }
  });
}

module.exports = { createRelayServer };

if (require.main === module) {
  const { Pool } = require('pg');
  const env = process.env;
  const missing = ['APPS_DATABASE_URL', 'APPS_SUPABASE_URL', 'APPS_SUPABASE_ANON_KEY', 'APPS_JWT_SECRET'].filter((k) => !env[k]);
  if (missing.length) { console.error(`relay: missing ${missing.join(', ')}`); process.exit(1); }
  const pool = new Pool({ connectionString: env.APPS_DATABASE_URL, max: 5, idleTimeoutMillis: 30_000 });
  pool.on('error', () => console.error('relay: idle database connection error'));
  const server = createRelayServer({
    pool,
    auth: { url: env.APPS_SUPABASE_URL.replace(/\/$/, ''), anonKey: env.APPS_SUPABASE_ANON_KEY },
    jwtSecret: env.APPS_JWT_SECRET,
    allowedOrigins: (env.RELAY_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()),
    trustedHops: env.RELAY_TRUSTED_PROXY_HOPS === undefined ? 1 : Math.max(0, Number(env.RELAY_TRUSTED_PROXY_HOPS) || 0),
    log: (m) => console.log(`relay: ${m}`),
  });
  const port = Number(env.PORT) || 8787;
  server.listen(port, () => console.log(`relay listening on ${port}`));
  process.on('SIGTERM', () => server.close(() => pool.end().then(() => process.exit(0))));
}
