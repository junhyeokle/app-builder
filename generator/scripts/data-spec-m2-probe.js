// Milestone M2 probe (docs/research/data-spec-design.md B-3..B-5, H "M3" rows; the owner asked for these as the next step after M1):
// transitions, per-person limits, derived values, groups, restricted-parent rules, server-set values in full, action compilation, the
// `dedicated` target, and the three worked examples (cafe, marketplace, couple ledger) plus a cheat-proof game spec, each written by hand,
// compiled, applied on the local harness and judged by an access matrix generated from the spec, content verification and mutation tests.
// LOCAL ONLY (Docker postgres:17 harness, no .env, no model calls).
//
//   node scripts/data-spec-m2-probe.js                      the full run (the default and the only run that counts)
//   DATA_SPEC_FAST=1 node scripts/data-spec-m2-probe.js     development: skips the mutation sections (prints that it is NOT a full run)
//   DATA_SPEC_ONLY=cafe,ledger node ...                     runs only the named parts (cafe, bazaar, ledger, arcade, dedicated); a partial run
//                                                           says so, and the parts are meant to be run one after the other
//   --update-golden                                         rewrites the golden SQL and snapshot files of the selected specs
const fs = require('fs');
const path = require('path');
const { bootEnv, claims, compileFor } = require('../lib/data-spec/test-env');
const { init } = require('../lib/data-spec/action-validator');
const { validateSpec } = require('../lib/data-spec/validate');
const { setup, runMatrix } = require('../lib/data-spec/matrix-run');
const { runMutants } = require('../lib/data-spec/mutants');
const { runDdlMutants } = require('../lib/data-spec/ddl-mutants');
const { runActionMutants } = require('../lib/data-spec/action-mutants');
const { setupDedicated, teardownDedicated } = require('../lib/data-spec/matrix-run');
const { clubBoard } = require('../lib/data-spec/specs/club-board');
const { cafe } = require('../lib/data-spec/specs/cafe');
const { bazaar } = require('../lib/data-spec/specs/bazaar');
const { ledger } = require('../lib/data-spec/specs/ledger');
const { arcade } = require('../lib/data-spec/specs/arcade');
const { lockbox } = require('../lib/data-spec/specs/lockbox');
const { makeProbe } = require('../lib/data-spec/probe-util');
const scenarios = require('../lib/data-spec/specs/scenarios');

const { check, info, section, finish } = makeProbe();
const started = Date.now();
const FAST = !!process.env.DATA_SPEC_FAST;
const ALL = ['cafe', 'bazaar', 'ledger', 'arcade', 'lockbox', 'dedicated'];
const ONLY = process.env.DATA_SPEC_ONLY ? process.env.DATA_SPEC_ONLY.split(',').map((x) => x.trim()) : ALL;
const UPDATE = process.argv.includes('--update-golden');
// which mutation steps run (default all): mutants = matrix mutants, ddl = content verification, actions = action-body mutants
const STEPS = process.env.DATA_SPEC_STEPS ? process.env.DATA_SPEC_STEPS.split(',').map((x) => x.trim()) : ['mutants', 'ddl', 'actions'];
const step = (n) => !FAST && STEPS.includes(n);
// DATA_SPEC_SLICE=i/n: run only every n-th mutant starting at i (the parts of a long run are run one after the other and their counts added)
const SLICE = process.env.DATA_SPEC_SLICE ? process.env.DATA_SPEC_SLICE.split('/').map(Number) : undefined;
const DIR = path.join(__dirname, '..', 'lib', 'data-spec', 'specs');
const SPECS = { cafe, bazaar, ledger, arcade, lockbox };
const other = () => clubBoard('other');
const MUTATION = [];
const DDL = [];
const ACTIONM = [];

// ---------------------------------------------------------------------------------------------------------------------------------------
// The dedicated target: the same specs compiled for an app's OWN project (no wall, no roster), applied in a separate database of the harness.
async function dedicatedSection(env) {
  const { compile } = require('../lib/data-spec/compile');
  const denvName = 'ded_probe';
  const denv = await env.openDatabase(denvName);
  const all = { clubBoard, cafe, bazaar, ledger, arcade, lockbox };
  section('dedicated: base installs, and the compiled script carries the same wall (without freeze or app-open) and no shared registry call');
  const base = (await denv.admin.query(`select count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app_builder'`)).rows[0].c;
  check(base === 19, 'the dedicated base defines exactly the 19 app_builder functions (the ones compiled SQL calls, the roster and the content check)', String(base));
  check((await denv.admin.query(`select to_regclass('app_builder.expected') e, to_regclass('public.app_builder_apps') a`)).rows.every((r) => r.e === null && r.a === null), 'a dedicated project has no registry, no roster and no app table');
  for (const [name, make] of Object.entries(all)) {
    const spec = make(name === 'clubBoard' ? 'club' : name);
    const d = compileFor(spec, { target: 'dedicated' });
    const f = path.join(DIR, `${spec.app === 'club' ? 'club-board' : spec.app}.dedicated.sql`);
    if (UPDATE) fs.writeFileSync(f, d.sql);
    check(fs.existsSync(f) && fs.readFileSync(f, 'utf8') === d.sql, `${spec.app}: compiled dedicated SQL equals the golden file ${path.basename(f)}`);
    check(!/app_builder_(open|frozen)/.test(d.sql) && /app_builder_wall/.test(d.sql) && !/assert_project|configure_app|set_expected|record_oids|record_snapshot|assert_function/.test(d.sql), `${spec.app}: the wall policy (no freeze, no app-open) and no shared registry call in the dedicated script`);
    check(d.parts.policies.filter((p) => p.wall).every((p) => p.name === 'app_builder_wall' || /^app_builder_serial_[iud]$/.test(p.name)) && d.parts.policies.filter((p) => p.wall).length === spec.tables.length * 4
      && d.parts.policies.filter((p) => !p.wall).length === compileFor(spec).parts.policies.filter((p) => !p.wall).length, `${spec.app}: the dedicated policies are the shared ones with only the main wall and the three fail-closed write policies (four per table)`);
  }

  for (const [name, make] of Object.entries(all)) {
    if (name === 'clubBoard') continue;
    const spec = make(`d${name}`);
    section(`dedicated ${name}: matrix on its own database (open state; no wall, so no other-app or suspended actors)`);
    const ctx = await setupDedicated(denv, spec);
    const r = await runMatrix(denv, ctx);
    check(r.mismatches.length === 0, `dedicated ${name}: matrix ${r.total} cells (${r.allowedCells} allowed): no mismatch`, r.mismatches.slice(0, 10).map((m) => `${m.cell} got=${m.got} want=${m.want} ${m.err || ''}`).join(' | '));
    if (scenarios[name]) {
      section(`dedicated ${name}: scenarios (positive paths and attacks) on the dedicated database`);
      await scenarios[name](denv, ctx, (c, m, d) => check(c, `dedicated ${m}`, d));
    }
    await teardownDedicated(denv, spec.app);
  }
  // the club board (M1 spec) too
  {
    const spec = clubBoard('dclub');
    const ctx = await setupDedicated(denv, spec);
    const r = await runMatrix(denv, ctx);
    check(r.mismatches.length === 0, `dedicated club board: matrix ${r.total} cells: no mismatch`, r.mismatches.slice(0, 10).map((m) => `${m.cell} got=${m.got} want=${m.want}`).join(' | '));
    await teardownDedicated(denv, spec.app);
  }

  section('dedicated: the same policies, triggers, helpers, views and actions as the shared database (catalogue comparison)');
  const describe = async (client, app) => {
    const rows = (await client.query(`
      select 'column' k, c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull::text || ' ' || coalesce(pg_get_expr(d.adbin, d.adrelid), '') v
        from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
       where c.relnamespace = 'public'::regnamespace and c.relname ~ ('^' || $1 || '__') and c.relkind in ('r', 'v')
      union all select 'constraint', c.relname || '.' || k.conname || ' ' || pg_get_constraintdef(k.oid) from pg_constraint k join pg_class c on c.oid = k.conrelid
       where c.relnamespace = 'public'::regnamespace and c.relname ~ ('^' || $1 || '__')
      union all select 'policy', c.relname || '.' || p.polname || ' ' || p.polcmd::text || ' ' || p.polpermissive::text || ' ' || coalesce(pg_get_expr(p.polqual, p.polrelid), '') || ' | ' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') || ' | ' || (select string_agg(case r when 0 then 'public' else pg_get_userbyid(r) end, ',' order by r) from unnest(p.polroles) r)
        from pg_policy p join pg_class c on c.oid = p.polrelid where c.relnamespace = 'public'::regnamespace and c.relname ~ ('^' || $1 || '__') and p.polname not like 'app_builder\_%'
      union all select 'trigger', c.relname || '.' || t.tgname || ' ' || pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relnamespace = 'public'::regnamespace and c.relname ~ ('^' || $1 || '__') and not t.tgisinternal
      union all select 'function', n.nspname || '.' || p.proname || ' ' || md5(pg_get_functiondef(p.oid)) || ' ' || p.prosecdef::text || ' ' || p.provolatile::text
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1 or (n.nspname = 'public' and p.proname ~ ('^' || $1 || '__'))
      union all select 'view', c.relname || ' ' || pg_get_viewdef(c.oid, true) || ' ' || coalesce(c.reloptions::text, '') from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'v' and c.relname ~ ('^' || $1 || '__')
      union all select 'acl', c.relname || ' ' || (select coalesce(string_agg(case a.grantee when 0 then 'public' else pg_get_userbyid(a.grantee) end || ':' || a.privilege_type, ',' order by a.grantee, a.privilege_type), '') from aclexplode(c.relacl) a where a.grantee <> c.relowner) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname ~ ('^' || $1 || '__') and c.relkind in ('r', 'v')
      order by 1, 2`, [app])).rows;
    return rows.map((r) => `${r.k}: ${r.v}`);
  };
  for (const [name, make] of Object.entries(all)) {
    const pfx = name === 'clubBoard' ? 'club' : name;
    const spec = make(`same${pfx}`.slice(0, 12));
    const shared = compileFor(spec);
    await env.provision(spec.app);
    await env.apply(shared);
    const dd = compileFor(spec, { target: 'dedicated' });
    await denv.apply(dd);
    const a = await describe(env.admin, spec.app);
    const b = await describe(denv.admin, spec.app);
    const onlyA = a.filter((x) => !b.includes(x)); const onlyB = b.filter((x) => !a.includes(x));
    check(a.length > 10 && onlyA.length === 0 && onlyB.length === 0, `${spec.app}: shared and dedicated databases hold identical columns, constraints, policies (without the wall), triggers, functions, views and grants (${a.length} descriptors)`, `only shared: ${onlyA.slice(0, 3).join(' || ')} only dedicated: ${onlyB.slice(0, 3).join(' || ')}`);
    await teardownDedicated(denv, spec.app);                                     // roles are cluster-wide: the dedicated objects go first, then the shared teardown drops the role
    await env.admin.query(`select app_builder.teardown_app($1, true)`, [spec.app]);
  }

  section('dedicated: who is a member');
  {
    const spec = cafe('dmem');
    const ctx = await setupDedicated(denv, spec);
    const k = scenarios.kit(denv, ctx);
    await k.clean(['stamps', 'order_items', 'orders', 'menu']);
    const stranger = await denv.addUser('stranger');
    const tok = claims(stranger);
    const o = await denv.request(denv.api, tok, (q) => q(`insert into public."dmem__orders" default values returning id`));
    check(o.rowCount === 1, 'dedicated: any signed-in user of the project is a member (no roster): a stranger places an order');
    const e = await denv.request(denv.api, tok, (q) => q(`select public."dmem__add_stamp"($1)`, [o.rows[0].id])).then(() => null, (x) => x);
    check(e && /not_allowed/.test(e.message), 'dedicated: but a role-only action still refuses someone without the role', e && e.message);
    check((await denv.request(denv.api, null, (q) => q(`select count(*)::int c from public."dmem__menu"`))).rows[0].c >= 0, 'dedicated: anon reads the public menu');
    const e2 = await denv.request(denv.api, null, (q) => q(`insert into public."dmem__orders" default values`)).then(() => null, (x) => x);
    check(e2 !== null, 'dedicated: anon cannot place an order');
    await teardownDedicated(denv, 'dmem');
  }

  section('dedicated: mutation testing against the dedicated compile (policies, triggers, helpers, views, action guards, spec-level rules)');
  if (FAST) info('skipped (DATA_SPEC_FAST is set: development runs only)');
  else {
    const rows = [];
    for (const [name, make] of Object.entries(all)) {
      const tag = `dm${name.slice(0, 2)}`;
      const m = await runMutants(denv, make, { tag, target: 'dedicated', log: () => {}, slice: SLICE });
      rows.push(`${name} ${m.killed}/${m.total} (equivalent ${m.equivalent.length}, not run ${m.invalid.length})`);
      const eq = {}; m.equivalent.forEach((e) => { eq[e.why] = (eq[e.why] || 0) + 1; });
      info(`dedicated mutants (${name})`, `${m.killed}/${m.total} killed in ${m.seconds.toFixed(0)} s; equivalent ${JSON.stringify(eq)}; not run ${m.invalid.length}`);
      if (m.invalid.length) info(`dedicated mutants not run (${name})`, m.invalid.join(' | ').slice(0, 400));
      if (m.controls) info(`dedicated trg_bu drops (${name})`, m.controls.join(' | '));
      check(m.survivors.length === 0, `dedicated ${name}: every mutant is killed by the matrix (${m.killed}/${m.total})`, m.survivors.join(' | '));
    }
    info('dedicated mutation score', rows.join('; '));
  }
}

(async () => {
  await init();
  const env = await bootEnv({ log: (m) => info(m) });
  try {
    await env.applyMigration();
    for (const name of ONLY.filter((n) => SPECS[n])) {
      const make = SPECS[name];
      section(`${name}: the hand-written spec`);
      const spec = make(name);
      const v = validateSpec(spec);
      check(v.ok, `${name}: the spec is valid`, JSON.stringify(v.errors).slice(0, 300));
      const a = compileFor(spec);
      check(a.sql === compileFor(make(name)).sql, `${name}: compile is deterministic`);
      for (const target of ['shared', 'dedicated']) {
        const c = compileFor(spec, { target });
        const f = path.join(DIR, `${name}.${target}.sql`);
        if (UPDATE) fs.writeFileSync(f, c.sql);
        check(fs.existsSync(f) && fs.readFileSync(f, 'utf8') === c.sql, `${name}: compiled ${target} SQL equals the golden file specs/${name}.${target}.sql`);
      }
      await env.provision(name);
      await env.apply(a);
      const ver = (await env.admin.query(`select app_builder.verify_app($1) v`, [name])).rows[0].v;
      check(ver.length === 0, `${name}: verify_app is clean after apply`, JSON.stringify(ver).slice(0, 300));
      const snapFile = path.join(DIR, `${name}.shared.snapshot.json`);
      const snap = (await env.admin.query(`select app_builder.snapshot($1) s`, [name])).rows[0].s;
      if (UPDATE) fs.writeFileSync(snapFile, `${JSON.stringify(snap, null, 1)}\n`);
      check(fs.existsSync(snapFile) && JSON.stringify(JSON.parse(fs.readFileSync(snapFile, 'utf8'))) === JSON.stringify(snap), `${name}: the catalogue state equals the golden snapshot`);
      await env.admin.query(`select app_builder.teardown_app($1, true)`, [name]);

      section(`${name}: the access matrix generated from the spec (open, write-frozen, closed)`);
      const mspec = make(`${name}m`);
      const ctx = await setup(env, mspec, other());
      const r = await runMatrix(env, ctx);
      check(r.mismatches.length === 0, `${name}: matrix ${r.total} cells (${r.allowedCells} allowed, ${r.deniedCells} denied in the open state): no mismatch`, r.mismatches.slice(0, 12).map((m) => `${m.cell} got=${m.got} want=${m.want} ${m.err || ''}`).join(' | '));
      const kinds = {};
      for (const c of ctx.plan.cells) kinds[c.op] = (kinds[c.op] || 0) + 1;
      info(`${name}: cells by operation`, JSON.stringify(kinds));
      if (scenarios[name]) {
        section(`${name}: scenarios (positive paths and attacks)`);
        await scenarios[name](env, ctx, check);
      }
      await env.admin.query(`select app_builder.teardown_app($1, true)`, [`${name}m`]);
      await env.admin.query(`select app_builder.teardown_app($1, true)`, ['other']);
      if (name === 'arcade') {
        section('arcade: the serializable setting is load-bearing (the race scenario must fail when the API roles run READ COMMITTED, and verify_app must say so)');
        await env.h.setIsolation(null);
        const vctx = await setup(env, make('arcvol'), other());
        const fails = [];
        await scenarios.race(env, vctx, (c, m) => { if (!c) fails.push(m); });
        check(fails.length > 0, 'arcade: with read committed (isolation setting removed), 12 simultaneous inserts get past the limit', fails.join(' | '));
        const rep = JSON.stringify((await env.admin.query(`select app_builder.verify_app('arcvol') r`)).rows[0].r);
        check(/isolation: anon/.test(rep) && /isolation: authenticated/.test(rep), 'verify_app reports the missing isolation setting of both API roles', rep.slice(0, 200));
        await env.h.setIsolation('serializable');
        const rep2 = JSON.stringify((await env.admin.query(`select app_builder.verify_app('arcvol') r`)).rows[0].r);
        check(!/isolation:/.test(rep2), 'verify_app is clean again once the setting is back', rep2.slice(0, 200));
        await env.admin.query(`select app_builder.teardown_app('arcvol', true)`);
        await env.admin.query(`select app_builder.teardown_app($1, true)`, ['other']);
      }

      section(`${name}: mutation testing: every deliberately wrong version of the compiled rules must make the matrix FAIL`);
      if (!step('mutants')) info('skipped (DATA_SPEC_FAST or DATA_SPEC_STEPS: development runs only)');
      else {
        const m = await runMutants(env, make, { tag: `${name.slice(0, 3)}x`, otherSpec: other(), log: () => {}, slice: SLICE });
        const eq = {}; m.equivalent.forEach((e) => { eq[e.why] = (eq[e.why] || 0) + 1; });
        info(`mutants (${name})`, `${m.killed}/${m.total} killed in ${m.seconds.toFixed(0)} s; sql ${JSON.stringify(m.byKind.sql || {})} spec ${JSON.stringify(m.byKind.spec || {})}; equivalent (proved, not scored) ${m.equivalent.length} ${JSON.stringify(eq)}, pair mutants killed ${m.pairsKilled}; not run ${m.invalid.length}`);
        console.log(`EQUIVALENT (${name}) by class:\n${m.equivalent.map((e) => `  ${e.why}: ${e.desc}`).join('\n')}`);
        info(`equivalent mutants (${name})`, m.equivalent.map((e) => `${e.why}: ${e.desc}`).join(' | ').slice(0, 1500));
        if (m.invalid.length) info(`mutants not run (${name})`, m.invalid.join(' | ').slice(0, 600));
        const fam = {}; (m.killedIds || []).forEach((id) => { const k = id.replace(/\[.*$/, ''); fam[k] = (fam[k] || 0) + 1; });
        info(`killed by family (${name})`, Object.entries(fam).map(([k, v]) => `${k} ${v}`).join(', '));
        if (m.controls) info(`trg_bu drops (${name})`, m.controls.join(' | '));
        if (m.survivors.length) console.log(`SURVIVORS (${name}) ${m.survivors.length}:\n  ${m.survivors.join('\n  ')}`);
        check(m.survivors.length === 0, `${name}: every mutant is killed by the matrix (${m.killed}/${m.total})`, m.survivors.join(' | '));
        check(m.total >= 60, `${name}: the mutation suite is substantial (${m.total} mutants scored)`);
        MUTATION.push({ name, killed: m.killed, total: m.total, equivalent: m.equivalent.length, notRun: m.invalid.length });
      }
      section(`${name}: content verification: every wrong version applied after a correct build must be reported by verify_app, and by the matrix where behaviour changes`);
      if (!step('ddl')) info('skipped (DATA_SPEC_FAST or DATA_SPEC_STEPS: development runs only)');
      else {
        const d = await runDdlMutants(env, make, { tag: `${name.slice(0, 3)}d`, otherSpec: other(), slice: SLICE });
        const rows = Object.entries(d.byClass).map(([c, v]) => `${c} verify ${v.verifyKilled}/${v.total}${v.behavioural ? ` matrix(behaviour) ${v.behaviouralMatrixKilled}/${v.behavioural}` : ''}${v.matrixKilled > v.behaviouralMatrixKilled ? ` matrix(other) ${v.matrixKilled - v.behaviouralMatrixKilled}` : ''}`);
        info(`ddl mutants (${name})`, rows.join(' | '));
        if (d.notRun.length) info(`ddl mutants not run (${name})`, d.notRun.join(' | ').slice(0, 400));
        const silent = d.results.filter((x) => !x.matrixKilled && x.behaviour === false).map((x) => `${x.cls}: ${x.reason}`);
        info(`ddl mutants the matrix rightly cannot see (${name}, behaviour unchanged, reason given)`, [...new Set(silent)].join(' | ').slice(0, 1200));
        check(d.failures.length === 0, `${name}: every content mutant is reported by verify_app and every behaviour-changing one by the matrix`, d.failures.join(' | '));
        let tv = 0; let tt = 0; let tb = 0; let tbk = 0;
        for (const v of Object.values(d.byClass)) { tt += v.total; tv += v.verifyKilled; tb += v.behavioural; tbk += v.behaviouralMatrixKilled; }
        check(tv === tt && tt >= 60, `${name}: content verification ${tv}/${tt} (must be 100 %), matrix on behaviour-changing mutants ${tbk}/${tb}`);
        DDL.push({ name, verify: `${tv}/${tt}`, matrix: `${tbk}/${tb}`, classes: Object.keys(d.byClass).length, notRun: d.notRun.length });
      }
      if (spec.actions && spec.actions.length && scenarios[name]) {
        section(`${name}: action bodies: every wrong version of an action must make a scenario FAIL`);
        if (!step('actions')) info('skipped (DATA_SPEC_FAST or DATA_SPEC_STEPS: development runs only)');
        else {
          const am = await runActionMutants(env, make, { tag: `${name.slice(0, 3)}a`, otherSpec: other(), scenario: scenarios[name], slice: SLICE });
          info(`action mutants (${name})`, `${am.killed}/${am.total} killed; not run ${am.invalid.length}${am.invalid.length ? `: ${am.invalid.join(' | ').slice(0, 500)}` : ''}`);
          check(am.survivors.length === 0 && am.total >= 8, `${name}: every action mutant is killed by a scenario (${am.killed}/${am.total})`, am.survivors.join(' | '));
          ACTIONM.push({ name, killed: am.killed, total: am.total, notRun: am.invalid.length });
        }
      }
    }
    if (ONLY.includes('dedicated')) await dedicatedSection(env);
  } catch (e) {
    console.error('SCRIPT ERROR', e);
    check(false, `script error: ${e.message}`);
  } finally {
    await env.stop();
    console.log(`\ncontainer removed: ${env.h.name}`);
    if (MUTATION.length) info('mutation score (matrix mutants)', MUTATION.map((m) => `${m.name} ${m.killed}/${m.total} (equivalent ${m.equivalent}, not run ${m.notRun})`).join('; '));
    if (ACTIONM.length) info('action mutation score (scenarios)', ACTIONM.map((m) => `${m.name} ${m.killed}/${m.total} (not run ${m.notRun})`).join('; '));
    if (DDL.length) info('content verification score (ddl mutants)', DDL.map((m) => `${m.name} verify ${m.verify} matrix(behaviour) ${m.matrix} in ${m.classes} classes (not run ${m.notRun})`).join('; '));
    if (FAST || ONLY.length !== ALL.length) info('NOT A FULL RUN', `${FAST ? 'DATA_SPEC_FAST is set; ' : ''}${ONLY.length !== ALL.length ? `only ${ONLY.join(',')}` : ''}`);
    process.exitCode = finish(started);
  }
})();
