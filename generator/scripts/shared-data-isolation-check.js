// LOCAL ONLY. App-to-app isolation of shared-data apps on a stand-in of B
// (security review F1/F2), through real PostgREST and the relay:
//   - an older private-per-user app exists before the migration (db-rules.js pattern)
//   - two shared-data apps X and Y (same spec) are provisioned as the generator does
//   - a user signs up for X through the relay and gets an X token (role app_builder_member, app = X)
// Then: the X token sees nothing of Y and cannot write there (the wall on the app claim); the X token has no
// privilege at all on the older app's table; a raw session of B (role authenticated) has no privilege on X's
// tables; X's handle does not open with Y; the relay has no endpoint that takes a raw B token.
//   node scripts/shared-data-isolation-check.js <spec json>
const fs = require('fs');
const { startLocalStack } = require('../lib/shared-data/local-stack');
const { perUserTableExample } = require('../lib/db-rules');

const ok = (label, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); if (!cond) process.exitCode = 1; };

async function main() {
  const specFile = process.argv[2];
  const oldSql = perUserTableExample('oldapp').replaceAll('oldapp__example', 'oldapp__notes');
  const stack = await startLocalStack({ beforeMigration: async (admin) => { await admin.query(oldSql); } });
  try {
    Object.assign(process.env, stack.env);
    const shared = require('../lib/shared-data');
    const apps = {};
    for (const slug of ['iso-x', 'iso-y']) {
      const st = await shared.prepare({ slug, prefix: slug.replace('-', '_'), description: '', specFile, login: 'email' });
      await shared.apply(st);
      apps[slug] = st;
    }
    const X = apps['iso-x'];
    const Y = apps['iso-y'];
    const relay = async (p, body) => { const r = await fetch(`${stack.relayUrl}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
    const rest = async (token, p, init = {}) => { const r = await fetch(`${stack.url}/rest/v1/${p}`, { ...init, headers: { apikey: stack.anonKey, authorization: `Bearer ${token}`, 'content-type': 'application/json', prefer: 'return=representation', ...(init.headers || {}) } }); return { status: r.status, json: await r.json().catch(() => null) }; };

    const email = `iso-${Date.now()}@example.com`;
    const su = await relay('/v1/auth/signup', { app: X.prefix, credential: X.credential, email, password: 'pw-iso-12345' });
    ok('sign-up for X through the relay: a handle, no B session handed out', su.json.ok && typeof su.json.handle === 'string' && !('access_token' in su.json) && !('refresh_token' in su.json), JSON.stringify(Object.keys(su.json)));
    const j = await relay('/v1/session/refresh', { app: X.prefix, credential: X.credential, handle: su.json.handle, join: true });
    ok('join X: an app token', j.json.ok && typeof j.json.token === 'string', j.json.error);
    const claims = JSON.parse(Buffer.from(j.json.token.split('.')[1], 'base64url').toString());
    ok('the app token carries role app_builder_member and app = X', claims.role === 'app_builder_member' && claims.app === X.prefix, `${claims.role} ${claims.app}`);
    const tX = j.json.token;
    const ins = await rest(tX, `${X.prefix}__orders`, { method: 'POST', body: '{}' });
    ok('X token: writes X\'s own table (PostgREST switched to app_builder_member)', ins.status === 201, `${ins.status} ${JSON.stringify(ins.json).slice(0, 120)}`);
    const readY = await rest(tX, `${Y.prefix}__orders?select=*`);
    ok('X token on Y\'s table: reads nothing (wall on the app claim)', readY.status === 200 && Array.isArray(readY.json) && readY.json.length === 0, `${readY.status} ${JSON.stringify(readY.json).slice(0, 120)}`);
    const insY = await rest(tX, `${Y.prefix}__orders`, { method: 'POST', body: '{}' });
    ok('X token on Y\'s table: cannot write', insY.status >= 400, `${insY.status} ${insY.json && insY.json.code}`);
    const old = await rest(tX, 'oldapp__notes?select=*');
    ok('X token on the older private app\'s table: no privilege at all', old.status === 401 || old.status === 403, `${old.status} ${old.json && old.json.code}`);

    // a raw session of B (what an app would have had before the review): no privilege on shared-data apps' tables
    const raw = await (await fetch(`${stack.url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: stack.anonKey, 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'pw-iso-12345' }) })).json();
    const rawRead = await rest(raw.access_token, `${X.prefix}__orders?select=*`);
    ok('raw B session (role authenticated) on X\'s table: no privilege', rawRead.status === 401 || rawRead.status === 403, `${rawRead.status} ${rawRead.json && rawRead.json.code}`);
    const rawRpc = await rest(raw.access_token, 'rpc/app_builder_enrol', { method: 'POST', body: JSON.stringify({ p_prefix: X.prefix }) });
    ok('raw B session: cannot call the roster RPCs (granted to app_builder_member only)', rawRpc.status === 401 || rawRpc.status === 403 || rawRpc.status === 404, `${rawRpc.status} ${rawRpc.json && rawRpc.json.code}`);
    const ex = await relay('/v1/session/exchange', { app: X.prefix, credential: X.credential, accessToken: raw.access_token });
    ok('the relay has no endpoint that takes a raw B access token', ex.status === 404, String(ex.status));
    const cross = await relay('/v1/session/refresh', { app: Y.prefix, credential: Y.credential, handle: j.json.handle, join: true });
    ok('X\'s handle does not open for app Y', !cross.json.ok && cross.json.error === 'session_expired', JSON.stringify(cross.json));
    const forged = await relay('/v1/session/refresh', { app: X.prefix, credential: Y.credential, handle: j.json.handle });
    ok('X with Y\'s credential: refused', !forged.json.ok && forged.json.error === 'rejected', JSON.stringify(forged.json));

    // N1: an account belongs to the app it was created in
    const pw = 'pw-iso-12345';
    const time = async (fn) => { const t = Date.now(); const r = await fn(); return { r, ms: Date.now() - t }; };
    const onY = await time(() => relay('/v1/auth/signin', { app: Y.prefix, credential: Y.credential, email, password: pw }));
    const wrong = await time(() => relay('/v1/auth/signin', { app: X.prefix, credential: X.credential, email, password: 'wrong-password-1' }));
    // owner decision 2026-12-11: refused truthfully ("used by another app", email_unavailable) - only after the correct password,
    // so a wrong password still answers bad_login and the answer tells nothing to someone who does not know the password
    ok('X-created account: sign-in on Y refused as used by another app (email_unavailable)', !onY.r.json.ok && onY.r.json.error === 'email_unavailable', JSON.stringify(onY.r.json));
    ok('...while a wrong password still gets bad_login', wrong.r.json.ok === false && wrong.r.json.error === 'bad_login', JSON.stringify(wrong.r.json));
    const upY = await relay('/v1/auth/signup', { app: Y.prefix, credential: Y.credential, email, password: pw });
    ok('the same e-mail cannot sign up for Y (non-enumerating code)', !upY.json.ok && upY.json.error === 'email_unavailable', JSON.stringify(upY.json));
    const joinY = await relay('/v1/session/refresh', { app: Y.prefix, credential: Y.credential, handle: j.json.handle, join: true });
    const claimY = await relay('/v1/owner/claim', { app: Y.prefix, credential: Y.credential, handle: j.json.handle, code: require('../../relay/core').ownerCodeFor(stack.jwtSecret, Y.prefix) });
    ok('X-created account: no refresh / enrol / owner claim on Y', !joinY.json.ok && !claimY.json.ok, `${joinY.json.error} ${claimY.json.error}`);
    const legacyEmail = `legacy-${Date.now()}@example.com`;
    await fetch(`${stack.url}/auth/v1/signup`, { method: 'POST', headers: { apikey: stack.anonKey, 'content-type': 'application/json' }, body: JSON.stringify({ email: legacyEmail, password: pw }) });
    const legacy = await relay('/v1/auth/signin', { app: X.prefix, credential: X.credential, email: legacyEmail, password: pw });
    ok('an account of an older app (no binding) is refused by shared apps', !legacy.json.ok && legacy.json.error === 'bad_login', JSON.stringify(legacy.json));
    // N5: the owner code is single use
    const code = require('../../relay/core').ownerCodeFor(stack.jwtSecret, X.prefix);
    const c1 = await relay('/v1/owner/claim', { app: X.prefix, credential: X.credential, handle: j.json.handle, code });
    ok('owner code: first claim works', c1.json.ok === true, JSON.stringify(c1.json.error || 'ok'));
    const adm = new (require('pg').Client)({ connectionString: stack.databaseUrl });
    await adm.connect();
    await adm.query("select app_builder.admin_revoke_role($1, $2, 'owner')", [X.prefix, claims.sub]);
    await adm.end();
    const c2 = await relay('/v1/owner/claim', { app: X.prefix, credential: X.credential, handle: c1.json.handle, code });
    ok('owner code: after the owner role is revoked the same code does not grant it again', !c2.json.ok && c2.json.error === 'owner_taken', JSON.stringify(c2.json.error));

    // the older app is untouched: its own user, its own session, its own rows
    const uid = raw.user.id;
    const oi = await rest(raw.access_token, 'oldapp__notes', { method: 'POST', body: JSON.stringify({ user_id: uid }) });
    const os = await rest(raw.access_token, 'oldapp__notes?select=*');
    ok('the older app still works with a plain B session (insert + read own rows)', oi.status === 201 && os.status === 200 && os.json.length === 1, `${oi.status} ${os.status}`);
    const { Client } = require('pg');
    const c = new Client({ connectionString: stack.superUrl });
    await c.connect();
    const r = await c.query(`select r.rolname, coalesce(array_to_string(s.setconfig, ','), '') cfg from pg_roles r left join pg_db_role_setting s on s.setrole = r.oid and s.setdatabase = 0
      where r.rolname in ('anon','authenticated','app_builder_member') order by 1`);
    const t = await c.query(`select has_database_privilege('authenticated', current_database(), 'TEMP') a, pg_has_role('authenticator', 'app_builder_member', 'MEMBER') m`);
    await c.end();
    const cfg = Object.fromEntries(r.rows.map((x) => [x.rolname, x.cfg]));
    console.log(`role settings after the migration: ${JSON.stringify(cfg)}`);
    ok('anon / authenticated settings untouched; app_builder_member serializable; authenticator may switch to it; TEMP not revoked',
      !/serializable/.test(cfg.anon || '') && !/serializable/.test(cfg.authenticated || '') && /serializable/.test(cfg.app_builder_member || '') && t.rows[0].m && t.rows[0].a);
  } finally {
    await stack.stop();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
