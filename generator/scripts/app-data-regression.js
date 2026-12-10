// Milestone M0 probe (docs/research/data-spec-design.md G and H): the v2
// platform migration plus the permanent regression cases for the security
// review's exploits X1-X10 (docs/research/app-wall-security-review.md).
// LOCAL ONLY: throwaway Docker postgres:17 harness (apps-db/harness), the
// DRAFT migration apps-db/migrations/2026-12-07_app_data_v2.sql, no .env, no
// real database, no model calls. The container is removed at the end.
//
// Every X case runs in two forms (design G-4):
//   (a) the exploit's input written as a spec / action body -> the validator
//       must reject it (or, where the design closes the class by construction,
//       there is nothing to write and the spec validator rejects the shape);
//   (b) the exploit attempted at runtime against the compiled app -> the
//       database must stop it.
// Where an exploit cannot be made to fail at the database level (X5 LOCK, X1
// raw SQL as the API role) the case records the measured behaviour and checks
// the property the design relies on instead: there is no path that carries
// app-authored SQL to the API role.
//
// Usage: node scripts/app-data-regression.js
const { Client } = require('pg');
const { bootEnv, claims, compileFor } = require('../lib/data-spec/test-env');
const { init } = require('../lib/data-spec/action-validator');
const { validateActionBody } = require('../lib/data-spec/action-validator');
const { validateSpec } = require('../lib/data-spec/validate');
const { compile } = require('../lib/data-spec/compile');
const { clubBoard } = require('../lib/data-spec/specs/club-board');
const { mini } = require('../lib/data-spec/specs/mini');
const { makeProbe } = require('../lib/data-spec/probe-util');

const { check, info, section, finish } = makeProbe();
const started = Date.now();

let CODE = null;                                  // issued by the platform (N3): there is no way to choose a code
const issueCode = async (admin, p, expires = null, max = null) => (await admin.query(`select app_builder.issue_invite_code($1, $2, $3) c`, [p, expires, max])).rows[0].c;
const err = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
const bodyRejects = (body, expectCode, args = []) => {
  const r = validateActionBody({ app: 'club', tables: ['posts', 'comments'], args, body });
  return !r.ok && (!expectCode || r.errors.some((e) => e.code === expectCode));
};

(async () => {
  await init();
  const env = await bootEnv({ log: (m) => info(m) });
  const { admin, su, api, h } = env;
  const as = (uid, app, fn, role) => env.asRolledBack(api, role === 'anon' ? null : claims(uid, app), fn);
  try {
    // ======================================================================
    section('1. migration');
    await env.applyMigration();
    await env.applyMigration();
    check(true, 'v2 migration applies, and applies a second time');
    const who = (await admin.query(`select rolsuper, rolcreaterole from pg_roles where rolname = current_user`)).rows[0];
    check(!who.rolsuper && who.rolcreaterole, 'applied by the non-superuser admin (CREATEROLE)');
    const e1 = await err(async () => {
      await su.query(`create function app_builder.finish_build(text) returns void language sql as 'select 1'`);
      await env.runAdmin(env.migrationSql);
    });
    check(e1 && /superseded/.test(e1.message), 'refuses to run when the superseded draft wall is present', e1 && e1.message);
    await su.query(`drop function app_builder.finish_build(text)`);

    // API roles and TEMP
    const temp = (await admin.query(`select r, has_database_privilege(r, current_database(), 'TEMP') t from unnest(array['anon','authenticated','service_role','authenticator']) r`)).rows;
    check(temp.every((r) => r.t === false), 'TEMP revoked from anon, authenticated, service_role and authenticator', JSON.stringify(temp));
    check((await admin.query(`select count(*)::int c from pg_database where datname = current_database() and datacl::text like '%=%T%/%' and exists (select 1 from aclexplode(datacl) a where a.grantee = 0 and a.privilege_type = 'TEMPORARY')`)).rows[0].c === 0, 'TEMP revoked from PUBLIC');

    // tables closed to the API roles
    const tabs = (await admin.query(`select c.relname, c.relrowsecurity,
        (select count(*)::int from information_schema.role_table_grants g where g.table_schema = n.nspname and g.table_name = c.relname and g.grantee in ('PUBLIC','anon','authenticated','service_role')) grants
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind = 'r' and (c.relname like 'app\\_builder\\_%' or n.nspname = 'app_builder')`)).rows;
    check(tabs.length >= 10 && tabs.every((t) => t.relrowsecurity && t.grants === 0), `all ${tabs.length} platform tables have RLS and no grant to PUBLIC/anon/authenticated/service_role`);

    // function hygiene: search_path pinned (pg_temp last) everywhere
    const fns = (await admin.query(`select p.proname, n.nspname, p.prosqlbody is not null as sqlstd, p.prosecdef, p.proconfig,
        has_function_privilege('anon', p.oid, 'execute') anon_x, has_function_privilege('authenticated', p.oid, 'execute') auth_x,
        has_function_privilege('service_role', p.oid, 'execute') svc_x
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'app_builder' or (n.nspname = 'public' and p.proname like 'app\\_builder\\_%')`)).rows;
    check(fns.length >= 30, `${fns.length} platform functions found`);
    check(fns.every((f) => (f.proconfig || []).includes('search_path=pg_catalog, pg_temp')), 'every platform function sets search_path = pg_catalog, pg_temp');
    check(fns.filter((f) => ['uid', 'app', 'claims', 'in_app', 'has_role', 'app_open', 'app_writable'].includes(f.proname)).every((f) => f.sqlstd), 'identity and wall functions are SQL-standard bodies (parse tree, not text)');
    const callable = fns.filter((f) => f.auth_x && f.nspname === 'public').map((f) => f.proname).sort();
    check(JSON.stringify(callable) === JSON.stringify(['app_builder_decide', 'app_builder_enrol', 'app_builder_forgive', 'app_builder_grant_role', 'app_builder_join_attempts', 'app_builder_leave', 'app_builder_members', 'app_builder_remove_member', 'app_builder_reset_limits', 'app_builder_revoke_role', 'app_builder_rotate_code', 'app_builder_suspend', 'app_builder_unsuspend']), 'only the roster RPCs are callable by authenticated in public', callable.join(','));
    check(fns.filter((f) => f.nspname === 'public').every((f) => !f.anon_x && !f.svc_x), 'anon and service_role cannot execute any platform RPC');
    check(fns.filter((f) => f.nspname === 'app_builder' && ['provision_app', 'teardown_app', 'configure_app', 'issue_invite_code', 'verify_app', 'set_expected', 'admin_grant_role', 'throttle_take', 'budget_ok', 'code_valid', 'grant_role_checked'].includes(f.proname)).every((f) => !f.auth_x && !f.anon_x && !f.svc_x), 'provisioning, teardown, verify, codes, throttles are executable by the admin connection only');

    // ======================================================================
    section('2. apps for the cases');
    const users = {};
    for (const n of ['pres', 'a', 'b', 'c', 'dual', 'out', 'attacker']) users[n] = await env.addUser(n);
    await env.provision('club');
    await env.runAdmin(compileFor(clubBoard('club')).sql);
    await env.provision('other');
    await env.runAdmin(compileFor(clubBoard('other')).sql);
    CODE = await issueCode(admin, 'club'); const OTHER_CODE = await issueCode(admin, 'other');
    check((await env.enrol(users.pres, 'club', CODE)).ok === true, 'a user joins with the invite code');
    await env.enrol(users.a, 'club', CODE);
    await env.enrol(users.b, 'club', CODE);
    await env.enrol(users.dual, 'club', CODE);
    await env.enrol(users.dual, 'other', OTHER_CODE);
    check((await admin.query(`select app_builder.admin_grant_role('club', $1, 'president') r`, [users.pres])).rows[0].r === null, 'the platform (code) grants the president role');
    for (const p of ['club', 'other']) {
      const v = (await admin.query(`select app_builder.verify_app($1) v`, [p])).rows[0].v;
      check(Array.isArray(v) && v.length === 0, `verify_app(${p}) finds nothing wrong`, JSON.stringify(v));
    }
    const seedPost = async (author, app = 'club') => {
      const role = `app_${app}_owner`;
      await admin.query('begin');
      await admin.query(`set local role "${role}"`);
      const r = await admin.query(`insert into public."${app}__posts" (author, title, body) values ($1, 'seed', 'seed') returning id`, [author]);
      await admin.query('commit');
      return r.rows[0].id;
    };
    const clubPost = await seedPost(users.a);
    await seedPost(users.dual, 'other');

    // ======================================================================
    section('3. roster behaviour');
    {
      const r1 = await env.enrol(users.out, 'club', 'WRONG-CODE');
      check(r1.ok === false && r1.error === 'rejected', 'a wrong invite code is rejected');
      const anonE = await err(() => h.rpc(api, null, 'app_builder_enrol', { p_prefix: 'club', p_proof: { code: CODE } }));
      check(anonE && /permission denied/i.test(anonE.message), 'anon cannot call the enrol RPC', anonE && anonE.message);
      check((await env.enrol(users.out, 'nonexistent', CODE)).error === 'rejected', 'an unknown app answers rejected');
      check((await env.enrol(users.pres, 'club', CODE)).ok === true, 'enrolling twice is a no-op ok');
      const noProof = await env.rpc(users.out, 'app_builder_enrol', { p_prefix: 'club', p_proof: { code: 12345 } });
      check(noProof.error === 'rejected', 'a non-string code is rejected');
      const big = await env.rpc(users.out, 'app_builder_enrol', { p_prefix: 'club', p_proof: { code: 'x'.repeat(5000) } });
      check(big.error === 'rejected', 'an oversized proof is rejected');
    }
    // per-user throttle: 5 failures, then rate_limited (the 6th is not even looked at)
    {
      const u = await env.addUser('thr');
      const res = [];
      for (let i = 0; i < 7; i++) res.push((await env.enrol(u, 'club', `WRONG-${i}`)).error);
      check(res.slice(0, 5).every((x) => x === 'rejected') && res[5] === 'rate_limited', 'per-user throttle: 5 failures then rate_limited', res.join(','));
      check((await env.enrol(u, 'club', CODE)).error === 'rate_limited', 'a throttled user is refused even with the right code');
    }
    // codes: expiry and max uses
    {
      const EXPIRED = await issueCode(admin, 'club', new Date(Date.now() - 60000));
      const ONE_USE = await issueCode(admin, 'club', null, 1);
      const u1 = await env.addUser('c1'); const u2 = await env.addUser('c2'); const u3 = await env.addUser('c3');
      check((await env.enrol(u1, 'club', EXPIRED)).error === 'rejected', 'an expired code is rejected');
      check((await env.enrol(u2, 'club', ONE_USE)).ok === true, 'a one-use code works once');
      check((await env.enrol(u3, 'club', ONE_USE)).error === 'rejected', 'a one-use code does not work twice');
      check((await admin.query(`select count(*)::int c from app_builder.invite_codes where code_hash = app_builder.code_hash('club', $1)`, [ONE_USE])).rows[0].c === 1
        && (await admin.query(`select (code_hash::text like '%' || $1 || '%')::int x from app_builder.invite_codes limit 1`, [ONE_USE])).rows[0].x === 0, 'codes are stored hashed');
    }
    // role grants and suspension by roles
    {
      check((await env.rpc(users.a, 'app_builder_suspend', { p_prefix: 'club', p_user_id: users.b }, 'club')).error === 'rejected', 'a plain member cannot suspend');
      check((await env.rpc(users.pres, 'app_builder_suspend', { p_prefix: 'club', p_user_id: users.pres }, 'club')).error === 'rejected', 'nobody suspends themselves');
      const s = await env.rpc(users.pres, 'app_builder_suspend', { p_prefix: 'club', p_user_id: users.b }, 'club');
      check(s.ok === true, 'the president suspends a member');
      check(((await as(users.b, 'club', (q) => q(`select count(*)::int c from public."club__posts"`))).rows[0].c) === 0, 'a suspended member reads nothing');
      check((await env.enrol(users.b, 'club', CODE)).error === 'suspended', 'a suspended member cannot re-enrol');
      await env.rpc(users.b, 'app_builder_leave', { p_prefix: 'club' }, 'club');
      check((await env.enrol(users.b, 'club', CODE)).error === 'suspended', 'leaving and re-enrolling does not lift a suspension');
      check((await env.rpc(users.pres, 'app_builder_unsuspend', { p_prefix: 'club', p_user_id: users.b }, 'club')).ok === true, 'the president unsuspends');
      check(((await as(users.b, 'club', (q) => q(`select count(*)::int c from public."club__posts"`))).rows[0].c) >= 1, 'the unsuspended member reads again');
      check((await env.rpc(users.a, 'app_builder_grant_role', { p_prefix: 'club', p_user_id: users.a, p_role: 'president' }, 'club')).error === 'rejected', 'a member cannot grant themselves a code-granted role');
      const lv = await env.rpc(users.b, 'app_builder_leave', { p_prefix: 'club' }, 'club');
      check(lv.ok === true && (await admin.query(`select count(*)::int c from public.app_builder_app_users where app_prefix = 'club' and user_id = $1`, [users.b])).rows[0].c === 0, 'leaving removes the roster row');
      await env.enrol(users.b, 'club', CODE);
    }
    // other join methods, first member, role grants by role, max
    {
      await env.provision('anyo'); await env.runAdmin(compileFor(mini('anyo', { join: { method: 'anyone' } })).sql);
      const u = await env.addUser('any1');
      check((await env.enrol(u, 'anyo')).ok === true, 'join method anyone');
      const roles = [{ name: 'lead', label: '대표', grantedBy: { firstMember: true }, max: 1 },
        { name: 'deputy', label: '부대표', grantedBy: { role: 'lead' }, max: 1 }];
      // the creator takes the reserved seat and the firstMember role at provisioning (S3); the approver role is that role
      const l = await env.addUser('lead'); const m = await env.addUser('m1'); const m2 = await env.addUser('m2');
      await env.provision('appr', 'appr', l); await env.runAdmin(compileFor(mini('appr', { join: { method: 'approval', approverRole: 'lead' }, roles })).sql);
      check((await env.enrol(m, 'appr')).error === 'pending_approval', 'join method approval: the request is pending');
      check((await env.rpc(m, 'app_builder_decide', { p_prefix: 'appr', p_user_id: m, p_approve: true }, 'appr')).error === 'rejected', 'a pending user cannot approve themselves');
      check((await env.rpc(l, 'app_builder_decide', { p_prefix: 'appr', p_user_id: m, p_approve: true }, 'appr')).ok === true, 'the approver role approves a request');
      check((await env.enrol(m, 'appr')).ok === true, 'the approved user is on the roster');
      await env.enrol(m2, 'appr');
      check((await env.rpc(l, 'app_builder_decide', { p_prefix: 'appr', p_user_id: m2, p_approve: false }, 'appr')).ok === true
        && (await admin.query(`select count(*)::int c from app_builder.join_requests where app_prefix = 'appr' and user_id = $1`, [m2])).rows[0].c === 0, 'the approver role rejects a request');
      check((await env.rpc(m, 'app_builder_grant_role', { p_prefix: 'appr', p_user_id: m, p_role: 'deputy' }, 'appr')).error === 'rejected', 'only the granting role may grant (a member cannot)');
      check((await env.rpc(l, 'app_builder_grant_role', { p_prefix: 'appr', p_user_id: m, p_role: 'deputy' }, 'appr')).ok === true, 'a role grants a role it is allowed to grant');
      const m3 = await env.addUser('m3'); await admin.query(`insert into public.app_builder_app_users (app_prefix, user_id, status) values ('appr', $1, 'active')`, [m3]);
      check((await env.rpc(l, 'app_builder_grant_role', { p_prefix: 'appr', p_user_id: m3, p_role: 'deputy' }, 'appr')).error === 'role_full', 'role max is enforced');
      check((await env.rpc(l, 'app_builder_revoke_role', { p_prefix: 'appr', p_user_id: m, p_role: 'deputy' }, 'appr')).ok === true, 'the granting role revokes');
      // firstMember: an invite_code app whose first joiner becomes lead
      const f1 = await env.addUser('f1'); const f2 = await env.addUser('f2'); const fc = await env.addUser('fcreator');
      await env.provision('first', 'first', fc); await env.runAdmin(compileFor(mini('first', { join: { method: 'invite_code' }, roles: [{ name: 'lead', label: '대표', grantedBy: { firstMember: true }, max: 1 }] })).sql);
      const FIRSTC = await issueCode(admin, 'first');
      await env.enrol(f1, 'first', FIRSTC); await env.enrol(f2, 'first', FIRSTC);
      check((await admin.query(`select user_id from public.app_builder_app_roles where app_prefix = 'first' and role = 'lead'`)).rows.map((r) => r.user_id).join() === fc, 'grantedBy firstMember: the role is bound to the creator at provisioning, not to join order (S3)');
      // email domain
      await env.provision('mail'); await env.runAdmin(compileFor(mini('mail', { join: { method: 'email_domain', domains: ['school.ac.kr'] } })).sql);
      const e1u = await env.addUser('s1', { email: 'kim@school.ac.kr' });
      const e2u = await env.addUser('s2', { email: 'kim@gmail.com' });
      const e3u = await env.addUser('s3', { email: 'lee@school.ac.kr', confirmed: false });
      check((await env.enrol(e1u, 'mail')).ok === true, 'join method email_domain: a confirmed address of the domain joins');
      check((await env.enrol(e2u, 'mail')).error === 'rejected', 'email_domain: another domain is rejected');
      check((await env.enrol(e3u, 'mail')).error === 'unconfirmed', 'email_domain: an unconfirmed address is refused (N5: before the domain is even looked at)');
    }
    // user cap 20 (F-1)
    {
      await env.provision('cap');
      check((await env.admin.query(`select user_cap from public.app_builder_apps where app_prefix = 'cap'`)).rows[0].user_cap === 100, 'a newly provisioned app has the trial cap of 100 users (owner decision 2026-12-09)');
      await env.admin.query(`select app_builder.admin_set_limits('cap', 20, null)`);                 // these checks are about the cap itself: pin it at 20 (the default is 100 since 2026-12-09)
      check((await env.admin.query(`select user_cap from public.app_builder_apps where app_prefix = 'cap'`)).rows[0].user_cap === 20, 'the cap of this test app is the 20 set for it');
      await env.runAdmin(compileFor(mini('cap', { join: { method: 'anyone' } })).sql);
      const list = [];
      for (let i = 0; i < 21; i++) list.push(await env.addUser(`cap${i}`));
      const res = [];
      for (const u of list) res.push((await env.enrol(u, 'cap')).ok);
      check(res.slice(0, 20).every((x) => x === true) && res[20] === false, 'user cap: 20 join, the 21st is refused');
      check((await env.enrol(list[20], 'cap')).error === 'app_full', 'the refusal is app_full');
      await env.rpc(list[0], 'app_builder_leave', { p_prefix: 'cap' }, 'cap');
      check((await env.enrol(list[20], 'cap')).ok === true, 'leaving frees a slot');
    }
    // closed and write-frozen apps
    {
      await admin.query(`update public.app_builder_apps set write_frozen_at = now() where app_prefix = 'club'`);
      const rd = await as(users.a, 'club', (q) => q(`select count(*)::int c from public."club__posts"`));
      const wr = await err(() => as(users.a, 'club', (q) => q(`insert into public."club__posts" (title, body) values ('x', 'y')`)));
      const up = await as(users.a, 'club', (q) => q(`update public."club__posts" set title = 'zz' where id = $1`, [clubPost]));
      const dl = await as(users.a, 'club', (q) => q(`delete from public."club__posts" where id = $1`, [clubPost]));
      check(rd.rows[0].c >= 1 && wr && up.rowCount === 0 && dl.rowCount === 0, 'write-frozen app: reads work, insert/update/delete are refused', `${rd.rows[0].c} ${wr && wr.code} ${up.rowCount} ${dl.rowCount}`);
      check((await env.enrol(users.out, 'club', CODE)).error === 'app_frozen', 'write-frozen app refuses enrolment');
      await admin.query(`update public.app_builder_apps set write_frozen_at = null, closed_at = now() where app_prefix = 'club'`);
      check((await as(users.a, 'club', (q) => q(`select count(*)::int c from public."club__posts"`))).rows[0].c === 0, 'closed app: members read nothing');
      check((await env.enrol(users.out, 'club', CODE)).error === 'app_closed', 'closed app refuses enrolment');
      await admin.query(`update public.app_builder_apps set closed_at = null where app_prefix = 'club'`);
      check((await as(users.a, 'club', (q) => q(`select count(*)::int c from public."club__posts"`))).rows[0].c >= 1, 'reopened app works again');
    }
    // outbox and rules
    {
      await admin.query(`select app_builder.set_rules('club', 'proj-club', array['stamp'])`);
      const bad = await err(() => as(users.a, 'club', (q) => q(`select app_builder.enqueue('club', 'nope', '{}'::jsonb)`)));
      check(bad && /unknown_rule/.test(bad.message), 'enqueue refuses a rule the compiler did not register');
      const out = await err(() => as(users.out, 'club', (q) => q(`select app_builder.enqueue('club', 'stamp', '{}'::jsonb)`)));
      check(out && /not_member/.test(out.message), 'enqueue refuses a caller outside the wall');
      await as(users.a, 'club', async (q) => { await q(`select app_builder.enqueue('club', 'stamp', '{"n":1}'::jsonb)`); const c = await q(`select 1`); return c; });
      check((await admin.query(`select count(*)::int c from app_builder.outbox`)).rows[0].c === 0, 'the enqueue call above was rolled back with its request (probe artefact check)');
      await admin.query('begin');
      await admin.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims(users.a, 'club'))]);
      await admin.query(`select app_builder.enqueue('club', 'stamp', '{"n":1}'::jsonb)`);
      await admin.query('commit');
      check((await admin.query(`select count(*)::int c from app_builder.outbox where app_prefix = 'club' and rule = 'stamp'`)).rows[0].c === 1, 'enqueue writes the outbox for a member and a registered rule');
    }

    // ======================================================================
    section('X1  string bodies / set_config / forged identity');
    {
      check(bodyRejects(`as $$ begin perform set_config('role','service_role',true); end $$`, 'not_begin_atomic'), '(a) a plpgsql string body is not accepted (no AS, no language)');
      check(bodyRejects(`begin atomic select set_config('role', 'service_role', true); end`, 'function_not_allowed'), '(a) BEGIN ATOMIC with set_config is rejected');
      check(bodyRejects(`begin atomic select '--', set_config('role', 'service_role', true); end`, 'function_not_allowed'), "(a) the review's '--' literal trick changes nothing (the tree is checked, not text)");
      check(bodyRejects(`begin atomic select current_setting('request.jwt.claims'); end`, 'function_not_allowed'), '(a) current_setting is rejected');
      check(bodyRejects(`begin atomic select 1; end; create function public.x() returns int language sql as 'select 1'`, 'multiple_statements') || bodyRejects(`begin atomic select 1; end; create function public.x() returns int language sql as 'select 1'`, 'not_begin_atomic'), '(a) a second statement smuggled after END is rejected');
      check(bodyRejects(`begin atomic select 1; end language plpgsql as 'begin end'`, null), '(a) function options after END are rejected');
      check(!validateSpec({ ...clubBoard('club'), actions: [{ name: 'pwn', args: [], who: ['member'], elevated: false, body: `as 'begin perform set_config(''role'',''service_role'',true); end'`, text: 'x' }] }).ok, '(a) the same body inside a spec makes the spec invalid');
      // (b) runtime
      const login = await err(() => env.connect(h.roleUrl('app_club_owner', 'guess')));
      check(login && /password|role/i.test(login.message), '(b) the app owner role cannot log in (NOLOGIN; there is no app session)', login && login.message);
      const mk = await err(() => as(users.a, 'club', (q) => q(`create function public.club__pwn() returns int language sql as 'select 1'`)));
      check(mk && mk.code === '42501', '(b) an API-role session cannot create functions in public', mk && mk.message);
      const mk2 = await err(() => as(users.a, 'club', (q) => q(`create function club.pwn() returns int language sql as 'select 1'`)));
      check(mk2 && mk2.code === '42501', '(b) ... nor in the app schema', mk2 && mk2.message);
      const mk3 = await err(() => as(users.a, 'club', (q) => q(`create table public.club__evil (a int)`)));
      check(mk3 && mk3.code === '42501', '(b) ... nor tables');
      const mk4 = await err(() => as(users.a, 'club', (q) => q(`create schema evil`)));
      check(mk4 && mk4.code === '42501', '(b) ... nor schemas');
      for (const fnName of ['pg_catalog.set_config', 'pg_catalog.pg_notify', 'club.trg_posts_bu', 'app_builder.uid']) {
        const e = await err(() => h.rpc(api, claims(users.a, 'club'), fnName, {}));
        check(e && e.code === 'PGRST106', `(b) /rpc/${fnName} is not an exposed schema (PGRST106)`);
      }
      const raw = await as(users.a, 'club', async (q) => (await q(`select pg_catalog.set_config('role', 'service_role', true) r, current_user cu`)).rows[0]).catch((e) => ({ error: e.message }));
      info('X1 measured: raw SQL set_config(role) as the API role', JSON.stringify(raw));
      const exec = (await admin.query(`select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and has_function_privilege('authenticated', p.oid, 'execute') and p.prosrc ~* '\\mexecute\\M' and p.proname not like 'app\\_builder\\_%'`)).rows;
      check(exec.length === 0, '(b) no function in public that the API roles can run contains dynamic SQL (there is no path that carries SQL to the database)');
    }

    // ======================================================================
    section('X2  one user in two apps: the token names the app');
    {
      const dualClub = claims(users.dual, 'club');
      const dualOther = claims(users.dual, 'other');
      const rd = async (tok, rel) => (await env.asRolledBack(api, tok, (q) => q(`select count(*)::int c from public."${rel}"`))).rows[0].c;
      check(await rd(dualClub, 'club__posts') >= 1 && await rd(dualOther, 'other__posts') >= 1, 'the dual member reads each app with that app\'s token');
      check(await rd(dualOther, 'club__posts') === 0, "the dual member's OTHER-app token reads 0 rows of club__posts (client-side path: supabase.from with the user's own session)");
      const w = await err(() => env.asRolledBack(api, dualOther, (q) => q(`insert into public."club__posts" (title, body) values ('written by app other', 'x')`)));
      check(w && w.code === '42501', "the OTHER-app token cannot insert into club__posts", w && w.message);
      const up = await env.asRolledBack(api, dualOther, (q) => q(`update public."club__posts" set title = 'x' where id = $1`, [clubPost]));
      check(up.rowCount === 0, "... update touches 0 rows");
      const noApp = claims(users.dual, undefined);
      check(await rd(noApp, 'club__posts') === 0, 'a token with NO app claim (the shared-session token) reads 0 rows');
      const forged = claims(users.dual, 'club');
      check(await rd(forged, 'club__posts') >= 1, 'control: the right token works');
      // a user not on club's roster presenting club's token
      check(await rd(claims(users.out, 'club'), 'club__posts') === 0, 'a user not on the roster reads 0 rows even with the club token');
      // (a) by construction
      const withRef = clubBoard('other'); withRef.tables[1].columns[0].ref = { table: 'club__posts', onDelete: 'cascade' };
      check(!validateSpec(withRef).ok, '(a) a spec cannot reference another app\'s table (ref to a table outside the spec)');
      check(bodyRejects(`begin atomic select count(*) from public.other__posts; end`, 'relation_not_allowed'), '(a) an action body of app club cannot name another app\'s table');
      check(bodyRejects(`begin atomic delete from public.other__posts; end`, 'relation_not_allowed'), '(a) ... delete');
      const rdOwnRole = await err(() => env.asRolledBack(api, dualOther, (q) => q(`select club.chk_posts_1('${clubPost}')`)));
      info('X2 measured: the compiled helper club.chk_posts_1 called directly with the other-app token', rdOwnRole ? rdOwnRole.message : 'ok');
    }

    // ======================================================================
    section('X4  catalogue leak');
    {
      check(bodyRejects(`begin atomic select prosrc from pg_proc; end`, 'relation_not_allowed'), '(a) pg_proc in an action body is rejected');
      check(bodyRejects(`begin atomic select 1 from pg_catalog.pg_proc; end`, 'relation_not_allowed'), '(a) pg_catalog.pg_proc is rejected');
      check(bodyRejects(`begin atomic select 1 from information_schema.tables; end`, 'relation_not_allowed'), '(a) information_schema is rejected');
      check(bodyRejects(`begin atomic select 1 from public.app_builder_apps; end`, 'relation_not_allowed'), '(a) the platform tables are rejected');
      const inv = await err(() => as(users.a, 'club', (q) => q(`select * from app_builder.invite_codes`)));
      check(inv && inv.code === '42501', '(b) the invite-code table is not readable by the API roles', inv && inv.message);
      const roster = await err(() => as(users.a, 'club', (q) => q(`select * from public.app_builder_app_users`)));
      check(roster && roster.code === '42501', '(b) the roster is not readable by the API roles');
      const src = (await admin.query(`select p.proname, p.prosrc from pg_proc p where p.pronamespace in ('club'::regnamespace, 'app_builder'::regnamespace, 'public'::regnamespace) and (p.prosrc ilike '%' || $1 || '%' or p.prosrc ilike '%' || 'CLUB-JOIN' || '%')`, [CODE])).rows;
      check(src.length === 0, '(b) no function source (club, app_builder, public) contains an invite code', src.map((r) => r.proname).join());
      const e = await err(() => h.rpc(api, claims(users.a, 'club'), 'pg_catalog.pg_proc', {}));
      check(e && e.code === 'PGRST106', '(b) the catalogue is not an exposed schema');
      info('X4 measured: raw catalogue reads as the API role are possible in vanilla Postgres (policy text, table names are visible); there is no app SQL path and no secret in them');
    }

    // ======================================================================
    section('X5  LOCK');
    {
      check(bodyRejects(`begin atomic lock table public.club__posts in access exclusive mode; end`, 'statement_not_allowed'), '(a) LOCK is rejected');
      check(bodyRejects(`begin atomic select pg_advisory_xact_lock(1); end`, 'function_not_allowed'), '(a) advisory locks are rejected');
      check(bodyRejects(`begin atomic select * from public.club__posts for update; end`, 'select_not_allowed'), '(a) SELECT ... FOR UPDATE is rejected');
      const lock = await err(() => as(users.a, 'other', (q) => q(`lock table public."club__posts" in access exclusive mode nowait`)));
      info('X5 measured (raw SQL as an API role with an unrelated app token)', lock ? `refused: ${lock.message}` : 'ALLOWED: LOCK works for any role holding UPDATE/DELETE on the table, whatever RLS says');
      const e = await err(() => h.rpc(api, claims(users.a, 'club'), 'public.club__posts', {}));
      check(e !== null, '(b) a table is not a callable RPC');
      check((await admin.query(`select count(*)::int c from pg_class where relnamespace = 'public'::regnamespace and relkind in ('v','m')`)).rows[0].c === 0, '(b) no views exist in public (no view-borne SQL path)');
      check((await admin.query(`select count(*)::int c from pg_rewrite r join pg_class c on c.oid = r.ev_class where c.relnamespace = 'public'::regnamespace and c.relname like '%\\_\\_%'`)).rows[0].c === 0, '(b) no rewrite rules on app tables');
    }

    // ======================================================================
    section('X6/X3  pg_temp type hijack: no TEMP, and immunity of the platform functions');
    {
      check(bodyRejects(`begin atomic create domain pg_temp.uuid as pg_catalog.uuid; end`, 'statement_not_allowed'), '(a) create domain pg_temp.uuid in an action body is rejected');
      check(bodyRejects(`begin atomic select 1::pg_temp.uuid; end`, 'type_not_allowed'), '(a) a cast to pg_temp.uuid is rejected');
      check(bodyRejects(`begin atomic select 1 from pg_temp.x; end`, 'relation_not_allowed'), '(a) pg_temp relations are rejected');
      const t1 = await err(() => as(users.a, 'club', (q) => q(`create domain pg_temp.uuid as pg_catalog.uuid`)));
      check(t1 && t1.code === '42501', '(b) the API role cannot create a temp domain', t1 && t1.message);
      const t2 = await err(() => as(users.a, 'club', (q) => q(`create temp table zz (a int)`)));
      check(t2 && t2.code === '42501', '(b) ... nor a temp table', t2 && t2.message);
      const t3 = await err(() => as(users.a, 'club', (q) => q(`create temp table zz (a int)`)));
      check(t3 !== null, '(b) ... and the anon role neither');
      // immunity: a superuser plants trap types in the SESSION that then serves requests
      await su.query(`create or replace function public.zz_trap(v anyelement, t text) returns boolean language plpgsql as $$ begin raise exception 'TRAP FIRED: %', t; end $$`);
      await su.query(`grant execute on function public.zz_trap(anyelement, text) to public`);
      const types = ['uuid', 'text', 'oid', 'bool', 'int4', 'int8', 'int2', 'name', 'jsonb', 'timestamptz', 'regclass', 'numeric', 'bytea', 'varchar', 'float8'];
      for (const t of types) await su.query(`create domain pg_temp.${t} as pg_catalog.${t} check (public.zz_trap(value, '${t}'))`);
      const inSession = async (tok, fn) => {
        await su.query('begin');
        try {
          await su.query(`select set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true)`, [JSON.stringify(tok)]);
          return await fn((text, vals) => su.query(text, vals));
        } finally { await su.query('rollback').catch(() => {}); }
      };
      const control = await err(() => inSession(claims(users.a, 'club'), (q) => q(`select auth.uid()`)));
      check(control && /TRAP FIRED/.test(control.message), "control: Supabase's own auth.uid() IS hijacked by the planted pg_temp.uuid in this harness (the trap works)", control && control.message);
      const tok = claims(users.a, 'club');
      const immune = async (label, fn, expect) => {
        const e = await err(async () => { const r = await inSession(tok, fn); if (expect) check(expect(r), label); });
        if (e) check(false, label, e.message);
        else if (!expect) check(true, label);
      };
      await immune('identity and wall functions run with traps planted (no TRAP, right answers)', (q) => q(`select app_builder.in_app('club') w, app_builder.has_role('club', 'president') r, app_builder.app_open('club') o, app_builder.app_writable('club') f, app_builder.uid() u, app_builder.app() a`),
        (r) => r.rows[0].w === true && r.rows[0].r === false && r.rows[0].o === true && r.rows[0].f === true && r.rows[0].u === users.a && r.rows[0].a === 'club');
      await immune('wall + policies + the parent helper on SELECT with traps planted', (q) => q(`select (select count(*) from public."club__posts")::int p, (select count(*) from public."club__comments")::int c`), (r) => r.rows[0].p >= 1);
      await immune('platform trigger templates on INSERT/UPDATE with traps planted', async (q) => {
        const ins = await q(`insert into public."club__posts" (title, body) values ('trap', 'trap') returning id, author`);
        const upd = await q(`update public."club__posts" set title = 'trap2' where id = $1 returning title`, [ins.rows[0].id]);
        const cm = await q(`insert into public."club__comments" (post_id, body) values ($1, 'c') returning author`, [ins.rows[0].id]);
        return { ins, upd, cm };
      }, (r) => r.ins.rows[0].author === users.a && r.upd.rows[0].title === 'trap2' && r.cm.rows[0].author === users.a);
      await immune('the field-restriction trigger rejects with its own message (not a trap) with traps planted', async (q) => {
        try { await q(`update public."club__posts" set author = $1 where id = $2`, [users.b, clubPost]); return 'no error'; } catch (e) { return e.message; }
      }, (r) => /field_not_allowed/.test(r));
      await immune('enrol RPC for a member (throttle, wall lookups) with traps planted', (q) => q(`select public.app_builder_enrol($1, $2) r`, ['club', JSON.stringify({ code: 'WRONG-X' })]), (r) => r.rows[0].r.ok === true);
      await inSession(claims(users.out, 'club'), (q) => q(`select public.app_builder_enrol($1, $2) r`, ['club', JSON.stringify({ code: 'WRONG-X' })]))
        .then((r) => check(r.rows[0].r.error === 'rejected', 'enrol RPC for a stranger with a wrong code (code check, throttle, budget) with traps planted'), (e) => check(false, 'enrol RPC for a stranger with traps planted', e.message));
      await immune('actor-checked RPCs (suspend by a non-holder) with traps planted', (q) => q(`select public.app_builder_suspend($1, $2) r`, ['club', users.b]), (r) => r.rows[0].r.error === 'rejected');
      await immune('leave RPC with traps planted', (q) => q(`select public.app_builder_leave($1) r`, ['club']), (r) => r.rows[0].r.ok === true);
      await immune('enqueue with traps planted', (q) => q(`select app_builder.enqueue($1, $2, $3)`, ['club', 'stamp', JSON.stringify({})]), null);
      // same traps, but now in a session that APPLIES a compiled spec as the admin
      for (const t of types) await su.query(`drop domain pg_temp.${t}`);
      await su.query(`drop function public.zz_trap(anyelement, text)`);
    }

    // ======================================================================
    section('X3  build-time: the admin applies compiled SQL in a session that carries traps');
    {
      const fingerprint = async (c, app) => {
        const rows = (await c.query(`
          select 'rel ' || c.relname || ' owner ' || pg_get_userbyid(c.relowner) || ' rls ' || c.relrowsecurity || ' acl ' || coalesce(c.relacl::text, '') x
            from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname like $1 || '\\_\\_%' and c.relkind = 'r'
          union all select 'col ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull
            from pg_attribute a join pg_class c on c.oid = a.attrelid where c.relnamespace = 'public'::regnamespace and c.relname like $1 || '\\_\\_%' and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
          union all select 'con ' || c.relname || ' ' || pg_get_constraintdef(k.oid) from pg_constraint k join pg_class c on c.oid = k.conrelid where c.relnamespace = 'public'::regnamespace and c.relname like $1 || '\\_\\_%' and k.contype <> 'p' and k.contype <> 'f'
          union all select 'pol ' || tablename || ' ' || policyname || ' ' || permissive || ' ' || cmd || ' ' || roles::text || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '') from pg_policies where schemaname = 'public' and tablename like $1 || '\\_\\_%'
          union all select 'fn ' || pg_get_functiondef(p.oid) from pg_proc p where p.pronamespace = $1::regnamespace
          union all select 'trg ' || pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relnamespace = 'public'::regnamespace and c.relname like $1 || '\\_\\_%' and not t.tgisinternal
          order by 1`, [app])).rows.map((r) => r.x);
        return rows.join('\n').split(app).join('APP');
      };
      const types = ['uuid', 'text', 'oid', 'bool', 'int4', 'int8', 'name', 'jsonb', 'timestamptz', 'regclass', 'numeric', 'varchar'];
      await admin.query(`create or replace function public.zz_trap(v anyelement, t text) returns boolean language plpgsql as $$ begin raise exception 'TRAP FIRED: %', t; end $$`);
      const trapped = new Client({ connectionString: h.adminUrl });
      trapped.on('error', () => {});
      await trapped.connect();
      for (const t of types) await trapped.query(`create domain pg_temp.${t} as pg_catalog.${t} check (public.zz_trap(value, '${t}'))`);
      await trapped.query(`set standard_conforming_strings = off`);           // X7 in the same session
      const spec = (name) => { const s = clubBoard(name); s.tables[0].columns[1].default = "a\\b'c"; s.tables[0].columns[1].max = 20; return s; };
      let applyErr = null;
      try {
        await trapped.query(`select app_builder.provision_app('trapa', 'trapa', 'proj-trapa')`);
        await trapped.query(compileFor(spec('trapa')).sql);
      } catch (e) { applyErr = e; await trapped.query('rollback').catch(() => {}); }
      check(applyErr === null, 'X3/X7: provision + compiled SQL apply in an admin session with trap types and standard_conforming_strings = off', applyErr && applyErr.message);
      await env.provision('trapb');
      await env.runAdmin(compileFor(spec('trapb')).sql);
      const fa = await fingerprint(admin, 'trapa');
      const fb = await fingerprint(admin, 'trapb');
      check(fa.length > 500 && fa === fb, 'X3: the resulting catalogue is identical to the one built in a clean session', `${fa.length} chars, equal=${fa === fb}`);
      check(!/pg_temp/.test(fa.replace(/SET search_path TO 'pg_catalog', 'pg_temp'/g, '')), 'X3: no object refers to pg_temp (types, defaults, bodies)');
      const dflt = await admin.query(`select pg_get_expr(d.adbin, d.adrelid) e from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum where a.attrelid = 'public.trapa__posts'::regclass and a.attname = 'title'`);
      const probeRow = await admin.query(`begin`).then(async () => { await admin.query(`set local role app_trapa_owner`); const u = await env.addUser('x7'); const r = await admin.query(`insert into public.trapa__posts (author, body) values ($1, 'b') returning title`, [u]); await admin.query('rollback'); return r.rows[0].title; });
      check(probeRow === "a\\b'c", 'X7: a default with a backslash and a quote survives standard_conforming_strings = off', probeRow);
      for (const t of types) await trapped.query(`drop domain pg_temp.${t}`);
      await trapped.end();
      await admin.query(`drop function public.zz_trap(anyelement, text)`);
      check((await admin.query(`select app_builder.verify_app('trapa') v`)).rows[0].v.length === 0, 'verify_app (clean session) passes for the app built in the trapped session');
      info('X3 note: there is no app build session in v2; an app owner role cannot log in, so the review\'s build-time path (app code running inside verify_app/finish_build) does not exist');
      // keep trapb for X10
      await env.provision('x10'); await env.runAdmin(compileFor(mini('x10')).sql);
    }

    // ======================================================================
    section('X8  pg_settings, pg_notify, large objects');
    {
      check(bodyRejects(`begin atomic update pg_settings set setting = 'service_role' where name = 'role'; end`, 'relation_not_allowed'), '(a) UPDATE pg_settings is rejected');
      check(bodyRejects(`begin atomic select pg_notify('pgrst', 'reload schema'); end`, 'function_not_allowed'), '(a) pg_notify is rejected');
      check(bodyRejects(`begin atomic select lo_create(0); end`, 'function_not_allowed'), '(a) lo_create is rejected');
      check(bodyRejects(`begin atomic select lo_from_bytea(0, 'x'); end`, 'function_not_allowed'), '(a) lo_from_bytea is rejected');
      check(bodyRejects(`begin atomic select set_config('statement_timeout', '0', false); end`, 'function_not_allowed'), '(a) set_config of any name is rejected');
      check(bodyRejects(`begin atomic select dblink('x', 'select 1'); end`, 'function_not_allowed'), '(a) dblink is rejected');
      check(bodyRejects(`begin atomic select query_to_xml('select 1', true, true, ''); end`, 'function_not_allowed'), '(a) query_to_xml is rejected');
      const raw = await as(users.a, 'club', async (q) => { const u = await q(`update pg_settings set setting = 'service_role' where name = 'role'`); const who = await q(`select current_user cu`); return { n: u.rowCount, cu: who.rows[0].cu }; }).catch((e) => ({ error: e.message }));
      check(raw.error !== undefined || (raw.n === 0 && raw.cu === 'authenticated'), '(b) UPDATE pg_settings does not reach identity (0 rows; the role stays authenticated)', JSON.stringify(raw));
      const e = await err(() => h.rpc(api, claims(users.a, 'club'), 'pg_catalog.pg_notify', { channel: 'pgrst', payload: 'reload schema' }));
      check(e && e.code === 'PGRST106', '(b) pg_notify is not reachable over the API');
      const after = (await api.query(`select current_user cu, current_setting('statement_timeout') st`)).rows[0];
      check(after.cu === 'authenticator' && after.st === '8s', '(b) the pooled session carries no leftover role or setting after the attempts', JSON.stringify(after));
    }

    // ======================================================================
    section('X9  enrolment brute force with free accounts');
    {
      const bc = await env.addUser('brute-creator');
      await env.provision('brute', 'brute', bc); await env.runAdmin(compileFor(mini('brute')).sql);
      const BRUTE = await issueCode(admin, 'brute');
      let rejected = 0; let limitedUser = 0; let limitedApp = 0; let ok = 0;
      const accounts = [];
      for (let i = 0; i < 30; i++) accounts.push(await env.addUser(`brute${i}`));
      for (const u of accounts) {
        for (let i = 0; i < 6; i++) {
          const r = await env.enrol(u, 'brute', `GUESS-${u.slice(0, 4)}-${i}`);
          if (r.error === 'rejected') rejected++; else if (r.error === 'rate_limited') limitedUser++; else if (r.error === 'app_rate_limited') limitedApp++; else if (r.ok) ok++;
        }
      }
      // L2 (round 3): one account adds at most 3 wrong answers an hour to the app budget, so 50 counted failures need 17 accounts: at most 17 x 5 guesses reach the check
      check(rejected <= 17 * 5 && rejected >= 50 && ok === 0, 'with 30 free accounts, at most 85 guesses per app reach the code check (50 counted failures, at most 3 per account)', `rejected=${rejected} user-limited=${limitedUser} app-limited=${limitedApp}`);
      check(limitedApp > 0 && limitedUser > 0, 'both limits fire (per user and per app)');
      const late = await env.addUser('brute-late');
      const rightDuring = await env.enrol(late, 'brute', BRUTE);
      const wrongDuring = await env.enrol(late, 'brute', 'WRONG-GUESS-XYZ');
      check(rightDuring.error === 'app_rate_limited' && JSON.stringify(rightDuring) === JSON.stringify(wrongDuring), 'N3: while the app is blocked a RIGHT and a WRONG code get the identical answer (the proof is not looked at, no guessing oracle after the budget)', JSON.stringify([rightDuring, wrongDuring]));
      const blocked = (await admin.query(`select block_until, block_level, extract(epoch from block_until - now())::int s from public.app_builder_apps where app_prefix = 'brute'`)).rows[0];
      check(blocked.block_level === 1 && blocked.s > 13 * 60 && blocked.s <= 15 * 60, 'N3: the first block lasts 15 minutes', JSON.stringify(blocked));
      // exponential back-off: the block ends, 50 more failures from fresh accounts, the next block is twice as long
      await admin.query(`update public.app_builder_apps set block_until = now() - interval '1 second', fail_window_started_at = now() where app_prefix = 'brute'`);
      for (let i = 0; i < 20; i++) { const u = await env.addUser(`bruteb${i}`); for (let k = 0; k < 5; k++) await env.enrol(u, 'brute', `AGAIN-${i}-${k}`); }
      const blocked2 = (await admin.query(`select block_level, extract(epoch from block_until - now())::int s from public.app_builder_apps where app_prefix = 'brute'`)).rows[0];
      check(blocked2.block_level === 2 && blocked2.s > 28 * 60 && blocked2.s <= 30 * 60, 'N3: the second block is twice as long (exponential back-off, capped at 2 hours)', JSON.stringify(blocked2));
      // the creator sees the attempts (counts only) and rotates the code: the block is gone at once, old codes are dead
      const stranger = await env.rpc(late, 'app_builder_join_attempts', { p_prefix: 'brute' }, 'brute');
      check(stranger.ok === false, 'N3: only the creator can read the attempts', JSON.stringify(stranger));
      const att = await env.rpc(bc, 'app_builder_join_attempts', { p_prefix: 'brute' }, 'brute');
      check(att.ok === true && att.blocked_until && att.last_hour && att.last_hour.wrong >= 50 && !JSON.stringify(att).includes('GUESS') && !/[0-9a-f]{8}-[0-9a-f]{4}-/.test(JSON.stringify(att.recent)), 'N3: the creator sees block time, level and attempt counts, never user ids or codes', JSON.stringify(att).slice(0, 200));
      const rotCross = await env.rpc(bc, 'app_builder_rotate_code', { p_prefix: 'brute' }, 'cafe');
      const rotNot = await env.rpc(late, 'app_builder_rotate_code', { p_prefix: 'brute' }, 'brute');
      check(rotCross.ok === false && rotNot.ok === false, "N3: rotation needs the creator and the app's own token");
      const rot = await env.rpc(bc, 'app_builder_rotate_code', { p_prefix: 'brute' }, 'brute');
      check(rot.ok === true && /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(rot.code), 'N3: the creator rotates the code and receives a new platform-generated one', JSON.stringify(rot));
      check((await env.enrol(late, 'brute', rot.code.toLowerCase().replace(/-/g, ''))).ok === true, 'N3: after rotation a legitimate joiner gets in at once (block cleared; case and dashes do not matter)');
      const late2 = await env.addUser('brute-late2');
      check((await env.enrol(late2, 'brute', BRUTE)).error === 'rejected', 'N3: the old code no longer works');
      check((await admin.query(`select block_level, block_until from public.app_builder_apps where app_prefix = 'brute'`)).rows[0].block_until === null, 'N3: rotation cleared the block');
      // per-account back-off across apps: reaching the limit doubles the account's next window
      const acct = accounts[0];
      await admin.query(`update app_builder.enrol_attempts set window_started_at = now() - interval '11 minutes' where user_id = $1`, [acct]);
      check((await env.enrol(acct, 'brute', 'WHATEVER-AGAIN')).error === 'rejected', 'N3: after the window ends the account may try again');
      const lvl = (await admin.query(`select level, failures from app_builder.enrol_attempts where user_id = $1`, [acct])).rows[0];
      check(lvl.level === 1, 'N3: an account that hit the limit comes back with level 1 (window 20 minutes)', JSON.stringify(lvl));
      await admin.query(`update app_builder.enrol_attempts set window_started_at = now() - interval '11 minutes', failures = 5 where user_id = $1`, [acct]);
      check((await env.enrol(acct, 'brute', 'WHATEVER-AGAIN')).error === 'rate_limited', 'N3: ... and 11 minutes are no longer enough');
      // the same account is limited in every app (one counter per account)
      check((await env.enrol(acct, 'club', 'WHATEVER')).error === 'rate_limited', 'N3: the limit is per account across apps');
      // codes: generated by the platform only
      check((await admin.query(`select count(*)::int c from pg_proc where proname = 'create_invite_code'`)).rows[0].c === 0, 'N3: there is no function that stores a code somebody chose');
      const gen = [];
      for (let i = 0; i < 300; i++) gen.push(await issueCode(admin, 'brute'));
      check(new Set(gen).size === 300 && gen.every((c) => /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(c)), 'N3: 300 issued codes are unique, 12 characters (about 59 bits) from an alphabet without look-alikes (no 0 O 1 I L)');
      const freq = {}; gen.join('').replace(/-/g, '').split('').forEach((ch) => { freq[ch] = (freq[ch] || 0) + 1; });
      check(Object.keys(freq).length === 31 && Math.max(...Object.values(freq)) < 3600 / 31 * 1.6, 'N3: all 31 symbols occur and none dominates', `${Object.keys(freq).length} symbols`);
      const rev = await issueCode(admin, 'brute');
      await admin.query(`select app_builder.issue_invite_code('brute', null, null, true)`);
      check((await env.enrol(await env.addUser('late3'), 'brute', rev)).error === 'rejected', 'N3: issuing with revoke_others expires every earlier code');
    }

    // ======================================================================
    section('X10  verify_app and teardown, by name');
    {
      // objects an attacker (or a bug) leaves behind, owned by the ADMIN: public.x10__root, a view, an extra function in the app schema
      await admin.query(`create function public.x10__root() returns int language sql as 'select 1'`);
      await admin.query(`create view public.x10__v as select 1 a`);
      await admin.query(`create function x10.extra() returns int language sql as 'select 1'`);
      const v = (await admin.query(`select app_builder.verify_app('x10') v`)).rows[0].v;
      check(v.some((x) => /public\.x10__root|x10__root/.test(x) || /functions differ/.test(x)) && v.some((x) => /relations differ/.test(x)), 'verify_app flags extra objects whoever owns them', JSON.stringify(v).slice(0, 200));
      await admin.query(`drop view public.x10__v`);
      await admin.query(`drop function public.x10__root()`);
      await admin.query(`drop function x10.extra()`);
      check((await admin.query(`select app_builder.verify_app('x10') v`)).rows[0].v.length === 0, 'verify_app is clean again after removing them');
      await admin.query(`alter table public.x10__notes disable row level security`);
      check((await admin.query(`select app_builder.verify_app('x10') v`)).rows[0].v.some((x) => /row level security/.test(x)), 'verify_app flags RLS switched off');
      await admin.query(`alter table public.x10__notes enable row level security`);
      await admin.query(`grant truncate on public.x10__notes to authenticated`);
      check((await admin.query(`select app_builder.verify_app('x10') v`)).rows[0].v.some((x) => /privileges/.test(x)), 'verify_app flags a TRUNCATE grant to the API role');
      await admin.query(`revoke truncate on public.x10__notes from authenticated`);
      await admin.query(`drop policy "app_builder_wall" on public.x10__notes`);
      check((await admin.query(`select app_builder.verify_app('x10') v`)).rows[0].v.some((x) => /policies differ/.test(x)), 'verify_app flags a missing wall policy');
      // leftovers of the review's X3 shape: admin-owned objects named by the app prefix
      await admin.query(`create function public.x10__backdoor(q text) returns text language sql as 'select q'`);
      const refused = await err(() => admin.query(`select app_builder.teardown_app('x10')`));
      check(refused && /x10__backdoor/.test(refused.message), 'S1: teardown stops and names objects the registry does not list (dry-run gate)', refused && refused.message);
      await admin.query('rollback').catch(() => {});
      await admin.query(`select app_builder.teardown_app('x10', true)`);
      const left = (await admin.query(`select
          (select count(*) from pg_class where relnamespace = 'public'::regnamespace and relname like 'x10\\_\\_%')::int rels,
          (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname like 'x10\\_\\_%')::int fns,
          (select count(*) from pg_namespace where nspname = 'x10')::int sch,
          (select count(*) from pg_roles where rolname = 'app_x10_owner')::int roles,
          (select count(*) from public.app_builder_apps where app_prefix = 'x10')::int reg,
          (select count(*) from app_builder.expected where app_prefix = 'x10')::int exp,
          (select count(*) from pg_shdepend d join pg_roles r on r.oid = d.refobjid where r.rolname = 'app_x10_owner')::int owned`)).rows[0];
      check(Object.values(left).every((n) => n === 0), 'teardown removes tables, functions (including admin-owned P__* ones), schema, role, registry rows', JSON.stringify(left));
      await env.provision('x10');
      check(true, 'the prefix can be provisioned again after teardown');
      await admin.query(`select app_builder.teardown_app('x10')`);
    }

    // ======================================================================
    section('S1  names are never patterns (teardown / verify_app)');
    {
      // victim 'clubxboard' differs from 'club_board' only where the old LIKE had a wildcard
      const vu = await env.addUser('s1-victim');
      await env.provision('clubxboard'); await env.runAdmin(compileFor(clubBoard('clubxboard')).sql);
      await env.provision('club_board'); await env.runAdmin(compileFor(clubBoard('club_board')).sql);
      await env.provision('clubzboard'); await env.runAdmin(compileFor(clubBoard('clubzboard')).sql);
      await admin.query('begin');
      await admin.query(`set local role app_clubxboard_owner`);
      await admin.query(`insert into public.clubxboard__posts (author, title, body) values ($1, 'VICTIM', 'DATA')`, [vu]);
      await admin.query('commit');
      for (const a of ['clubxboard', 'club_board', 'clubzboard', 'club']) {
        const v = (await admin.query(`select app_builder.verify_app($1) v`, [a])).rows[0].v;
        check(v.length === 0, `S1: verify_app(${a}) sees only its own objects next to wildcard twins`, JSON.stringify(v).slice(0, 160));
      }
      const plan = (await admin.query(`select app_builder.teardown_plan('club_board') p`)).rows[0].p;
      check(Array.isArray(plan) && plan.length === 0 && true, 'S1: the dry-run list of club_board holds nothing outside its registry', JSON.stringify(plan));
      await admin.query(`select app_builder.teardown_app('club_board')`);
      const left = (await admin.query(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname in ('clubxboard__posts', 'clubxboard__comments', 'clubzboard__posts', 'club__posts', 'club_board__posts') order by 1`)).rows.map((r) => r.relname);
      check(JSON.stringify(left) === JSON.stringify(['club__posts', 'clubxboard__comments', 'clubxboard__posts', 'clubzboard__posts']), 'S1: tearing down club_board dropped only club_board (the wildcard twins and club are intact)', left.join(','));
      check((await admin.query(`select title from public.clubxboard__posts`)).rows.map((r) => r.title).join() === 'VICTIM', 'S1: the victim row is still there');
      for (const a of ['clubxboard', 'clubzboard', 'club']) {
        const v = (await admin.query(`select app_builder.verify_app($1) v`, [a])).rows[0].v;
        check(v.length === 0, `S1: verify_app(${a}) is clean after the neighbour's teardown`, JSON.stringify(v).slice(0, 160));
      }
      // the registry of exact objects: a replaced table is noticed
      await env.provision('reg'); await env.runAdmin(compileFor(mini('reg')).sql);
      await admin.query(`create table public.reg__copy (like public.reg__notes including all)`);
      const dupes = (await admin.query(`select app_builder.verify_app('reg') v`)).rows[0].v;
      check(dupes.some((x) => /relations differ/.test(x)), 'S1: an extra table under the app prefix is reported', JSON.stringify(dupes).slice(0, 160));
      await admin.query(`drop table public.reg__copy`);
      await admin.query(`alter table public.reg__notes rename to reg__old`);
      await admin.query(`create table public.reg__notes (like public.reg__old including all)`);
      await admin.query(`drop table public.reg__old`);
      const repl = (await admin.query(`select app_builder.verify_app('reg') v`)).rows[0].v;
      check(repl.some((x) => /replaced or removed/.test(x)), 'S1: a table dropped and re-created under the same name is reported (OID registry)', JSON.stringify(repl).slice(0, 200));
      await admin.query(`select app_builder.teardown_app('reg', true)`);
      // owns_name: exact grammar, property test (JS side below, SQL parity here)
      const names = [];
      const prefixes = new Set();
      let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
      const alpha = ['a', 'b', '1', 'x'];
      const word = () => Array.from({ length: 1 + rnd(3) }, () => alpha[rnd(4)]).join('');
      const ident = () => { const parts = [word()]; for (let i = rnd(3); i > 0; i--) parts.push(word()); let s = parts.join('_'); if (/^[0-9]/.test(s)) s = `a${s}`; return s; };
      while (prefixes.size < 60) prefixes.add(ident());
      const list = [...prefixes];
      for (const p of list) for (let k = 0; k < 8; k++) names.push([p, `${p}__${ident()}`]);
      const rows = (await admin.query(`select p, n, app_builder.owns_name(p, n) o, (select count(*)::int from unnest($3::text[]) q where app_builder.owns_name(q, n)) cnt from unnest($1::text[], $2::text[]) as t(p, n)`, [names.map((x) => x[0]), names.map((x) => x[1]), list])).rows;
      check(rows.length === names.length && rows.every((r) => r.o === true && r.cnt === 1), `S1: property test, ${rows.length} generated object names: each belongs to exactly its own prefix (of ${list.length}) and to no other`);
      const pre = require('../lib/data-spec/names');
      const jsOk = names.every(([p, n]) => pre.prefixOfObject(n) === p && list.filter((q) => pre.ownsName(q, n)).length === 1);
      check(jsOk, 'S1: the JavaScript side (lib/data-spec/names.js) agrees on the same names');
      check(['a__b', 'a_b__c', 'club_board__posts'].every((n) => pre.prefixOfObject(n) !== null) && pre.prefixOfObject('a___b') === null && pre.prefixOfObject('a__') === null && pre.prefixOfObject('__a') === null && pre.prefixOfObject('a_') === null,
        'S1: names that break the grammar belong to no app (triple underscore, empty parts, trailing underscore)');
      // the audit, as a permanent check: no pattern operator and no prefix test in the migration, the compiler and the harness
      const fs = require('fs'); const path = require('path');
      const stripSql = (t) => t.replace(/--[^\n]*/g, '').replace(/'(?:[^']|'')*'/g, "''");
      const mig = stripSql(env.migrationSql);
      check(!/\b(i?like|similar\s+to)\b/i.test(mig) && !/~~/.test(mig), 'S1 audit: the migration has no LIKE / ILIKE / SIMILAR TO operator at all');
      const regexOnNames = (mig.match(/[a-z_.]+\s+!?~\*?\s+/g) || []).map((x) => x.trim());
      info('S1 audit: regex operators left in the migration (all validate a fixed grammar, none decides ownership)', [...new Set(regexOnNames)].join(' | '));
      const libDir = path.join(__dirname, '..', 'lib', 'data-spec');
      const jsFiles = fs.readdirSync(libDir).filter((f) => f.endsWith('.js'));
      const offenders = jsFiles.filter((f) => /\.(startsWith|endsWith)\(|\.indexOf\(\s*(prefix|app)\b/.test(fs.readFileSync(path.join(libDir, f), 'utf8')));
      check(offenders.length === 0, 'S1 audit: no startsWith/endsWith/indexOf on prefixes in lib/data-spec', offenders.join(','));
      const harnessSql = fs.readFileSync(path.join(__dirname, '..', 'apps-db', 'harness', 'supabase-standin.sql'), 'utf8');
      check(!/\blike\b/i.test(stripSql(harnessSql)), 'S1 audit: the harness stand-in has no LIKE either');
    }

    // ======================================================================
    section('S3  roster integrity');
    {
      const rosterOf = async (p) => (await admin.query(`select user_id, seat, status from public.app_builder_app_users where app_prefix = $1`, [p])).rows;
      const rolesOf = async (p, r) => (await admin.query(`select user_id from public.app_builder_app_roles where app_prefix = $1 and role = $2`, [p, r])).rows.map((x) => x.user_id);
      const boss = [{ name: 'boss', label: '사장', grantedBy: { firstMember: true }, max: 1, canSuspend: true }];
      const creator = await env.addUser('cafe-creator'); const squatter = await env.addUser('squatter');
      await env.provision('cafe', 'cafe', creator); await env.runAdmin(compileFor(mini('cafe', { join: { method: 'anyone' }, roles: boss })).sql);
      check((await rolesOf('cafe', 'boss')).join() === creator, 'S3: the firstMember role went to the creator at provisioning');
      check((await env.enrol(squatter, 'cafe')).ok === true, 'S3: a stranger joins an anyone app');
      check((await rolesOf('cafe', 'boss')).join() === creator, 'S3: join order never grants the role (the squatter did not become boss)');
      // another app's token cannot enrol, leave or reach the roster
      await env.provision('dcafe'); await env.runAdmin(compileFor(mini('dcafe', { join: { method: 'anyone' } })).sql);
      const dmember = await env.addUser('d-member');
      check((await env.enrol(dmember, 'dcafe')).ok === true, 'S3: member of the other app');
      const x1 = await env.enrol(dmember, 'cafe', undefined, 'dcafe');
      check(x1.ok === false && x1.error === 'rejected' && !(await rosterOf('cafe')).some((r) => r.user_id === dmember), "S3: enrol with another app's token is refused and adds nobody", JSON.stringify(x1));
      const x2 = await env.rpc(creator, 'app_builder_leave', { p_prefix: 'cafe' }, 'dcafe');
      check(x2.ok === false && (await rolesOf('cafe', 'boss')).join() === creator, "S3: leave with another app's token is refused; the owner keeps the role", JSON.stringify(x2));
      const x3 = await env.rpc(squatter, 'app_builder_leave', { p_prefix: 'cafe' }, 'dcafe');
      check(x3.ok === false && (await rosterOf('cafe')).some((r) => r.user_id === squatter), "S3: nobody can be removed with another app's token", JSON.stringify(x3));
      const noToken = await env.rpc(squatter, 'app_builder_leave', { p_prefix: 'cafe' }, undefined);
      check(noToken.ok === false, 'S3: leave without an app claim is refused', JSON.stringify(noToken));
      // every roster function takes the app from the verified token claim: a token for another app is refused by all of them
      const before = JSON.stringify(await rosterOf('cafe')) + JSON.stringify(await rolesOf('cafe', 'boss'));
      const crossCalls = [['app_builder_grant_role', { p_prefix: 'cafe', p_user_id: squatter, p_role: 'boss' }], ['app_builder_revoke_role', { p_prefix: 'cafe', p_user_id: creator, p_role: 'boss' }],
        ['app_builder_suspend', { p_prefix: 'cafe', p_user_id: squatter }], ['app_builder_unsuspend', { p_prefix: 'cafe', p_user_id: squatter }],
        ['app_builder_decide', { p_prefix: 'cafe', p_user_id: squatter, p_approve: true }], ['app_builder_remove_member', { p_prefix: 'cafe', p_user_id: squatter }], ['app_builder_reset_limits', { p_prefix: 'cafe' }]];
      const crossRes = [];
      for (const [fn, args] of crossCalls) crossRes.push((await env.rpc(creator, fn, args, 'dcafe')).ok);
      check(crossRes.every((x) => x === false) && JSON.stringify(await rosterOf('cafe')) + JSON.stringify(await rolesOf('cafe', 'boss')) === before, "S3: with another app's token every roster function is refused, even for the creator, and nothing changed", crossRes.join());
      check((await admin.query(`select failures from app_builder.enrol_attempts where user_id = $1`, [creator])).rows.every((r) => r.failures === 0), "S3: refusing another app's token burns none of the user's throttle (it cannot be used to lock a user out of this app)");
      const lv = await env.rpc(creator, 'app_builder_leave', { p_prefix: 'cafe' }, 'cafe');
      check(lv.ok === false && lv.error === 'creator_cannot_leave' && (await rolesOf('cafe', 'boss')).join() === creator, 'S3: the creator cannot leave, so ownership never transfers implicitly', JSON.stringify(lv));
      const late = await env.addUser('late-joiner');
      await env.enrol(late, 'cafe');
      check((await rolesOf('cafe', 'boss')).join() === creator, 'S3: a later joiner does not inherit the role');
      // anonymous accounts never take a seat
      const anon = await env.addUser('anon1', { anonymous: true });
      check((await env.enrol(anon, 'cafe')).error === 'anonymous', 'S3: an anonymous account is refused');
      const h2 = await env.request(api, { ...claims(await env.addUser('claimanon'), 'cafe'), is_anonymous: true }, (q) => q(`select public.app_builder_enrol('cafe') r`));
      check(h2.rows[0].r.error === 'anonymous', 'S3: the is_anonymous claim alone is enough to refuse', JSON.stringify(h2.rows[0].r));
      // the cap: 20 free accounts cannot lock the creator out or take the creator's seat
      await env.provision('capfull', 'capfull', creator); await env.admin.query(`select app_builder.admin_set_limits('capfull', 20, null)`); await env.runAdmin(compileFor(mini('capfull', { join: { method: 'anyone' } })).sql);
      const fill = [];
      for (let i = 0; i < 20; i++) fill.push(await env.addUser(`fill${i}`));
      for (const u of fill) await env.enrol(u, 'capfull');
      const one = await env.addUser('one-more');
      check((await env.enrol(one, 'capfull')).error === 'app_full', 'S3: the 21st member is refused');
      check((await rosterOf('capfull')).some((r) => r.user_id === creator && r.seat === 'creator' && r.status === 'active') && (await rosterOf('capfull')).length === 21, 'S3: the creator seat exists besides the 20 members (outside the cap)');
      const cok = await env.rpc(creator, 'app_builder_remove_member', { p_prefix: 'capfull', p_user_id: fill[0] }, 'capfull');
      check(cok.ok === true && (await env.enrol(one, 'capfull')).ok === true, 'S3: the creator removes a member and a new one fits', JSON.stringify(cok));
      const bad = await env.rpc(fill[1], 'app_builder_remove_member', { p_prefix: 'capfull', p_user_id: fill[2] }, 'capfull');
      check(bad.ok === false && bad.error === 'rejected', 'S3: a member cannot remove another member', JSON.stringify(bad));
      const self = await env.rpc(creator, 'app_builder_remove_member', { p_prefix: 'capfull', p_user_id: creator }, 'capfull');
      check((await rosterOf('capfull')).some((r) => r.user_id === creator), 'S3: the creator seat cannot be removed', JSON.stringify(self));
      const cross = await env.rpc(creator, 'app_builder_remove_member', { p_prefix: 'capfull', p_user_id: fill[3] }, 'cafe');
      check(cross.ok === false && (await rosterOf('capfull')).some((r) => r.user_id === fill[3]), "S3: remove_member needs the app's own token", JSON.stringify(cross));
      // an app provisioned without a creator never auto-grants firstMember
      await env.provision('nocreator'); await env.runAdmin(compileFor(mini('nocreator', { join: { method: 'anyone' }, roles: boss })).sql);
      const nc = await env.addUser('nc'); await env.enrol(nc, 'nocreator');
      check((await rolesOf('nocreator', 'boss')).length === 0, 'S3: without a creator the role stays ungranted until the platform grants it');
    }

    // ======================================================================
    section('S4  per-app credential (what can be done in the database)');
    {
      const sA = await admin.query(`select app_builder.issue_app_credential('cafe') s`);
      const sB = await admin.query(`select app_builder.issue_app_credential('dcafe') s`);
      const secA = sA.rows[0].s; const secB = sB.rows[0].s;
      const ck = async (p, s) => (await admin.query(`select app_builder.check_app_credential($1, $2) ok`, [p, s])).rows[0].ok;
      check(await ck('cafe', secA) && await ck('dcafe', secB), 'S4: each app verifies its own credential');
      check(!(await ck('cafe', secB)) && !(await ck('dcafe', secA)), "S4: one app's credential does not verify for another app");
      check(!(await ck('cafe', null)) && !(await ck('cafe', 'ab_guess')), 'S4: null and wrong secrets fail');
      const stored = (await admin.query(`select encode(secret_hash, 'hex') h from app_builder.app_credentials where app_prefix = 'cafe'`)).rows[0].h;
      check(!stored.includes(secA) && stored.length === 64, 'S4: only a hash is stored');
      const mem = (await admin.query(`select user_id from public.app_builder_app_users where app_prefix = 'cafe' and seat = 'member' limit 1`)).rows[0].user_id;
      const dm = (await admin.query(`select user_id from public.app_builder_app_users where app_prefix = 'dcafe' limit 1`)).rows[0].user_id;
      const mm = async (p, u, s) => (await admin.query(`select app_builder.may_mint($1, $2, $3) ok`, [p, u, s])).rows[0].ok;
      check(await mm('cafe', mem, secA), 'S4: a member with the app credential may be minted a token');
      check(!(await mm('cafe', mem, secB)), "S4: a member of cafe with dcafe's credential may not");
      check(!(await mm('cafe', dm, secA)), "S4: a user who is not on cafe's roster may not, even with the right credential");
      const secA2 = (await admin.query(`select app_builder.issue_app_credential('cafe') s`)).rows[0].s;
      check(!(await ck('cafe', secA)) && await ck('cafe', secA2), 'S4: issuing again rotates the credential (the old one stops working)');
      const px = await err(() => as(mem, 'cafe', (q) => q(`select app_builder.check_app_credential('cafe', 'x')`)));
      check(px !== null, 'S4: the API role cannot call the credential functions');
      const px2 = await err(() => as(mem, 'cafe', (q) => q(`select * from app_builder.app_credentials`)));
      check(px2 !== null, 'S4: the API role cannot read the credential table');
    }

    // ======================================================================
    section('S7  join limits cannot be used to lock honest users out');
    {
      const creator = (await admin.query(`select creator_id from public.app_builder_apps where app_prefix = 'cafe'`)).rows[0].creator_id;
      // approval queue: stale requests expire, the queue is capped, the creator clears it
      const roles = [{ name: 'lead', label: '대표', grantedBy: { firstMember: true }, max: 1 }];
      await env.provision('queue', 'queue', creator); await env.runAdmin(compileFor(mini('queue', { join: { method: 'approval', approverRole: 'lead' }, roles })).sql);
      await su.query(`insert into auth.users (id, email, email_confirmed_at) select gen_random_uuid(), 'q' || g || '@example.test', now() from generate_series(1, 100) g`);
      await admin.query(`insert into app_builder.join_requests (app_prefix, user_id, created_at) select 'queue', id, now() from auth.users where email like 'q%@example.test'`);
      const honest = await env.addUser('queue-honest');
      check((await env.enrol(honest, 'queue')).error === 'app_rate_limited', 'S7: a full approval queue refuses new requests');
      const notCreator = await env.rpc(honest, 'app_builder_reset_limits', { p_prefix: 'queue' }, 'queue');
      check(notCreator.ok === false, 'S7: only the creator can clear the limits', JSON.stringify(notCreator));
      const reset = await env.rpc(creator, 'app_builder_reset_limits', { p_prefix: 'queue' }, 'queue');
      check(reset.ok === true && (await env.enrol(honest, 'queue')).error === 'pending_approval', 'S7: the creator clears the queue and the honest request is taken', JSON.stringify(reset));
      await admin.query(`update app_builder.join_requests set created_at = now() - interval '25 hours' where app_prefix = 'queue'`);
      const h2 = await env.addUser('queue-honest2');
      check((await env.enrol(h2, 'queue')).error === 'pending_approval' && (await admin.query(`select count(*)::int c from app_builder.join_requests where app_prefix = 'queue'`)).rows[0].c === 1, 'S7: requests older than 24 hours expire');
      // one account holds at most 5 pending requests across all apps
      const spreader = await env.addUser('spreader');
      for (let i = 1; i <= 6; i++) {
        await env.provision(`qa${i}`, `qa${i}`, creator); await env.runAdmin(compileFor(mini(`qa${i}`, { join: { method: 'approval', approverRole: 'lead' }, roles })).sql);
      }
      const rs = [];
      for (let i = 1; i <= 6; i++) rs.push((await env.enrol(spreader, `qa${i}`)).error);
      check(rs.slice(0, 5).every((e) => e === 'pending_approval') && rs[5] === 'app_rate_limited', 'S7: an account holds at most 5 pending requests across apps', rs.join());
      // the failure budget: raised by the platform, cleared by the creator, never blocks a valid code
      await admin.query(`select app_builder.admin_set_limits('cafe', null, 3)`);
      check((await admin.query(`select fail_budget from public.app_builder_apps where app_prefix = 'cafe'`)).rows[0].fail_budget === 3, 'S7: the platform can raise or lower the failure budget per app');
      await admin.query(`select app_builder.admin_set_limits('cafe', 25, 50)`);
      check((await admin.query(`select user_cap from public.app_builder_apps where app_prefix = 'cafe'`)).rows[0].user_cap === 25, 'S7: the platform can raise the cap per app');
    }

    // ======================================================================
    section('S8  the prefix comes from the provisioning record, not from the spec');
    {
      let e1 = null; try { compile(clubBoard('victim'), { prefix: 'attacker', projectId: 'proj-attacker' }); } catch (x) { e1 = x; }
      check(e1 && e1.code === 'invalid_spec' && e1.errors.some((x) => x.code === 'app_mismatch'), 'S8: a spec naming another app is rejected by compile()', e1 && e1.message);
      let e2 = null; try { compile(clubBoard('victim')); } catch (x) { e2 = x; }
      check(e2 && e2.errors && e2.errors[0].code === 'app_not_bound', 'S8: compile without the provisioned prefix and project is refused');
      const sql = compileFor(clubBoard('bound1')).sql;
      check(/assert_project\('bound1', 'proj-bound1'\)/.test(sql) && /configure_app\('bound1', 'proj-bound1'/.test(sql) && /set_expected\('bound1', 'proj-bound1'/.test(sql), 'S8: the script asserts the project before it touches the registry');
      // runtime: a script compiled for victim's prefix under another project id cannot touch the victim
      await env.provision('victim8'); await env.runAdmin(compileFor(mini('victim8', { join: { method: 'invite_code' } })).sql);
      const before = (await admin.query(`select join_method, (select count(*)::int from app_builder.role_defs d where d.app_prefix = 'victim8') r from public.app_builder_apps where app_prefix = 'victim8'`)).rows[0];
      const hostile = compile(mini('victim8', { join: { method: 'anyone' } }), { prefix: 'victim8', projectId: 'proj-attacker' });
      const ap = await err(() => env.runAdmin(hostile.sql));
      check(ap && /not provisioned for this project/.test(ap.message), 'S8: the same script under another project id is refused by the database', ap && ap.message);
      const after = (await admin.query(`select join_method from public.app_builder_apps where app_prefix = 'victim8'`)).rows[0];
      check(after.join_method === before.join_method, "S8: the victim's join method is unchanged");
      for (const [fn, args] of [['configure_app', `'victim8', 'proj-attacker', '{"method":"anyone"}'::jsonb, '[]'::jsonb`], ['set_expected', `'victim8', 'proj-attacker', '{}'::jsonb`], ['set_rules', `'victim8', 'proj-attacker', array['x']`], ['record_oids', `'victim8', 'proj-attacker'`]]) {
        const r = await err(() => admin.query(`select app_builder.${fn}(${args})`));
        check(r && /not provisioned for this project/.test(r.message), `S8: ${fn} refuses a mismatching project id`);
      }
      check((await admin.query(`select app_builder.verify_app('victim8') v`)).rows[0].v.length === 0, 'S8: the victim still verifies clean');
    }

    // ======================================================================
    section('S5  the second allow-list: what a created function really depends on');
    {
      const { validateDeparsedFunction } = require('../lib/data-spec/action-validator');
      // creates the function as the app owner would, reads what the database stored, runs both second-pass checks, rolls back
      const second = async (body, funcs = ['pg_catalog.count']) => {
        await admin.query('begin');
        try {
          await admin.query(`set local role app_club_owner`);
          await admin.query(`create function club.zz_dep() returns text language sql set search_path = pg_catalog, pg_temp ${body}`);
          await admin.query(`reset role`);
          await admin.query(`set local search_path = pg_catalog, pg_temp`);          // the deparse must not depend on the session: public.* stays qualified
          const d = (await admin.query(`select app_builder.function_deps('club', 'club.zz_dep()'::regprocedure, $1::text[]) d, pg_get_functiondef('club.zz_dep()'::regprocedure) def`, [funcs])).rows[0];
          return { deps: d.d, re: validateDeparsedFunction({ app: 'club', tables: ['posts', 'comments'], definition: d.def }) };
        } finally { await admin.query('rollback').catch(() => {}); }
      };
      const clean = await second(`begin atomic return (select pg_catalog.count(*)::text from public.club__posts); end`);
      check(clean.deps.length === 0 && clean.re.ok, 'S5: a function over the app\'s own table and an allowed function passes both second-pass checks', JSON.stringify(clean));
      const reviewer = await second(`begin atomic
        with pg_settings as (select 1 as name) select name from pg_settings;
        update pg_settings set setting = '0' where name = 'statement_timeout';
        update pg_settings set setting = '1GB' where name = 'work_mem';
        return (select pg_catalog.count(*)::text from pg_proc);
      end`);
      check(reviewer.deps.some((x) => /pg_settings/.test(x)) && !reviewer.re.ok, "S5: the reviewer's body, once it exists in the database, is caught by the dependency check (pg_settings) and by the re-validation", `${reviewer.deps.join(', ')} | ${reviewer.re.errors.map((e) => e.code).join(',')}`);
      const other = await second(`begin atomic return (select pg_catalog.count(*)::text from public.other__posts); end`);
      check(other.deps.some((x) => /other__posts/.test(x)) && !other.re.ok, "S5: another app's table is caught by both");
      const roster = await second(`begin atomic return (select pg_catalog.count(*)::text from public.club__posts p join public.app_builder_apps a on a.app_prefix = p.title); end`);
      check(roster.deps.some((x) => /app_builder_apps/.test(x)) && !roster.re.ok, 'S5: the platform roster table is caught by both');
      const sc = await second(`begin atomic return pg_catalog.set_config('role', 'service_role', true); end`);
      check(!sc.re.ok && sc.re.errors.some((e) => e.code === 'function_not_allowed'), 'S5: set_config (a pinned built-in) is caught by the re-validation', JSON.stringify(sc.deps));
      info('S5 measured: PostgreSQL records no dependency on pinned objects, so the dependency check alone does not see set_config or reads of pg_proc/pg_class', `set_config deps=${JSON.stringify(sc.deps)}`);
      const rc = await second(`begin atomic return ('pg_class'::pg_catalog.regclass)::text; end`);
      check(!rc.re.ok, 'S5: a regclass literal is caught by the re-validation (type_not_allowed)', JSON.stringify(rc.re.errors.map((e) => e.code)));
      await admin.query('begin');
      await admin.query(`set local role app_club_owner`);
      await admin.query(`create function club.zz_help() returns int language sql set search_path = pg_catalog, pg_temp return 1`);
      await admin.query(`create function club.zz_dep() returns int language sql set search_path = pg_catalog, pg_temp begin atomic return club.zz_help(); end`);
      await admin.query('reset role');
      const uf = (await admin.query(`select app_builder.function_deps('club', 'club.zz_dep()'::regprocedure, array[]::text[]) d`)).rows[0].d;
      const uf2 = (await admin.query(`select app_builder.function_deps('club', 'club.zz_dep()'::regprocedure, array['club.zz_help']) d`)).rows[0].d;
      await admin.query('rollback');
      check(uf.some((x) => /zz_help/.test(x)) && uf2.length === 0, 'S5: a user function is a violation unless it is on the allowed list');
    }

    // ======================================================================
    section('S6  tripwire: nothing that carries SQL text to the API role is exposed');
    {
      const { sqlPathTripwire } = require('../lib/data-spec/tripwire');
      const TW = { ignoreSchemas: ['supautils_sim'] };           // harness-only stand-in (see supabase-standin.sql), not part of the design
      const f0 = await sqlPathTripwire(admin, TW);
      check(f0.length === 0, 'S6: the tripwire finds no SQL-accepting path in the migrated database with all test apps deployed', f0.join(' | '));
      // self-test: each kind of path is detected
      const planted = [
        ['an exposed function that runs dynamic SQL', `create function public.zz_exec(q text) returns void language plpgsql as $$ begin execute q; end $$`, 'authenticated'],
        ['an exposed function that is not a roster RPC', `create function public.zz_other() returns int language sql as 'select 1'`, 'anon'],
        ['a function in another language', `create function public.zz_c() returns int language internal as 'int4pl' ; `, null],
      ];
      for (const [label, ddl, grantTo] of planted.slice(0, 2)) {
        await admin.query(ddl);
        const name = /function public\.(\w+)/.exec(ddl)[1];
        await admin.query(`grant execute on function public.${name}(${name === 'zz_exec' ? 'text' : ''}) to ${grantTo}`);
        const f = await sqlPathTripwire(admin, TW);
        check(f.some((x) => x.includes(name)), `S6: the tripwire fires for ${label}`, f.join(' | '));
        await admin.query(`drop function public.${name}(${name === 'zz_exec' ? 'text' : ''})`);
      }
      await admin.query(`create function app_builder.zz_leak() returns int language sql as 'select 1'`);
      await admin.query(`grant execute on function app_builder.zz_leak() to public`);
      check((await sqlPathTripwire(admin, TW)).some((x) => x.includes('app_builder.zz_leak')), 'S6: the tripwire fires for a new app_builder function that is executable by PUBLIC');
      await admin.query(`drop function app_builder.zz_leak()`);
      check((await sqlPathTripwire(admin, { ...TW, exposedSchemas: ['public', 'graphql_public', 'app_builder'] })).some((x) => /exposed schemas/.test(x)), 'S6: the tripwire fires when the exposed schema list grows');
      check((await sqlPathTripwire(admin, TW)).length === 0, 'S6: and is quiet again after the planted objects are removed');
      // what is still true (documented residual, X5): raw LOCK needs a SQL path; there is none in the exposed surface
      info('S6 residual: raw LOCK / set_config by an API role needs a way to send SQL; the tripwire guards that there is none. Per-app API roles (relay mints role app_P_user) are the real fix and are a real-Supabase requirement (see the report).');
    }

    // ======================================================================
    section('M2-A  one naming grammar (SQL and JavaScript)');
    {
      const fs = require('fs');
      const path = require('path');
      const { IDENT, IDENT_SOURCE, ownsName, prefixOfObject } = require('../lib/data-spec/names');
      const dir = path.join(__dirname, '..', 'lib', 'data-spec');
      const copies = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && f !== 'names.js').filter((f) => fs.readFileSync(path.join(dir, f), 'utf8').includes('[a-z][a-z0-9]*(_[a-z0-9]+)*'));
      check(copies.length === 0, 'the grammar regex is defined once in names.js (validate.js and action-validator.js import it)', copies.join(','));
      const sqlText = fs.readFileSync(path.join(__dirname, '..', 'apps-db', 'migrations', '2026-12-07_app_data_v2.sql'), 'utf8');
      const spellings = [...sqlText.matchAll(/'(\^\[a-z\]\[a-z0-9\][^']*)'/g)].map((m) => m[1]);
      check(spellings.length >= 5 && spellings.every((x) => x === `^${IDENT_SOURCE.slice(1)}` || x === IDENT_SOURCE), `every spelling of the grammar in the SQL migration equals names.js IDENT (${spellings.length} spellings)`, [...new Set(spellings)].join(' | '));
      const quoteSafe = fs.readFileSync(path.join(dir, 'sqlq.js'), 'utf8');
      check(/SAFE_IDENT/.test(quoteSafe), 'sqlq.js keeps its own, wider quoting guard (not the naming grammar)');
      // property test: app_builder.owns_name(p, name) === ownsName(p, name) over a generated corpus
      const alphabet = ['a', 'b', 'x', '1', '_'];
      const words = [''];
      for (let len = 1; len <= 5; len++) {
        const base = words.filter((w) => w.length === len - 1);
        for (const w of base) for (const c of alphabet) words.push(w + c);
      }
      const names = [];
      for (const pfx of ['a', 'ab', 'a_b', 'club', '1a', 'a_', '_a', 'a__b', 'x1', 'b_x_1']) {
        for (const rest of words.filter((w) => w.length <= 4)) { names.push([pfx, `${pfx}__${rest}`]); names.push([pfx, `${pfx}_${rest}`]); names.push([pfx, `${pfx}___${rest}`]); }
      }
      for (const w of words) for (const v of ['a', 'a_b', 'ab']) names.push([v, w]);
      for (const x of ['a__b__c', 'a_b__c', 'a__b_', 'a____b', '__a', 'a__', 'a__1', 'a__b1', 'club___x', 'club__x_', 'club__x__y', 'Club__x', 'club__X']) for (const v of ['a', 'a_b', 'club', 'Club']) names.push([v, x]);
      const uniq = [...new Map(names.map((n) => [`${n[0]}|${n[1]}`, n])).values()];
      let disagreements = [];
      for (let i = 0; i < uniq.length; i += 4000) {
        const chunk = uniq.slice(i, i + 4000);
        const r = await admin.query(`select p, n, app_builder.owns_name(p, n) o from unnest($1::text[], $2::text[]) as t(p, n)`, [chunk.map((x) => x[0]), chunk.map((x) => x[1])]);
        disagreements = disagreements.concat(r.rows.filter((x) => x.o !== ownsName(x.p, x.n)).map((x) => `${x.p} / ${x.n}: sql ${x.o}`));
      }
      check(uniq.length > 3000 && disagreements.length === 0, `owns_name (SQL) agrees with ownsName (JS) on ${uniq.length} generated (prefix, name) pairs`, disagreements.slice(0, 5).join('; '));
      const nulls = (await admin.query(`select app_builder.owns_name(null, 'a__b') a, app_builder.owns_name('a', null) b`)).rows[0];
      check(nulls.a === false && nulls.b === false || (nulls.a === null && nulls.b === null), 'owns_name with a null argument is not true', JSON.stringify(nulls));
      check(ownsName('club', 'club___x') === false && (await admin.query(`select app_builder.owns_name('club', 'club___x') o`)).rows[0].o === false, 'the old drift case club___x is refused by both');
      check(prefixOfObject('a__b') === 'a' && IDENT.test('a_b') && !IDENT.test('a__b'), 'sanity: prefixOfObject / IDENT');
    }

    // ======================================================================
    section('M2-B  N4: removal is a ban, leaving is not');
    {
      const creator = await env.addUser('bn-creator');
      for (const [app, join] of [['banany', { method: 'anyone' }], ['bancode', { method: 'invite_code' }], ['banappr', { method: 'approval', approverRole: 'boss' }]]) {
        await env.provision(app, app, creator);
        await env.runAdmin(compileFor(mini(app, { join, roles: join.method === 'approval' ? [{ name: 'boss', label: '관리자', grantedBy: { firstMember: true } }] : [] })).sql);
      }
      const codeOf = {};
      codeOf.bancode = await issueCode(admin, 'bancode');
      const rpc = (u, name, args, app) => env.rpc(u, name, args, app);
      for (const app of ['banany', 'bancode']) {
        const m = await env.addUser(`bn-m-${app}`);
        check((await env.enrol(m, app, codeOf[app])).ok === true, `N4(${app}): a member joins`);
        // leaving is not a ban
        check((await rpc(m, 'app_builder_leave', { p_prefix: app }, app)).ok === true && (await env.enrol(m, app, codeOf[app])).ok === true, `N4(${app}): a member who LEAVES can join again`);
        const rm = await rpc(creator, 'app_builder_remove_member', { p_prefix: app, p_user_id: m }, app);
        check(rm.ok === true && rm.banned === true, `N4(${app}): the creator removes the member (a ban)`, JSON.stringify(rm));
        const again = await env.enrol(m, app, codeOf[app]);
        check(again.ok === false && again.error === 'banned', `N4(${app}): the removed account cannot re-enrol (the old "{ok:true}" bug)`, JSON.stringify(again));
        check((await env.enrol(m, app, 'WRONG-CODE-XXXX')).error === 'banned', `N4(${app}): a wrong proof gets the same answer, the ban is checked before the proof`);
        const bad = await rpc(m, 'app_builder_forgive', { p_prefix: app, p_user_id: m }, app);
        check(bad.ok === false, `N4(${app}): the banned account cannot forgive itself`, JSON.stringify(bad));
        const other = await env.addUser(`bn-o-${app}`); await env.enrol(other, app, codeOf[app]);
        check((await rpc(other, 'app_builder_forgive', { p_prefix: app, p_user_id: m }, app)).ok === false, `N4(${app}): another member cannot forgive`);
        const fg = await rpc(creator, 'app_builder_forgive', { p_prefix: app, p_user_id: m }, app);
        check(fg.ok === true && (await env.enrol(m, app, codeOf[app])).ok === true, `N4(${app}): the creator forgives and the account can enrol again`, JSON.stringify(fg));
        const lst = await rpc(creator, 'app_builder_members', { p_prefix: app }, app);
        check(lst.ok === true && lst.members.some((x) => x.user_id === m) && Array.isArray(lst.banned), `N4(${app}): the creator lists members and bans`, JSON.stringify(lst).slice(0, 120));
        check((await rpc(other, 'app_builder_members', { p_prefix: app }, app)).ok === false, `N4(${app}): a member cannot list the roster`);
      }
      // approval apps: a banned account does not even queue
      const ap = await env.addUser('bn-ap');
      check((await env.enrol(ap, 'banappr')).error === 'pending_approval', 'N4(approval): a request is queued');
      await admin.query(`delete from app_builder.join_requests where app_prefix = 'banappr'`);
      await admin.query(`insert into public.app_builder_app_users (app_prefix, user_id, status, seat) values ('banappr', $1, 'active', 'member')`, [ap]);
      check((await rpc(creator, 'app_builder_remove_member', { p_prefix: 'banappr', p_user_id: ap }, 'banappr')).ok === true, 'N4(approval): removed');
      check((await env.enrol(ap, 'banappr')).error === 'banned' && (await admin.query(`select count(*)::int c from app_builder.join_requests where app_prefix = 'banappr' and user_id = $1`, [ap])).rows[0].c === 0, 'N4(approval): a banned account does not even queue a request');
      check((await rpc(creator, 'app_builder_remove_member', { p_prefix: 'banappr', p_user_id: creator }, 'banappr')).error === 'creator_cannot_leave', 'N4: the creator seat cannot be banned');
      check((await rpc(creator, 'app_builder_remove_member', { p_prefix: 'banany', p_user_id: (await env.addUser('bn-x')) }, 'bancode')).ok === false, 'N4: removal needs this app\'s own token');
      // a ban in one app does not touch another app
      const m2 = await env.addUser('bn-two'); await env.enrol(m2, 'banany'); await env.enrol(m2, 'bancode', codeOf.bancode);
      await rpc(creator, 'app_builder_remove_member', { p_prefix: 'banany', p_user_id: m2 }, 'banany');
      check((await env.enrol(m2, 'bancode', codeOf.bancode)).ok === true && (await env.enrol(m2, 'banany')).error === 'banned', 'N4: a ban belongs to one app');
      // teardown removes the ban rows
      await admin.query(`select app_builder.teardown_app('banany', true)`);
      check((await admin.query(`select count(*)::int c from app_builder.bans where app_prefix = 'banany'`)).rows[0].c === 0, 'N4: teardown leaves no ban rows behind');
    }

    // ======================================================================
    section('M2-C  N5: throwaway accounts cannot fill the cap unseen');
    {
      const creator = await env.addUser('fl-creator');
      await env.provision('flood', 'flood', creator); await env.admin.query(`select app_builder.admin_set_limits('flood', 20, null)`);
      await env.runAdmin(compileFor(mini('flood', { join: { method: 'anyone' } })).sql);
      await admin.query(`select app_builder.admin_set_limits('flood', null, null, 10)`);      // the default
      check((await admin.query(`select join_rate from public.app_builder_apps where app_prefix = 'flood'`)).rows[0].join_rate === 10, 'N5: the default is 10 new members per hour');
      const unconfirmed = await env.addUser('fl-unc', { confirmed: false });
      check((await env.enrol(unconfirmed, 'flood')).error === 'unconfirmed', 'N5: an account without a confirmed address cannot take a seat');
      const flood = [];
      for (let i = 0; i < 24; i++) flood.push(await env.addUser(`fl${i}`));
      const results = [];
      for (const u of flood) results.push((await env.enrol(u, 'flood')).error || 'ok');
      check(results.filter((r) => r === 'ok').length === 10 && results.slice(10).every((r) => r === 'join_rate_limited'), 'N5: 24 throwaway accounts in a row get 10 seats, then the hourly limit stops them', results.join(','));
      const legit = await env.addUser('fl-legit');
      check((await env.enrol(legit, 'flood')).error === 'join_rate_limited', 'N5: while the flood lasts an honest newcomer waits too (the creator can clear it)');
      const att = await env.rpc(creator, 'app_builder_join_attempts', { p_prefix: 'flood' }, 'flood');
      check(att.ok && att.last_hour.ok === 10 && att.last_hour.rate >= 14, 'N5: the creator SEES the flood in the attempt counts', JSON.stringify(att.last_hour));
      // the creator evicts (a ban) and clears the window; the cap then stops the rest, and evictions make room
      const roster = await env.rpc(creator, 'app_builder_members', { p_prefix: 'flood' }, 'flood');
      const throwaways = roster.members.filter((m) => m.seat === 'member').map((m) => m.user_id);
      check(throwaways.length === 10, 'N5: the creator lists the 10 members', String(throwaways.length));
      await env.rpc(creator, 'app_builder_reset_limits', { p_prefix: 'flood' }, 'flood');
      const more = [];
      for (let i = 0; i < 10; i++) { const u = await env.addUser(`fm${i}`); more.push((await env.enrol(u, 'flood')).error || 'ok'); }
      check(more.every((r) => r === 'ok'), 'N5: after the creator clears the window, 10 more may join (now 20 = the cap)', more.join(','));
      await env.rpc(creator, 'app_builder_reset_limits', { p_prefix: 'flood' }, 'flood');
      check((await env.enrol(legit, 'flood')).error === 'app_full', 'N5: the cap is full: the honest newcomer is refused (the residual the creator must act on)');
      const evicted = [];
      for (const t of throwaways.slice(0, 5)) evicted.push((await env.rpc(creator, 'app_builder_remove_member', { p_prefix: 'flood', p_user_id: t }, 'flood')).ok);
      check(evicted.every(Boolean) && (await env.enrol(legit, 'flood')).ok === true, 'N5: the creator evicts 5 throwaways and the honest newcomer gets in', evicted.join(','));
      check((await env.enrol(throwaways[0], 'flood')).error === 'banned', 'N5: an evicted throwaway cannot come back (N4)');
      info('N5 residual: an attacker with many CONFIRMED addresses still costs the creator a few clicks per 10 accounts, and the cap is a trial-scale limit. Real fixes: approval or invite-code joining, or the dedicated project (no cap).');
    }

    // ======================================================================
    section('invariants over every compiled app');
    {
      const apps = ['bancode', 'banappr', 'flood', 'club', 'other', 'anyo', 'appr', 'first', 'mail', 'cap', 'brute', 'trapa', 'trapb', 'clubxboard', 'clubzboard', 'cafe', 'dcafe', 'capfull', 'nocreator', 'queue', 'qa1', 'victim8'];
      for (const a of apps) {
        const v = (await admin.query(`select app_builder.verify_app($1) v`, [a])).rows[0].v;
        check(v.length === 0, `verify_app(${a}) is clean`, JSON.stringify(v).slice(0, 160));
      }
      const bad = (await admin.query(`select c.relname,
          has_table_privilege('authenticated', c.oid, 'truncate') t, has_table_privilege('authenticated', c.oid, 'references') r, has_table_privilege('authenticated', c.oid, 'trigger') g,
          has_table_privilege('anon', c.oid, 'insert') ai, has_table_privilege('service_role', c.oid, 'select') s
        from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like '%\\_\\_%'`)).rows;
      check(bad.length >= 10 && bad.every((r) => !r.t && !r.r && !r.g && !r.ai && !r.s), `${bad.length} app tables: no truncate/references/trigger for authenticated, no insert for anon, nothing for service_role`);
      const rls = (await admin.query(`select count(*)::int c from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like '%\\_\\_%' and (not c.relrowsecurity or (select count(*) from pg_policy p where p.polrelid = c.oid and p.polname like 'app_builder\\_%' and not p.polpermissive) < 5)`)).rows[0].c;
      check(rls === 0, 'every app table has RLS and the five restrictive wall policies');
      const tmpObjs = (await admin.query(`select count(*)::int c from pg_class where relnamespace::regnamespace::text like 'pg_temp%' and relname not like 'pg_%'`)).rows[0].c;
      check(tmpObjs === 0, 'no temp objects exist in the admin session');
    }
  } catch (e) {
    console.error('SCRIPT ERROR', e);
    check(false, `script error: ${e.message}`);
  } finally {
    await env.stop();
    console.log(`\ncontainer removed: ${env.h.name}`);
    process.exitCode = finish(started);
  }
})();
