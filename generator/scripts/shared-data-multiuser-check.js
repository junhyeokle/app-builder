// LOCAL ONLY. The multi-user constructs opened in the spec writer (2026-12-11), end to end on the local stand-in of the shared
// apps database (lib/shared-data/local-stack.js: the applied v2 migration, PostgREST, the relay), through each app's own
// generated client:
//   board   moderators (a role the owner hands out, may hide posts), replies (a table pointing at itself), like counts (a
//           derived value), two limits on one table, an optional range-checked column, SQL-keyword column names (end, user),
//           now_on_update
//   class   joined by invite code: the teacher takes the owner seat without a code of the class, makes an invite code in the
//           app, students join only with it; now
//   market  a seller role, a deal both buyer and seller see (participant), copied seller and price, a stock cap (invariant)
//   tools   "사장님 자리 비우기" (resetOwner), the login method alone (changeLogin), "데이터 다시 만들기" (remakeData):
//           only that app's tables and rows go, a second app's survive, the built app's credential keeps working
//   relay   the development switch (APP_BUILDER_DEV_MODE): refused in production / Cloud Run; truthful errors with and without it;
//           one test account in two apps only with the switch
//   node scripts/shared-data-multiuser-check.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startLocalStack } = require('../lib/shared-data/local-stack');

const ok = (label, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); if (!cond) process.exitCode = 1; return cond; };
const FIX = (n) => path.join(__dirname, 'fixtures', `${n}.spec.json`);

async function main() {
  process.env.APP_BUILDER_DEV_MODE = 'on';            // no relay rate limits while this script makes many accounts from 127.0.0.1
  process.env.NODE_ENV = 'development';               // the switch is on only with NODE_ENV=development (fail closed)
  delete process.env.K_SERVICE;
  const stack = await startLocalStack({});
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'multiuser-'));
  const { Client } = require('pg');
  const su = new Client({ connectionString: stack.superUrl });
  try {
    Object.assign(process.env, stack.env);
    const shared = require('../lib/shared-data');
    const provision = require('../lib/shared-data/provision');
    const core = require('../../relay/core');
    const { loadApp, readEnv } = require('./shared-data-check');
    await su.connect();
    const make = async (slug, specName, login = 'id') => {
      const state = await shared.prepare({ slug, prefix: slug.replace(/-/g, '_'), description: '', specFile: FIX(specName), login });
      await shared.apply(state);
      await new Promise((r) => setTimeout(r, 1500));   // PostgREST reloads its schema cache after the NOTIFY (asynchronously)
      const dir = path.join(tmp, slug);
      shared.writeFiles(dir, state);
      fs.writeFileSync(path.join(dir, '.env'), `EXPO_PUBLIC_SUPABASE_URL=${stack.url}\nEXPO_PUBLIC_SUPABASE_ANON_KEY=${stack.anonKey}\nEXPO_PUBLIC_PROJECT_SLUG=${slug}\n${shared.envLines(state)}`);
      return { ...state, dir };
    };
    const open = (A) => { Object.assign(process.env, readEnv(path.join(A.dir, '.env'))); return loadApp(A.dir); };
    // a person of app A: signed in with an id, joined
    const person = async (A, id, proof) => {
      const p = open(A);
      const s = await p.db.auth.signInWithId(id);
      if (!s.ok) throw new Error(`${id}: ${JSON.stringify(s)}`);
      p.join = await p.db.membership.join(proof);
      return p;
    };
    const fresh = (p) => p.client.resetAppSession();                       // roles are re-read with the next token
    const rows = async (A, t) => Number((await su.query(`select count(*)::int n from public."${A.prefix}__${t}"`)).rows[0].n);

    // ---------------------------------------------------------------- board
    const B = await make('mu-board', 'board-moderators');
    ok('board: compiled tables include a self-referencing comments.parent and SQL-keyword columns', /"parent" pg_catalog\.uuid references public\."mu_board__comments"/.test(B.compiled.sql) && B.compiled.sql.includes('"end" pg_catalog.date') && B.compiled.sql.includes('"user" pg_catalog.uuid'));
    {
      const alice = await person(B, '앨리스');
      const claim = await alice.db.membership.claimOwner(core.ownerCodeFor(stack.jwtSecret, B.prefix));
      ok('board: the creator claims the owner seat with the owner code', claim.ok, JSON.stringify(claim));
      const bob = await person(B, 'bob');
      const carol = await person(B, 'carol');
      ok('board: two members joined', bob.join.ok && carol.join.ok);
      const p1 = await bob.db.db.posts.insert({ title: '첫 글', end: '2026-12-31' });
      ok('board: a post without the optional rating (a range check on an optional column)', !p1.error, JSON.stringify(p1.error));
      const bad = await bob.db.db.posts.insert({ title: '별점 9', rating: 9 });
      ok('board: a rating outside 1..5 is refused', !!bad.error, JSON.stringify(bad.error));
      const c1 = await carol.db.db.comments.insert({ post_id: p1.data.id, body: '댓글' });
      const r1 = await bob.db.db.comments.insert({ post_id: p1.data.id, parent: c1.data && c1.data.id, body: '답글' });
      ok('board: a reply under another person\'s comment (comments.parent -> comments)', !c1.error && !r1.error && r1.data.parent === c1.data.id, JSON.stringify([c1.error, r1.error]));
      await bob.db.db.likes.insert({ post_id: p1.data.id });
      await carol.db.db.likes.insert({ post_id: p1.data.id });
      const dup = await carol.db.db.likes.insert({ post_id: p1.data.id });
      ok('board: one like per person (unique over the "user" column)', !!dup.error);
      const counts = await carol.db.derived.like_counts.list();
      const mine = (counts.data || []).find((x) => x.grp === p1.data.id);
      ok('board: the derived like count reads 2', !counts.error && mine && Number(mine.val) === 2, JSON.stringify(counts));
      const upd = await bob.db.db.posts.update(p1.data.id, { title: '고친 글' });
      ok('board: now_on_update fills edited_at on a change', !upd.error && !!upd.data.edited_at, JSON.stringify(upd.error));
      const hideEarly = await carol.db.db.posts.update(p1.data.id, { hidden: true });
      ok('board: a plain member cannot hide a post', !!hideEarly.error, JSON.stringify(hideEarly.error));
      const notOwner = await bob.db.membership.grantRole((await carol.db.auth.getUser()).id, 'moderator');
      ok('board: a member cannot hand out the moderator role', !notOwner.ok, JSON.stringify(notOwner));
      const grant = await alice.db.membership.grantRole((await carol.db.auth.getUser()).id, 'moderator');
      ok('board: the owner hands carol the moderator role', grant.ok, JSON.stringify(grant));
      fresh(carol);
      ok('board: carol now has the role', (await carol.db.membership.myRoles()).includes('moderator'));
      const hide = await carol.db.db.posts.update(p1.data.id, { hidden: true });
      ok('board: the moderator hides the post', !hide.error && hide.data.hidden === true, JSON.stringify(hide.error));
      const late = await carol.db.db.comments.insert({ post_id: p1.data.id, body: '숨긴 글에 댓글' });
      ok('board: no comments under a hidden post', !!late.error);
      const p2 = await bob.db.db.posts.insert({ title: '둘' });
      const p3 = await bob.db.db.posts.insert({ title: '셋' });
      const p4 = await bob.db.db.posts.insert({ title: '넷' });
      ok('board: limit 3 a day - the fourth post of the day is refused (limit_reached)', !p2.error && !p3.error && p4.error && p4.error.code === 'limit_reached', JSON.stringify(p4.error));
      ok('board: two limits on one table compiled into one trigger', (B.compiled.sql.match(/message = 'limit_reached'/g) || []).length === 2);
    }

    // ---------------------------------------------------------------- class (invite code)
    const K = await make('mu-class', 'class-invite');
    {
      const teacher = await person(K, '선생님');
      ok('class: joining without an invite code is refused', !teacher.join.ok && teacher.join.error === 'rejected', JSON.stringify(teacher.join));
      const claim = await teacher.db.membership.claimOwner(core.ownerCodeFor(stack.jwtSecret, K.prefix));
      ok('class: the creator still takes the owner seat with the owner code (no invite code needed)', claim.ok, JSON.stringify(claim));
      const n = await teacher.db.db.notices.insert({ body: '내일 소풍' });
      ok('class: the teacher posts a notice; posted_at is set by the server', !n.error && !!n.data.posted_at, JSON.stringify(n.error));
      const code = await teacher.db.membership.newInviteCode();
      ok('class: the teacher makes an invite code in the app', code.ok && /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code.code), JSON.stringify(code));
      const wrong = await person(K, '학생1', { code: 'AAAA-BBBB-CCCC' });
      ok('class: a wrong code is refused', !wrong.join.ok, JSON.stringify(wrong.join));
      const outsider = await wrong.db.db.notices.list();
      ok('class: an outsider reads nothing', (outsider.data || []).length === 0);
      const student = await person(K, '학생2', { code: code.code.toLowerCase() });
      ok('class: the right code (any case) lets the student in', student.join.ok, JSON.stringify(student.join));
      const read = await student.db.db.notices.list();
      ok('class: the student reads the notice', (read.data || []).length === 1);
      const studentCode = await student.db.membership.newInviteCode();
      ok('class: a student cannot make invite codes', !studentCode.ok);
    }

    // ---------------------------------------------------------------- market (participant, seller role, invariant)
    const M = await make('mu-market', 'market-deals');
    {
      const op = await person(M, '운영자');
      await op.db.membership.claimOwner(core.ownerCodeFor(stack.jwtSecret, M.prefix));
      const sam = await person(M, 'sam');
      const bea = await person(M, 'bea');
      const cat = await person(M, 'cat');
      const early = await sam.db.db.listings.insert({ title: '자전거', price: 50000, stock: 1 });
      ok('market: a member without the seller role cannot list', !!early.error);
      const g = await op.db.membership.grantRole((await sam.db.auth.getUser()).id, 'seller');
      fresh(sam);
      const l = await sam.db.db.listings.insert({ title: '자전거', price: 50000, stock: 1 });
      ok('market: the owner makes sam a seller, sam lists an item', g.ok && !l.error, JSON.stringify([g, l.error]));
      const d = await bea.db.db.deals.insert({ listing_id: l.data.id });
      ok('market: the buyer asks; seller and price are copied from the listing', !d.error && d.data.seller === (await sam.db.auth.getUser()).id && Number(d.data.price) === 50000, JSON.stringify(d.error));
      const seenBySeller = await sam.db.db.deals.list();
      const seenByOther = await cat.db.db.deals.list();
      ok('market: buyer AND seller see the deal, a third person does not', (seenBySeller.data || []).length === 1 && (seenByOther.data || []).length === 0);
      const second = await cat.db.db.deals.insert({ listing_id: l.data.id });
      ok('market: a second deal beyond the stock of 1 is refused at commit (invariant_violated)', second.error && second.error.code === 'invariant_violated', JSON.stringify(second.error));
      const acceptByBuyer = await bea.db.db.deals.update(d.data.id, { status: '수락' });
      ok('market: the buyer cannot accept (only a seller may)', !!acceptByBuyer.error);
      const accept = await sam.db.db.deals.update(d.data.id, { status: '수락' });
      ok('market: the seller accepts', !accept.error && accept.data.status === '수락', JSON.stringify(accept.error));
    }

    // ---------------------------------------------------------------- tools: reset owner, login method, remake data
    {
      const o = { databaseUrl: stack.env.APPS_DATABASE_URL, prefix: B.prefix, slug: 'mu-board', projectId: 'mu-board' };
      const r = await provision.resetOwner(o);
      const seat = (await su.query('select creator_id from public.app_builder_apps where app_prefix = $1', [B.prefix])).rows[0];
      ok('reset owner: the owner role is gone and the seat is empty', r.cleared && seat.creator_id === null);
      const dan = await person(B, 'dan');
      const again = await dan.db.membership.claimOwner(core.ownerCodeFor(stack.jwtSecret, B.prefix));
      ok('reset owner: the owner code works again (another account takes the seat)', again.ok, JSON.stringify(again));
      const other = await provision.resetOwner({ ...o, projectId: 'someone-else' }).then(() => 'done', (e) => e.code);
      ok('reset owner: refused for a project that does not own the prefix', other === 'not_this_project', String(other));
      const postsBefore = await rows(B, 'posts');
      await shared.changeLogin({ projectDir: B.dir, slug: 'mu-board', login: 'simple' });
      const m = (await su.query("select join_config->>'login' as m from public.app_builder_apps where app_prefix = $1", [B.prefix])).rows[0].m;
      ok('login method: changed alone (registry + schema.ts), rows untouched', m === 'simple' && (await rows(B, 'posts')) === postsBefore && /LOGIN_METHOD: LoginMethod = "simple"/.test(fs.readFileSync(path.join(B.dir, 'src/lib/data/schema.ts'), 'utf8')));
      const idNow = await open(B).db.auth.signInWithId('erin');
      ok('login method: the id login is now refused by the relay', !idNow.ok && idNow.error === 'not_allowed', JSON.stringify(idNow));
      await shared.changeLogin({ projectDir: B.dir, slug: 'mu-board', login: 'id' });

      // remake the board; the class and the market must not notice
      const before = { kNotices: await rows(K, 'notices'), mDeals: await rows(M, 'deals'), mListings: await rows(M, 'listings') };
      const kOids = (await su.query("select relname, oid::int8 from pg_class where relname like 'mu_class__%' or relname like 'mu_market__%' order by 1")).rows;
      const kMembers = Number((await su.query("select count(*)::int n from public.app_builder_app_users where app_prefix in ('mu_class','mu_market')")).rows[0].n);
      const verifyOf = (A) => su.query('select app_builder.verify_app($1) as v', [A.prefix]).then((x) => JSON.stringify(x.rows[0].v), (e) => `error ${e.message}`);
      const kVerifyBefore = await verifyOf(K);
      const bVerifyBefore = await verifyOf(B);
      const res = await shared.remakeData({ projectDir: B.dir, slug: 'mu-board' });
      ok('remake: the board is made again from its spec', res.tables.length === 3 && !res.changed, JSON.stringify(res));
      ok('remake: the board\'s rows, members and owner seat are gone', (await rows(B, 'posts')) === 0 && Number((await su.query('select count(*)::int n from public.app_builder_app_users where app_prefix = $1', [B.prefix])).rows[0].n) === 0);
      const kOidsAfter = (await su.query("select relname, oid::int8 from pg_class where relname like 'mu_class__%' or relname like 'mu_market__%' order by 1")).rows;
      ok('remake: the other apps\' tables are the very same objects (same OIDs)', JSON.stringify(kOids) === JSON.stringify(kOidsAfter) && kOids.length > 0);
      ok('remake: the other apps\' rows and members are untouched', (await rows(K, 'notices')) === before.kNotices && (await rows(M, 'deals')) === before.mDeals && (await rows(M, 'listings')) === before.mListings
        && Number((await su.query("select count(*)::int n from public.app_builder_app_users where app_prefix in ('mu_class','mu_market')")).rows[0].n) === kMembers);
      const kVerify = await verifyOf(K);
      const bVerify = await verifyOf(B);
      ok('remake: verify_app of another app gives exactly what it gave before', kVerify === kVerifyBefore, `${kVerifyBefore} -> ${kVerify}`.slice(0, 300));
      ok('remake: verify_app of the remade app gives what a fresh build gave', bVerify === bVerifyBefore, `${bVerifyBefore} -> ${bVerify}`.slice(0, 300));
      const back = await person(B, '앨리스');
      ok('remake: the built app (old credential) still signs in and joins', back.join.ok, JSON.stringify(back.join));
      const owner = await back.db.membership.claimOwner(core.ownerCodeFor(stack.jwtSecret, B.prefix));
      ok('remake: the owner seat can be taken again', owner.ok, JSON.stringify(owner));
      const p = await back.db.db.posts.insert({ title: '새 출발' });
      ok('remake: the remade tables work', !p.error, JSON.stringify(p.error));
      // a failing remake leaves everything as it was (one transaction)
      const broken = { ...B.compiled, sqlHead: `${B.compiled.sqlHead}\nselect 1/0;` };
      const failed = await provision.reprovision({ ...o, compiled: broken }).then(() => 'done', (e) => e.code || e.message);
      ok('remake: a failure half way rolls back - the board keeps its row', failed !== 'done' && (await rows(B, 'posts')) === 1, String(failed));
      const wrongApp = await provision.reprovision({ ...o, compiled: K.compiled }).then(() => 'done', (e) => e.code);
      ok('remake: a compiled spec of another app is refused', wrongApp === 'app_mismatch', String(wrongApp));
      // a modify that needed new data is remembered for the remake
      shared.notePendingDataChange(B.dir, '글에 사진 링크 칸을 추가해 줘');
      ok('modify -> remake: the noted change waits in pending-data-change.json', JSON.parse(fs.readFileSync(path.join(B.dir, 'supabase', 'pending-data-change.json'), 'utf8')).requests.length === 1);
      fs.rmSync(path.join(B.dir, 'supabase', 'pending-data-change.json'));
      ok('modify: SQL of comments only is not a data change', !shared.hasSqlStatements('-- nothing\n/* here */ ;') && shared.hasSqlStatements('alter table x add column y text'));
    }

    // ---------------------------------------------------------------- relay: the development switch and truthful errors
    {
      ok('dev switch: on in development', core.devMode({ APP_BUILDER_DEV_MODE: 'on', NODE_ENV: 'development' }) === true);
      ok('dev switch: off without NODE_ENV (fail closed)', core.devMode({ APP_BUILDER_DEV_MODE: 'on' }) === false);
      ok('dev switch: off with NODE_ENV=test', core.devMode({ APP_BUILDER_DEV_MODE: 'on', NODE_ENV: 'test' }) === false);
      ok('dev switch: off with a value other than "on"', core.devMode({ APP_BUILDER_DEV_MODE: 'true', NODE_ENV: 'development' }) === false);
      ok('dev switch: refused with NODE_ENV=production', core.devMode({ APP_BUILDER_DEV_MODE: 'on', NODE_ENV: 'production' }) === false);
      ok('dev switch: refused on Cloud Run (K_SERVICE)', core.devMode({ APP_BUILDER_DEV_MODE: 'on', NODE_ENV: 'development', K_SERVICE: 'relay' }) === false);
      ok('dev switch: the owner code does not expire (one code, not the day\'s)', core.ownerCodeFor(stack.jwtSecret, 'x') !== (process.env.APP_BUILDER_DEV_MODE = 'off', core.ownerCodeFor(stack.jwtSecret, 'x')));
      process.env.APP_BUILDER_DEV_MODE = 'on';
      // two e-mail-login apps; one confirmed address (the stand-in confirms at once)
      const E1 = await make('mu-mail-one', 'class-invite', 'email');
      const E2 = await make('mu-mail-two', 'class-invite', 'email');
      const mail = `t-${Date.now()}@example.com`;
      const pw = 'pw-multi-12345';
      const a = open(E1);
      const up = await a.db.auth.signUp(mail, pw);
      ok('relay: sign-up in the first e-mail app binds the address there', up.ok && up.signedIn, JSON.stringify(up));
      process.env.APP_BUILDER_DEV_MODE = 'off';
      const off = await open(E2).db.auth.signIn(mail, pw);
      ok('relay (switch off): the address used by another app is told so (email_unavailable), not "wrong password"', !off.ok && off.error === 'email_unavailable', JSON.stringify(off));
      const wrongPw = await open(E2).db.auth.signIn(mail, 'not-the-password');
      ok('relay (switch off): a wrong password stays bad_login (nothing about the address leaks)', wrongPw.error === 'bad_login', JSON.stringify(wrongPw));
      process.env.APP_BUILDER_DEV_MODE = 'on';
      const on = await open(E2).db.auth.signIn(mail, pw);
      ok('relay (switch on): the same test address works in a second test app', on.ok, JSON.stringify(on));
      const bound = (await su.query('select home_app from app_builder.accounts a join auth.users u on u.id = a.user_id where lower(u.email) = $1', [mail])).rows;
      ok('relay (switch on): it stays bound to its first app only', bound.length === 1 && bound[0].home_app === E1.prefix, JSON.stringify(bound));
      // an account without the relay's sign-up mark (an older private app's) is never bound, switch or not
      await su.query("insert into auth.users (id, email, email_confirmed_at) values (gen_random_uuid(), 'old@example.com', now())");
      const check = await core.accountCheck({ query: (t, v) => su.query(t, v) }, E2.prefix, (await su.query("select id from auth.users where email = 'old@example.com'")).rows[0].id, { user: { user_metadata: {}, app_metadata: {} } });
      ok('relay (switch on): an account without the relay sign-up mark is still refused', check === 'account_not_from_relay', String(check));
      const first = await core.accountCheck({ query: (t, v) => su.query(t, v) }, E2.prefix, '00000000-0000-0000-0000-000000000000', { user: { user_metadata: {}, app_metadata: { app_builder_home: E1.prefix } } });
      ok('relay (switch on): an account the relay made for another app (home mark) is still refused', first === 'account_in_other_app', String(first));
      // I1: the sign-up mark (and a simple sign-up's typed id) live in app_metadata, which only the admin API writes
      const tok = await fetch(`${stack.url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: stack.anonKey, 'content-type': 'application/json' }, body: JSON.stringify({ email: mail, password: pw }) }).then((r) => r.json());
      ok('relay: an e-mail sign-up gets the sign-up mark in app_metadata (admin API), not only in user_metadata', tok.user && tok.user.app_metadata && tok.user.app_metadata.app_builder_relay === true, JSON.stringify(tok.user && tok.user.app_metadata));
      // the holder rewrites user_metadata with their own token (GoTrue PUT /user): it never reaches app_metadata
      const oldId = (await su.query("select id from auth.users where email = 'old@example.com'")).rows[0].id;
      const forged = await core.accountCheck({ query: (t, v) => su.query(t, v) }, E2.prefix, oldId, { user: { created_at: '2027-01-01T00:00:00Z', user_metadata: { app_builder_relay: true }, app_metadata: {} } });
      ok('relay: a newer account with the mark forged into user_metadata only is refused', forged === 'account_not_from_relay', String(forged));
      ok('relay: an account from before the move keeps its user_metadata mark (existing test accounts still work)', core.accountMark({ created_at: '2026-12-01T00:00:00Z', user_metadata: { app_builder_relay: true }, app_metadata: {} }, 'app_builder_relay') === true);
      ok('relay: the shown id of a newer account comes from app_metadata only', core.accountMark({ created_at: '2027-01-01T00:00:00Z', user_metadata: { login: 'boss' }, app_metadata: {} }, 'login') === undefined
        && core.accountMark({ created_at: '2027-01-01T00:00:00Z', user_metadata: { login: 'boss' }, app_metadata: { login: 'me' } }, 'login') === 'me');
      const put = await fetch(`${stack.url}/auth/v1/user`, { method: 'PUT', headers: { apikey: stack.anonKey, authorization: `Bearer ${tok.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ data: { app_builder_home: 'someone_else', app_builder_relay: false } }) }).then((r) => r.json());
      ok('stand-in: the holder\'s own update changes user_metadata only, never app_metadata (as GoTrue)', put.app_metadata && put.app_metadata.app_builder_relay === true && put.app_metadata.app_builder_home === undefined, JSON.stringify(put.app_metadata));
    }
  } finally {
    await su.end().catch(() => {});
    await stack.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
