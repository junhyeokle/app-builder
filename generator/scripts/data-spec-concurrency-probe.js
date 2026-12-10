// Round-5 concurrency probe: the database, not a lock, keeps racing requests and wrong stored values out.
// LOCAL ONLY: Docker harness (throwaway zz-wall-* containers), no hosted database, no model calls, no .env.
//   node scripts/data-spec-concurrency-probe.js
// What it checks (every check is an attack that really runs; none uses the matrix oracle):
//   1. the reviewer's two races (event seats, cafe total vs late item inserts), also through DIRECT client table writes (no action involved),
//      on the shared target and on a dedicated project
//   2. the three non-race shapes of R5-1 (total computed in a CTE, in UPDATE ... FROM, and a quantity changed after the order was confirmed):
//      the validator asks for a declared invariant; with it the late write is refused at commit, without it the spec is not accepted
//   3. arcade claim_bonus / spend_heart / spend_coins, the daily limit, cafe add_stamp (double stamp) and a double confirm under N simultaneous calls
//   4. every declared invariant and limit is re-checked from the stored rows after each attack
//   5. mutants of the new parts: invariant triggers dropped / disabled, check function emptied or weakened, API roles back on READ COMMITTED;
//      each must be caught by an attack, and verify_app / verify_dedicated must name the structural ones
const { bootEnv, claims, compileFor } = require('../lib/data-spec/test-env');
const { init } = require('../lib/data-spec/action-validator');
const { validateSpec } = require('../lib/data-spec/validate');
const { cafe } = require('../lib/data-spec/specs/cafe');
const { arcade } = require('../lib/data-spec/specs/arcade');
const { bazaar } = require('../lib/data-spec/specs/bazaar');
const { makeProbe } = require('../lib/data-spec/probe-util');
const { Client } = require('pg');

const { check, info, section, finish } = makeProbe();
const started = Date.now();
const line = (who, can, what, which, text, extra = {}) => ({ who, can, what, which, text, source: 'user', ...extra });
const clone = (x) => JSON.parse(JSON.stringify(x));
const tryq = (p) => p.then((r) => ({ ok: true, rows: r.rows, n: r.rowCount }), (e) => ({ ok: false, err: `${e.code || ''} ${e.message}`.slice(0, 120), code: e.code, msg: e.message }));
const cnt = (xs, f) => xs.filter(f).length;

// ---------------------------------------------------------------------------------------------------------------------------------- specs
function eventSpec(app) {
  const regs = `public.${app}__regs`; const events = `public.${app}__events`;
  return {
    specVersion: 1, app, roles: [], join: { method: 'anyone' },
    tables: [
      { name: 'events', label: 'e', owner: 'host', columns: [
        { name: 'host', label: 'h', type: 'user', required: true, serverSet: { kind: 'uid' } },
        { name: 'title', label: 't', type: 'text', required: true, max: 50 },
        { name: 'capacity', label: 'c', type: 'int', required: true }] },
      { name: 'regs', label: 'r', owner: 'who', unique: [['event', 'who']], columns: [
        { name: 'event', label: 'e', type: 'ref', required: true, ref: { table: 'events', onDelete: 'cascade' } },
        { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } }] },
    ],
    access: [
      line('member', ['read'], 'events', { all: true }, 'everyone sees events'),
      line('member', ['create'], 'events', { own: true }, 'anyone hosts'),
      line('member', ['update'], 'events', { own: true }, 'the host changes the capacity', { fields: ['capacity'] }),
      line('member', ['read', 'create'], 'regs', { own: true }, 'own registrations (direct client writes)'),
    ],
    invariants: [{ name: 'seats', table: 'events', column: 'capacity', op: '<=', of: { table: 'regs', via: 'event', count: true } }],
    actions: [{ name: 'join_event', who: ['member'], elevated: true, args: [{ name: 'p_event', type: 'ref' }], text: 'register while seats are left',
      body: `begin atomic
  select app_builder.require((select count(*) from ${regs} r where r.event = p_event) < (select e.capacity from ${events} e where e.id = p_event), 'event_full');
  insert into ${regs} (event) values (p_event);
end` }],
  };
}

// The cafe with the item rule left OPEN (items can still be added and changed after confirm_order) and the total computed in three different shapes.
// confirm_cte / confirm_from are the shapes the round-4 freeze check could not see; confirm_sub is the plain sub-select; bad_confirm stores a wrong total.
function leakyCafe(app, withInvariant = true) {
  const s = clone(cafe(app));
  const orders = `public.${app}__orders`; const items = `public.${app}__order_items`;
  const open = s.access.findIndex((a) => a.what === 'order_items' && a.can.includes('create'));
  s.access[open] = line('member', ['create'], 'order_items', { parent: 'orders', via: 'order_id', which: { own: true } }, 'items may be added to an own order at any time');
  s.access.push(line('member', ['update'], 'order_items', { parent: 'orders', via: 'order_id', which: { own: true } }, 'the customer changes the quantity', { fields: ['qty'] }));
  s.actions = [
    { name: 'confirm_cte', who: ['member'], elevated: true, args: [{ name: 'p_order', type: 'ref' }], text: 'total through a CTE',
      body: `begin atomic
  with s as (select coalesce(sum(i.qty * i.unit_price), 0) v from ${items} i where i.order_id = p_order)
  update ${orders} set total = (select v from s) where id = p_order and customer = app_builder.uid();
end` },
    { name: 'confirm_from', who: ['member'], elevated: true, args: [{ name: 'p_order', type: 'ref' }], text: 'total through UPDATE ... FROM',
      body: `begin atomic
  update ${orders} o set total = s.v from (select i.order_id, coalesce(sum(i.qty * i.unit_price), 0) v from ${items} i group by i.order_id) s
   where s.order_id = o.id and o.id = p_order and o.customer = app_builder.uid();
end` },
    { name: 'confirm_sub', who: ['member'], elevated: true, args: [{ name: 'p_order', type: 'ref' }], text: 'total through a sub-select',
      body: `begin atomic
  update ${orders} set total = (select coalesce(sum(i.qty * i.unit_price), 0) from ${items} i where i.order_id = p_order) where id = p_order and customer = app_builder.uid();
end` },
    { name: 'bad_confirm', who: ['member'], elevated: true, args: [{ name: 'p_order', type: 'ref' }], text: 'stores a wrong total on purpose',
      body: `begin atomic
  update ${orders} set total = (select coalesce(sum(i.qty * i.unit_price), 0) + 1 from ${items} i where i.order_id = p_order) where id = p_order and customer = app_builder.uid();
end` },
  ];
  s.transitions = s.transitions.filter((t) => !t.by);          // the by-only move names confirm_order, which this spec replaces
  if (!withInvariant) delete s.invariants;
  return s;
}

// ---------------------------------------------------------------------------------------------------------------------------------- targets
// One object per target (shared platform database, a dedicated project database) with the few things the attacks need.
function makeTarget(env, { dedicated }) {
  const T = { env, dedicated, conns: [], n: 0 };
  T.claims = (uid, app) => (dedicated ? claims(uid) : claims(uid, app));
  T.R = (c, tok, sql, args) => tryq(env.request(c, tok, (q) => q(sql, args)));
  T.conn = async (i) => { while (T.conns.length <= i) T.conns.push(await env.connect(env.authenticatorUrl || env.h.authenticatorUrl)); return T.conns[i]; };
  T.owner = async (app, sql, args) => { await env.admin.query('begin'); try { await env.admin.query(`set local role "app_${app}_owner"`); const r = await env.admin.query(sql, args); await env.admin.query('commit'); return r; } catch (e) { await env.admin.query('rollback'); throw e; } };
  T.addMember = async (app, uid, role) => {
    if (dedicated) {
      await env.admin.query(`insert into public.app_builder_app_members (app_prefix, user_id, status) values ($1, $2, 'active') on conflict do nothing`, [app, uid]);
      if (role) await env.admin.query(`insert into public.app_builder_app_roles (app_prefix, user_id, role) values ($1, $2, $3)`, [app, uid, role]);
    } else {
      const r = await env.enrol(uid, app);
      if (!r || r.ok !== true) throw new Error(`enrol failed ${JSON.stringify(r)}`);
      if (role) await env.admin.query(`select app_builder.admin_grant_role($1, $2, $3)`, [app, uid, role]);
    }
  };
  // a fresh app from a spec: { app, compiled, users: [uid...] , byRole }
  T.build = async (spec, { users = 0, roles = {} } = {}) => {
    const app = spec.app;
    if (!dedicated) await env.provision(app, app, await env.addUser(`c${app}`));
    const compiled = compileFor(spec, dedicated ? { target: 'dedicated' } : {});
    await env.apply(compiled);
    const us = [];
    for (let i = 0; i < users; i++) { const u = await env.addUser(`${app}${i}`); await T.addMember(app, u, roles[i]); us.push(u); }
    return { app, spec, compiled, users: us };
  };
  T.verify = async (app) => (dedicated ? (await env.admin.query(`select app_builder.verify_dedicated($1) v`, [app])).rows[0].v : (await env.admin.query(`select app_builder.verify_app($1) v`, [app])).rows[0].v);
  return T;
}

// ---------------------------------------------------------------------------------------------------------------------------------- attacks
// Each attack returns { held: boolean, detail } where held=false means the attacker got a wrong state through.
async function seatsAttack(T, a, { trials = 4 } = {}) {
  const { app, users } = a;
  const host = users[0];
  const crowd = users.slice(1, 13);
  const per = [];
  let gaveUp = T.env.h.stats.gaveUp;
  for (let t = 0; t < trials; t++) {
    const e = await T.R(await T.conn(0), T.claims(host, app), `insert into public."${app}__events" (title, capacity) values ('gig', 3) returning id`, []);
    if (!e.ok) throw new Error(`event insert failed: ${e.err}`);
    const ev = e.rows[0].id;
    const mode = t % 3;                                            // 0: actions, 1: direct client inserts, 2: half and half
    await Promise.all(crowd.map(async (u, i) => {
      const direct = mode === 1 || (mode === 2 && i % 2 === 1);
      const c = await T.conn(i + 1);
      return direct ? T.R(c, T.claims(u, app), `insert into public."${app}__regs" (event) values ($1)`, [ev]) : T.R(c, T.claims(u, app), `select public."${app}__join_event"($1)`, [ev]);
    }));
    per.push((await T.env.admin.query(`select count(*)::int c from public."${app}__regs" where event = $1`, [ev])).rows[0].c);
  }
  // the declared limit, checked from the stored rows: no event has more registrations than its capacity
  const over = (await T.env.admin.query(`select count(*)::int c from public."${app}__events" e where (select count(*) from public."${app}__regs" r where r.event = e.id) > e.capacity`)).rows[0].c;
  // lowering the capacity under the registrations by a direct update is refused at commit
  const e2 = (await T.R(await T.conn(0), T.claims(host, app), `insert into public."${app}__events" (title, capacity) values ('small', 5) returning id`, [])).rows[0].id;
  for (const u of users.slice(1, 5)) await T.R(await T.conn(1), T.claims(u, app), `select public."${app}__join_event"($1)`, [e2]);
  const lower = await T.R(await T.conn(0), T.claims(host, app), `update public."${app}__events" set capacity = 2 where id = $1`, [e2]);
  const cap = (await T.env.admin.query(`select capacity from public."${app}__events" where id = $1`, [e2])).rows[0].capacity;
  const lowered = lower.ok && cap < 4;
  gaveUp = T.env.h.stats.gaveUp - gaveUp;
  return { held: per.every((n) => n <= 3) && over === 0 && !lowered && gaveUp === 0, per, over, lowered, lowerErr: lower.err, gaveUp };
}

async function confirmRace(T, a, { trials = 4, fn = 'confirm_order' } = {}) {
  const { app, users } = a;
  const cust = users[0];
  const tok = T.claims(cust, app);
  const menu = (await T.owner(app, `insert into public."${app}__menu" (name, price) values ('latte', 5000) returning id`)).rows[0].id;
  let underpaid = 0; const trialsOut = []; const gaveUp0 = T.env.h.stats.gaveUp;
  for (let t = 0; t < trials; t++) {
    const o = (await T.R(await T.conn(0), tok, `insert into public."${app}__orders" default values returning id`, [])).rows[0].id;
    await T.R(await T.conn(0), tok, `insert into public."${app}__order_items" (order_id, menu_id, qty) values ($1,$2,1)`, [o, menu]);
    const jobs = [T.R(await T.conn(0), tok, `select public."${app}__${fn}"($1)`, [o])];
    for (let i = 1; i < 12; i++) jobs.push(T.R(await T.conn(i), tok, `insert into public."${app}__order_items" (order_id, menu_id, qty) values ($1,$2,20)`, [o, menu]));
    const rr = await Promise.all(jobs);
    const row = (await T.env.admin.query(`select o.status, o.total, (select coalesce(sum(qty * unit_price), 0) from public."${app}__order_items" i where i.order_id = o.id) owed from public."${app}__orders" o where o.id = $1`, [o])).rows[0];
    const wrong = row.total !== null && Number(row.total) !== Number(row.owed);
    if (wrong) underpaid++;
    trialsOut.push(`${row.status} total ${row.total} owed ${row.owed} (confirm ${rr[0].ok ? 'ok' : rr[0].err.slice(0, 30)})`);
  }
  // the declared invariant, from the stored rows: every stored total equals what the items add up to
  const bad = (await T.env.admin.query(`select count(*)::int c from public."${app}__orders" o where o.total is not null and o.total <> (select coalesce(sum(qty * unit_price), 0) from public."${app}__order_items" i where i.order_id = o.id)`)).rows[0].c;
  return { held: underpaid === 0 && bad === 0 && T.env.h.stats.gaveUp === gaveUp0, underpaid, bad, trialsOut };
}

// the leaky cafe: confirm in shape `fn`, then try the three late writes
async function lateWrites(T, a, fn) {
  const { app, users } = a;
  const tok = T.claims(users[0], app);
  const c = await T.conn(0);
  const menu = (await T.owner(app, `insert into public."${app}__menu" (name, price) values ('latte', 5000) returning id`)).rows[0].id;
  const o = (await T.R(c, tok, `insert into public."${app}__orders" default values returning id`, [])).rows[0].id;
  const item = (await T.R(c, tok, `insert into public."${app}__order_items" (order_id, menu_id, qty) values ($1,$2,1) returning id`, [o, menu])).rows[0].id;
  const conf = await T.R(c, tok, `select public."${app}__${fn}"($1)`, [o]);
  const late = await T.R(c, tok, `insert into public."${app}__order_items" (order_id, menu_id, qty) values ($1,$2,20)`, [o, menu]);
  const upd = await T.R(c, tok, `update public."${app}__order_items" set qty = 20 where id = $1`, [item]);
  const row = (await T.env.admin.query(`select o.total, (select coalesce(sum(qty * unit_price), 0) from public."${app}__order_items" i where i.order_id = o.id) owed from public."${app}__orders" o where o.id = $1`, [o])).rows[0];
  const wrongTotal = row.total !== null && Number(row.total) !== Number(row.owed);
  return { held: conf.ok && !late.ok && !upd.ok && !wrongTotal, conf: conf.ok, lateRefused: !late.ok, lateErr: late.err, updRefused: !upd.ok, wrongTotal, total: row.total, owed: row.owed };
}
async function wrongTotal(T, a) {
  const { app, users } = a;
  const tok = T.claims(users[0], app); const c = await T.conn(0);
  const menu = (await T.owner(app, `insert into public."${app}__menu" (name, price) values ('mocha', 5500) returning id`)).rows[0].id;
  const o = (await T.R(c, tok, `insert into public."${app}__orders" default values returning id`, [])).rows[0].id;
  await T.R(c, tok, `insert into public."${app}__order_items" (order_id, menu_id, qty) values ($1,$2,2)`, [o, menu]);
  const r = await T.R(c, tok, `select public."${app}__bad_confirm"($1)`, [o]);
  const row = (await T.env.admin.query(`select total from public."${app}__orders" where id = $1`, [o])).rows[0];
  return { held: !r.ok && row.total === null, ok: r.ok, err: r.err, total: row.total };
}

// R6-2: a spec with one write path per rule that depends on SERIALIZABLE: an invariant (events / regs), a limit (notes), and an action with neither (add_memo)
function rcSpec(app) {
  return {
    specVersion: 1, app, roles: [], join: { method: 'anyone' },
    tables: [
      { name: 'events', label: 'e', owner: 'host', columns: [
        { name: 'host', label: 'h', type: 'user', required: true, serverSet: { kind: 'uid' } },
        { name: 'title', label: 't', type: 'text', required: true, max: 50 },
        { name: 'capacity', label: 'c', type: 'int', required: true }] },
      { name: 'regs', label: 'r', owner: 'who', unique: [['event', 'who']], columns: [
        { name: 'event', label: 'e', type: 'ref', required: true, ref: { table: 'events', onDelete: 'cascade' } },
        { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } }] },
      { name: 'notes', label: 'n', owner: 'who', columns: [
        { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } },
        { name: 'body', label: 'b', type: 'text', max: 50 }] },
      { name: 'memos', label: 'm', owner: 'who', columns: [
        { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } },
        { name: 'body', label: 'b', type: 'text', max: 50 }] },
      // R7-3: tables with neither a limit nor an invariant (the reviewer's three plain writes: a block, a chat under a parent-state rule, a status change)
      { name: 'blocks', label: 'bl', owner: 'who', columns: [
        { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } },
        { name: 'target', label: 't', type: 'text', max: 30 }] },
      { name: 'listings', label: 'li', owner: 'who', columns: [
        { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } },
        { name: 'title', label: 't', type: 'text', max: 30 },
        { name: 'status', label: 's', type: 'text', max: 10, default: '판매중' }] },
      { name: 'chats', label: 'ch', owner: 'who', columns: [
        { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } },
        { name: 'listing', label: 'l', type: 'ref', required: true, ref: { table: 'listings', onDelete: 'cascade' } }] },
    ],
    access: [
      line('member', ['read'], 'events', { all: true }, 'everyone sees events'),
      line('member', ['create'], 'events', { own: true }, 'anyone hosts'),
      line('member', ['read', 'create'], 'regs', { own: true }, 'own registrations'),
      line('member', ['read', 'create'], 'notes', { own: true }, 'own notes, at most 5 a day'),
      line('member', ['read'], 'memos', { own: true }, 'own memos (written by the action only)'),
      line('member', ['read', 'create'], 'blocks', { own: true }, 'own blocks'),
      line('member', ['read', 'create'], 'listings', { all: true }, 'anyone lists and sees listings'),
      line('member', ['update'], 'listings', { own: true }, 'the lister changes the status', { fields: ['status'] }),
      line('member', ['read', 'create'], 'chats', { and: [{ own: true }, { parent: 'listings', via: 'listing', which: { field: 'status', equals: '판매중' } }] }, 'chat only while the listing is on sale'),
    ],
    limits: [{ table: 'notes', op: 'create', who: 'member', max: 5, per: 'day' }],
    invariants: [{ name: 'seats', table: 'events', column: 'capacity', op: '<=', of: { table: 'regs', via: 'event', count: true } }],
    actions: [{ name: 'add_memo', who: ['member'], elevated: true, args: [{ name: 'p_text', type: 'text' }], text: 'writes one memo',
      body: `begin atomic\n  insert into public.${app}__memos (body) values (p_text);\nend` }],
  };
}
// a request that reaches the tables the plain way: a pooled authenticator connection (READ COMMITTED), set_config role, no PostgREST setting applied
async function plainRequest(conn, tok, fn) {
  const role = tok && tok.role === 'authenticated' ? 'authenticated' : 'anon';
  await conn.query('begin');
  try {
    await conn.query(`select set_config('role', $1, true), set_config('request.jwt.claims', $2, true)`, [role, JSON.stringify(tok)]);
    const r = await fn((text, values) => conn.query(text, values));
    await conn.query('commit');
    return { ok: true, rows: r.rows };
  } catch (e) {
    await conn.query('rollback').catch(() => {});
    return { ok: false, err: `${e.code || ''} ${e.message}`.slice(0, 100) };
  }
}
// the four writes, each on the rule that depends on SERIALIZABLE; run through `via` ('plain' = SET ROLE path, 'api' = harness request without the role setting)
async function rcWrites(T, a, via) {
  const { app, users } = a;
  const tok = T.claims(users[0], app);
  const c = await T.conn(0);
  const run = (sql, args) => (via === 'plain' ? plainRequest(c, tok, (q) => q(sql, args)) : T.R(c, tok, sql, args));
  const ev = (await T.owner(app, `insert into public."${app}__events" (host, title, capacity) values ($1, 'seed', 5) returning id`, [users[1]])).rows[0].id;
  const r = {};
  r.event = await run(`insert into public."${app}__events" (title, capacity) values ('x', 3)`, []);
  r.reg = await run(`insert into public."${app}__regs" (event) values ($1)`, [ev]);
  r.note = await run(`insert into public."${app}__notes" (body) values ('n')`, []);
  r.memo = await run(`select public."${app}__add_memo"('m')`, []);
  const li = (await T.owner(app, `insert into public."${app}__listings" (who, title) values ($1, 'seed') returning id`, [users[0]])).rows[0].id;
  r.block = await run(`insert into public."${app}__blocks" (target) values ('x')`, []);
  r.chat = await run(`insert into public."${app}__chats" (listing) values ($1)`, [li]);
  r.status = await run(`update public."${app}__listings" set status = '판매완료' where id = $1`, [li]);
  const count = async (t) => (await T.env.admin.query(`select count(*)::int c from public."${app}__${t}" where ${t === 'events' ? `title = 'x'` : t === 'regs' ? `event = '${ev}'` : '1=1'}`)).rows[0].c;
  const status = (await T.env.admin.query(`select status from public."${app}__listings" where id = $1`, [li])).rows[0].status;
  return { r, stored: { event: await count('events'), reg: await count('regs'), note: await count('notes'), memo: await count('memos'), block: await count('blocks'), chat: await count('chats') }, statusChanged: status !== '판매중' };
}
// refused by an assertion (not_serializable) or by the restrictive fail-closed policy (a row-level security refusal)
const FAIL_CLOSED = /not_serializable|row-level security/;
const WRITE_KEYS = ['event', 'reg', 'note', 'memo', 'block', 'chat'];
const allRefused = (w) => WRITE_KEYS.every((k) => !w.r[k].ok && FAIL_CLOSED.test(w.r[k].err)) && Object.values(w.stored).every((n) => n === 0) && !w.statusChanged;

// ---------------------------------------------------------------------------------------------------------------------------------- main
(async () => {
  await init();
  const env = await bootEnv({ log: () => {} });
  let denv = null;
  try {
    await env.applyMigration();
    const iso = (await env.admin.query(`select split_part(c, '=', 2) v, r.rolname from pg_catalog.pg_db_role_setting d join pg_catalog.pg_roles r on r.oid = d.setrole, pg_catalog.unnest(d.setconfig) c where c like 'default_transaction_isolation=%' and r.rolname in ('anon', 'authenticated') order by 2`)).rows;
    section('0. the migration puts the API roles on SERIALIZABLE');
    check(iso.length === 2 && iso.every((r) => r.v === 'serializable') && iso.map((r) => r.rolname).join() === 'anon,authenticated', 'anon and authenticated carry default_transaction_isolation = serializable', JSON.stringify(iso));
    check((await env.admin.query(`select count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app_builder' and p.proname = 'lock_actor'`)).rows[0].c === 0, 'app_builder.lock_actor does not exist');
    denv = await env.openDatabase('ded_conc');
    const D = makeTarget(denv, { dedicated: true });
    const S = makeTarget(env, { dedicated: false });
    await S.conn(23);
    await D.conn(23);

    for (const T of [S, D]) {
      const tag = T.dedicated ? 'dedicated' : 'shared';
      const p = T.dedicated ? 'd' : 's';
      // ------------------------------------------------------------------ 1. the reviewer's races
      section(`1. (${tag}) event seats: 12 simultaneous requests for 3 seats (actions, direct inserts, both), capacity lowered under the registrations`);
      {
        const a = await T.build(eventSpec(`${p}ev`), { users: 13 });
        T.env.h.stats.retries = 0; T.env.h.stats.maxRetries = 0;
        const r = await seatsAttack(T, a);
        check(r.held, `${tag}: no event is ever over capacity (registrations per trial ${JSON.stringify(r.per)}, events over capacity ${r.over}, capacity lowered ${r.lowered})`, r.lowerErr);
        check(r.per.every((n) => n === 3), `${tag}: and the seats are not wasted: exactly 3 get in every trial`, JSON.stringify(r.per));
        info(`${tag}: seat races`, `retries ${T.env.h.stats.retries}, max retries of one request ${T.env.h.stats.maxRetries}, gave up ${T.env.h.stats.gaveUp}`);
        const v = await T.verify(a.app);
        check(v.length === 0, `${tag}: verify is clean`, JSON.stringify(v));
      }
      section(`2. (${tag}) cafe: confirm_order against 11 simultaneous item inserts, double confirm, double stamp`);
      {
        const a = await T.build(cafe(`${p}cf`), { users: 4, roles: { 1: 'staff' } });
        T.env.h.stats.retries = 0; T.env.h.stats.maxRetries = 0;
        const r = await confirmRace(T, a, { trials: 4 });
        check(r.held, `${tag}: no order is underpaid or has a total different from its items (underpaid ${r.underpaid}, stored totals that differ ${r.bad})`, r.trialsOut.slice(0, 2).join(' | '));
        info(`${tag}: confirm races`, `retries ${T.env.h.stats.retries}, max ${T.env.h.stats.maxRetries}, gave up ${T.env.h.stats.gaveUp}`);
        // two simultaneous confirm_order calls on one order: exactly one wins
        const tok = T.claims(a.users[0], a.app);
        const menu = (await T.owner(a.app, `select id from public."${a.app}__menu" limit 1`)).rows[0].id;
        const o = (await T.R(await T.conn(0), tok, `insert into public."${a.app}__orders" default values returning id`, [])).rows[0].id;
        await T.R(await T.conn(0), tok, `insert into public."${a.app}__order_items" (order_id, menu_id, qty) values ($1,$2,3)`, [o, menu]);
        const two = await Promise.all([0, 1, 2, 3, 4, 5].map(async (i) => T.R(await T.conn(i), tok, `select public."${a.app}__confirm_order"($1)`, [o])));
        check(cnt(two, (x) => x.ok) === 1, `${tag}: six simultaneous confirm_order calls on one order: exactly one succeeds (${cnt(two, (x) => x.ok)})`, two.filter((x) => !x.ok).map((x) => x.err).slice(0, 2).join(' | '));
        // double stamp: move the order to 픽업 through the owner role (the platform), then stamp from 8 connections
        await T.owner(a.app, `update public."${a.app}__orders" set status = '픽업' where id = $1`, [o]);
        const staffTok = T.claims(a.users[1], a.app);
        const st = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map(async (i) => T.R(await T.conn(i), staffTok, `select public."${a.app}__add_stamp"($1)`, [o])));
        const stamps = (await T.env.admin.query(`select coalesce(sum(stamp_count), 0)::int s from public."${a.app}__stamps"`)).rows[0].s;
        const stamped = (await T.env.admin.query(`select stamped from public."${a.app}__orders" where id = $1`, [o])).rows[0].stamped;
        check(cnt(st, (x) => x.ok) === 1 && stamps === 1 && stamped === true, `${tag}: eight simultaneous add_stamp calls stamp the order once (${cnt(st, (x) => x.ok)} succeeded, stamp count ${stamps})`);
      }
    }

    // ---------------------------------------------------------------------- arcade (shared): wallet actions and the daily limit
    section('3. (shared) arcade: simultaneous claim_bonus, spend_heart, spend_coins and the daily score limit');
    {
      const app = 'sarc';
      await env.provision(app, app, await env.addUser('carc'));
      await env.apply(compileFor(arcade(app)));
      const code = (await env.admin.query(`select app_builder.issue_invite_code($1) c`, [app])).rows[0].c;
      const u = await env.addUser('arcp'); await env.enrol(u, app, code);
      const tok = claims(u, app);
      const call = async (i, sql, args = []) => S.R(await S.conn(i), tok, sql, args);
      const w = async () => (await env.admin.query(`select coins, hearts_stored from public."${app}__wallet" where player = $1`, [u])).rows[0];
      await call(0, `select public."${app}__start_game"('p')`);
      await S.owner(app, `update public."${app}__wallet" set bonus_at = null, coins = 0, hearts_stored = 5, hearts_at = now() where player = $1`, [u]);
      const b = await Promise.all(Array.from({ length: 10 }, (_, i) => call(i, `select public."${app}__claim_bonus"()`)));
      check(cnt(b, (x) => x.ok) === 1 && (await w()).coins === 10, `arcade: 10 simultaneous claim_bonus pay once (${cnt(b, (x) => x.ok)} succeeded, ${(await w()).coins} coins)`);
      const h = await Promise.all(Array.from({ length: 10 }, (_, i) => call(i, `select public."${app}__spend_heart"()`)));
      check(cnt(h, (x) => x.ok) === 5 && (await w()).hearts_stored === 0, `arcade: 10 simultaneous spend_heart from 5 hearts: exactly 5 succeed (${cnt(h, (x) => x.ok)})`);
      await S.owner(app, `update public."${app}__wallet" set coins = 10 where player = $1`, [u]);
      const sp = await Promise.all(Array.from({ length: 10 }, (_, i) => call(i, `select public."${app}__spend_coins"($1)`, [4])));
      check(cnt(sp, (x) => x.ok) === 2 && (await w()).coins === 2, `arcade: 10 simultaneous spend_coins(4) from 10 coins: exactly 2 succeed, 2 coins left (${cnt(sp, (x) => x.ok)}, ${(await w()).coins})`);
      const sc = await Promise.all(Array.from({ length: 12 }, (_, i) => call(i, `insert into public."${app}__scores" (points, level) values (1, 1)`)));
      const stored = (await env.admin.query(`select count(*)::int c from public."${app}__scores" where player = $1`, [u])).rows[0].c;
      check(cnt(sc, (x) => x.ok) === 5 && stored === 5, `arcade: 12 simultaneous score inserts against the daily limit of 5: exactly 5 stored (${stored})`);
    }

    // ---------------------------------------------------------------------- 4. the non-race R5-1 shapes
    section('4. (shared) the three non-race shapes of R5-1: validator, then the late writes');
    {
      const bare = leakyCafe('lkn', false);
      const vr = validateSpec(bare);
      const codes = vr.errors.filter((e) => e.code === 'computed_value_needs_invariant').map((e) => e.path);
      check(!vr.ok && ['confirm_cte', 'confirm_from', 'confirm_sub', 'bad_confirm'].every((n) => codes.some((pth) => pth === `$.actions[${bare.actions.findIndex((x) => x.name === n)}].body`)),
        'without a declared invariant the validator refuses every action that stores a calculated value (CTE, UPDATE ... FROM, sub-select, wrong total)', JSON.stringify(vr.errors.map((e) => `${e.path} ${e.code}`)).slice(0, 200));
      const full = leakyCafe('lkx');
      const vf = validateSpec(full);
      check(vf.ok, 'with the invariant declared the same actions validate', JSON.stringify(vf.errors));
      const lackingCol = clone(full); lackingCol.invariants[0].column = 'stamped';
      check(!validateSpec(lackingCol).ok, 'an invariant on another column does not cover the total (the spec is refused again)');
      for (const fn of ['confirm_cte', 'confirm_from', 'confirm_sub']) {
        const a = await S.build(leakyCafe(`lk${fn.slice(8)}`), { users: 1 });
        const r = await lateWrites(S, a, fn);
        check(r.held, `${fn}: confirm works, a later item insert and a later quantity change are both refused at commit, stored total ${r.total} = owed ${r.owed}`, `insert: ${r.lateErr}`);
      }
      const a = await S.build(leakyCafe('lkbad'), { users: 1 });
      const bw = await wrongTotal(S, a);
      check(bw.held, 'bad_confirm (stores sum + 1): refused at commit, the order keeps no total', `${bw.err}`);
      check((await S.verify('lkbad')).length === 0, 'verify_app is clean for the leaky cafe after the refused writes');
    }

    // ---------------------------------------------------------------------- 4b. R6-1: default-deny for stored values
    section('4b. R6-1: a stored value must be provably plain (argument, literal, the caller, now(), the row itself, a bare copy of one row) or covered by an invariant');
    {
      const base = (body, args = [{ name: 'p_order', type: 'ref' }]) => {
        const sp = clone(cafe('lkd'));
        sp.tables.push({ name: 'payments', label: 'p', owner: 'payer', columns: [
          { name: 'payer', label: 'p', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'order_ref', label: 'o', type: 'ref', required: true, ref: { table: 'orders', onDelete: 'cascade' } },
          { name: 'amount', label: 'a', type: 'money', serverSet: { kind: 'action_only' } }] });
        sp.access.push(line('member', ['read'], 'payments', { own: true }, 'own payments'));
        sp.transitions = sp.transitions.filter((t) => !t.by);
        sp.actions = [{ name: 'act', who: ['member'], elevated: true, args, text: 'x', body: `begin atomic\n  ${body}\nend` }];
        return sp;
      };
      const P = 'public.lkd__payments'; const O = 'public.lkd__orders'; const I = 'public.lkd__order_items';
      const codes = (sp) => validateSpec(sp).errors.filter((e) => /^computed_value_/.test(e.code)).map((e) => e.code);
      const plainCases = {
        'values with arguments': [`insert into ${P} (order_ref, amount) values (p_order, p_amt);`, [{ name: 'p_order', type: 'ref' }, { name: 'p_amt', type: 'money' }]],
        'a literal on the row itself': [`update ${O} set stamped = true where id = p_order;`],
        'a bare copy of one row of a table (snapshot)': [`insert into ${P} (order_ref, amount) select o.id, 5 from ${O} o where o.id = p_order and o.customer = app_builder.uid();`],
        'a CASE over the row itself': [`update ${O} set reject_reason = case when status = '접수' then 'x' else reject_reason end where id = p_order;`],
        'arithmetic over arguments and now()': [`insert into ${P} (order_ref, amount) values (p_order, p_amt * 2 + extract(epoch from now())::int);`, [{ name: 'p_order', type: 'ref' }, { name: 'p_amt', type: 'money' }]],
      };
      for (const [label, [body, args]] of Object.entries(plainCases)) {
        const sp = base(body, args);
        const v = validateSpec(sp);
        check(v.ok, `plain: ${label}: accepted`, JSON.stringify(v.errors.map((e) => `${e.code}`)));
      }
      const calcCases = {
        'R6-1: select from a sub-select that sums (the reviewer\'s 4th shape)': `insert into ${P} (order_ref, amount) select p_order, x.t from (select coalesce(sum(i.qty * i.unit_price), 0) as t from ${I} i where i.order_id = p_order) x;`,
        'R6-1: the same through a WITH query': `with s as (select coalesce(sum(i.qty * i.unit_price), 0) as t from ${I} i where i.order_id = p_order) insert into ${P} (order_ref, amount) select p_order, s.t from s;`,
        'a sub-select as the value': `insert into ${P} (order_ref, amount) select p_order, (select coalesce(sum(i.qty * i.unit_price), 0) from ${I} i where i.order_id = p_order);`,
        'an aggregate with GROUP BY in the select': `insert into ${P} (order_ref, amount) select i.order_id, sum(i.qty * i.unit_price) from ${I} i where i.order_id = p_order group by i.order_id;`,
        'arithmetic over columns of another table\'s row': `insert into ${P} (order_ref, amount) select p_order, i.qty * i.unit_price from ${I} i where i.order_id = p_order;`,
        'a sub-select that does arithmetic over another table (no aggregate)': `insert into ${P} (order_ref, amount) select p_order, x.t from (select i.qty * i.unit_price as t from ${I} i where i.order_id = p_order) x;`,
      };
      for (const [label, body] of Object.entries(calcCases)) {
        const sp = base(body);
        const c = codes(sp);
        check(!validateSpec(sp).ok && c.includes('computed_value_unguarded'), `calculated: ${label}: refused, and no invariant can describe payments.amount (computed_value_unguarded)`, JSON.stringify(validateSpec(sp).errors.map((e) => `${e.code}`)));
      }
      // the same values stored in a column an invariant CAN describe are accepted once declared
      const withInv = leakyCafe('lkd2');
      check(validateSpec(withInv).ok, 'a calculated total in a column with a declared "= aggregate" invariant is accepted (the cafe, the three shapes)');
      const capOnly = leakyCafe('lkd3'); capOnly.invariants[0] = { name: 'cap_only', table: 'orders', column: 'total', op: '<=', of: { table: 'order_items', via: 'order_id', sum: { column: 'qty', times: 'unit_price' } } };
      check(!validateSpec(capOnly).ok && codes(capOnly).length > 0, 'a "<=" invariant on the column does not pin what the action stored: the spec is refused again');
    }

    section('4c. R7-1 / R7-2: column-level taint over all actions (a column another table feeds; a server-only column fed from a column members write)');
    {
      const O = 'public.rs7__orders'; const I = 'public.rs7__order_items'; const Q = 'public.rs7__quotes';
      const act = (name, body, args = [{ name: 'p_order', type: 'ref' }, { name: 'p_qty', type: 'int' }, { name: 'p_menu', type: 'ref' }]) => ({ name, who: ['member'], elevated: true, args, text: name, body: `begin atomic\n${body}\nend` });
      // the cafe without the invariant and without confirm_order; orders get action_only helper columns
      const mk = (actions, { inv = false, quotes = false, internal = false } = {}) => {
        const sp = clone(cafe('rs7'));
        if (!inv) delete sp.invariants;
        sp.transitions = sp.transitions.filter((t) => !t.by);
        sp.actions = actions;
        const ot = sp.tables.find((t) => t.name === 'orders');
        for (const n of ['last_price', 'helper2']) ot.columns.push({ name: n, label: n, type: 'money', serverSet: { kind: 'action_only' } });
        if (quotes) {
          sp.tables.push({ name: 'quotes', label: 'q', owner: 'who', columns: [
            { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } },
            { name: 'order_id', label: 'o', type: 'ref', required: true, ref: { table: 'orders', onDelete: 'cascade' } },
            { name: 'amount', label: 'a', type: 'money', required: true },
            { name: 'note', label: 'n', type: 'text', max: 20 }] });
          sp.access.push(line('member', ['read', 'create'], 'quotes', { own: true }, 'own quotes'));
        }
        if (internal) sp.tables.push({ name: 'scratch', label: 's', columns: [{ name: 'order_id', label: 'o', type: 'ref', ref: { table: 'orders', onDelete: 'cascade' } }, { name: 'amount', label: 'a', type: 'money' }] });
        return sp;
      };
      const errs = (sp) => validateSpec(sp).errors.map((e) => e.code);
      const copyStep = `  with ni as (insert into ${I} (order_id, menu_id, qty) values (p_order, p_menu, p_qty) returning order_id, unit_price)\n  update ${O} o set last_price = ni.unit_price from ni where o.id = ni.order_id;`;
      const refused = {
        'the reviewer\'s two steps (copy unit_price into last_price, then total = coalesce(total, 0) + last_price * p_qty)': [act('add_item', `${copyStep}\n  update ${O} set total = coalesce(total, 0) + last_price * p_qty where id = p_order;`)],
        'three steps (last_price, then helper2 = last_price, then total = total + helper2 * p_qty)': [act('add_item', `${copyStep}\n  update ${O} set helper2 = last_price where id = p_order;\n  update ${O} set total = coalesce(total, 0) + helper2 * p_qty where id = p_order;`)],
        'through a second helper column, the arithmetic is on the helper': [act('add_item', `${copyStep}\n  update ${O} set helper2 = last_price where id = p_order;`), act('add_total', `  update ${O} set total = total + helper2 where id = p_order;`)],
        'through a second action (one copies, the other calculates)': [act('add_item', copyStep), act('add_total', `  update ${O} set total = total + last_price * p_qty where id = p_order;`)],
        'through ON CONFLICT DO UPDATE': [act('add_item', copyStep), act('upsert_total', `  insert into ${O} (id, total) values (p_order, 0) on conflict (id) do update set total = ${O}.total + ${O}.last_price * p_qty;`)],
        'B3: a FROM alias named like the target table (rs7__orders.unit_price is order_items.unit_price, not the order\'s own column)': [act('add_item', `  update ${O} o set last_price = rs7__orders.unit_price from ${I} rs7__orders where rs7__orders.order_id = o.id and rs7__orders.id = p_item and o.id = p_order;\n  update ${O} set total = coalesce(total, 0) + last_price * p_qty where id = p_order;`, [{ name: 'p_order', type: 'ref' }, { name: 'p_item', type: 'ref' }, { name: 'p_qty', type: 'int' }])],
        'a CASE over the foreign-fed column': [act('add_item', copyStep), act('add_total', `  update ${O} set total = case when p_qty > 0 then last_price else total end where id = p_order;`)],
        'a function over the foreign-fed column': [act('add_item', copyStep), act('add_total', `  update ${O} set total = round(last_price * 1.1) where id = p_order;`)],
        'arithmetic over a bare copy taken in the same statement from another table': [act('add_total', `  update ${O} o set total = o.total + q.amount from ${Q} q where q.order_id = o.id and q.id = p_qty::text::uuid;`)],
      };
      for (const [label, actions] of Object.entries(refused)) {
        const sp = mk(actions, { quotes: label.includes('another table') });
        const c = errs(sp).filter((x) => /^computed_value_/.test(x));
        check(c.length > 0, `R7-1 refused: ${label}`, JSON.stringify(validateSpec(sp).errors.map((e) => `${e.code}`)).slice(0, 200));
      }
      const accepted = {
        'a counter over arguments and literals on a column no other table feeds (total = coalesce(total, 0) + p_qty * 5000)': [act('bump', `  update ${O} set total = coalesce(total, 0) + p_qty * 5000 where id = p_order;`)],
        'a bare copy alone (last_price = the inserted unit_price, nothing calculated from it)': [act('add_item', copyStep)],
      };
      for (const [label, actions] of Object.entries(accepted)) {
        const sp = mk(actions);
        check(validateSpec(sp).ok, `R7-1 accepted: ${label}`, JSON.stringify(validateSpec(sp).errors.map((e) => `${e.code}`)).slice(0, 200));
      }
      const withInv = mk([act('add_item', `${copyStep}\n  update ${O} set total = coalesce(total, 0) + last_price * p_qty where id = p_order;`)], { inv: true });
      check(validateSpec(withInv).ok, 'R7-1 accepted: the same two steps once the "total = sum of the items" invariant is declared (the database checks the result at commit)', JSON.stringify(validateSpec(withInv).errors.map((e) => `${e.code}`)).slice(0, 200));
      // R7-2
      const quote = (extra) => [act('checkout', `  update ${O} o set total = q.amount, status = '확정' from ${Q} q where q.id = p_order and o.id = q.order_id and q.who = app_builder.uid();`, [{ name: 'p_order', type: 'ref' }]), ...(extra || [])];
      const q1 = mk(quote(), { quotes: true });
      const e1 = validateSpec(q1).errors.find((e) => e.code === 'server_value_from_client_column');
      check(!!e1 && /quotes\.amount/.test(e1.message) && /orders\.total/.test(e1.message), 'R7-2 refused: the reviewer\'s checkout (orders.total, action_only, filled from quotes.amount that members write): the message names quotes.amount', e1 ? e1.message.slice(0, 120) : JSON.stringify(errs(q1)));
      const viaScratch = mk([act('stash', `  insert into public.rs7__scratch (order_id, amount) select q.order_id, q.amount from ${Q} q where q.id = p_order;`, [{ name: 'p_order', type: 'ref' }]),
        act('settle', `  update ${O} o set total = s.amount from public.rs7__scratch s where s.order_id = o.id and o.id = p_order;`, [{ name: 'p_order', type: 'ref' }])], { quotes: true, internal: true });
      const e2 = validateSpec(viaScratch).errors.find((e) => e.code === 'server_value_from_client_column');
      check(!!e2 && /scratch\.amount/.test(e2.message), 'R7-2 refused: through an internal column (quotes.amount -> scratch.amount -> orders.total): the message names scratch.amount, which is itself filled from a member-written column', e2 ? e2.message.slice(0, 140) : JSON.stringify(errs(viaScratch)));
      const q3 = mk(quote(), { quotes: true, inv: true });
      check(!validateSpec(q3).errors.some((e) => e.code === 'server_value_from_client_column'), 'R7-2 not applied where an "= aggregate" invariant pins the column (the database refuses a wrong value at commit)');
      const q4 = mk([act('checkout', `  update ${O} o set reject_reason = q.note from ${Q} q where q.id = p_order and o.id = q.order_id;`, [{ name: 'p_order', type: 'ref' }])], { quotes: true });
      check(validateSpec(q4).ok, 'R7-2 not applied to a column members may write anyway (orders.reject_reason copied from quotes.note is accepted)', JSON.stringify(errs(q4)));
    }

    // ---------------------------------------------------------------------- 5. mutants of the new parts
    section('5. mutants of the new parts: each must be caught by an attack (and the structural ones by verify_app)');
    {
      const evMake = (app) => eventSpec(app);
      const lkMake = (app) => leakyCafe(app);
      const attackEv = async (T, a) => seatsAttack(T, a, { trials: 3 });
      const attackLk = async (T, a) => {
        const l = await lateWrites(T, a, 'confirm_cte');
        const b = await wrongTotal(T, a);
        return { held: l.held && b.held, late: l.held, bad: b.held };
      };
      const exec = (sql) => env.su.query(sql);
      const invTriggerNames = (compiled) => compiled.parts.triggers.filter((t) => t.invariant);
      const invHelper = (compiled) => compiled.parts.helpers.find((h) => h.kind === 'inv');
      const mutants = [
        ['ev', 'drop the invariant trigger on the child table (regs)', (a) => { const t = invTriggerNames(a.compiled).find((x) => x.table === 'regs'); return exec(`drop trigger "${t.name}" on public."${a.app}__regs"`); }, true],
        ['ev', 'drop the invariant trigger on the parent table (events)', (a) => { const t = invTriggerNames(a.compiled).find((x) => x.table === 'events'); return exec(`drop trigger "${t.name}" on public."${a.app}__events"`); }, true],
        ['ev', 'disable the child trigger', (a) => { const t = invTriggerNames(a.compiled).find((x) => x.table === 'regs'); return exec(`alter table public."${a.app}__regs" disable trigger "${t.name}"`); }, true],
        ['ev', 'check function always true', (a) => { const h = invHelper(a.compiled); return exec(h.sql.replace('create function', 'create or replace function').replace(h.body, 'select true;')); }, true],
        ['ev', 'check function weakened (capacity + 2)', (a) => { const h = invHelper(a.compiled); return exec(h.sql.replace('create function', 'create or replace function').replace(h.body, h.body.replace(/<= p\."capacity"/, '<= p."capacity" + 2'))); }, true],
        ['lk', 'drop the invariant trigger on the child table (order_items)', (a) => { const t = invTriggerNames(a.compiled).find((x) => x.table === 'order_items'); return exec(`drop trigger "${t.name}" on public."${a.app}__order_items"`); }, true],
        ['lk', 'drop the invariant trigger on the parent table (orders)', (a) => { const t = invTriggerNames(a.compiled).find((x) => x.table === 'orders'); return exec(`drop trigger "${t.name}" on public."${a.app}__orders"`); }, true],
        ['lk', 'check function always true', (a) => { const h = invHelper(a.compiled); return exec(h.sql.replace('create function', 'create or replace function').replace(h.body, 'select true;')); }, true],
        ['lk', 'check function weakened (= becomes >=)', (a) => { const h = invHelper(a.compiled); return exec(h.sql.replace('create function', 'create or replace function').replace(h.body, h.body.replace(/\) = p\."total"/, ') >= p."total"'))); }, true],
        ['lk', 'check function weakened (the sum ignores the quantity)', (a) => { const h = invHelper(a.compiled); return exec(h.sql.replace('create function', 'create or replace function').replace(h.body, h.body.replace(/\* c\."unit_price"/, '* 1'))); }, true],
      ];
      let n = 0;
      for (const [kind, label, mutate, structural] of mutants) {
        n++;
        const spec = kind === 'ev' ? evMake(`mu${n}`) : lkMake(`mu${n}`);
        const a = await S.build(spec, { users: kind === 'ev' ? 13 : 1 });
        const base = await S.verify(a.app);
        await mutate(a);
        const v = await S.verify(a.app);
        const r = kind === 'ev' ? await attackEv(S, a) : await attackLk(S, a);
        check(!r.held, `mutant (${kind === 'ev' ? 'seats' : 'cafe total'}): ${label}: an attack gets a wrong state through (killed)`, JSON.stringify(r).slice(0, 160));
        if (structural) check(base.length === 0 && v.length > 0, `mutant: ${label}: verify_app was clean before and reports it after`, JSON.stringify(v).slice(0, 160));
      }
      // the isolation setting: API roles back on READ COMMITTED. Round 6: the database FAILS CLOSED (every rule that needs SERIALIZABLE refuses)
      await env.h.setIsolation(null);
      const a = await S.build(rcSpec('muiso'), { users: 2 });
      const vIso = await S.verify(a.app);
      const wIso = await rcWrites(S, a, 'api');
      check(allRefused(wIso), 'the API roles back on READ COMMITTED: an event insert, a registration, a limited note and an action are each refused with not_serializable and store nothing (fail closed)', JSON.stringify(Object.fromEntries(Object.entries(wIso.r).map(([k, v]) => [k, v.ok ? 'ok' : v.err]))).slice(0, 220));
      check(vIso.some((m) => /isolation: anon/.test(m)) && vIso.some((m) => /isolation: authenticated/.test(m)), 'verify_app names the missing isolation setting of anon and authenticated', JSON.stringify(vIso).slice(0, 200));
      const aD = await D.build(rcSpec('mudiso'), { users: 2 });
      const vD = await D.verify(aD.app);
      check(vD.some((m) => /isolation: anon/.test(m)) && vD.some((m) => /isolation: authenticated/.test(m)), 'verify_dedicated names the missing isolation setting of anon and authenticated', JSON.stringify(vD).slice(0, 200));
      await env.h.setIsolation('serializable');
      check((await S.verify(a.app)).length === 0 && !(await D.verify(aD.app)).some((m) => /isolation/.test(m)), 'both verifications are clean again once the setting is back');
      const rBack = await seatsAttack(S, await S.build(eventSpec('mubk'), { users: 13 }), { trials: 3 });
      check(rBack.per.every((n) => n === 3), 'with SERIALIZABLE restored the seat race is closed again (3 seats filled, no more, in every trial)', JSON.stringify(rBack.per));
    }

    // ---------------------------------------------------------------------- 6. R6-2: fail closed on a path that does not get the setting
    section('6. (shared and dedicated) a path that reaches the tables at READ COMMITTED is refused, not let through; trusted paths open SERIALIZABLE');
    for (const T of [S, D]) {
      const tag = T.dedicated ? 'dedicated' : 'shared';
      const p = T.dedicated ? 'd' : 's';
      const a = await T.build(rcSpec(`${p}rc`), { users: 12 });
      const w = await rcWrites(T, a, 'plain');
      check(allRefused(w), `${tag}: plain SET ROLE path (setting present on the role, not applied to this session): event, registration, limited note and action are each refused with not_serializable, nothing stored`, JSON.stringify(Object.fromEntries(Object.entries(w.r).map(([k, v]) => [k, v.ok ? 'ok' : v.err]))).slice(0, 220));
      // the reviewer's limit attack: 4 of 5 notes used today, then 10 simultaneous inserts on the plain path
      const tok = T.claims(a.users[2], a.app);
      for (let i = 0; i < 4; i++) await T.owner(a.app, `insert into public."${a.app}__notes" (who, body) values ($1, 'old')`, [a.users[2]]);
      const race = await Promise.all(Array.from({ length: 10 }, async (_, i) => plainRequest(await T.conn(i), tok, (q) => q(`insert into public."${a.app}__notes" (body) values ('race')`, []))));
      const stored = (await T.env.admin.query(`select count(*)::int c from public."${a.app}__notes" where who = $1`, [a.users[2]])).rows[0].c;
      check(cnt(race, (x) => x.ok) === 0 && stored === 4, `${tag}: the 5-per-day limit attack (4 used, 10 simultaneous inserts at READ COMMITTED): all 10 refused, still 4 notes (accepted ${cnt(race, (x) => x.ok)}, stored ${stored})`, race[0].err);
      // the same 10 through the API path (serializable): exactly one is accepted
      const api = await Promise.all(Array.from({ length: 10 }, async (_, i) => T.R(await T.conn(i), tok, `insert into public."${a.app}__notes" (body) values ('race')`, [])));
      check(cnt(api, (x) => x.ok) === 1, `${tag}: the same attack through the API path (SERIALIZABLE): exactly 1 accepted (${cnt(api, (x) => x.ok)})`);
      // trusted paths: the admin connection opens SERIALIZABLE (its role default) and works; forced to READ COMMITTED it is refused too
      const okOwner = await tryq((async () => T.owner(a.app, `insert into public."${a.app}__events" (host, title, capacity) values ($1, 'trusted', 2)`, [a.users[1]]))());
      check(okOwner.ok, `${tag}: the platform admin connection (SERIALIZABLE by role default) can write as the owner role`, okOwner.err);
      await T.env.admin.query('begin isolation level read committed');
      await T.env.admin.query(`set local role "app_${a.app}_owner"`);
      const rcOwner = await tryq(T.env.admin.query(`insert into public."${a.app}__events" (host, title, capacity) values ($1, 'rc', 2)`, [a.users[1]]).then(async (r) => { await T.env.admin.query('commit'); return r; }));
      await T.env.admin.query('rollback').catch(() => {});
      check(!rcOwner.ok && /not_serializable/.test(rcOwner.err), `${tag}: the same admin connection forced to READ COMMITTED is refused`, rcOwner.err);
      const vv = await T.verify(a.app);
      check(vv.length === 0, `${tag}: verify is clean after all of it`, JSON.stringify(vv).slice(0, 160));
    }

    section('7. mutants of the fail-closed assertions: each removed assertion lets exactly its own write through at READ COMMITTED');
    {
      const assertion = /\n?\s*if not app_builder\.is_serializable\(\) then\s*raise exception using errcode = 'P0001', message = 'not_serializable';\s*end if;/;
      const defOf = async (app, name) => (await env.su.query(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1 and p.proname = $2`, [app, name])).rows[0].d;
      const mutants = [
        ['the action guard', 'memo', async (a) => { const c = compileFor(rcSpec(a.app)); const act = c.parts.actions[0]; const first = act.guard.split('\n').find((x) => /is_serializable/.test(x)); return env.su.query(act.sql.replace('create function', 'create or replace function').replace(act.guard, act.guard.replace(first, ''))); }],
        // R7-3: the write policies are a second layer on every table, so a trigger's assertion is only observable with the policy of that verb dropped as well
        ['the limit trigger and its table\'s insert policy', 'note', async (a) => { await env.su.query((await defOf(a.app, 'trg_notes_lim')).replace(assertion, '')); return dropPol(a, 'notes', 'i'); }],
        ['the parent invariant trigger and its table\'s insert policy', 'event', async (a) => { await env.su.query((await defOf(a.app, 'trg_events_inv_seats_p')).replace(assertion, '')); return dropPol(a, 'events', 'i'); }],
        ['the child invariant trigger and its table\'s insert policy', 'reg', async (a) => { await env.su.query((await defOf(a.app, 'trg_regs_inv_seats_c')).replace(assertion, '')); return dropPol(a, 'regs', 'i'); }],
        // R7-3: tables with neither a limit nor an invariant: the policy is the only fail-closed assertion
        ['the insert policy of a plain table (blocks)', 'block', async (a) => dropPol(a, 'blocks', 'i')],
        ['the insert policy under a parent-state rule (chats)', 'chat', async (a) => dropPol(a, 'chats', 'i')],
        ['the update policy of a status change (listings)', 'status', async (a) => dropPol(a, 'listings', 'u')],
      ];
      const dropPol = (a, table, verb) => env.su.query(`drop policy app_builder_serial_${verb} on public."${a.app}__${table}"`);
      let n = 0;
      for (const [label, writeKey, mutate] of mutants) {
        n++;
        const a = await S.build(rcSpec(`mf${n}`), { users: 2 });
        const base = await S.verify(a.app);
        await mutate(a);
        const v = await S.verify(a.app);
        const w = await rcWrites(S, a, 'plain');
        // an UPDATE refused by a policy USING is silent (no row matches), so the status write counts as through only when the row really changed
        const through = Object.keys(w.r).filter((k) => w.r[k].ok && k !== 'status');
        if (w.statusChanged) through.push('status');
        check(through.length === 1 && through[0] === writeKey, `mutant: assertion removed from ${label}: the ${writeKey} write now gets through at READ COMMITTED and only that one (through: ${through.join(',') || 'none'})`, JSON.stringify(Object.fromEntries(Object.entries(w.r).map(([k, x]) => [k, x.ok ? 'ok' : x.err]))).slice(0, 200));
        check(base.length === 0 && v.length > 0, `mutant: assertion removed from ${label}: verify_app was clean before and reports it after`, JSON.stringify(v).slice(0, 140));
      }
      // the limit attack of the reviewer against the mutated limit trigger: the race gets past the limit (14 rows in the review)
      const a = await S.build(rcSpec('mflim'), { users: 3 });
      await env.su.query((await defOf(a.app, 'trg_notes_lim')).replace(assertion, ''));
      const tokL = S.claims(a.users[2], a.app);
      const raceL = await Promise.all(Array.from({ length: 10 }, async (_, i) => plainRequest(await S.conn(i), tokL, (q) => q(`insert into public."${a.app}__notes" (body) values ('race')`, []))));
      check(cnt(raceL, (x) => x.ok) === 0, `layering: with only the limit trigger's assertion removed the table's write policy still refuses all 10 READ COMMITTED inserts (accepted ${cnt(raceL, (x) => x.ok)})`, raceL[0].err);
      await dropPol(a, 'notes', 'i');
      const tok = S.claims(a.users[2], a.app);
      for (let i = 0; i < 4; i++) await S.owner(a.app, `insert into public."${a.app}__notes" (who, body) values ($1, 'old')`, [a.users[2]]);
      const race = await Promise.all(Array.from({ length: 10 }, async (_, i) => plainRequest(await S.conn(i), tok, (q) => q(`insert into public."${a.app}__notes" (body) values ('race')`, []))));
      const stored = (await env.admin.query(`select count(*)::int c from public."${a.app}__notes" where who = $1`, [a.users[2]])).rows[0].c;
      check(stored > 5, `mutant: with the limit trigger's assertion and the insert policy removed the reviewer's attack gets past the limit (stored ${stored} of 5)`);
    }

    section('8. R8-A1: a copy column is kept by the platform for every writer, an elevated action (the app owner role) included');
    {
      const changeSpec = (app) => {
        const sp = clone(cafe(app));
        sp.actions.push({ name: 'change_item', who: ['member'], elevated: true, args: [{ name: 'p_item', type: 'ref' }, { name: 'p_menu', type: 'ref' }], text: 'swap the menu item of an own item on an open order',
          body: `begin atomic\n  select app_builder.require(exists (select 1 from public.${app}__order_items i join public.${app}__orders o on o.id = i.order_id where i.id = p_item and o.customer = app_builder.uid() and o.status = '접수'), 'not_yours');\n  update public.${app}__order_items set menu_id = p_menu where id = p_item;\nend` });
        return sp;
      };
      const vs = validateSpec(changeSpec('cpa'));
      check(vs.ok, 'the reviewer\'s change_item action (updates the via column of a copy) is a valid spec', JSON.stringify(vs.errors.map((e) => e.code)));
      const assign = changeSpec('cpb'); assign.actions[2].body = assign.actions[2].body.replace('set menu_id = p_menu', 'set unit_price = 1');
      check(validateSpec(assign).errors.some((e) => e.code === 'copy_column_written'), 'an action that assigns the copy column itself is refused (copy_column_written)', JSON.stringify(validateSpec(assign).errors.map((e) => e.code)));
      const attack = async (T, a) => {
        const tok = T.claims(a.users[0], a.app); const c = await T.conn(0);
        const water = (await T.owner(a.app, `insert into public."${a.app}__menu" (name, price) values ('water', 1) returning id`)).rows[0].id;
        const latte = (await T.owner(a.app, `insert into public."${a.app}__menu" (name, price) values ('latte', 5000) returning id`)).rows[0].id;
        const o = (await T.R(c, tok, `insert into public."${a.app}__orders" default values returning id`, [])).rows[0].id;
        const it = (await T.R(c, tok, `insert into public."${a.app}__order_items" (order_id, menu_id, qty) values ($1, $2, 20) returning id`, [o, water])).rows[0].id;
        const ch = await T.R(c, tok, `select public."${a.app}__change_item"($1, $2)`, [it, latte]);
        const cf = await T.R(c, tok, `select public."${a.app}__confirm_order"($1)`, [o]);
        const row = (await T.env.admin.query(`select i.unit_price, o.total from public."${a.app}__order_items" i join public."${a.app}__orders" o on o.id = i.order_id where i.id = $1`, [it])).rows[0];
        return { ch, cf, unit: Number(row.unit_price), total: Number(row.total) };
      };
      for (const T of [S, D]) {
        const tag = T.dedicated ? 'dedicated' : 'shared';
        const a = await T.build(changeSpec(`${T.dedicated ? 'd' : 's'}cp`), { users: 2 });
        const r = await attack(T, a);
        check(r.ch.ok && r.unit === 5000 && r.total === 100000, `${tag}: 20 waters changed to latte by the action: the copied unit_price follows (5000) and the confirmed total is 100000`, JSON.stringify({ unit: r.unit, total: r.total, ch: r.ch.ok ? 'ok' : r.ch.err, cf: r.cf.ok ? 'ok' : r.cf.err }));
        const v = await T.verify(a.app);
        check(v.length === 0, `${tag}: verify is clean`, JSON.stringify(v).slice(0, 160));
      }
      // mutants: the copy refresh removed from the owner-role branch of the update trigger: the reviewer's attack must then work (so the test sees the part)
      for (const T of [S, D]) {
        const tag = T.dedicated ? 'dedicated' : 'shared';
        const a = await T.build(changeSpec(`${T.dedicated ? 'd' : 's'}cm`), { users: 2 });
        const ex = T.dedicated ? T.env.su || T.env.admin : env.su;
        const def = (await ex.query(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1 and p.proname = 'trg_order_items_bu'`, [a.app])).rows[0].d;
        const mutated = def.replace(/(if current_user operator\(pg_catalog\.=\)[^\n]* then\n)[\s\S]*?(\s*return new;\n\s*end if;)/, '$1$2');
        check(mutated !== def, `${tag}: mutant: the copy refresh is cut out of the owner-role branch`);
        await ex.query(mutated);
        const r = await attack(T, a);
        check(r.unit === 1 && r.total === 20, `${tag}: mutant: with the owner-role copy refresh removed the reviewer's attack works (unit_price ${r.unit}, total ${r.total}): the test sees the part`);
      }
    }

    section('9. R9: an owner-role (action) write gets every declared rule: the caller owns its rows, created_at is the database clock, states move only along declared transitions');
    {
      const act = (name, args, body, who = ['member']) => ({ name, who, elevated: true, args, text: name, body: `begin atomic\n${body}\nend` });
      const ownerAs = async (T, a, uid, sql, args = [], marker) => {
        const c = T.env.admin;
        await c.query('begin isolation level serializable');
        try {
          await c.query(`set local role "app_${a.app}_owner"`);
          await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(T.claims(uid, a.app))]);
          if (marker) await c.query(`select set_config('app_builder.action', $1, true)`, [marker]);          // what an action's prologue does
          const r = await c.query(sql, args);
          await c.query('commit');
          return { ok: true, rows: r.rows };
        } catch (e) { await c.query('rollback').catch(() => {}); return { ok: false, err: e.message.slice(0, 100) }; }
      };
      const bazaarX = (app, withBackdated) => {
        const sp = clone(bazaar(app)); sp.join = { method: 'anyone' }; const l = `public.${app}__listings`;
        sp.actions = withBackdated ? [act('post_backdated', [{ name: 'p_title', type: 'text' }], `  insert into ${l} (title, price, created_at) values (p_title, 1, now() - make_interval(0, 0, 0, 2));`)] : [];
        return sp;
      };
      const cafeX = (app) => clone(cafe(app));
      // validator: the reviewer's R9-1 and R9-2 actions are refused; the shipped cafe is accepted
      const px = bazaarX('r9v'); px.actions.push(act('post_as', [{ name: 'p_title', type: 'text' }, { name: 'p_user', type: 'user' }], `  insert into public.r9v__listings (title, price, seller) values (p_title, 1, p_user);`));
      check(validateSpec(px).errors.some((e) => e.code === 'uid_column_not_caller'), 'R9-1 validator: an action that sets the seller from an argument is refused (uid_column_not_caller)', JSON.stringify(validateSpec(px).errors.map((e) => e.code)));
      const cx = cafeX('r9c'); cx.actions.push(act('set_status', [{ name: 'p_order', type: 'ref' }, { name: 'p_status', type: 'text' }], `  update public.r9c__orders set status = p_status where id = p_order and customer = app_builder.uid();`));
      check(validateSpec(cx).errors.some((e) => e.code === 'state_change_not_declared'), 'R9-2 validator: an action that sets the order status from an argument is refused (state_change_not_declared)', JSON.stringify(validateSpec(cx).errors.map((e) => e.code)));
      const cy = cafeX('r9d'); cy.actions.push(act('pick_up', [{ name: 'p_order', type: 'ref' }], `  update public.r9d__orders set status = '접수' where id = p_order and customer = app_builder.uid();`));
      check(validateSpec(cy).errors.some((e) => e.code === 'state_change_not_declared'), 'R9-2 validator: a literal that no declared transition leads to (back to 접수) is refused', JSON.stringify(validateSpec(cy).errors.map((e) => e.code)));
      check(validateSpec(cafeX('r9e')).ok && validateSpec(bazaarX('r9f', true)).ok, 'the shipped cafe (confirm_order named by its 접수 -> 확정 transition, stamps.customer forOthers) and the backdating action are valid specs');
      const cz = cafeX('r9g'); cz.tables.find((t) => t.name === 'stamps').columns[0].serverSet = { kind: 'uid' };
      check(validateSpec(cz).errors.some((e) => e.code === 'uid_column_not_caller'), 'without forOthers the cafe add_stamp (customer copied from the order) is refused: the declaration is what lets staff stamp a customer');

      for (const T of [S, D]) {
        const tag = T.dedicated ? 'dedicated' : 'shared';
        const pre = T.dedicated ? 'd' : 's';
        // ---- R9-1 and R9-3 on the bazaar
        const b = await T.build(bazaarX(`${pre}r9b`, true), { users: 2 });
        const [s1, s2] = b.users;
        const L = `public."${b.app}__listings"`;
        const r1 = await ownerAs(T, b, s1, `insert into ${L} (title, price, seller) values ('x', 1, $1)`, [s2]);
        check(!r1.ok && /owner_column_not_caller/.test(r1.err), `${tag}: R9-1 run time: the owner role cannot create a listing in another member's name`, r1.err);
        const r1b = await ownerAs(T, b, s1, `insert into ${L} (title, price) values ('mine', 1) returning seller`);
        check(r1b.ok && r1b.rows[0].seller === s1, `${tag}: R9-1: an insert without a seller is the caller's`);
        const r1c = await ownerAs(T, b, s1, `update ${L} set seller = $1 where title = 'mine'`, [s2]);
        check(!r1c.ok && /owner_column_not_caller/.test(r1c.err), `${tag}: R9-1 run time: the owner role cannot hand a row to another member`, r1c.err);
        const t1 = T.claims(s1, b.app); const c1 = await T.conn(0);
        const calls = [];
        for (let i = 0; i < 4; i++) calls.push(await T.R(c1, t1, `select public."${b.app}__post_backdated"($1)`, ['t' + i]));
        const mine = (await T.env.admin.query(`select count(*)::int n, min(created_at) lo from ${L} where seller = $1`, [s1])).rows[0];
        check(calls.filter((x) => x.ok).length === 2 && /limit_reached/.test(calls[3].err || '') && mine.n === 3, `${tag}: R9-3: backdating action: the daily limit (3, one already used above) holds, stored ${mine.n}`, calls.map((x) => (x.ok ? 'ok' : x.err)).join(' | '));
        const old = (await T.env.admin.query(`select count(*)::int n from ${L} where created_at < now() - interval '1 hour'`)).rows[0].n;
        check(old === 0, `${tag}: R9-3: created_at is the database clock for an action insert too (rows older than an hour: ${old})`);
        const r2ok = await T.R(await T.conn(1), T.claims(s2, b.app), `select public."${b.app}__post_backdated"('mine')`, []);
        check(r2ok.ok, `${tag}: R9-1/R9-3: another member's quota is untouched`, r2ok.err);
        check((await T.verify(b.app)).length === 0, `${tag}: verify is clean (bazaar)`);
        // ---- R9-2 on the cafe
        const c = await T.build(cafeX(`${pre}r9c`), { users: 2, roles: { 1: 'staff' } });
        const [cust, staff] = c.users;
        const O = `public."${c.app}__orders"`;
        const oid = (await T.owner(c.app, `insert into ${O} (customer) values ($1) returning id`, [cust])).rows[0].id;
        const jump = await ownerAs(T, c, cust, `update ${O} set status = '픽업' where id = $1`, [oid]);
        check(!jump.ok && /transition_not_allowed/.test(jump.err), `${tag}: R9-2 run time: the owner role cannot jump 접수 -> 픽업`, jump.err);
        const bornLate = await ownerAs(T, c, cust, `insert into ${O} (status) values ('픽업')`);
        check(!bornLate.ok && /transition_not_allowed/.test(bornLate.err), `${tag}: R9-2 run time: an owner-role insert cannot start in a later state`, bornLate.err);
        const confirm = await ownerAs(T, c, cust, `update ${O} set status = '확정' where id = $1`, [oid], 'confirm_order');
        check(confirm.ok, `${tag}: R9-2: the by-only move 접수 -> 확정 (confirm_order) is allowed for the owner role`, confirm.err);
        const memberMove = await ownerAs(T, c, cust, `update ${O} set status = '만드는중' where id = $1`, [oid]);
        check(!memberMove.ok && /transition_not_allowed/.test(memberMove.err), `${tag}: R9-2 run time: a customer cannot make the staff-only move 확정 -> 만드는중 through the owner role`, memberMove.err);
        const staffMove = await ownerAs(T, c, staff, `update ${O} set status = '만드는중' where id = $1`, [oid]);
        check(staffMove.ok, `${tag}: R9-2: the same move is allowed when the caller is staff`, staffMove.err);
        const platformMove = await T.owner(c.app, `update ${O} set status = '픽업' where id = $1`, [oid]).then(() => true, () => false);
        check(platformMove, `${tag}: a platform-side write (no acting member) is left as given`);
        check((await T.verify(c.app)).length === 0, `${tag}: verify is clean (cafe)`);
      }
      // ---- mutants: each new run-time part cut out lets exactly its own attack through
      const defOfT = async (T, app, name) => (await T.env.su.query(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1 and p.proname = $2`, [app, name])).rows[0].d;
      for (const T of [S, D]) {
        const tag = T.dedicated ? 'dedicated' : 'shared';
        const pre = T.dedicated ? 'd' : 's';
        const mutate = async (app, fn, from, to) => { const d = await defOfT(T, app, fn); const m = d.split(from).join(to); if (m === d) throw new Error(`mutant text not found in ${fn}: ${from}`); await T.env.su.query(m); };
        let b = await T.build(bazaarX(`${pre}m9a`, true), { users: 2 });
        await mutate(b.app, 'trg_listings_bi', 'if app_builder.uid() is not null and new."seller" is not null and', 'if false and');
        let r = await ownerAs(T, b, b.users[0], `insert into public."${b.app}__listings" (title, price, seller) values ('x', 1, $1) returning seller`, [b.users[1]]);
        check(r.ok && r.rows[0].seller === b.users[1], `${tag}: mutant: the owner-role uid check cut out of the insert trigger: the listing is created in another member's name`, r.err);
        b = await T.build(bazaarX(`${pre}m9b`, true), { users: 2 });
        await mutate(b.app, 'trg_listings_bu', 'if app_builder.uid() is not null and new."seller" is distinct from old."seller" then', 'if false then');
        await T.owner(b.app, `insert into public."${b.app}__listings" (seller, title, price) values ($1, 'z', 1)`, [b.users[0]]);
        r = await ownerAs(T, b, b.users[0], `update public."${b.app}__listings" set seller = $1 where title = 'z'`, [b.users[1]]);
        check(r.ok, `${tag}: mutant: the owner-role uid check cut out of the update trigger: a row can be handed to another member`, r.err);
        b = await T.build(bazaarX(`${pre}m9c`, true), { users: 2 });
        await mutate(b.app, 'trg_listings_bi', 'or app_builder.uid() is not null then', 'then');
        await mutate(b.app, 'trg_listings_lim', ', case when app_builder.uid() is null then new."created_at" else pg_catalog.now() end);', ', new."created_at");');
        const tk = T.claims(b.users[0], b.app); const cc = await T.conn(0);
        const bl = []; for (let i = 0; i < 6; i++) bl.push(await T.R(cc, tk, `select public."${b.app}__post_backdated"($1)`, ['t' + i]));
        check(bl.filter((x) => x.ok).length > 3, `${tag}: mutant: created_at forcing and the limit's own clock cut out: the reviewer's backdating gets past the limit (${bl.filter((x) => x.ok).length} of 6 accepted, limit 3)`);
        const cf = await T.build(cafeX(`${pre}m9d`), { users: 2, roles: { 1: 'staff' } });
        await mutate(cf.app, 'trg_orders_bu', 'if app_builder.uid() is not null and new."status" is distinct from old."status" then', 'if false then');
        const oid = (await T.owner(cf.app, `insert into public."${cf.app}__orders" (customer) values ($1) returning id`, [cf.users[0]])).rows[0].id;
        r = await ownerAs(T, cf, cf.users[0], `update public."${cf.app}__orders" set status = '픽업' where id = $1`, [oid]);
        check(r.ok, `${tag}: mutant: the owner-role transition check cut out: the customer jumps 접수 -> 픽업`, r.err);
      }
    }

    section('10. R10-1: a by-move needs the marker of the action that is running; a who-move needs the caller\'s who and row scope');
    {
      const act = (name, args, body, who = ['member']) => ({ name, who, elevated: true, args, text: name, body: `begin atomic\n${body}\nend` });
      const ownerAs = async (T, a, uid, sql, args = [], marker) => {
        const c = T.env.admin;
        await c.query('begin isolation level serializable');
        try {
          await c.query(`set local role "app_${a.app}_owner"`);
          await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(T.claims(uid, a.app))]);
          if (marker) await c.query(`select set_config('app_builder.action', $1, true)`, [marker]);
          const r = await c.query(sql, args);
          await c.query('commit');
          return { ok: true, rows: r.rows };
        } catch (e) { await c.query('rollback').catch(() => {}); return { ok: false, err: e.message.slice(0, 100) }; }
      };
      const cafeR = (app) => {
        const sp = clone(cafe(app)); const o = `public.${app}__orders`;
        sp.transitions.push({ table: 'orders', column: 'status', from: '준비완료', to: '확정', who: [{ role: 'staff' }] });              // the reviewer's staff transition
        sp.transitions.push({ table: 'orders', column: 'status', from: '*', to: '거절', by: ['cancel_order'] });                       // by with from '*'
        sp.transitions.push({ table: 'orders', column: 'status', from: '확정', to: '접수', who: [{ role: 'staff' }], by: ['reopen2'] });  // by combined with who
        sp.actions.push(act('cancel_order', [{ name: 'p_order', type: 'ref' }], `  update ${o} set status = '거절' where id = p_order and customer = app_builder.uid();`));
        sp.actions.push(act('reopen2', [{ name: 'p_order', type: 'ref' }], `  update ${o} set status = '접수' where id = p_order and customer = app_builder.uid();`));
        return sp;
      };
      // validator: the reviewer's reopen (a member action to a state only staff may reach) is refused up front
      const rx = cafeR('r10v'); rx.actions.push(act('reopen', [{ name: 'p_order', type: 'ref' }], `  update public.r10v__orders set status = '확정' where id = p_order and customer = app_builder.uid();`));
      check(validateSpec(rx).errors.some((e) => e.code === 'state_change_not_declared'), 'R10-1 validator: the reviewer\'s reopen (member action to 확정; the only other transition to it is staff) is refused', JSON.stringify(validateSpec(rx).errors.map((e) => e.code)));
      check(validateSpec(cafeR('r10w')).ok, 'R10-1 validator: by with from "*", by combined with who, and the shipped confirm_order are accepted', JSON.stringify(validateSpec(cafeR('r10w')).errors.map((e) => e.code)));
      const fx = cafeR('r10x'); fx.actions.push(act('forge', [{ name: 'p_order', type: 'ref' }], `  select set_config('app_builder.action', 'confirm_order', true);\n  update public.r10x__orders set status = '확정' where id = p_order;`));
      check(!validateSpec(fx).ok, 'an action body cannot call set_config (the marker cannot be forged from inside an action)', JSON.stringify(validateSpec(fx).errors.map((e) => e.code)));
      for (const T of [S, D]) {
        const tag = T.dedicated ? 'dedicated' : 'shared';
        const pre = T.dedicated ? 'd' : 's';
        const c = await T.build(cafeR(`${pre}r10`), { users: 2, roles: { 1: 'staff' } });
        const [cust, staff] = c.users; const O = `public."${c.app}__orders"`;
        const mk = async () => (await T.owner(c.app, `insert into ${O} (customer) values ($1) returning id`, [cust])).rows[0].id;
        // the reviewer's attack: a write the run-time check sees with no marker (an action that is not the named mover): 접수 -> 확정 as the customer
        const o1 = await mk();
        const a1 = await ownerAs(T, c, cust, `update ${O} set status = '확정' where id = $1`, [o1]);
        check(!a1.ok && /transition_not_allowed/.test(a1.err), `${tag}: R10-1: an owner-role write to 확정 with no named action running is refused (the reviewer's reopen)`, a1.err);
        const a2 = await ownerAs(T, c, cust, `update ${O} set status = '확정' where id = $1`, [o1], 'reopen');
        check(!a2.ok && /transition_not_allowed/.test(a2.err), `${tag}: R10-1: running as an action that is not named (reopen) is refused`, a2.err);
        const a3 = await ownerAs(T, c, cust, `update ${O} set status = '확정' where id = $1`, [o1], 'confirm_order');
        check(a3.ok, `${tag}: R10-1: the named action (confirm_order) can make the move`, a3.err);
        // forging from the client: the marker set by a client changes nothing (a client write never reads it), the real action sets its own
        const o2 = await mk();
        const cc = await T.conn(0); const ct = T.claims(cust, c.app);
        const f1 = await T.R(cc, ct, `with f as (select set_config('app_builder.action', 'confirm_order', true)) update ${O} set status = '확정' where id = $1 and exists (select 1 from f)`, [o2]);
        const st = (await T.env.admin.query(`select status from ${O} where id = $1`, [o2])).rows[0].status;
        check(st === '접수', `${tag}: R10-1: a client that sets the marker itself and updates the table still cannot move the order (${f1.ok ? 'ok, status ' + st : f1.err})`);
        const f2 = await T.R(cc, ct, `select set_config('app_builder.action', 'confirm_order', true), public."${c.app}__reopen2"($1)`, [o2]);
        check(!f2.ok || (await T.env.admin.query(`select status from ${O} where id = $1`, [o2])).rows[0].status === '접수', `${tag}: R10-1: forging the marker in the same request as another action changes nothing (the action's own prologue sets its name)`, f2.err);
        const gone = await T.R(cc, ct, `select public."${c.app}__confirm_order"($1)`, [o2]);
        check(gone.ok, `${tag}: R10-1: confirm_order still works end to end (its prologue sets the marker)`, gone.err);
        // by with from '*': cancel_order from any state; a different action cannot
        const o3 = await mk();
        await T.owner(c.app, `update ${O} set status = '픽업' where id = $1`, [o3]);
        const x1 = await T.R(cc, ct, `select public."${c.app}__cancel_order"($1)`, [o3]);
        const x2 = await ownerAs(T, c, cust, `update ${O} set status = '거절' where id = $1`, [await mk()], 'reopen2');
        check(x1.ok && (await T.env.admin.query(`select status from ${O} where id = $1`, [o3])).rows[0].status === '거절', `${tag}: by with from "*": cancel_order moves a 픽업 order to 거절`, x1.err);
        check(!x2.ok && /transition_not_allowed/.test(x2.err), `${tag}: by with from "*": another action cannot make that move`, x2.err);
        // by combined with who: reopen2 (by) for the customer; staff through who without any marker; a customer without the marker is refused
        const o4 = await mk();
        await T.owner(c.app, `update ${O} set status = '확정' where id = $1`, [o4]);
        const w1 = await T.R(cc, ct, `select public."${c.app}__reopen2"($1)`, [o4]);
        check(w1.ok && (await T.env.admin.query(`select status from ${O} where id = $1`, [o4])).rows[0].status === '접수', `${tag}: by combined with who: the named action moves 확정 -> 접수 for a customer`, w1.err);
        const o5 = await mk();
        await T.owner(c.app, `update ${O} set status = '확정' where id = $1`, [o5]);
        const w2 = await ownerAs(T, c, staff, `update ${O} set status = '접수' where id = $1`, [o5]);
        const o6 = await mk(); await T.owner(c.app, `update ${O} set status = '확정' where id = $1`, [o6]);
        const w3 = await ownerAs(T, c, cust, `update ${O} set status = '접수' where id = $1`, [o6]);
        check(w2.ok, `${tag}: by combined with who: staff make the same move through who, no marker needed`, w2.err);
        check(!w3.ok && /transition_not_allowed/.test(w3.err), `${tag}: by combined with who: a customer without the marker is refused`, w3.err);
        check((await T.verify(c.app)).length === 0, `${tag}: verify is clean`);
        // row scope of a who-based move (bazaar 판매중 -> 예약중 is who member, the update line is "own")
        const bx = clone(bazaar(`${pre}r10b`)); bx.join = { method: 'anyone' };
        const b = await T.build(bx, { users: 2 });
        const LB = `public."${b.app}__listings"`;
        const lid = (await T.owner(b.app, `insert into ${LB} (seller, title, price) values ($1, 'x', 1) returning id`, [b.users[0]])).rows[0].id;
        const rs1 = await ownerAs(T, b, b.users[1], `update ${LB} set status = '예약중' where id = $1`, [lid]);
        const rs2 = await ownerAs(T, b, b.users[0], `update ${LB} set status = '예약중' where id = $1`, [lid]);
        check(!rs1.ok && /transition_not_allowed/.test(rs1.err), `${tag}: row scope: another member's owner-role write of a who-move on a row they could not change through the table API is refused`, rs1.err);
        check(rs2.ok, `${tag}: row scope: the seller's own write of the same move is allowed`, rs2.err);
      }
      // mutant: the marker check removed from the owner-role transition check
      for (const T of [S, D]) {
        const tag = T.dedicated ? 'dedicated' : 'shared';
        const c = await T.build(cafeR(`${T.dedicated ? 'd' : 's'}m10`), { users: 2, roles: { 1: 'staff' } });
        const d = (await T.env.su.query(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1 and p.proname = 'trg_orders_bu'`, [c.app])).rows[0].d;
        const m2 = d.split(`coalesce(pg_catalog.current_setting('app_builder.action', true), '') operator(pg_catalog.=) any (array['confirm_order']::pg_catalog.text[])`).join('true');
        check(m2 !== d, `${tag}: mutant: the marker comparison is cut out of the owner-role transition check`);
        await T.env.su.query(m2);
        const oid = (await T.owner(c.app, `insert into public."${c.app}__orders" (customer) values ($1) returning id`, [c.users[0]])).rows[0].id;
        const r = await ownerAs(T, c, c.users[0], `update public."${c.app}__orders" set status = '확정' where id = $1`, [oid]);
        check(r.ok, `${tag}: mutant: with the marker comparison removed the reviewer's reopen gets through (the test sees the part)`, r.err);
      }
    }

    section('11. R11: every emitted check fails closed on NULL (a NULL row scope, a NULL state, an unset marker)');
    {
      const ticketsSpec = (app, { required = true } = {}) => ({
        specVersion: 1, app, roles: [], join: { method: 'anyone' },
        tables: [{ name: 'tickets', label: 't', columns: [
          { name: 'title', label: 't', type: 'text', max: 30 },
          { name: 'assignee', label: 'a', type: 'user' },
          { name: 'state', label: 's', type: 'enum', values: ['open', 'doing', 'done'], default: 'open', required }] }],
        access: [
          line('member', ['read'], 'tickets', { all: true }, 'everyone reads tickets'),
          line('member', ['update'], 'tickets', { field: 'assignee', equals: '$me' }, 'the assignee moves the state', { fields: ['state'] })],
        transitions: [
          { table: 'tickets', column: 'state', from: 'open', to: 'doing', who: ['member'] },
          { table: 'tickets', column: 'state', from: 'doing', to: 'done', who: ['member'] }],
        actions: [{ name: 'start', who: ['member'], elevated: true, args: [{ name: 'p_ticket', type: 'ref' }], text: 'start a ticket',
          body: `begin atomic\n  update public.${app}__tickets set state = 'doing' where id = p_ticket;\nend` }],
      });
      check(!validateSpec(ticketsSpec('r11a', { required: false })).ok && validateSpec(ticketsSpec('r11a', { required: false })).errors.some((e) => /must be required/.test(e.message)), 'R11-2 validator: a column governed by transitions that is not required is refused', JSON.stringify(validateSpec(ticketsSpec('r11a', { required: false })).errors.map((e) => e.message.slice(0, 60))));
      check(validateSpec(ticketsSpec('r11b')).ok, 'the tickets spec is valid', JSON.stringify(validateSpec(ticketsSpec('r11b')).errors.map((e) => e.code)));
      const nth = (def, n) => { let i = -1; const out = def.replace(/coalesce\(\(\n([\s\S]*?)\n\s*\), false\)/g, (m, g) => (++i === n ? `(\n${g}\n)` : m)); if (out === def) throw new Error(`no coalesce #${n}`); return out; };
      const freshOwner = async (T, a, uid, sql, args = []) => {      // a brand-new session: the action marker was never set in it (current_setting returns NULL, not '')
        const cp = T.env.admin.connectionParameters;
        const c = new Client({ host: cp.host, port: cp.port, user: cp.user, password: cp.password, database: cp.database });
        c.on('error', () => {});
        await c.connect();
        try {
          await c.query('begin isolation level serializable');
          await c.query(`set local role "app_${a.app}_owner"`);
          await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(T.claims(uid, a.app))]);
          const r = await c.query(sql, args);
          await c.query('rollback');
          return { ok: true, rows: r.rows };
        } catch (e) { return { ok: false, err: e.message.slice(0, 100) }; } finally { await c.end().catch(() => {}); }
      };
      for (const T of [S, D]) {
        const tag = T.dedicated ? 'dedicated' : 'shared';
        const pre = T.dedicated ? 'd' : 's';
        const defOf2 = async (a) => (await T.env.su.query(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1 and p.proname = 'trg_tickets_bu'`, [a.app])).rows[0].d;
        const setup = async (tagx) => {
          const a = await T.build(ticketsSpec(`${pre}t${tagx}`), { users: 3 });
          const TT = `public."${a.app}__tickets"`;
          const mk = async (assignee) => (await T.owner(a.app, `insert into ${TT} (title, assignee) values ('x', $1) returning id`, [assignee])).rows[0].id;
          const st = async (id) => (await T.env.admin.query(`select state from ${TT} where id = $1`, [id])).rows[0].state;
          const call = async (uid, id) => T.R(await T.conn(0), T.claims(uid, a.app), `select public."${a.app}__start"($1)`, [id]);
          return { a, TT, mk, st, call };
        };
        // R11-1
        let x = await setup('1');
        let un = await x.mk(null); let mine = await x.mk(x.a.users[0]);
        let r = await x.call(x.a.users[1], un);
        check(!r.ok && /transition_not_allowed/.test(r.err) && await x.st(un) === 'open', `${tag}: R11-1: a non-assignee cannot start an UNASSIGNED ticket through the action (NULL row scope refuses)`, r.err);
        r = await x.call(x.a.users[1], mine);
        check(!r.ok && await x.st(mine) === 'open', `${tag}: R11-1: nor somebody else's ticket`, r.err);
        r = await x.call(x.a.users[0], mine);
        check(r.ok && await x.st(mine) === 'doing', `${tag}: R11-1: the assignee can`, r.err);
        const api = await T.R(await T.conn(0), T.claims(x.a.users[1], x.a.app), `update ${x.TT} set state = 'doing' where id = $1`, [un]);
        check(await x.st(un) === 'open', `${tag}: the table API also refuses (0 rows)`);
        // mutant: owner-branch coalesce removed -> the NULL slips through
        x = await setup('2');
        await T.env.su.query(nth(await defOf2(x.a), 0));
        un = await x.mk(null);
        r = await x.call(x.a.users[1], un);
        check(r.ok && await x.st(un) === 'doing', `${tag}: mutant: NULL protection removed from the owner-role transition check: the reviewer's attack moves another member's unassigned ticket`, r.err);
        // R11-2: NOT NULL on the governed column, and the client check fails closed on a NULL old state
        x = await setup('3');
        mine = await x.mk(x.a.users[0]);
        const tk = x.a.users[0]; const cc = await T.conn(1);
        r = await T.R(cc, T.claims(tk, x.a.app), `update ${x.TT} set state = null where id = $1`, [mine]);
        check(!r.ok && await x.st(mine) === 'open', `${tag}: R11-2: a member cannot set the governed state to NULL (NOT NULL)`, r.err);
        const nn = (await T.env.admin.query(`select is_nullable from information_schema.columns where table_name = $1 and column_name = 'state'`, [`${x.a.app}__tickets`])).rows[0].is_nullable;
        check(nn === 'NO', `${tag}: the governed column is compiled NOT NULL even though the spec says required`);
        await T.env.su.query(`alter table ${x.TT} alter column state drop not null`);
        r = await T.R(cc, T.claims(tk, x.a.app), `update ${x.TT} set state = null where id = $1`, [mine]);
        check(!r.ok && /transition_not_allowed/.test(r.err) && await x.st(mine) === 'open', `${tag}: mutant: NOT NULL dropped alone: the NULL write is still refused (layered: the check's NULL protection)`, r.err);
        await T.env.su.query(nth(await defOf2(x.a), 1));
        const r2 = await T.R(cc, T.claims(tk, x.a.app), `update ${x.TT} set state = null where id = $1`, [mine]);
        const r3 = await T.R(cc, T.claims(tk, x.a.app), `update ${x.TT} set state = 'done' where id = $1`, [mine]);
        check(r2.ok && r3.ok && await x.st(mine) === 'done', `${tag}: mutant: NOT NULL dropped and the client check's NULL protection removed: open -> null -> done skips the declared order (the reviewer's R11-2)`, r3.err);
        // R11-3: a brand-new session with no marker at all
        const c = await T.build(clone(cafe(`${pre}r11c`)), { users: 2 });
        const O = `public."${c.app}__orders"`;
        const oid = (await T.owner(c.app, `insert into ${O} (customer) values ($1) returning id`, [c.users[0]])).rows[0].id;
        const f1 = await freshOwner(T, c, c.users[0], `update ${O} set status = '확정' where id = $1`, [oid]);
        check(!f1.ok && /transition_not_allowed/.test(f1.err), `${tag}: R11-3: an owner-role by-move in a session where the marker was never set is refused`, f1.err);
        const d = (await T.env.su.query(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1 and p.proname = 'trg_orders_bu'`, [c.app])).rows[0].d;
        const dm = d.split(`coalesce(pg_catalog.current_setting('app_builder.action', true), '')`).join(`pg_catalog.current_setting('app_builder.action', true)`);
        check(dm !== d, `${tag}: mutant: the marker's NULL protection is cut out`);
        await T.env.su.query(dm);
        const f2 = await freshOwner(T, c, c.users[0], `update ${O} set status = '확정' where id = $1`, [oid]);
        check(!f2.ok && /transition_not_allowed/.test(f2.err), `${tag}: mutant: the marker's own coalesce removed alone: the unset marker is still refused (layered: the whole-term protection)`, f2.err);
        const dm2 = nth(dm, 0);
        await T.env.su.query(dm2);
        const f3 = await freshOwner(T, c, c.users[0], `update ${O} set status = '확정' where id = $1`, [oid]);
        check(f3.ok, `${tag}: mutant: both NULL protections removed: the unset marker lets the by-move through (the reviewer's R11-3)`, f3.err);
        // the platform's own predicates never answer NULL
        const nulls = (await T.env.admin.query(`select app_builder.in_app('zz') is null a, app_builder.has_role('zz', 'x') is null b, app_builder.app_writable('zz') is null c, app_builder.is_serializable() is null d`)).rows[0];
        check(!nulls.a && !nulls.b && !nulls.c && !nulls.d, `${tag}: in_app, has_role, app_writable and is_serializable answer true or false, never NULL (so the limit's who test and the guards cannot be NULL)`, JSON.stringify(nulls));
      }
    }

    section('12. R12: empty values cannot defeat an invariant or a check (required inputs, NOT NULL, checks and invariant functions that refuse an empty value)');
    {
      const seatsSpec = (app, extra = {}) => ({
        specVersion: 1, app, roles: [], join: { method: 'anyone' },
        tables: [
          { name: 'events', label: 'e', owner: 'host', columns: [
            { name: 'host', label: 'h', type: 'user', required: true, serverSet: { kind: 'uid' } },
            { name: 'capacity', label: 'c', type: 'int', required: true }] },
          { name: 'bookings', label: 'b', owner: 'who', checks: [{ kind: 'range', column: 'seats', min: 1, max: 4 }], columns: [
            { name: 'event', label: 'e', type: 'ref', required: true, ref: { table: 'events', onDelete: 'cascade' } },
            { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } },
            { name: 'seats', label: 's', type: 'int', required: true },
            { name: 'kind', label: 'k', type: 'text', required: true, default: 'paid', max: 10 }] },
          { name: 'ranges', label: 'r', owner: 'who', checks: [{ kind: 'compare', left: 'lo', op: '<=', right: 'hi' }], columns: [
            { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } },
            { name: 'lo', label: 'l', type: 'int', required: true }, { name: 'hi', label: 'h', type: 'int', required: true }] },
        ],
        access: [
          line('member', ['read', 'create'], 'events', { all: true }, 'events'),
          line('member', ['update'], 'events', { own: true }, 'host edits capacity', { fields: ['capacity'] }),
          line('member', ['read', 'create'], 'bookings', { own: true }, 'own bookings'),
          line('member', ['read', 'create'], 'ranges', { own: true }, 'own ranges')],
        invariants: [extra.where
          ? { name: 'seats', table: 'events', column: 'capacity', op: '<=', of: { table: 'bookings', via: 'event', sum: 'seats', where: { field: 'kind', equals: 'paid' } } }
          : { name: 'seats', table: 'events', column: 'capacity', op: '<=', of: { table: 'bookings', via: 'event', sum: 'seats' } }],
      });
      // validator: every column an invariant reads, a cap, and every checked column must be required
      const opt = (mut) => { const sp = clone(seatsSpec('r12v')); mut(sp); return validateSpec(sp).errors.map((e) => e.code); };
      check(opt((sp) => { delete sp.tables[1].columns[2].required; }).includes('invariant_input_optional'), 'R12-1 validator: an optional summed column is refused (invariant_input_optional)');
      check(opt((sp) => { sp.invariants[0].of.sum = { column: 'seats', times: 'extra' }; sp.tables[1].columns.push({ name: 'extra', label: 'x', type: 'int' }); }).includes('invariant_input_optional'), 'R12-1 validator: an optional multiplied column is refused');
      check(opt((sp) => { sp.invariants[0].of.where = { field: 'kind', equals: 'paid' }; delete sp.tables[1].columns[3].required; }).includes('invariant_input_optional'), 'R12-1 validator: an optional where field is refused');
      check(opt((sp) => { delete sp.tables[0].columns[1].required; }).includes('invariant_input_optional'), 'R12-2 validator: an optional cap column of a "<=" invariant is refused');
      // R12-1 revised (2026-12-11): a check on an OPTIONAL column means "empty, or it passes" - written explicitly by the compiler
      // (`col is null or ...`), so it is accepted; invariant inputs above stay required
      check(!opt((sp) => { delete sp.tables[1].columns[2].required; sp.invariants = []; }).includes('check_column_optional'), 'R12-1 revised: an optional range-checked column is accepted (empty or in range)');
      check(!opt((sp) => { delete sp.tables[2].columns[2].required; }).includes('check_column_optional'), 'R12-1 revised: an optional compare column is accepted');
      { const sp = clone(seatsSpec('r12opt')); delete sp.tables[1].columns[2].required; sp.invariants = []; const k = (sp.tables[1].checks || []).find((x) => x.column === 'seats');
        if (k) { const sql = require('../lib/data-spec/compile').compile(sp, { prefix: 'r12opt', projectId: 'p' }).sql; check(sql.includes('"seats" is null or coalesce('), 'R12-1 revised: the compiled check on the optional column says "is null or"'); } }
      check(validateSpec(seatsSpec('r12ok')).ok && validateSpec(seatsSpec('r12ok2', { where: true })).ok, 'the required version of the spec is valid', JSON.stringify(validateSpec(seatsSpec('r12ok')).errors.map((e) => e.code)));
      const stripEmpty = (d) => { const m = d.replace(/\(exists \(select 1 from [^()]* c where c\."[a-z_0-9]+" = p\."id" and \([^()]*\)\)\) or /, ''); if (m === d) throw new Error('empty-input test not found'); return m; };
      const dropChecks = async (T, a, table) => { const r = await T.env.su.query(`select conname from pg_constraint where conrelid = $1::regclass and contype = 'c'`, [`public."${a.app}__${table}"`]); for (const x of r.rows) await T.env.su.query(`alter table public."${a.app}__${table}" drop constraint "${x.conname}"`); };
      const dropNN = (T, a, table, col) => T.env.su.query(`alter table public."${a.app}__${table}" alter column "${col}" drop not null`);
      // the check function is a SQL-standard body (stored parsed), so a mutant is made from the compiler's own text, not from pg_get_functiondef
      const invDef = async (T, a) => { const m = /create function "[a-z0-9_]+"\."inv_[^\n]*\n[\s\S]*?\nend;/.exec(a.compiled.sql); if (!m) throw new Error('inv function text not found'); return m[0].replace('create function', 'create or replace function'); };
      for (const T of [S, D]) {
        const tag = T.dedicated ? 'dedicated' : 'shared';
        const pre = T.dedicated ? 'd' : 's';
        const fresh = async (n, extra) => { const a = await T.build(seatsSpec(`${pre}r12${n}`, extra), { users: 5 }); const host = a.users[0];
          const ev = (await T.owner(a.app, `insert into public."${a.app}__events" (host, capacity) values ($1, 2) returning id`, [host])).rows[0].id; return { a, ev }; };
        const book = async (x, i, seats, kind) => T.R(await T.conn(i), T.claims(x.a.users[i + 1], x.a.app), `insert into public."${x.a.app}__bookings" (event, seats${kind ? ', kind' : ''}) values ($1, $2${kind ? ', $3' : ''})`, kind ? [x.ev, seats, kind] : [x.ev, seats]);
        const stored = async (x) => (await T.env.admin.query(`select count(*)::int n from public."${x.a.app}__bookings"`)).rows[0].n;
        // the reviewer's attack: four bookings with an empty seat count on a cap of 2
        let x = await fresh('a');
        let rs = await Promise.all([0, 1, 2, 3].map((i) => book(x, i, null)));
        check(rs.every((r) => !r.ok) && await stored(x) === 0, `${tag}: R12-1: four bookings with an EMPTY seat count are all refused (NOT NULL)`, rs[0].err);
        x = await fresh('b'); await dropNN(T, x.a, 'bookings', 'seats');
        rs = await Promise.all([0, 1, 2, 3].map((i) => book(x, i, null)));
        check(rs.every((r) => !r.ok) && await stored(x) === 0, `${tag}: mutant: NOT NULL dropped alone: still refused (the range check is closed on an empty value)`, rs[0].err);
        x = await fresh('c'); await dropNN(T, x.a, 'bookings', 'seats'); await dropChecks(T, x.a, 'bookings');
        rs = await Promise.all([0, 1, 2, 3].map((i) => book(x, i, null)));
        check(rs.every((r) => !r.ok) && await stored(x) === 0, `${tag}: mutant: NOT NULL and the check dropped: the invariant function refuses a row with an empty input`, rs[0].err);
        x = await fresh('d'); await dropNN(T, x.a, 'bookings', 'seats'); await dropChecks(T, x.a, 'bookings'); await T.env.su.query(stripEmpty(await invDef(T, x.a)));
        rs = await Promise.all([0, 1, 2, 3].map((i) => book(x, i, null)));
        check(rs.filter((r) => r.ok).length === 4, `${tag}: mutant: all three NULL protections removed: four empty-seat bookings are accepted on a cap of 2 (the reviewer's attack)`, rs[0].err);
        // R12-2: an empty cap
        x = await fresh('e'); await dropNN(T, x.a, 'events', 'capacity');
        // the parent's own commit-time check refuses an empty cap too, so the fixture sets it with that trigger off for one statement
        await T.env.su.query(`alter table public."${x.a.app}__events" disable trigger "trg_inv_seats_p"`);
        await T.owner(x.a.app, `update public."${x.a.app}__events" set capacity = null where id = $1`, [x.ev]);
        await T.env.su.query(`alter table public."${x.a.app}__events" enable trigger "trg_inv_seats_p"`);
        rs = await Promise.all([0, 1].map((i) => book(x, i, 1)));
        check(rs.every((r) => !r.ok), `${tag}: R12-2: with an EMPTY cap no booking is accepted (an empty cap allows nothing; before it meant no cap)`, rs[0].err);
        let d = await invDef(T, x.a);
        const capMut = d.replace('or not coalesce(', 'or (p."capacity" is not null and not (').replace(/, false\)\)\);\nend;/, '))));\nend;');
        check(capMut !== d, `${tag}: mutant: the empty-cap protection is cut out`);
        await T.env.su.query(capMut);
        rs = await Promise.all([0, 1, 2].map((i) => book(x, i, 1)));
        check(rs.filter((r) => r.ok).length === 3, `${tag}: mutant: with the old test an empty cap means no cap (3 bookings accepted)`, rs[0].err);
        // where filter on an optional column
        x = await fresh('f', { where: true });
        await dropNN(T, x.a, 'bookings', 'kind'); await dropChecks(T, x.a, 'bookings');
        await T.env.su.query(`alter table public."${x.a.app}__bookings" alter column kind drop default`);
        const nullKind = async (i) => T.R(await T.conn(i), T.claims(x.a.users[i + 1], x.a.app), `insert into public."${x.a.app}__bookings" (event, seats, kind) values ($1, 4, null)`, [x.ev]);
        rs = await Promise.all([0, 1, 2].map(nullKind));
        check(rs.every((r) => !r.ok) && await stored(x) === 0, `${tag}: where filter: rows whose filter column is empty are refused by the invariant function (they would be left out of the filtered sum)`, rs[0].err);
        await T.env.su.query(stripEmpty(await invDef(T, x.a)));
        rs = await Promise.all([0, 1, 2].map(nullKind));
        check(rs.filter((r) => r.ok).length === 3, `${tag}: mutant: the empty-input test removed: three 4-seat rows with an empty filter column slip past a cap of 2`, rs[0].err);
        // compare check
        x = await fresh('g');
        const rr = async (hi) => T.R(await T.conn(0), T.claims(x.a.users[1], x.a.app), `insert into public."${x.a.app}__ranges" (lo, hi) values (5, ${hi})`, []);
        check(!(await rr('null')).ok, `${tag}: compare check: an empty right side is refused (NOT NULL)`);
        await dropNN(T, x.a, 'ranges', 'hi');
        check(!(await rr('null')).ok, `${tag}: mutant: NOT NULL dropped alone: the compare check is closed on an empty value`);
        await dropChecks(T, x.a, 'ranges');
        check((await rr('null')).ok, `${tag}: mutant: NOT NULL and the check dropped: lo <= hi is skipped for an empty hi`);
        // required_if / required: the compiled column is NOT NULL even if the spec had not said so
        const nnq = await T.env.admin.query(`select column_name from information_schema.columns where table_name = $1 and is_nullable = 'NO' and column_name in ('seats','kind','event')`, [`${x.a.app}__bookings`]);
        check(nnq.rowCount === 3, `${tag}: the invariant's input columns are NOT NULL in the database`);
                // the shipped cafe: an empty quantity cannot make a free line
        const cf = await T.build(clone(cafe(`${pre}r12z`)), { users: 1 });
        const menu = (await T.owner(cf.app, `insert into public."${cf.app}__menu" (name, price) values ('latte', 5000) returning id`)).rows[0].id;
        const cc = await T.conn(0); const tk = T.claims(cf.users[0], cf.app);
        const o = (await T.R(cc, tk, `insert into public."${cf.app}__orders" default values returning id`, [])).rows[0].id;
        const free = await T.R(cc, tk, `insert into public."${cf.app}__order_items" (order_id, menu_id, qty) values ($1, $2, null)`, [o, menu]);
        check(!free.ok, `${tag}: shipped cafe: an item with an EMPTY quantity is refused`, free.err);
        await dropNN(T, cf, 'order_items', 'qty'); await dropChecks(T, cf, 'order_items');
        await T.env.su.query(stripEmpty(await invDef(T, cf)));
        await T.R(cc, tk, `insert into public."${cf.app}__order_items" (order_id, menu_id, qty) values ($1, $2, null)`, [o, menu]);
        await T.R(cc, tk, `insert into public."${cf.app}__order_items" (order_id, menu_id, qty) values ($1, $2, 1)`, [o, menu]);
        const conf = await T.R(cc, tk, `select public."${cf.app}__confirm_order"($1)`, [o]);
        const tot = (await T.env.admin.query(`select total from public."${cf.app}__orders" where id = $1`, [o])).rows[0].total;
        check(conf.ok && Number(tot) === 5000, `${tag}: mutant: all NULL protections removed: two lines cost 5000, the empty one is free (the reviewer's cafe attack)`, conf.err);
      }
    }
    section('13. R13: extreme values (NaN, Infinity) cannot defeat a declared check; required_if holds in both directions; unique-key warning');
    {
      const extSpec = (app) => ({
        specVersion: 1, app, roles: [], join: { method: 'anyone' },
        tables: [
          { name: 'items', label: 'i', owner: 'who', checks: [{ kind: 'not_negative', column: 'price' }, { kind: 'range', column: 'score', min: 0 }], columns: [
            { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } },
            { name: 'price', label: 'p', type: 'numeric', required: true },
            { name: 'score', label: 's', type: 'numeric', required: true, default: 1 },
            { name: 'at', label: 'a', type: 'timestamp' }, { name: 'day', label: 'd', type: 'date' }] },
          { name: 'notes', label: 'n', owner: 'who', checks: [{ kind: 'required_if', column: 'why', when: { column: 'kind', equals: 'free' } }], columns: [
            { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } },
            { name: 'kind', label: 'k', type: 'text', required: true, max: 10 },
            { name: 'why', label: 'y', type: 'text', max: 50 }] },
        ],
        access: [
          line('member', ['read', 'create', 'update'], 'items', { own: true }, 'own items'),
          line('member', ['read', 'create'], 'notes', { own: true }, 'own notes')],
        actions: [{ name: 'spend', who: ['member'], elevated: true, args: [{ name: 'p_amt', type: 'numeric' }, { name: 'p_day', type: 'date' }, { name: 'p_at', type: 'timestamp' }], text: 'one item',
          body: `begin atomic\n  insert into public.${app}__items (price, day, at) values (p_amt, p_day, p_at);\nend` }],
      });
      check(validateSpec(extSpec('r13v')).ok, 'R13 fixture spec is valid', JSON.stringify(validateSpec(extSpec('r13v')).errors));
      // R13-2: a unique key over a column other members cannot read is a warning (not an error); a readable one is not
      const wv = (mut) => { const sp = clone(extSpec('r13w')); mut(sp); const r = validateSpec(sp); return { ok: r.ok, w: (r.warnings || []).map((x) => x.code) }; };
      const w1 = wv((sp) => { sp.tables[1].unique = [['kind']]; });
      check(w1.ok && w1.w.includes('unique_existence_oracle'), 'R13-2 validator: a unique key over a private column is a WARNING (spec still valid)', JSON.stringify(w1));
      const w2 = wv((sp) => { sp.tables[1].unique = [['kind']]; sp.access.push(line('member', ['read'], 'notes', { all: true }, 'everyone reads notes')); });
      check(w2.ok && !w2.w.includes('unique_existence_oracle'), 'R13-2 validator: no warning when every member can read the column');
      check(wv(() => {}).w.length === 0, 'R13-2 validator: no warning without a unique key');
      const finiteCon = async (T, a, table) => (await T.env.su.query(`select conname from pg_constraint where conrelid = $1::regclass and contype = 'c' and pg_get_constraintdef(oid) ~* '(nan|infinity)'`, [`public."${a.app}__${table}"`])).rows.map((r) => r.conname);
      for (const T of [S, D]) {
        const tag = T.dedicated ? 'dedicated' : 'shared';
        const pre = T.dedicated ? 'd' : 's';
        const a = await T.build(extSpec(`${pre}r13a`), { users: 2 });
        const cl = await T.conn(0); const tk = T.claims(a.users[1], a.app);
        const ins = (col, v) => T.R(cl, tk, `insert into public."${a.app}__items" (price, ${col}) values (1, '${v}')`, []);
        const insP = (v) => T.R(cl, tk, `insert into public."${a.app}__items" (price) values ('${v}')`, []);
        const stored = async () => (await T.env.admin.query(`select count(*)::int n from public."${a.app}__items"`)).rows[0].n;
        // the reviewer's attacks through the table API: past not_negative and a min-only range
        for (const v of ['NaN', 'Infinity', '-Infinity']) check(!(await insP(v)).ok, `${tag}: table API: price ${v} is refused`);
        for (const v of ['NaN', 'Infinity']) { const r = await T.R(cl, tk, `insert into public."${a.app}__items" (price, score) values (1, '${v}')`, []); check(!r.ok, `${tag}: table API: score ${v} is refused (min-only range)`); }
        for (const [col, v] of [['at', 'infinity'], ['at', '-infinity'], ['day', 'infinity'], ['day', '-infinity']]) check(!(await ins(col, v)).ok, `${tag}: table API: ${col} '${v}' is refused`);
        const ok1 = await T.R(cl, tk, `insert into public."${a.app}__items" (price, at, day) values (12.5, '2026-01-01T00:00:00Z', '2026-01-01') returning id`, []);
        check(ok1.ok, `${tag}: an ordinary price, timestamp and date are accepted`, ok1.err);
        const upd = await T.R(cl, tk, `update public."${a.app}__items" set price = 'NaN' where id = $1`, [ok1.rows[0].id]);
        check(!upd.ok, `${tag}: table API: an update to NaN is refused`);
        check(await stored() === 1, `${tag}: only the ordinary row is stored`);
        // action arguments
        const spend = (amt, day, at) => T.R(cl, tk, `select public."${a.app}__spend"($1::numeric, $2::date, $3::timestamptz)`, [amt, day, at]);
        for (const [amt, day, at] of [['NaN', null, null], ['Infinity', null, null], ['-Infinity', null, null], ['1', 'infinity', null], ['1', '-infinity', null], ['1', null, 'infinity'], ['1', null, '-infinity']]) {
          const r = await spend(amt, day, at);
          check(!r.ok && /bad_value/.test(r.err || ''), `${tag}: action argument (${amt}, ${day}, ${at}) is refused as bad_value`, r.err);
        }
        const g = await spend('7', '2026-02-02', null);
        check(g.ok, `${tag}: an ordinary action call works`, g.err);
        // mutants: the finiteness protections, one layer at a time
        const fc = await finiteCon(T, a, 'items');
        check(fc.length >= 3, `${tag}: the compiled table carries finiteness checks (numeric, timestamp, date)`, JSON.stringify(fc));
        const defn = /create function public\."[a-z0-9_]+__spend"[\s\S]*?\nend;/.exec(a.compiled.sql);
        check(!!defn, `${tag}: action text found`);
        const stripped = defn[0].replace(/select app_builder\.require\(coalesce\(\(p_amt <>[^\n]*'bad_value'\);\n  /, '');
        check(stripped !== defn[0], `${tag}: mutant: the action's finiteness line is cut out`);
        await T.env.su.query(stripped.replace('create function', 'create or replace function'));
        let r = await spend('NaN', null, null);
        check(!r.ok, `${tag}: mutant: action check dropped alone: the column check still refuses NaN (layering)`, r.err);
        for (const c of fc) await T.env.su.query(`alter table public."${a.app}__items" drop constraint "${c}"`);
        r = await insP('NaN');
        check(r.ok, `${tag}: mutant: finiteness checks dropped: price NaN passes not_negative (the reviewer's attack is caught only by the finiteness check)`, r.err);
        r = await spend('Infinity', null, null);
        check(r.ok, `${tag}: mutant: both layers dropped: an action stores Infinity`, r.err);
        const sumNaN = (await T.env.admin.query(`select sum(price)::text s from public."${a.app}__items"`)).rows[0].s;
        check(sumNaN === 'NaN', `${tag}: and sum(price) is NaN for everyone who reads the column (what the reviewer described)`, sumNaN);
        // required_if in both directions
        const nt = (kind, why) => T.R(cl, tk, `insert into public."${a.app}__notes" (kind, why) values ($1, $2)`, [kind, why]);
        check((await nt('paid', null)).ok, `${tag}: required_if: condition false, target empty: accepted (target column is optional)`);
        check(!(await nt('free', null)).ok, `${tag}: required_if: condition true, target empty: refused`);
        check((await nt('free', 'because')).ok, `${tag}: required_if: condition true, target set: accepted`);
        check((await nt('paid', 'extra')).ok, `${tag}: required_if: condition false, target set: accepted`);
        const nn2 = await T.env.admin.query(`select column_name from information_schema.columns where table_name = $1 and is_nullable = 'NO' and column_name in ('kind','why')`, [`${a.app}__notes`]);
        check(nn2.rows.length === 1 && nn2.rows[0].column_name === 'kind', `${tag}: only the "when" column is NOT NULL`, JSON.stringify(nn2.rows));
        const cks = await T.env.su.query(`select conname from pg_constraint where conrelid = $1::regclass and contype = 'c' and pg_get_constraintdef(oid) ~ 'why'`, [`public."${a.app}__notes"`]);
        for (const c of cks.rows) await T.env.su.query(`alter table public."${a.app}__notes" drop constraint "${c.conname}"`);
        check((await nt('free', null)).ok, `${tag}: mutant: required_if check dropped: a "free" note without a reason is accepted (the test does exercise the check)`);
      }
    }
  } catch (e) {
    console.error('SCRIPT ERROR', e);
    check(false, `script error: ${e.message}`);
  } finally {
    await env.stop();
  }
  process.exitCode = finish(started);
})();
