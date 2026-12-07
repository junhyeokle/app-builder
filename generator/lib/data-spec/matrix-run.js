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
const { buildPlan, actorsFor } = require('./matrix');

const CODE = { this: 'CLUB-JOIN-7731', other: 'OTHER-JOIN-5520' };

// Provisions and compiles the "other" app (used for the cross-app actors).
async function prepareOther(env, otherSpec) {
  await env.provision(otherSpec.app);
  await env.runAdmin(compileFor(otherSpec).sql);
  await env.admin.query(`select app_builder.create_invite_code($1, $2)`, [otherSpec.app, CODE.other]);
  // many mutant runs enrol their dual users here
  await env.admin.query(`select app_builder.admin_set_limits($1, 100000, null)`, [otherSpec.app]);
}

// opts.sql: replaces the compiled script (mutation testing); opts.otherReady: skip preparing the other app.
async function setup(env, spec, otherSpec, opts = {}) {
  const app = spec.app;
  const other = otherSpec.app;
  const out = { app, other, users: new Map() };
  if (!opts.otherReady) await prepareOther(env, otherSpec);
  await env.provision(app);
  await env.runAdmin(opts.sql || compileFor(spec).sql);
  await env.admin.query(`select app_builder.create_invite_code($1, $2)`, [app, CODE.this]);
  const uidOf = (id) => out.users.get(id);
  // users first (the plan needs their ids)
  for (const a of actorsFor(spec).filter((x) => !x.anon)) out.users.set(a.id, await env.addUser(a.id));
  const real = buildPlan(spec, uidOf, () => crypto.randomUUID());
  out.plan = real;
  for (const a of real.actors.filter((x) => !x.anon)) {
    const uid = uidOf(a.id);
    if (a.member !== 'none') {
      const r = await env.enrol(uid, app, CODE.this);
      if (!r || r.ok !== true) throw new Error(`enrolment of ${a.id} failed: ${JSON.stringify(r)}`);
    }
    if (a.otherMember) {
      const r = await env.enrol(uid, other, CODE.other);
      if (!r || r.ok !== true) throw new Error(`enrolment of ${a.id} in the other app failed: ${JSON.stringify(r)}`);
    }
    for (const role of a.roles) {
      await env.admin.query(`insert into public.app_builder_app_roles (app_prefix, user_id, role) values ($1, $2, $3)`, [app, uid, role]);
    }
    if (a.member === 'suspended') await env.admin.query(`select app_builder.admin_set_status($1, $2, 'suspended')`, [app, uid]);
  }
  // seed rows as the owner role (bypasses RLS like a definer action would)
  const ownerRole = `app_${app}_owner`;
  await env.admin.query('begin');
  try {
    await env.admin.query(`set local role ${q(ownerRole)}`);
    for (const row of real.seed.rows) {
      const cols = Object.keys(row.values);
      const vals = cols.map((c) => row.values[c]);
      await env.admin.query(`insert into public.${q(`${app}__${row.table}`)} ("id", ${cols.map(q).join(', ')}) values ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')})`, [row.id, ...vals]);
    }
    await env.admin.query('commit');
  } catch (e) { await env.admin.query('rollback').catch(() => {}); throw e; }
  return out;
}

function tokenFor(ctx, actor) {
  if (actor.anon) return null;
  const uid = ctx.users.get(actor.id);
  return claims(uid, actor.token === 'this' ? ctx.app : ctx.other);
}

// What a cell must produce in a given state of the app.
function expectedIn(cell, state) {
  if (state === 'closed') return cell.op === 'list' ? { expectedCount: 0 } : { expected: false };
  if (state === 'frozen' && cell.op !== 'list' && cell.op !== 'read') return { expected: false };
  return cell.op === 'list' ? { expectedCount: cell.expectedCount } : { expected: cell.expected };
}

async function runCell(env, ctx, cell, state = 'open') {
  const actor = ctx.plan.actors.find((a) => a.id === cell.actor);
  const rel = `public.${q(`${ctx.app}__${cell.table}`)}`;
  const tok = tokenFor(ctx, actor);
  const want = expectedIn(cell, state);
  try {
    // cells that read a server-set column back run on the superuser connection (role switched back for the read), so RETURNING's
    // extra SELECT-policy requirement cannot hide a WITH CHECK that is too wide
    return await env.asRolledBack(cell.expectColumn ? env.su : env.api, tok, async (query) => {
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
        r = await query(`insert into ${rel} (${names.map(q).join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')})`, names.map((c) => withId[c]));
      }
      const allowed = (cell.op === 'read' ? r.rows.length : r.rowCount) === 1;
      let ok = allowed === want.expected;
      // a server-set column supplied by the client must come back as the platform's value
      if (ok && allowed && cell.expectColumn) {
        await query('reset role');
        const back = await query(`select ${q(cell.expectColumn.name)} as v from ${rel} where id = $1`, [cell.newId]);
        const got = back.rows[0].v;
        const text = got instanceof Date ? got.toISOString() : String(got);
        ok = cell.expectColumn.equals !== undefined ? text === String(cell.expectColumn.equals) : !text.includes(cell.expectColumn.notContains);
      }
      return { ok, got: allowed, want: want.expected };
    });
  } catch (e) {
    return { ok: cell.op === 'list' ? want.expectedCount === 0 : want.expected === false, got: false, want: cell.op === 'list' ? want.expectedCount : want.expected, err: `${e.code || ''} ${e.message}`.slice(0, 120) };
  }
}

const label = (cell) => `${cell.actor} ${cell.table}.${cell.op}${cell.noop ? '(noop)' : ''}${cell.variant ? `(${cell.variant})` : ''}${cell.column ? `:${cell.column}` : ''}${cell.op === 'update' && !cell.noop ? `=${String(cell.value).slice(0, 8)}` : ''}`;

async function setState(env, app, state) {
  await env.admin.query(`update public.app_builder_apps set closed_at = $2, write_frozen_at = $3 where app_prefix = $1`,
    [app, state === 'closed' ? new Date() : null, state === 'frozen' ? new Date() : null]);
}

// opts.states: which states to run (default all three); opts.stopOnMismatch: return at the first mismatch (mutation runs).
async function runMatrix(env, ctx, opts = {}) {
  const states = opts.states || ['open', 'frozen', 'closed'];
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
        if (state === 'open' && (w.expected === true || w.expectedCount > 0)) allowedCells++;
        if (!res.ok) {
          mismatches.push({ cell: `[${state}] ${label(cell)}`, got: res.got, want: res.want, err: res.err });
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

module.exports = { setup, prepareOther, runMatrix, runCell, tokenFor, expectedIn, CODE };
