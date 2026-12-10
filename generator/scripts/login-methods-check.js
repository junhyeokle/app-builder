// LOCAL ONLY. The per-app login method (design sheet -> data spec "login" -> the app's registry row -> relay/core.js), end to
// end on the local stand-in of B WITH e-mail confirmation on (as B has it), through each app's own generated client:
//   email   unchanged: sign-up asks for the mail, no confirmed account is made, sign-in only after confirming
//   simple  sign-up -> signed in at once (no GoTrue /signup call = no mail), e-mail or plain id (the 'id' rule: 2-20, Korean allowed), per-app namespace
//   id      an id only: first use makes the person, the same id again is the same person, another app = another person
//   none    a device account per phone: join, create a row, a second phone cannot see it, the owner code still works
// plus the refusals: every method's endpoints on apps of another method, and the per-address limit on new accounts.
//   node scripts/login-methods-check.js [spec json]   (default: scripts/fixtures/cafe-shared.spec.json)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startLocalStack } = require('../lib/shared-data/local-stack');

const ok = (label, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); if (!cond) process.exitCode = 1; return cond; };

async function main() {
  const specFile = process.argv[2] || path.join(__dirname, 'fixtures', 'cafe-shared.spec.json');
  const stack = await startLocalStack({ requireConfirmation: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'login-methods-'));
  try {
    Object.assign(process.env, stack.env);
    const shared = require('../lib/shared-data');
    const core = require('../../relay/core');
    const { loadApp, insertValues, readEnv } = require('./shared-data-check');
    // the client reads its settings (credential, relay URL) when it loads: each app's .env first
    const open = (A) => { Object.assign(process.env, readEnv(path.join(A.dir, '.env'))); return loadApp(A.dir); };
    const make = async (slug, login) => {
      const state = await shared.prepare({ slug, prefix: slug.replace(/-/g, '_'), description: '', specFile, login });
      await shared.apply(state);
      const dir = path.join(tmp, slug);
      shared.writeFiles(dir, state);
      fs.writeFileSync(path.join(dir, '.env'), `EXPO_PUBLIC_SUPABASE_URL=${stack.url}\nEXPO_PUBLIC_SUPABASE_ANON_KEY=${stack.anonKey}\nEXPO_PUBLIC_PROJECT_SLUG=${slug}\n${shared.envLines(state)}`);
      return { ...state, dir };
    };
    const E = await make('lm-email', 'email');
    const D = await make('lm-default', undefined);
    const S = await make('lm-simple', 'simple');
    const S2 = await make('lm-simple-two', 'simple');
    const I = await make('lm-id', 'id');
    const I2 = await make('lm-id-two', 'id');
    const N = await make('lm-none', 'none');
    const { Client } = require('pg');
    const su = new Client({ connectionString: stack.superUrl });
    await su.connect();
    const stored = async (A) => (await su.query("select join_config->>'login' as m from public.app_builder_apps where app_prefix = $1", [A.prefix])).rows[0].m;
    ok('registry rows carry the method', (await stored(E)) === 'email' && (await stored(S)) === 'simple' && (await stored(I)) === 'id' && (await stored(N)) === 'none');
    ok('an app without a login method is simple (no confirmation mail), not email', (await stored(D)) === 'simple' && D.spec.login === 'simple', String(await stored(D)));
    const schemaOf = (A) => fs.readFileSync(path.join(A.dir, 'src/lib/data/schema.ts'), 'utf8');
    ok('generated schema.ts carries LOGIN_METHOD', /LOGIN_METHOD: LoginMethod = "email"/.test(schemaOf(E)) && /= "simple"/.test(schemaOf(S)) && /= "none"/.test(schemaOf(N)) && /= "id"/.test(schemaOf(I)));
    ok('promptRules: simple has no confirmation step, none has no login screen, id has no password', !/확인 메일을 보냈어요/.test(shared.promptRules(S)) && /NO login/.test(shared.promptRules(N)) && /no password anywhere/.test(shared.promptRules(I)) && /확인 메일을 보냈어요/.test(shared.promptRules(E)));

    const relay = async (p, body) => { const r = await fetch(`${stack.relayUrl}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
    const as = (A) => ({ app: A.prefix, credential: A.credential });
    const pw = 'pw-login-12345';
    // the relay allows 30 requests a minute per client address (everything here comes from 127.0.0.1): a fresh window per part
    let windowStart = Date.now();
    const freshWindow = async () => { const wait = windowStart + 61_000 - Date.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); windowStart = Date.now(); };
    const target = (A) => A.spec.tables.find((t) => (A.spec.transitions || []).some((x) => x.table === t.name) && A.spec.access.some((a) => a.what === t.name && a.who === 'member' && a.can.includes('create')));
    const tName = target(E).name;

    // ---- email: unchanged -------------------------------------------------------------------------------------
    {
      const before = { ...stack.stats };
      const app = open(E);
      const mail = `e-${Date.now()}@example.com`;
      const r = await app.db.auth.signUp(mail, pw);
      ok('email: sign-up asks for the mail (signedIn false), through GoTrue /signup, no admin-made account', r.ok && r.signedIn === false && stack.stats.signups === before.signups + 1 && stack.stats.adminCreates === before.adminCreates, JSON.stringify(r));
      const early = await app.db.auth.signIn(mail, pw);
      ok('email: sign-in before confirming -> bad_login', !early.ok && early.error === 'bad_login', JSON.stringify(early));
      await stack.confirmEmail(mail);
      const late = await app.db.auth.signIn(mail, pw);
      ok('email: sign-in after confirming works', late.ok, JSON.stringify(late));
      const idUp = await relay('/v1/auth/signup', { ...as(E), email: 'plain_id', password: pw });
      ok('email: a plain id is not accepted', idUp.json.error === 'bad_email', JSON.stringify(idUp.json));
      for (const [p, body] of [['/v1/auth/device', {}], ['/v1/auth/id', { id: '손님1' }]]) {
        const x = await relay(p, { ...as(E), ...body });
        ok(`email: ${p} is refused (no confirmed or device account for an email app)`, x.status === 403 && x.json.error === 'not_allowed', JSON.stringify(x.json));
      }
      ok('email: nothing was made through the admin API by those calls', stack.stats.adminCreates === before.adminCreates);
      const synth = await relay('/v1/auth/signin', { ...as(E), email: `s${'0'.repeat(40)}@${core.SYNTHETIC_DOMAIN}`, password: pw });
      ok('email: a synthetic address is refused as input', synth.json.error === 'bad_email', JSON.stringify(synth.json));
    }

    await freshWindow();
    // ---- simple ------------------------------------------------------------------------------------------------
    let simpleUid = null;
    {
      const before = { ...stack.stats };
      const a = open(S);
      const r = await a.db.auth.signUp('alice@example.com', pw);
      ok('simple: sign-up -> signed in at once', r.ok && r.signedIn === true, JSON.stringify(r));
      ok('simple: no GoTrue /signup call (no mail), one admin create', stack.stats.signups === before.signups && stack.stats.adminCreates === before.adminCreates + 1);
      const u = await a.db.auth.getUser();
      simpleUid = u && u.id;
      ok('simple: getUser shows what was typed', u && u.email === 'alice@example.com', JSON.stringify(u));
      const j = await a.db.membership.join();
      ok('simple: join', j.ok, JSON.stringify(j));
      const row = await a.db.db[tName].insert(insertValues(target(S), {}));
      ok(`simple: created a ${tName} row`, !row.error, JSON.stringify(row.error));
      const again = open(S);
      const si = await again.db.auth.signIn('ALICE@example.com ', pw);
      ok('simple: sign-in on another phone (case/space-insensitive) works', si.ok && (await again.db.auth.getUser()).id === simpleUid, JSON.stringify(si));
      const wrong = await open(S).db.auth.signIn('alice@example.com', 'wrong-pass-1');
      ok('simple: wrong password -> bad_login', wrong.error === 'bad_login', JSON.stringify(wrong));
      const dup = await open(S).db.auth.signUp('alice@example.com', pw);
      ok('simple: the same id again in the same app -> email_unavailable', dup.error === 'email_unavailable', JSON.stringify(dup));
      const plain = await open(S).db.auth.signUp('bob_01', pw);
      ok('simple: a plain id works too', plain.ok && plain.signedIn, JSON.stringify(plain));
      const korean = await open(S).db.auth.signUp('손님1', pw);
      ok('simple: a Korean id works (the same id rule as the id method)', korean.ok && korean.signedIn, JSON.stringify(korean));
      const koreanIn = await open(S).db.auth.signIn(' 손님1 ', pw);
      ok('simple: ... and signs in again (trimmed)', koreanIn.ok, JSON.stringify(koreanIn));
      const short = await open(S).db.auth.signUp('x', pw);
      ok('simple: a one-letter id -> bad_id', short.error === 'bad_id', JSON.stringify(short));
      const badMail = await open(S).db.auth.signUp('a@b', pw);
      ok('simple: a broken e-mail address -> bad_email', badMail.error === 'bad_email', JSON.stringify(badMail));
      const other = open(S2);
      const o = await other.db.auth.signUp('alice@example.com', pw);
      ok('simple: the same id in another app is another account', o.ok && (await other.db.auth.getUser()).id !== simpleUid, JSON.stringify(o));
      const cross = await relay('/v1/auth/signin', { ...as(S2), email: 'bob_01', password: pw });
      ok('simple: an id of app X does not sign in to app Y', cross.json.error === 'bad_login', JSON.stringify(cross.json));
      const confirmed = (await su.query('select email, email_confirmed_at is not null as c from auth.users where id = $1', [simpleUid])).rows[0];
      ok('simple: the account is confirmed and its address synthetic', confirmed.c && confirmed.email.endsWith(`@${core.SYNTHETIC_DOMAIN}`) && !confirmed.email.includes('alice'), confirmed.email);
      for (const [p, body] of [['/v1/auth/device', {}], ['/v1/auth/id', { id: 'alice' }]]) {
        const x = await relay(p, { ...as(S), ...body });
        ok(`simple: ${p} is refused`, x.status === 403 && x.json.error === 'not_allowed', JSON.stringify(x.json));
      }
      // the home mark: an account the relay made for S is S's even unbound (its address was never proven)
      await su.query('delete from app_builder.accounts where user_id = $1', [simpleUid]);
      const addr = confirmed.email;
      const sess = await (await fetch(`${stack.url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: stack.anonKey, 'content-type': 'application/json' }, body: JSON.stringify({ email: addr, password: pw }) })).json();
      const db = new Client({ connectionString: stack.databaseUrl });
      await db.connect();
      ok('simple: an unbound account made for app X is refused for app Y (app_metadata home)', (await core.accountIn(db, E.prefix, simpleUid, sess)) === false && (await core.accountIn(db, S.prefix, simpleUid, sess)) === true);
      await db.end();
    }

    await freshWindow();
    // ---- id ----------------------------------------------------------------------------------------------------
    {
      const before = { ...stack.stats };
      const p1 = open(I);
      const r1 = await p1.db.auth.signInWithId('손님1');
      const u1 = await p1.db.auth.getUser();
      ok('id: first use of an id signs in (creates the person)', r1.ok && u1 && u1.email === '손님1', `${JSON.stringify(r1)} ${JSON.stringify(u1)}`);
      ok('id: no GoTrue /signup call (no mail), one admin create', stack.stats.signups === before.signups && stack.stats.adminCreates === before.adminCreates + 1);
      ok('id: the client never stored a password', !fs.readFileSync(path.join(I.dir, 'src/lib/data/client.ts'), 'utf8').includes("post('/v1/auth/id', { id, password"));
      ok('id: join', (await p1.db.membership.join()).ok);
      const row = await p1.db.db[tName].insert(insertValues(target(I), {}));
      ok(`id: created a ${tName} row`, !row.error, JSON.stringify(row.error));
      await p1.db.auth.signOut();
      ok('id: sign-out leaves no user', (await p1.db.auth.getUser()) === null);
      const p1b = open(I);
      const r1b = await p1b.db.auth.signInWithId(' 손님1 ');
      ok('id: the same id again is the same person (no new account)', r1b.ok && (await p1b.db.auth.getUser()).id === u1.id && stack.stats.adminCreates === before.adminCreates + 1);
      const seen = await p1b.db.db[tName].list();
      ok('id: ... and sees their row again', !seen.error && seen.data.some((x) => x.id === row.data.id));
      const p2 = open(I);
      await p2.db.auth.signInWithId('손님2');
      await p2.db.membership.join();
      const l2 = await p2.db.db[tName].list();
      ok('id: another id does not see that row', !l2.error && !l2.data.some((x) => x.id === row.data.id), JSON.stringify(l2.error));
      const q = open(I2);
      await q.db.auth.signInWithId('손님1');
      ok('id: the same id in another app is another person', (await q.db.auth.getUser()).id !== u1.id);
      await freshWindow();
      const bad = await open(I).db.auth.signInWithId('x');
      ok('id: a one-letter id -> bad_id', bad.error === 'bad_id', JSON.stringify(bad));
      for (const [p, body] of [['/v1/auth/signup', { email: 'a@example.com', password: pw }], ['/v1/auth/signin', { email: 'a@example.com', password: pw }], ['/v1/auth/device', {}]]) {
        const x = await relay(p, { ...as(I), ...body });
        ok(`id: ${p} is refused`, x.status === 403 && x.json.error === 'not_allowed', JSON.stringify(x.json));
      }
      const own = open(I);
      await own.db.auth.signInWithId('사장');
      const claim = await own.db.membership.claimOwner(core.ownerCodeFor(stack.jwtSecret, I.prefix));
      const all = await own.db.db[tName].list();
      ok('id: the owner code works for an id account, and the owner sees the row', claim.ok && !all.error && all.data.some((x) => x.id === row.data.id), JSON.stringify(claim));
    }

    await freshWindow();
    // ---- none --------------------------------------------------------------------------------------------------
    {
      const d1 = open(N);
      const u1 = await d1.db.auth.getUser();
      ok('none: getUser() makes this phone\'s account, with no e-mail shown', u1 && typeof u1.id === 'string' && u1.email === null, JSON.stringify(u1));
      ok('none: getUser() again is the same account', (await d1.db.auth.getUser()).id === u1.id);
      ok('none: join', (await d1.db.membership.join()).ok);
      const row = await d1.db.db[tName].insert(insertValues(target(N), {}));
      ok(`none: created a ${tName} row`, !row.error, JSON.stringify(row.error));
      d1.client.resetAppSession();
      const mine = await d1.db.db[tName].list();
      ok('none: after the app token is dropped, the handle refreshes and the row is still there', !mine.error && mine.data.some((x) => x.id === row.data.id));
      const d2 = open(N);
      const u2 = await d2.db.auth.getUser();
      await d2.db.membership.join();
      const l2 = await d2.db.db[tName].list();
      ok('none: a second phone is another account and cannot see the row', u2.id !== u1.id && !l2.error && !l2.data.some((x) => x.id === row.data.id), JSON.stringify(l2.error));
      const d3 = open(N);
      const claim = await d3.db.membership.claimOwner(core.ownerCodeFor(stack.jwtSecret, N.prefix));
      const all = await d3.db.db[tName].list();
      ok('none: the owner code works on a device account, and the owner sees the row', claim.ok && !all.error && all.data.some((x) => x.id === row.data.id), JSON.stringify(claim));
      for (const [p, body] of [['/v1/auth/signup', { email: 'a@example.com', password: pw }], ['/v1/auth/signin', { email: 'a@example.com', password: pw }], ['/v1/auth/id', { id: '손님1' }]]) {
        const x = await relay(p, { ...as(N), ...body });
        ok(`none: ${p} is refused`, x.status === 403 && x.json.error === 'not_allowed', JSON.stringify(x.json));
      }
      const forged = await relay('/v1/auth/device', { app: N.prefix, credential: `ab_${'0'.repeat(64)}` });
      ok('none: a wrong app credential is refused', forged.status === 403 && forged.json.error === 'rejected', JSON.stringify(forged.json));
      await freshWindow();
      // 3 made above; the relay allows 20 new accounts per hour per client address and app
      let made = 3;
      let limited = null;
      for (let i = 0; i < 25 && !limited; i++) {
        const x = await relay('/v1/auth/device', as(N));
        if (x.json.ok) made++;
        else limited = x;
      }
      ok('none: new device accounts are limited per client address and app (20 / hour)', limited && limited.status === 429 && limited.json.error === 'rate_limited' && made === 20, `made ${made}`);
      const other = await relay('/v1/auth/id', { ...as(I), id: '새손님' });
      ok('none: the limit is per app (another app from the same address still works)', other.json.ok === true, JSON.stringify(other.json));
    }
    await su.end();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    await stack.stop();
  }
}

main().then(() => setTimeout(() => process.exit(process.exitCode || 0), 100)).catch((e) => { console.error(e); process.exit(1); });
