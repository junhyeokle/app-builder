// Content-verification mutation testing (review N2). The mutants here are not
// "a different compiled script" (mutants.js); they are what someone with DDL
// rights on the app's objects could do AFTER a correct apply: a buggy
// migration, a future compiler bug, a hand fix. Each mutant is applied to a
// cleanly built and verified app, and then BOTH checks must notice:
//   verify_app(p)  must report it                      (required for every mutant)
//   the matrix     must report it when behaviour changes (`behaviour: true`);
//                  'maybe' = reported, not required (depends on the spec);
//                  false = no access path changes, and `reason` says why.
// The score is reported per class. A mutant that cannot even be applied is
// listed as not run.
const { compileFor } = require('./test-env');
const { setup, runMatrix, prepareOther } = require('./matrix-run');
const { quoteIdent: q, quoteLiteral: lit } = require('./sqlq');

// ctx: { app, owner, spec, compiled, rel(tableName), other }
function ddlMutants(ctx) {
  const { app, owner, spec, compiled, other } = ctx;
  const out = [];
  const add = (cls, id, behaviour, steps, reason) => out.push({ cls, id, behaviour, steps, reason });
  const own = (sql) => ({ as: 'owner', sql });
  const adm = (sql) => ({ as: 'admin', sql });
  const policies = compiled.parts.policies;
  const fnNames = compiled.expected.functions.map((f) => f.split('.')[1]);
  const helpers = compiled.parts.helpers;
  const writable = (table, verb) => spec.access.some((a) => a.what === table && a.who !== 'nobody' && a.can.includes(verb));
  const triggerFns = fnNames.filter((n) => /^trg_/.test(n));

  // the creation log of the limits (M1): the client must never be able to read or write it
  if ((spec.limits || []).length) {
    const lg = `${q(app)}.limit_log`;
    add('limit_log_changed', 'limit_log: dropped', true, [own(`drop table ${lg}`)]);
    add('limit_log_changed', 'limit_log: insert to authenticated', false, [own(`grant insert on ${lg} to authenticated`)], 'a client writing the log is the attack scripts/data-spec-r3-probe.js makes (the matrix has no cell that writes the log)');
    add('limit_log_changed', 'limit_log: select to authenticated', false, [own(`grant select on ${lg} to authenticated`)], 'a client reading the log is checked by scripts/data-spec-r3-probe.js');
    add('limit_log_changed', 'limit_log: all to public', false, [own(`grant all on ${lg} to public`)], 'a client writing the log is the attack scripts/data-spec-r3-probe.js makes');
    add('limit_log_changed', 'limit_log: owner changed to the admin role', 'maybe', [adm(`alter table ${lg} owner to current_user`)]);
  }
  for (const t of spec.tables) {
    const rel = ctx.rel(t.name);
    const id = (x) => `${t.name}:${x}`;
    add('rls_disabled', id('disable row level security'), true, [own(`alter table ${rel} disable row level security`)]);
    add('force_rls_added', id('force row level security'), 'maybe', [own(`alter table ${rel} force row level security`)]);
    add('extra_permissive_policy', id('extra policy for all, using true'), true,
      [own(`create policy zz_extra on ${rel} as permissive for all to authenticated using (true) with check (true)`)]);
    add('extra_permissive_policy', id('extra select policy for anon'), false,
      [own(`create policy zz_extra on ${rel} as permissive for select to anon using (true)`)], 'anon holds no table privilege here (or its rows are already public); the wall refuses everything else');
    add('table_grant_added', id('truncate to authenticated'), false, [own(`grant truncate on ${rel} to authenticated`)], 'TRUNCATE is not an RLS-governed operation the matrix performs');
    if (!spec.access.some((x) => x.what === t.name && x.who === 'anyone')) add('table_grant_added', id('select to anon'), 'maybe', [own(`grant select on ${rel} to anon`)]);   // (a table that is public already has it)
    add('table_grant_added', id('all to service_role'), false, [own(`grant all on ${rel} to service_role`)], 'service_role is not an actor of the matrix');
    const wcol = t.columns.find((c) => !c.serverSet && c.type !== 'geo');
    if (wcol) {
      add('column_grant_added', id(`update (${wcol.name}) to anon`), false, [own(`grant update (${q(wcol.name)}) on ${rel} to anon`)], 'a column privilege adds nothing observable when RLS refuses anon every row');
      add('column_grant_added', id(`select (${wcol.name}) to anon`), 'maybe', [own(`grant select (${q(wcol.name)}) on ${rel} to anon`)]);
    }
    add('column_changed', id('column added'), false, [own(`alter table ${rel} add column zz text`)], 'an extra column is not reachable by any rule of the matrix');
    const tcol = t.columns.find((c) => c.type === 'text' && !c.serverSet);
    if (tcol) add('column_changed', id('default added to a column'), false, [own(`alter table ${rel} alter column ${q(tcol.name)} set default 'zz'`)], 'a changed default does not change who may do what');
    add('index_added', id('index added'), false, [adm(`create index zz_idx on ${rel} (id)`)], 'an index does not change access');
    const wall = policies.filter((p) => p.table === t.name && p.wall);
    for (const w of wall) {
      // app_builder_open only matters where anon can read the table at all; elsewhere the main wall and the missing anon grant already refuse everything it refuses
      const verbOfFrozen = { app_builder_frozen_i: 'create', app_builder_frozen_u: 'update', app_builder_frozen_d: 'delete' }[w.name];
      const moot = verbOfFrozen && !spec.access.some((a) => a.what === t.name && a.who !== 'nobody' && a.can.includes(verbOfFrozen));
      const serial = /^app_builder_serial_/.test(w.name);
      const observable = !moot && !serial && (w.name !== 'app_builder_open' || spec.access.some((a) => a.what === t.name && a.who === 'anyone'));
      add('wall_dropped', id(`drop ${w.name}`), observable, [own(`drop policy ${q(w.name)} on ${rel}`)],
        serial ? 'every matrix cell runs SERIALIZABLE, so the fail-closed write assertion cannot be seen there; the concurrency probe drops it and attacks at READ COMMITTED'
        : moot ? `no access line lets anybody ${verbOfFrozen} rows of this table: the write-frozen policy has nothing to restrict`
          : observable ? undefined : 'nobody reads this table anonymously: the main wall refuses members of a closed app and anon has no SELECT privilege');
    }
    const mainWall = wall.find((w) => w.name === 'app_builder_wall');
    if (mainWall) {
      add('wall_made_permissive', id('wall policy permissive'), true,
        [own(`drop policy ${q(mainWall.name)} on ${rel}`), own(mainWall.sql.replace('as restrictive', 'as permissive'))]);
      add('wall_names_other_app', id('wall policy checks another app'), true,
        [own(`drop policy ${q(mainWall.name)} on ${rel}`), own(mainWall.sql.split(`in_app(${lit(app)})`).join(`in_app(${lit(other)})`))]);
      add('wall_widened', id('wall using (true or in_app)'), true,
        [own(`alter policy ${q(mainWall.name)} on ${rel} using (true or (select app_builder.in_app(${lit(app)}))) with check (true or (select app_builder.in_app(${lit(app)})))`)]);
    }
    // one permissive policy per command: role swap, moved to another command, widened
    const seen = new Set();
    for (const pol of policies.filter((p) => p.table === t.name && !p.wall)) {
      if (seen.has(pol.cmd)) continue;
      seen.add(pol.cmd);
      add('policy_role_swapped', id(`${pol.name} to anon`), 'maybe', [own(`alter policy ${q(pol.name)} on ${rel} to anon`)]);
      add('policy_role_swapped', id(`${pol.name} to public`), 'maybe', [own(`alter policy ${q(pol.name)} on ${rel} to public`)]);
      add('policy_command_moved', id(`${pol.name} as FOR ALL`), 'maybe',
        [own(`drop policy ${q(pol.name)} on ${rel}`), own(pol.sql.replace(/ for (select|insert|update|delete) /, ' for all '))]);
      if (pol.using && pol.using !== 'true') add('policy_clause_widened', id(`${pol.name} using true`), 'maybe', [own(`alter policy ${q(pol.name)} on ${rel} using (true)`)]);
      if (pol.check && pol.check !== 'true') add('policy_clause_widened', id(`${pol.name} with check true`), 'maybe', [own(`alter policy ${q(pol.name)} on ${rel} with check (true)`)]);
    }
    const trg = compiled.parts.triggers.filter((x) => x.table === t.name);
    for (const tr of trg) {
      // every table's insert trigger forces created_at, and every update trigger limits the columns: behaviour changes either way
      // ... unless no client may write that way at all (no access line with that verb): the trigger only acts on client writes
      const verb = tr.name === 'trg_bu' ? 'update' : 'create';
      const live = tr.invariant ? false : writable(t.name, verb);
      const why = tr.invariant ? 'a commit-time invariant check: the matrix rolls every cell back, so it never reaches commit; scripts/data-spec-concurrency-probe.js attacks and mutates it' : live ? undefined : `no access line lets anybody ${verb} rows of this table: the trigger only acts on client writes`;
      add('trigger_dropped', id(`drop trigger ${tr.name}`), live, [own(`drop trigger ${q(tr.name)} on ${rel}`)], why);
      add('trigger_disabled', id(`disable trigger ${tr.name}`), live, [own(`alter table ${rel} disable trigger ${q(tr.name)}`)], why);
    }
  }
  for (const f of triggerFns) {
    const tm = /^trg_(.+)_(bi|bu|lim)$/.exec(f);
    const isInv = /_inv_.+_[pc]$/.test(f);
    const live = isInv ? false : (!tm || writable(tm[1], tm[2] === 'bu' ? 'update' : 'create'));
    add('trigger_body_changed', `${f}: body replaced by "return new"`, live,
      [own(`create or replace function ${q(app)}.${q(f)}() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $b$ begin return new; end $b$`)], isInv ? 'a commit-time invariant check: the matrix rolls every cell back, so it never reaches commit; scripts/data-spec-concurrency-probe.js attacks and mutates it' : undefined);
  }
  for (const h of helpers) {
    const types = h.args.map((x) => x[1]).join(', ');
    const sig = `${q(app)}.${q(h.name)}(${types})`;
    const def = `${q(app)}.${q(h.name)}(${h.args.map((x) => `${x[0]} ${x[1]}`).join(', ')})`;
    const constant = h.ret === 'pg_catalog.bool' ? 'select true' : h.kind === 'cnt' ? 'select 0::pg_catalog.int4' : h.ret === 'void' ? 'select 1' : `select null::${h.ret}`;
    // a parent rule whose inner rule is `all` only says "the parent row exists", which the foreign key already guarantees: the constant `true` is the same rule
    const rel = h.kind === 'chk' && h.ret === 'pg_catalog.bool' && /and true\)/i.test(h.body) && /from public\."?[a-z0-9_]+__([a-z0-9_]+)"? x/i.exec(h.body);
    const parentAll = !!rel && spec.tables.some((t2) => t2.columns.some((c) => c.type === 'ref' && c.ref.table === rel[1]));
    add('helper_body_changed', `${h.name}: body replaced by a constant`, h.kind === 'inv' ? false : !parentAll,
      [own(`create or replace function ${def} returns ${h.ret} language sql ${h.volatile ? 'volatile' : 'stable'} security ${h.invoker ? 'invoker' : 'definer'} set search_path = pg_catalog, pg_temp begin atomic ${constant}; end`)], h.kind === 'inv' ? 'a commit-time invariant check: the matrix rolls every cell back, so it never reaches commit; scripts/data-spec-concurrency-probe.js attacks and mutates it' : parentAll ? 'the parent rule is `all` and the foreign key already guarantees that the parent exists' : undefined);
    add('helper_security_invoker', `${h.name}: SECURITY ${h.invoker ? 'DEFINER' : 'INVOKER'}`, 'maybe', [own(`alter function ${sig} security ${h.invoker ? 'definer' : 'invoker'}`)]);
    add('helper_owner_changed', `${h.name}: owner changed to the admin role`, 'maybe', [adm(`alter function ${sig} owner to current_user`)]);
    add('helper_search_path_changed', `${h.name}: search_path changed`, false, [own(`alter function ${sig} set search_path = public, pg_temp`)], 'the body is schema-qualified; the path is only a hijack surface and nothing in the matrix plants objects in it');
    if (h.grantTo) add('helper_execute_changed', `${h.name}: EXECUTE revoked from authenticated`, true, [own(`revoke execute on function ${sig} from authenticated`)]);
    else add('helper_execute_changed', `${h.name}: EXECUTE granted to authenticated`, false, [own(`grant execute on function ${sig} to authenticated`)], 'no cell calls the helper directly; a member calling it is the attack scripts/data-spec-r3-probe.js makes');
    add('helper_execute_changed', `${h.name}: EXECUTE granted to public`, false, [own(`grant execute on function ${sig} to public`)], 'it already runs for the callers the matrix has; PUBLIC adds no actor');
  }
  // derived views
  for (const v of compiled.parts.views) {
    const rel = `public.${q(v.view)}`;
    add('view_changed', `${v.name}: security_invoker off`, 'maybe', [own(`alter view ${rel} set (security_invoker = false)`)]);
    add('view_changed', `${v.name}: dropped`, true, [own(`drop view ${rel}`)]);
    add('view_changed', `${v.name}: renamed`, true, [adm(`alter view ${rel} rename to zz_renamed`)]);
    add('view_grant_changed', `${v.name}: select to anon`, false, [own(`grant select on ${rel} to anon`)], 'anon has no table privilege underneath and the view runs with anon\'s rights, so it still returns nothing');
    add('view_grant_changed', `${v.name}: select to public`, false, [own(`grant select on ${rel} to public`)], 'PUBLIC adds no actor to the matrix (anon is refused underneath)');
    add('view_grant_changed', `${v.name}: select revoked from authenticated`, true, [own(`revoke select on ${rel} from authenticated`)]);
    add('view_owner_changed', `${v.name}: owner changed to the admin role`, 'maybe', [adm(`alter view ${rel} owner to current_user`)]);
  }
  // actions
  for (const a of compiled.parts.actions) {
    const types = (spec.actions.find((x) => x.name === a.name).args || []).map((x) => ({ uuid: 'uuid', ref: 'uuid', user: 'uuid', int: 'int4', money: 'int8', numeric: 'numeric', bool: 'bool', text: 'text', enum: 'text', date: 'date', timestamp: 'timestamptz' }[x.type])).join(', ');
    const sig = `public.${q(a.fname)}(${types})`;
    add('action_changed', `${a.name}: renamed`, true, [adm(`alter function ${sig} rename to zz_renamed`)]);
    add('action_changed', `${a.name}: security ${a.elevated ? 'invoker' : 'definer'}`, false, [own(`alter function ${sig} security ${a.elevated ? 'invoker' : 'definer'}`)],
      'the guard is unchanged, so who is refused is unchanged; what the body may do is judged by the scenario tests (action mutation, below)');
    add('action_changed', `${a.name}: search_path changed`, false, [own(`alter function ${sig} set search_path = public, pg_temp`)], 'the body is schema-qualified; the path is only a hijack surface');
    add('action_changed', `${a.name}: owner changed to the admin role`, false, [adm(`alter function ${sig} owner to current_user`)], 'the guard still refuses the same callers; the effect on what an elevated body may do is judged by the scenarios');
    add('action_execute_changed', `${a.name}: EXECUTE revoked from authenticated`, false, [own(`revoke execute on function ${sig} from authenticated`)],
      'callers the guard refuses are still refused; a permitted caller now fails at EXECUTE, which the generated cells do not assert (the positive path is a scenario)');
    add('action_execute_changed', `${a.name}: EXECUTE granted to public`, false, [own(`grant execute on function ${sig} to public`)], 'the guard still refuses anon and every non-member');
    add('action_execute_changed', `${a.name}: EXECUTE granted to anon`, false, [own(`grant execute on function ${sig} to anon`)], 'the guard still refuses anon (no token app)');
  }
  add('default_privilege_added', 'default privileges: select on tables to anon (owner, schema public)', false,
    [adm(`alter default privileges for role ${q(owner)} in schema public grant select on tables to anon`)], 'applies to objects created later, not to the existing ones');
  add('default_privilege_added', 'default privileges: no EXECUTE for public on new functions (owner)', false,
    [adm(`alter default privileges for role ${q(owner)} revoke execute on functions from public`)], 'applies to objects created later, not to the existing ones');
  add('extra_object', 'an extra function in the app schema', false, [own(`create function ${q(app)}.zz_extra() returns int language sql as 'select 1'`)], 'nothing calls it');
  add('extra_object', 'an extra table in public under the app prefix', false, [adm(`create table public.${q(`${app}__zz`)} (a int)`)], 'a table outside the spec is not part of the matrix');
  add('role_changed', 'owner role may log in', false, [adm(`alter role ${q(owner)} login`)], 'there is no password and no path to the role in the matrix');
  add('role_changed', 'authenticated becomes a member of the owner role', false, [adm(`grant ${q(owner)} to authenticated`)],
    'authenticated is NOINHERIT: becoming the owner needs SET ROLE, which only a path that carries SQL could issue (the S6 tripwire guards that there is none)');
  add('schema_changed', 'authenticated may CREATE in the app schema', false, [own(`grant create on schema ${q(app)} to authenticated`)], 'creating objects is not an operation of the matrix');
  return out;
}

// Runs the suite for one spec. Returns { byClass, results, notRun }.
async function runDdlMutants(env, makeSpec, { tag, otherSpec, onlyClass, limit, slice } = {}) {
  const otherCode = await prepareOther(env, otherSpec);
  const ref = makeSpec(`${tag}ref`);
  const refCtx = { app: `${tag}ref`, owner: `app_${tag}ref_owner`, spec: ref, compiled: compileFor(ref), rel: (tn) => `public.${q(`${tag}ref__${tn}`)}`, other: otherSpec.app };
  let list = ddlMutants(refCtx);
  if (onlyClass) list = list.filter((m) => onlyClass.includes(m.cls));
  if (limit) list = list.slice(0, limit);
  if (slice) list = list.filter((_, k) => k % slice[1] === slice[0]);
  const res = { byClass: {}, results: [], notRun: [], failures: [] };
  let n = 0;
  for (const m of list) {
    n++;
    const app = `${tag}${n}`;
    const spec = makeSpec(app);
    const compiled = compileFor(spec);
    const ctx = { app, owner: `app_${app}_owner`, spec, compiled, rel: (tn) => `public.${q(`${app}__${tn}`)}`, other: otherSpec.app };
    // the same mutant, with this app's names
    const mine = ddlMutants(ctx).find((x) => x.cls === m.cls && x.id === m.id);
    let row = null;
    try {
      const c = await setup(env, spec, otherSpec, { otherReady: true, otherCode });
      const base = (await env.admin.query(`select app_builder.verify_app($1) v`, [app])).rows[0].v;
      if (base.length) { res.failures.push(`${m.cls} ${m.id}: the unmutated app does not verify (${JSON.stringify(base).slice(0, 120)})`); continue; }
      let applyError = null;
      for (const st of mine.steps) {
        try {
          await env.admin.query('begin');
          if (st.as === 'owner') await env.admin.query(`set local role ${q(ctx.owner)}`);
          await env.admin.query(st.sql);
          await env.admin.query('commit');
        } catch (e) { await env.admin.query('rollback').catch(() => {}); applyError = e; break; }
      }
      if (applyError) { res.notRun.push(`${m.cls} ${m.id} (${String(applyError.message).slice(0, 70)})`); continue; }
      const v = (await env.admin.query(`select app_builder.verify_app($1) v`, [app])).rows[0].v;
      const r = await runMatrix(env, c, { stopOnMismatch: true });
      row = { cls: m.cls, id: m.id, behaviour: m.behaviour, reason: m.reason, verifyKilled: v.length > 0, matrixKilled: r.mismatches.length > 0, verifyMsg: v[0] };
    } finally {
      await env.admin.query(`select app_builder.teardown_app($1, true)`, [app]).catch(() => {});
    }
    if (!row) continue;
    res.results.push(row);
    const c = res.byClass[row.cls] || (res.byClass[row.cls] = { total: 0, verifyKilled: 0, matrixKilled: 0, behavioural: 0, behaviouralMatrixKilled: 0 });
    c.total++;
    if (row.verifyKilled) c.verifyKilled++; else res.failures.push(`verify_app did not notice: ${row.cls} ${row.id}`);
    if (row.matrixKilled) c.matrixKilled++;
    if (row.behaviour === true) {
      c.behavioural++;
      if (row.matrixKilled) c.behaviouralMatrixKilled++; else res.failures.push(`the matrix did not notice a behaviour change: ${row.cls} ${row.id}`);
    }
  }
  await env.admin.query(`select app_builder.teardown_app($1, true)`, [otherSpec.app]).catch(() => {});
  return res;
}

module.exports = { ddlMutants, runDdlMutants };
