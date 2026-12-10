// Runs the access matrix (matrix.js) against the local harness: provisions the
// app and a second "other" app, compiles and applies both specs, joins every
// actor through the real enrolment RPC, seeds one row per author per table,
// then executes every cell as that actor in a rolled-back request and compares
// with the oracle's expectation. The matrix runs in three states of the app:
// open, write-frozen (only writes are refused) and closed (everything is
// refused, anon included), so the open/frozen wall policies are covered too.
const crypto = require('crypto');
const { compileFor, claims } = require('./test-env');
const { quoteIdent: q } = require('./sqlq');
const { buildPlan, actorsFor, WINDOW_SECONDS } = require('./matrix');

const issue = async (env, p) => (await env.admin.query(`select app_builder.issue_invite_code($1) c`, [p])).rows[0].c;

// Provisions and compiles the "other" app (used for the cross-app actors).
async function prepareOther(env, otherSpec) {
  await env.provision(otherSpec.app);
  await env.apply(compileFor(otherSpec));
  const code = await issue(env, otherSpec.app);
  // many mutant runs enrol their dual users here
  await env.admin.query(`select app_builder.admin_set_limits($1, 100000, null)`, [otherSpec.app]);
  return code;
}

// opts.sql: replaces the compiled script (mutation testing); opts.otherReady: skip preparing the other app.
async function setup(env, spec, otherSpec, opts = {}) {
  const app = spec.app;
  const other = otherSpec.app;
  const out = { app, other, users: new Map() };
  out.otherCode = opts.otherCode || await prepareOther(env, otherSpec);
  await env.provision(app);
  if (opts.sql) await env.runAdmin(opts.sql).catch((e) => { e.phase = 'apply'; throw e; }); else await env.apply(compileFor(spec));
  const code = await issue(env, app);
  out.code = code;
  const uidOf = (id) => out.users.get(id);
  // users first (the plan needs their ids)
  for (const a of actorsFor(spec).filter((x) => !x.anon)) out.users.set(a.id, await env.addUser(a.id));
  const real = buildPlan(spec, uidOf, () => crypto.randomUUID());
  out.plan = real;
  for (const a of real.actors.filter((x) => !x.anon)) {
    const uid = uidOf(a.id);
    if (a.member !== 'none') {
      const r = await env.enrol(uid, app, code);
      if (!r || r.ok !== true) throw new Error(`enrolment of ${a.id} failed: ${JSON.stringify(r)}`);
    }
    if (a.otherMember) {
      const r = await env.enrol(uid, other, out.otherCode);
      if (!r || r.ok !== true) throw new Error(`enrolment of ${a.id} in the other app failed: ${JSON.stringify(r)}`);
    }
    for (const role of a.roles) {
      await env.admin.query(`insert into public.app_builder_app_roles (app_prefix, user_id, role) values ($1, $2, $3)`, [app, uid, role]);
    }
    if (a.member === 'suspended') await env.admin.query(`select app_builder.admin_set_status($1, $2, 'suspended')`, [app, uid]);
  }
  await seedRows(env, app, real).catch((e) => { e.phase = 'seed'; throw e; });
  return out;
}

// seed rows as the owner role (bypasses RLS like a definer action would)
async function seedRows(env, app, plan) {
  const ownerRole = `app_${app}_owner`;
  await env.admin.query('begin');
  try {
    await env.admin.query(`set local role ${q(ownerRole)}`);
    // The seed is a FIXTURE for the access matrix (every cell is rolled back), not a state the app can reach: invariant checks (the deferred constraint
    // triggers of spec.invariants) are switched off while it is loaded and on again before the commit. The invariants themselves are tested by the scenarios.
    const inv = (await env.admin.query(`select c.relname, t.tgname from pg_catalog.pg_trigger t join pg_catalog.pg_class c on c.oid = t.tgrelid
      where t.tgconstraint <> 0 and not t.tgisinternal and t.tgname like 'trg\\_inv\\_%' and c.relname like $1`, [`${app}\\_\\_%`])).rows;
    for (const r of inv) await env.admin.query(`alter table public.${q(r.relname)} disable trigger ${q(r.tgname)}`);
    for (const row of plan.seed.rows) {
      const cols = Object.keys(row.values);
      const vals = cols.map((c) => row.values[c]);
      await env.admin.query(`insert into public.${q(`${app}__${row.table}`)} ("id", "created_at", ${cols.map(q).join(', ')}) values ($1, $2, ${cols.map((_, i) => `$${i + 3}`).join(', ')})`, [row.id, row.createdAt, ...vals]);
    }
    for (const r of inv) await env.admin.query(`alter table public.${q(r.relname)} enable trigger ${q(r.tgname)}`);
    await env.admin.query('commit');
  } catch (e) { await env.admin.query('rollback').catch(() => {}); throw e; }
}

// The same for a dedicated app database (env from env.openDatabase): no registry, no roster, no wall, no other app. Every signed-in user is a
// member; roles are rows of the project's own role table.
async function setupDedicated(env, spec, opts = {}) {
  const app = spec.app;
  const out = { app, users: new Map(), dedicated: true };
  if (opts.sql) await env.runAdmin(opts.sql).catch((e) => { e.phase = 'apply'; throw e; }); else await env.apply(compileFor(spec, { target: 'dedicated' }));
  const uidOf = (id) => out.users.get(id);
  for (const a of actorsFor(spec, { dedicated: true }).filter((x) => !x.anon)) out.users.set(a.id, await env.addUser(a.id, { anonymous: !!a.anonymousUser, confirmed: !a.unconfirmed }));
  const real = buildPlan(spec, uidOf, () => crypto.randomUUID(), { dedicated: true });
  out.plan = real;
  for (const a of real.actors.filter((x) => !x.anon)) {
    if (['active', 'suspended', 'banned'].includes(a.member)) await env.admin.query(`insert into public.app_builder_app_members (app_prefix, user_id, status) values ($1, $2, $3)`, [app, uidOf(a.id), a.member]);
    for (const role of a.roles) await env.admin.query(`insert into public.app_builder_app_roles (app_prefix, user_id, role) values ($1, $2, $3)`, [app, uidOf(a.id), role]);
  }
  await seedRows(env, app, real).catch((e) => { e.phase = 'seed'; throw e; });
  return out;
}

// Removes a dedicated app's objects and its owner role from the dedicated database (test clean-up; a real project is not torn down this way).
async function teardownDedicated(env, app) {
  const role = `app_${app}_owner`;
  await env.admin.query(`delete from public.app_builder_app_roles where app_prefix = $1`, [app]);
  await env.admin.query(`delete from public.app_builder_app_members where app_prefix = $1`, [app]);
  await env.admin.query(`delete from public.app_builder_app_settings where app_prefix = $1`, [app]);
  await env.admin.query(`delete from public.app_builder_app_snapshots where app_prefix = $1`, [app]);
  await env.admin.query(`drop schema if exists ${q(app)} cascade`);
  // roles are cluster-wide: objects in another database may still depend on this one, so the role itself is dropped only when nothing does
  if ((await env.admin.query(`select 1 from pg_roles where rolname = $1`, [role])).rowCount) {
    await env.admin.query(`drop owned by ${q(role)} cascade`);
    await env.admin.query(`drop role ${q(role)}`).catch(() => {});
  }
}

function tokenFor(ctx, actor) {
  if (actor.anon) return null;
  const uid = ctx.users.get(actor.id);
  if (ctx.dedicated) return { ...claims(uid), ...(actor.anonymousUser ? { is_anonymous: true } : {}) };       // no app claim: the project is its own wall
  return claims(uid, actor.token === 'this' ? ctx.app : ctx.other);
}

// What a cell must produce in a given state of the app.
function expectedIn(cell, state) {
  if (cell.op === 'owner_delete' || cell.op === 'owner_defaults') return state === 'open' ? { limit: true } : { skip: true };
  if (cell.op === 'owner_dup') return state === 'open' ? { limit: true } : { skip: true };
  if (cell.op === 'blind_update' || cell.op === 'blind_delete') return { expectedCount: state === 'open' ? cell.expectedCount : 0 };
  if (cell.op === 'limit' || cell.op === 'owner' || cell.op === 'owner_acting') return state === 'open' ? { limit: true } : { skip: true };                 // writes are refused outright in the other states
  if (cell.op === 'derived') return { expectedRows: state === 'closed' ? [] : cell.expectedRows };
  if (cell.op === 'action') return { denied: state !== 'open' || !cell.allowedOpen, assert: true };
  if (state === 'closed') return cell.op === 'list' ? { expectedCount: 0 } : { expected: false };
  if (state === 'frozen' && cell.op !== 'list' && cell.op !== 'read') return { expected: false };
  return cell.op === 'list' ? { expectedCount: cell.expectedCount } : { expected: cell.expected };
}

const DUMMY = { uuid: '00000000-0000-0000-0000-000000000000', int: 0, money: 0, numeric: 0, bool: false, text: 'x', enum: 'x', user: '00000000-0000-0000-0000-000000000000',
  ref: '00000000-0000-0000-0000-000000000000', date: '2026-01-01', timestamp: '2026-01-01T00:00:00.000Z' };

// Limit cells (design B-2 `limits`): rows are placed by the owner role with chosen created_at values, then the actor inserts.
//   full    `max` rows inside the window: the next insert must be refused ('limit_reached') if the limit applies to the actor
//   room    max-1 rows inside and three outside the window: one insert fits, the next is refused
//   others  `max` rows inside the window but made by SOMEONE ELSE: the actor's insert fits (the limit is per person)
async function runLimit(env, ctx, cell) {
  const actor = ctx.plan.actors.find((a) => a.id === cell.actor);
  const relName = `public.${q(`${ctx.app}__${cell.table}`)}`;
  const ownerRole = `app_${ctx.app}_owner`;
  const W = WINDOW_SECONDS[cell.per];
  const inWin = new Date(Date.now() - W * 500);
  const outWin = new Date(Date.now() - W * 1500);
  const cols = Object.keys(cell.values);
  const seedCols = [...cols, cell.ownerColumn, 'created_at'];
  const want = [];                                   // expected outcome of each attempt, in order
  if (cell.mode === 'full' || cell.mode === 'churn') want.push(cell.applies ? 'refused' : 'ok');
  else if (cell.mode === 'room') want.push('ok', cell.applies ? 'refused' : 'ok');
  else want.push('ok');
  const got = [];
  try {
    await env.asRolledBack(env.su, tokenFor(ctx, actor), async (query) => {
      const put = async (n, ownerUid, createdAt) => {
        for (let i = 0; i < n; i++) {
          await query(`insert into ${relName} (${seedCols.map(q).join(', ')}) values (${seedCols.map((_, j) => `$${j + 1}`).join(', ')})`, [...cols.map((c) => cell.values[c]), ownerUid, createdAt]);
        }
      };
      // the fixture rows are placed platform-side (no acting member: the owner role's rules for an acting member, R9, do not apply); the actor's claims come back before it inserts
      const claimsBefore = (await query(`select pg_catalog.current_setting('request.jwt.claims', true) c`)).rows[0].c;
      await query(`select pg_catalog.set_config('request.jwt.claims', '', true)`);
      await query('reset role');
      await query(`set local role ${q(ownerRole)}`);
      if (cell.mode === 'full' || cell.mode === 'churn') await put(cell.max, cell.ownerUid, inWin);
      else if (cell.mode === 'room') { await put(cell.max - 1, cell.ownerUid, inWin); await put(3, cell.ownerUid, outWin); }
      else await put(cell.max, cell.otherUid, inWin);
      await query('reset role');
      await query(`select pg_catalog.set_config('request.jwt.claims', $1, true)`, [claimsBefore || '']);
      await query('set local role authenticated');
      if (cell.mode === 'churn') await query(`delete from ${relName} where id = (select id from ${relName} where ${q(cell.ownerColumn)} = $1 limit 1)`, [cell.ownerUid]);
      for (let i = 0; i < want.length; i++) {
        await query('savepoint attempt');
        try {
          await query(`insert into ${relName} (${cols.map(q).join(', ')}) values (${cols.map((_, j) => `$${j + 1}`).join(', ')})`, cols.map((c) => cell.values[c]));
          await query('release savepoint attempt');
          got.push('ok');
        } catch (e) {
          await query('rollback to savepoint attempt');
          got.push(/limit_reached/.test(e.message) ? 'refused' : `error: ${e.message.slice(0, 60)}`);
        }
      }
    });
  } catch (e) {
    return { ok: false, got: `setup failed: ${e.message.slice(0, 100)}`, want: want.join(',') };
  }
  return { ok: got.join(',') === want.join(','), got: got.join(','), want: want.join(',') };
}

async function runCell(env, ctx, cell, state = 'open') {
  const actor = ctx.plan.actors.find((a) => a.id === cell.actor);
  const rel = `public.${q(`${ctx.app}__${cell.table}`)}`;
  const tok = tokenFor(ctx, actor);
  const want = expectedIn(cell, state);
  if (cell.op === 'limit') return want.skip ? { ok: true, got: 'skipped', want: 'skipped' } : runLimit(env, ctx, cell);
  if (cell.op === 'blind_update' || cell.op === 'blind_delete') {
    let n;
    try {
      n = await env.asRolledBack(env.api, tok, async (query) => {
        const r = cell.op === 'blind_delete' ? await query(`delete from ${rel}`) : await query(`update ${rel} set ${q(cell.column)} = $1`, [cell.value]);
        return r.rowCount;
      });
    } catch (e) { n = 0; }
    return { ok: n === want.expectedCount, got: n, want: want.expectedCount };
  }
  if (cell.op === 'owner_delete') {
    if (want.skip) return { ok: true, got: 'skipped', want: 'skipped' };
    let got;
    try {
      got = await env.asRolledBack(env.su, null, async (query) => {
        await query('reset role');
        await query(`set local role ${q(`app_${ctx.app}_owner`)}`);
        await query('savepoint try_it');
        try { await query(`delete from ${rel} where id = $1`, [cell.rowId]); } catch (e) { await query('rollback to savepoint try_it'); return 'refused'; }
        const bad = [];
        for (const ch of cell.children) {
          const r = await query(`select count(*)::int c, count(*) filter (where ${q(ch.col)} is null)::int n from public.${q(`${ctx.app}__${ch.table}`)} where id = any($1::uuid[])`, [ch.ids]);
          if (ch.onDelete === 'cascade' && r.rows[0].c !== 0) bad.push(`${ch.table} kept ${r.rows[0].c}`);
          if (ch.onDelete === 'set_null' && (r.rows[0].c !== ch.ids.length || r.rows[0].n !== ch.ids.length)) bad.push(`${ch.table} set_null ${r.rows[0].c}/${r.rows[0].n}`);
        }
        return bad.length ? bad.join(',') : 'deleted';
      });
    } catch (e) { got = `error ${e.message.slice(0, 50)}`; }
    const want2 = cell.restricted ? 'refused' : 'deleted';
    return { ok: got === want2, got, want: want2 };
  }
  if (cell.op === 'owner_defaults') {
    if (want.skip) return { ok: true, got: 'skipped', want: 'skipped' };
    const names = Object.keys(cell.values).filter((c) => !cell.expectDefaults.some((d) => d.name === c));
    let got = [];
    try {
      got = await env.asRolledBack(env.su, null, async (query) => {
        await query('reset role');
        await query(`set local role ${q(`app_${ctx.app}_owner`)}`);
        await query(`delete from ${rel} where id = $1`, [cell.rowId]);
        await query(`insert into ${rel} (id, ${names.map(q).join(', ')}) values ($1, ${names.map((_, i) => `$${i + 2}`).join(', ')})`, [cell.newId, ...names.map((c) => cell.values[c])]);
        const r = await query(`select ${cell.expectDefaults.map((d) => q(d.name)).join(', ')} from ${rel} where id = $1`, [cell.newId]);
        return cell.expectDefaults.map((d) => r.rows[0][d.name]);
      });
    } catch (e) { return { ok: false, got: `error ${e.message.slice(0, 60)}`, want: 'defaults' }; }
    const ok = cell.expectDefaults.every((d, i) => (d.equals === null ? got[i] === null : String(got[i]) === String(d.equals)));
    return { ok, got: got.join(','), want: cell.expectDefaults.map((d) => d.equals).join(',') };
  }
  if (cell.op === 'owner_dup') {
    if (want.skip) return { ok: true, got: 'skipped', want: 'skipped' };
    const cols = Object.keys(cell.values);
    let allowed;
    try {
      allowed = await env.asRolledBack(env.su, null, async (query) => {
        await query('reset role');
        await query(`set local role ${q(`app_${ctx.app}_owner`)}`);
        const r = await query(`insert into ${rel} (${cols.map(q).join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((c) => cell.values[c]));
        return r.rowCount === 1;
      });
    } catch (e) { allowed = false; }
    return { ok: allowed === cell.expected, got: allowed, want: cell.expected };
  }
  if (cell.op === 'owner') {
    if (want.skip) return { ok: true, got: 'skipped', want: 'skipped' };
    const ownerRole = `app_${ctx.app}_owner`;
    let allowed;
    try {
      allowed = await env.asRolledBack(env.su, null, async (query) => {
        await query('reset role');
        await query(`set local role ${q(ownerRole)}`);
        const r = await query(`update ${rel} set ${q(cell.column)} = $1 where id = $2`, [cell.value, cell.rowId]);
        return r.rowCount === 1;
      });
    } catch (e) { allowed = false; }
    return { ok: allowed === cell.expected, got: allowed, want: cell.expected };
  }
  if (cell.op === 'owner_acting') {
    // the owner role writes while an acting member is set (what an elevated action does): trg_bu pins created_at and refuses a `by`-only transition made without the action marker
    if (want.skip) return { ok: true, got: 'skipped', want: 'skipped' };
    try {
      return await env.asRolledBack(env.su, tok, async (query) => {
        await query('reset role');
        await query(`set local role ${q(`app_${ctx.app}_owner`)}`);
        if (cell.variant === 'created_at') {
          await query(`update ${rel} set "created_at" = '2001-01-01T00:00:00.000Z' where id = $1`, [cell.rowId]);
          const got = (await query(`select created_at from ${rel} where id = $1`, [cell.rowId])).rows[0].created_at.toISOString();
          return { ok: got === cell.createdAt.toISOString(), got, want: cell.createdAt.toISOString() };
        }
        await query('savepoint attempt');
        let msg = null;
        try { await query(`update ${rel} set ${q(cell.column)} = $1 where id = $2`, [cell.value, cell.rowId]); } catch (e) { msg = e.message; }
        return { ok: msg !== null && /transition_not_allowed/.test(msg), got: msg === null ? 'moved' : msg.slice(0, 40), want: 'refused: transition_not_allowed' };
      });
    } catch (e) { return { ok: false, got: `error ${e.message.slice(0, 60)}`, want: 'acting-member rules held' }; }
  }
  if (cell.op === 'derived') {
    const view = `public.${q(`${ctx.app}__${cell.table}`)}`;
    let rows;
    try {
      rows = await env.asRolledBack(env.api, tok, async (query) => (await query(`select "grp"::pg_catalog.text g, "val"::pg_catalog.float8 v from ${view}`)).rows);
    } catch (e) { rows = []; }
    const norm = (list) => list.map((r) => `${r.g !== undefined ? r.g : r.grp}=${Math.round(Number(r.v !== undefined ? r.v : r.val) * 1e6) / 1e6}`).sort();
    const a = norm(rows);
    const b = norm(want.expectedRows);
    return { ok: JSON.stringify(a) === JSON.stringify(b), got: a.join(';'), want: b.join(';') };
  }
  if (cell.op === 'action') {
    if (!want.assert) return { ok: true, got: 'no assertion', want: 'no assertion' };
    const fname = `public.${q(`${ctx.app}__${cell.table}`)}`;
    let msg = null;
    try {
      await env.asRolledBack(env.api, tok, async (query) => { await query(`select ${fname}(${cell.args.map((_, i) => `$${i + 1}`).join(', ')})`, cell.args.map((a) => DUMMY[a.type])); });
    } catch (e) { msg = e.message; }
    const refused = msg !== null && /not_allowed|permission denied/.test(msg);
    return { ok: want.denied ? refused : !(msg !== null && /not_allowed/.test(msg)), got: msg === null ? 'ran' : msg.slice(0, 60), want: want.denied ? 'refused by the guard' : 'not refused by the guard' };
  }
  try {
    // cells that read a server-set column back run on the superuser connection (role switched back for the read), so RETURNING's
    // extra SELECT-policy requirement cannot hide a WITH CHECK that is too wide
    return await env.asRolledBack(cell.expectColumn || cell.freeKey ? env.su : env.api, tok, async (query) => {
      if (cell.op === 'list') {
        const r = await query(`select count(*)::int as c from ${rel}`);
        return { ok: r.rows[0].c === want.expectedCount, got: r.rows[0].c, want: want.expectedCount };
      }
      let r;
      if (cell.op === 'read') r = await query(`select id from ${rel} where id = $1`, [cell.rowId]);
      else if (cell.op === 'delete') r = await query(`delete from ${rel} where id = $1`, [cell.rowId]);
      else if (cell.op === 'update') r = await query(`update ${rel} set ${q(cell.column)} = $1 where id = $2`, [cell.value, cell.rowId]);
      else if (cell.op === 'create') {
        const cols = Object.keys(cell.values);
        const withId = cell.expectColumn ? { id: cell.newId, ...cell.values } : cell.values;
        const names = Object.keys(withId);
        if (cell.freeKey) {                                          // the author's own seed rows go first (superuser, then the actor's role again)
          await query('reset role');
          await query(`delete from ${rel} where id = any($1::uuid[])`, [cell.freeKey]);
          await query(`select set_config('role', 'authenticated', true)`);
        }
        r = await query(`insert into ${rel} (${names.map(q).join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')})`, names.map((c) => withId[c]));
      }
      const allowed = (cell.op === 'read' ? r.rows.length : r.rowCount) === 1;
      let ok = allowed === want.expected;
      let stored;
      // a server-set column supplied by the client must come back as the platform's value
      if (ok && allowed && cell.expectColumn) {
        await query('reset role');
        const back = await query(`select ${q(cell.expectColumn.name)} as v from ${rel} where id = $1`, [cell.newId]);
        const got = back.rows[0].v;
        stored = got;
        const text = got instanceof Date ? got.toISOString() : String(got);
        ok = cell.expectColumn.equals !== undefined ? text === String(cell.expectColumn.equals) : !text.includes(cell.expectColumn.notContains);
      }
      return { ok, got: allowed, want: want.expected, stored };
    });
  } catch (e) {
    return { ok: cell.op === 'list' ? want.expectedCount === 0 : want.expected === false, got: false, want: cell.op === 'list' ? want.expectedCount : want.expected, err: `${e.code || ''} ${e.message}`.slice(0, 120) };
  }
}

const label = (cell) => `${cell.actor} ${cell.table}.${cell.op}${cell.noop ? '(noop)' : ''}${cell.variant ? `(${cell.variant})` : ''}${cell.column ? `:${cell.column}` : ''}${cell.op === 'update' && !cell.noop ? `=${String(cell.value).slice(0, 8)}` : ''}`;

async function setState(env, app, state) {
  if (state === 'open' && env.database) return;                          // a dedicated project has no app state to set
  await env.admin.query(`update public.app_builder_apps set closed_at = $2, write_frozen_at = $3 where app_prefix = $1`,
    [app, state === 'closed' ? new Date() : null, state === 'frozen' ? new Date() : null]);
}

// opts.states: which states to run (default all three); opts.stopOnMismatch: return at the first mismatch (mutation runs).
async function runMatrix(env, ctx, opts = {}) {
  const states = opts.states || (ctx.dedicated ? ['open'] : ['open', 'frozen', 'closed']);
  const mismatches = [];
  const perState = {};
  let allowedCells = 0;
  let total = 0;
  try {
    for (const state of states) {
      await setState(env, ctx.app, state);
      let n = 0;
      for (const cell of ctx.plan.cells) {
        const res = await runCell(env, ctx, cell, state);
        n++;
        const w = expectedIn(cell, state);
        if (state === 'open' && (w.expected === true || w.expectedCount > 0 || (w.expectedRows && w.expectedRows.length > 0) || (cell.op === 'limit') || (cell.op === 'action' && cell.allowedOpen))) allowedCells++;
        if (!res.ok) {
          mismatches.push({ cell: `[${state}] ${label(cell)}`, got: res.got, want: res.want, err: res.err, stored: res.stored });
          if (opts.stopOnMismatch) { perState[state] = n; total += n; return { total, perState, allowedCells, deniedCells: total - allowedCells, mismatches }; }
        }
      }
      perState[state] = n;
      total += n;
    }
  } finally {
    await setState(env, ctx.app, 'open');
  }
  return { total, perState, allowedCells, deniedCells: (perState.open || 0) - allowedCells, mismatches };
}

module.exports = { setup, setupDedicated, teardownDedicated, prepareOther, runMatrix, runCell, tokenFor, expectedIn };
