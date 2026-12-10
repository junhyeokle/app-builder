// Mutation testing of the access matrix (review S2). A matrix that reports
// "0 mismatches" proves nothing unless it can be shown to FAIL when the
// compiled rules are wrong. This module produces wrong versions of an app on
// purpose and runMutants() requires the matrix to notice every one.
//
// Two families, both derived programmatically from the spec / compiler output:
//   SQL-level   (from compile().parts): every policy USING -> true, every
//               policy WITH CHECK -> true, every policy dropped (walls
//               included), every trigger dropped.
//   spec-level  (a different spec compiled normally, judged against the
//               ORIGINAL spec's oracle): each access line's `which` -> all,
//               each leaf of a which-tree -> all, each and/or child dropped,
//               and <-> or swapped, `fields` widened or narrowed, a role
//               condition dropped or swapped for another role, a verb removed
//               or added, `member` read widened to `anyone`.
// A mutant whose spec no longer validates/compiles is reported as "invalid",
// not as killed, and is not counted in the score.
const { compileFor } = require('./test-env');
const { validateSpec } = require('./validate');
const { NotCompiledYet } = require('./which');
const { setup, setupDedicated, teardownDedicated, runMatrix, prepareOther } = require('./matrix-run');
const { buildPlan } = require('./matrix');

const clone = (x) => JSON.parse(JSON.stringify(x));
const replaceOnce = (sql, from, to) => {
  const i = sql.indexOf(from);
  if (i < 0 || sql.indexOf(from, i + 1) >= 0) throw new Error(`mutation anchor not unique: ${from.slice(0, 60)}`);
  return sql.slice(0, i) + to + sql.slice(i + from.length);
};
const ALL = { all: true };

function whichPaths(w, path = []) {
  // every node of a which-tree with the path to it
  const out = [{ path, node: w }];
  if (w.and) w.and.forEach((c, i) => out.push(...whichPaths(c, [...path, 'and', i])));
  else if (w.or) w.or.forEach((c, i) => out.push(...whichPaths(c, [...path, 'or', i])));
  else if (w.parent !== undefined) out.push(...whichPaths(w.which, [...path, 'which']));
  return out;
}
const getAt = (root, path) => path.reduce((n, k) => n[k], root);
const setAt = (root, path, value) => {
  if (!path.length) return value;
  const parent = getAt(root, path.slice(0, -1));
  parent[path[path.length - 1]] = value;
  return root;
};

// Spec-level mutants of one spec: [{ id, desc, spec }]
function specMutants(spec) {
  const out = [];
  const add = (id, desc, mutate) => { const s = clone(spec); mutate(s); out.push({ id, desc, spec: s }); };
  const roles = (spec.roles || []).map((r) => r.name);
  spec.access.forEach((a, i) => {
    if (a.who === 'nobody') return;
    const tag = `${a.what}#${i}`;
    for (const { path, node } of whichPaths(a.which)) {
      const where = path.join('.') || 'root';
      if (!node.all) add(`which_all[${tag}:${where}]`, `line ${tag}: ${where} -> all`, (s) => { s.access[i].which = setAt(s.access[i].which, path, clone(ALL)); });
      if (node.and || node.or) {
        const kind = node.and ? 'and' : 'or';
        const other = node.and ? 'or' : 'and';
        add(`swap[${tag}:${where}]`, `line ${tag}: ${where} ${kind} -> ${other}`, (s) => { const n = getAt(s.access[i].which, path); n[other] = n[kind]; delete n[kind]; });
        node[kind].forEach((_, ci) => {
          if (node[kind].length < 2) return;
          add(`drop_child[${tag}:${where}.${ci}]`, `line ${tag}: ${where} ${kind} child ${ci} removed`, (s) => { getAt(s.access[i].which, path)[kind].splice(ci, 1); });
        });
      }
    }
    if (a.fields) {
      add(`fields_widen[${tag}]`, `line ${tag}: fields restriction removed`, (s) => { delete s.access[i].fields; });
      if (a.fields.length > 1) a.fields.forEach((f, fi) => add(`fields_minus[${tag}:${f}]`, `line ${tag}: field ${f} removed`, (s) => { s.access[i].fields.splice(fi, 1); }));
    }
    if (a.who && a.who.role) {
      add(`role_dropped[${tag}]`, `line ${tag}: role condition dropped (member)`, (s) => { s.access[i].who = 'member'; });
      roles.filter((r) => r !== a.who.role).forEach((r) => add(`role_swap[${tag}:${r}]`, `line ${tag}: role ${a.who.role} -> ${r}`, (s) => { s.access[i].who = { role: r }; }));
    }
    if (a.who === 'member' && a.can.length === 1 && a.can[0] === 'read') add(`anyone[${tag}]`, `line ${tag}: member read -> anyone`, (s) => { s.access[i].who = 'anyone'; });
    if (a.can.length > 1) a.can.forEach((c, ci) => add(`verb_minus[${tag}:${c}]`, `line ${tag}: verb ${c} removed`, (s) => { s.access[i].can.splice(ci, 1); }));
    ['read', 'create', 'update', 'delete'].filter((c) => !a.can.includes(c)).forEach((c) => add(`verb_plus[${tag}:${c}]`, `line ${tag}: verb ${c} added`, (s) => { s.access[i].can.push(c); }));
  });

  // ---- M2 families: transitions, limits, derived values, actions' who, constraints, server-set columns, foreign keys ----------------------------
  const widen = (who, roleNames) => roleNames.filter((r) => !who.some((w) => w.role === r)).map((r) => [...who, { role: r }]);
  (spec.transitions || []).forEach((tr, i) => {
    if (!tr.who) return;       // an action-only move (by): no client cell sees it; the concurrency probe attacks it
    const tag = `${tr.table}.${tr.column}#${i}`;
    const col = spec.tables.find((t) => t.name === tr.table).columns.find((c) => c.name === tr.column);
    add(`trans_drop[${tag}]`, `transition ${tag} (${tr.from} -> ${tr.to}) removed`, (s) => { s.transitions.splice(i, 1); });
    if (tr.from !== '*') add(`trans_from_any[${tag}]`, `transition ${tag}: from -> "*"`, (s) => { s.transitions[i].from = '*'; });
    col.values.filter((v) => v !== tr.to && v !== tr.from).forEach((v) => add(`trans_to[${tag}:${v}]`, `transition ${tag}: to -> ${v}`, (s) => { s.transitions[i].to = v; }));
    if (!(tr.who.length === 1 && tr.who[0] === 'member')) add(`trans_who_member[${tag}]`, `transition ${tag}: who -> member`, (s) => { s.transitions[i].who = ['member']; });
    widen(tr.who.filter((w) => w !== 'member'), roles).forEach((w, k) => add(`trans_who_plus[${tag}:${k}]`, `transition ${tag}: one more role may do it`, (s) => { s.transitions[i].who = w; }));
    if (tr.who.length > 1) tr.who.forEach((w, wi) => add(`trans_who_minus[${tag}:${wi}]`, `transition ${tag}: who entry ${wi} removed`, (s) => { s.transitions[i].who.splice(wi, 1); }));
  });
  const PER = ['hour', 'day', 'week', 'month'];
  (spec.limits || []).forEach((l, i) => {
    const tag = `${l.table}#${i}`;
    add(`limit_drop[${tag}]`, `limit ${tag} removed`, (s) => { s.limits.splice(i, 1); });
    add(`limit_max_plus[${tag}]`, `limit ${tag}: max + 1`, (s) => { s.limits[i].max = l.max + 1; });
    if (l.max > 1) add(`limit_max_minus[${tag}]`, `limit ${tag}: max - 1`, (s) => { s.limits[i].max = l.max - 1; });
    PER.filter((p) => p !== l.per).forEach((p) => add(`limit_per[${tag}:${p}]`, `limit ${tag}: per ${l.per} -> ${p}`, (s) => { s.limits[i].per = p; }));
    if (l.who !== 'member') add(`limit_who_member[${tag}]`, `limit ${tag}: who -> member`, (s) => { s.limits[i].who = 'member'; });
    roles.filter((r) => !(l.who && l.who.role === r)).forEach((r) => add(`limit_who_role[${tag}:${r}]`, `limit ${tag}: who -> ${r}`, (s) => { s.limits[i].who = { role: r }; }));
  });
  (spec.derived || []).forEach((d, i) => {
    const tag = d.name;
    add(`derived_drop[${tag}]`, `derived ${tag} removed`, (s) => { s.derived.splice(i, 1); });
    if (d.kind === 'time_refill') {
      add(`refill_max_minus[${tag}]`, `derived ${tag}: max - 1`, (s) => { s.derived[i].max = d.max - 1; });
      add(`refill_max_plus[${tag}]`, `derived ${tag}: max + 1`, (s) => { s.derived[i].max = d.max + 1; });
      add(`refill_every[${tag}]`, `derived ${tag}: every 15 minutes`, (s) => { s.derived[i].every = '15 minutes'; });
      add(`refill_every_slow[${tag}]`, `derived ${tag}: every 60 minutes`, (s) => { s.derived[i].every = '60 minutes'; });
      add(`refill_every_unit[${tag}]`, `derived ${tag}: every 30 hours`, (s) => { s.derived[i].every = '30 hours'; });
      return;
    }
    ['count', 'sum', 'avg', 'min', 'max'].filter((k) => k !== d.kind).forEach((k) => add(`derived_kind[${tag}:${k}]`, `derived ${tag}: ${d.kind} -> ${k}`, (s) => { s.derived[i].kind = k; }));
    if (d.where) add(`derived_where_drop[${tag}]`, `derived ${tag}: where removed`, (s) => { delete s.derived[i].where; });
    if (d.visibleTo.length !== 1 || d.visibleTo[0] !== 'member') add(`derived_visible_member[${tag}]`, `derived ${tag}: visibleTo -> member`, (s) => { s.derived[i].visibleTo = ['member']; });
    widen(d.visibleTo.filter((w) => w !== 'member'), roles).forEach((w, k) => add(`derived_visible_plus[${tag}:${k}]`, `derived ${tag}: one more role sees it`, (s) => { s.derived[i].visibleTo = w; }));
    const [tn] = d.of.split('.');
    const dt = spec.tables.find((t) => t.name === tn);
    const g = /^(?:day\(([a-z0-9_]+)\)|([a-z0-9_]+))$/.exec(d.groupBy);
    if (g[1]) add(`derived_group_col[${tag}]`, `derived ${tag}: groupBy day(...) -> the column itself`, (s) => { s.derived[i].groupBy = g[1]; });
    dt.columns.filter((c) => ['user', 'enum', 'bool'].includes(c.type) && c.name !== g[2]).slice(0, 2).forEach((c) => add(`derived_group[${tag}:${c.name}]`, `derived ${tag}: groupBy ${c.name}`, (s) => { s.derived[i].groupBy = c.name; }));
  });
  (spec.actions || []).forEach((a, i) => {
    const tag = a.name;
    if (!(a.who.length === 1 && a.who[0] === 'member')) add(`action_who_member[${tag}]`, `action ${tag}: who -> member`, (s) => { s.actions[i].who = ['member']; });
    if (!a.who.includes('member')) widen(a.who, roles).forEach((w, k) => add(`action_who_plus[${tag}:${k}]`, `action ${tag}: one more role may call it`, (s) => { s.actions[i].who = w; }));
    if (a.who.length > 1) a.who.forEach((w, wi) => add(`action_who_minus[${tag}:${wi}]`, `action ${tag}: who entry ${wi} removed`, (s) => { s.actions[i].who.splice(wi, 1); }));
  });
  spec.tables.forEach((t, ti) => {
    (t.checks || []).forEach((c, ci) => {
      add(`check_drop[${t.name}#${ci}]`, `table ${t.name}: check ${ci} (${c.kind}) removed`, (s) => { s.tables[ti].checks.splice(ci, 1); });
      if (c.kind === 'range') {
        if (c.max !== undefined) add(`check_widen_max[${t.name}#${ci}]`, `table ${t.name}: range max + 1`, (s) => { s.tables[ti].checks[ci].max = c.max + 1; });
        if (c.min !== undefined) add(`check_widen_min[${t.name}#${ci}]`, `table ${t.name}: range min - 1`, (s) => { s.tables[ti].checks[ci].min = c.min - 1; });
      }
    });
    (t.unique || []).forEach((u, ui) => add(`unique_drop[${t.name}#${ui}]`, `table ${t.name}: unique ${u.join('+')} removed`, (s) => { s.tables[ti].unique.splice(ui, 1); }));
    t.columns.forEach((c, ci) => {
      if (c.required) add(`required_off[${t.name}.${c.name}]`, `column ${t.name}.${c.name}: not required`, (s) => { delete s.tables[ti].columns[ci].required; });
      if (c.serverSet && ['action_only', 'copy'].includes(c.serverSet.kind)) add(`serverset_off[${t.name}.${c.name}]`, `column ${t.name}.${c.name}: no longer server-set (${c.serverSet.kind})`, (s) => { delete s.tables[ti].columns[ci].serverSet; });
      if (c.serverSet && c.serverSet.kind === 'action_only' && c.default !== undefined) {
        add(`default_changed[${t.name}.${c.name}]`, `column ${t.name}.${c.name}: default changed`, (s) => { s.tables[ti].columns[ci].default = typeof c.default === 'boolean' ? !c.default : c.default + 1; });
      }
      if (c.serverSet && c.serverSet.kind === 'copy') {
        const f = c.serverSet.from;
        const src = spec.tables.find((x) => x.name === f.table);
        src.columns.filter((x) => x.type === c.type && x.name !== f.column && (c.type !== 'enum' || JSON.stringify(x.values) === JSON.stringify(c.values))).forEach((x) => add(`copy_source[${t.name}.${c.name}:${x.name}]`, `column ${t.name}.${c.name}: copies ${f.table}.${x.name}`, (s) => { s.tables[ti].columns[ci].serverSet.from.column = x.name; }));
      }
      if (c.type === 'enum' && (spec.transitions || []).some((x) => x.table === t.name && x.column === c.name)) {
        c.values.filter((v) => v !== c.default).forEach((v) => add(`start_state[${t.name}.${c.name}:${v}]`, `column ${t.name}.${c.name}: starting state -> ${v}`, (s) => { s.tables[ti].columns[ci].default = v; }));
      }
      if (c.type === 'ref') ['cascade', 'restrict', 'set_null'].filter((x) => x !== c.ref.onDelete && !(x === 'set_null' && c.required)).forEach((x) => add(`ondelete[${t.name}.${c.name}:${x}]`, `column ${t.name}.${c.name}: on delete ${c.ref.onDelete} -> ${x}`, (s) => { s.tables[ti].columns[ci].ref.onDelete = x; }));
    });
  });
  return out;
}

// SQL-level mutants: [{ id, desc, mutate(compiled) -> sql }]. The compile happens per prefix (the names are inside the SQL).
function sqlMutants(reference) {
  const out = [];
  reference.parts.policies.forEach((p, idx) => {
    const id = `${p.table}.${p.name}`;
    if (/^app_builder_serial_/.test(p.name)) return;      // fail-closed write assertion: every matrix cell already runs SERIALIZABLE, so the matrix cannot see it; scripts/data-spec-concurrency-probe.js mutates it
    if (p.using) out.push({ id: `using_true[${id}]`, desc: `policy ${id}: USING -> true`, mutate: (c) => replaceOnce(c.sql, c.parts.policies[idx].sql, c.parts.policies[idx].render('true', c.parts.policies[idx].check)) });
    if (p.check) out.push({ id: `check_true[${id}]`, desc: `policy ${id}: WITH CHECK -> true`, mutate: (c) => replaceOnce(c.sql, c.parts.policies[idx].sql, c.parts.policies[idx].render(c.parts.policies[idx].using, 'true')) });
    out.push({ id: `drop_policy[${id}]`, desc: `policy ${id}: dropped`, mutate: (c) => replaceOnce(c.sql, c.parts.policies[idx].sql, '') });
  });
  reference.parts.triggers.forEach((t, idx) => {
    if (t.invariant) return;                 // commit-time invariant checks: every matrix cell is rolled back, so the matrix cannot see them; scripts/data-spec-concurrency-probe.js mutates them
    out.push({ id: `drop_trigger[${t.table}.${t.name}]`, desc: `trigger ${t.table}.${t.name}: dropped`, mutate: (c) => replaceOnce(c.sql, c.parts.triggers[idx].sql, '') });
  });
  // helper functions (chk parent rule, mem group membership, blk block list, cpy copied column, cnt rows per person): the body replaced or weakened
  const swapBody = (idx, to) => (c) => { const h = c.parts.helpers[idx]; return replaceOnce(c.sql, h.sql, h.sql.replace(h.body, typeof to === 'function' ? to(h) : to)); };
  reference.parts.helpers.forEach((h, idx) => {
    if (h.kind === 'inv') return;            // the invariant check function (see above)
    const id = `${h.kind}.${h.name}`;
    const add = (tag, desc, to) => out.push({ id: `helper_${tag}[${id}]`, desc: `helper ${id}: ${desc}`, mutate: swapBody(idx, to) });
    if (h.ret === 'pg_catalog.bool') { add('true', 'body -> true', 'select true;'); add('false', 'body -> false', 'select false;'); }
    if (h.kind === 'blk') {
      add('one_way', 'only blocker -> blocked counts', (x) => x.body.replace(/ or \(x\."[a-z_]+" = b and x\."[a-z_]+" = a\)/, ''));
    }
    if (h.kind === 'mem') add('anyone', 'any member of the group counts (not just the caller)', (x) => x.body.replace(/ and m\."[a-z_]+" = app_builder\.uid\(\)/, ''));
    if (h.kind === 'cnt') {
      add('zero', 'counts nothing (the limit never fires)', 'select 0::pg_catalog.int4;');
      add('everyone', 'counts every person\'s rows', (x) => x.body.replace(/ x\."owner" = p_user and/, ''));
      add('all_time', 'counts rows of any age (no window)', (x) => x.body.replace(/ and x\."at" >= p_since/, ''));
      if (reference.parts.helpers.filter((x) => x.kind === 'cnt').length > 1) add('other_table', 'counts the creations of every table of the app (not just this one)', (x) => x.body.replace(/ x\."tbl" = '[a-z0-9_]+' and/, ''));
    }
    if (h.kind === 'cpy') add('null', 'copies nothing', `select null::${h.ret};`);
  });
  // the guard of an action: each part removed in turn
  reference.parts.actions.forEach((a, idx) => {
    const id = a.name;
    const swapGuard = (edit) => (c) => { const x = c.parts.actions[idx]; return replaceOnce(c.sql, x.sql, x.sql.replace(x.guard, edit(x.guard))); };
    const inAppRe = /app_builder\.in_app\('[a-z0-9_]+'\) and /;
    const writableRe = /app_builder\.app_writable\('[a-z0-9_]+'\) and /;
    out.push({ id: `guard_no_writable[${id}]`, desc: `action ${id}: the write-frozen check removed`, mutate: swapGuard((g) => g.replace(writableRe, '')) });
    out.push({ id: `guard_no_in_app[${id}]`, desc: `action ${id}: the wall check removed`, mutate: swapGuard((g) => g.replace(inAppRe, '')) });
    out.push({ id: `guard_open[${id}]`, desc: `action ${id}: the who check replaced by true`, mutate: swapGuard((g) => g.replace(/ and \(.*\)\), 'not_allowed'\);$/, " and (true)), 'not_allowed');")) });
  });
  // derived views evaluated with the view owner's rights instead of the caller's
  reference.parts.views.forEach((v, idx) => {
    out.push({ id: `view_definer[${v.name}]`, desc: `view ${v.name}: security_invoker off (rows of everyone)`, mutate: (c) => replaceOnce(c.sql, c.parts.views[idx].sql, c.parts.views[idx].sql.replace('with (security_invoker = true) ', '')) });
  });
  return out;
}

// The oracle's verdict for every cell of a spec, with deterministic ids: two
// specs with the same fingerprint behave identically as far as the matrix can
// tell, so a mutant with the original's fingerprint is not a wrong version of
// the app (it is the same access policy written differently).
function fingerprint(spec, opts = {}) {
  let n = 0;
  const plan = buildPlan(spec, (id) => `uid-${id}`, () => `id-${++n}`, opts);
  return JSON.stringify(plan.cells.map((c) => [c.actor, c.table, c.op, c.variant || '', c.column || '', c.noop ? 1 : 0, c.expected, c.expectedCount,
    c.max, c.per, c.applies, c.allowedOpen, c.expectedRows, c.expectColumn && c.expectColumn.equals, c.expectColumn && c.expectColumn.notContains]));
}

// Runs every mutant of `makeSpec` against the matrix. makeSpec(app) -> spec.
// Mutants are classified, never silently dropped:
//   killed       the matrix reported a mismatch
//   survivors    NOT killed and not provably equivalent: the matrix has a hole (the probe fails)
//   equivalent   not a wrong version of the app, with the reason and how it was verified:
//                 identical  the mutated SQL text equals the original
//                 same_oracle the mutated spec gives the same expectation in every cell
//                 redundant_half  USING or WITH CHECK weakened alone, where the other half enforces the same row-independent or
//                            immutable-column predicate; verified by weakening BOTH, which must be killed
//                 parent_all  the policy is a parent-row rule whose inner rule is `all`: the foreign key already guarantees the
//                            parent exists, so `true` is the same rule (verified against the function definition and the catalogue)
//                 open_wall  app_builder_open on a table nobody reads anonymously: the wall policy and the missing SELECT grant
//                            for anon already refuse everything it refuses; verified against the catalogue
//   invalid      the mutated spec no longer validates, or the database refused to apply it
// target 'dedicated': the same mutants against the dedicated compile of the spec, in a dedicated database (env from env.openDatabase): there is no
// wall, no roster and no other app, so only the policies, triggers, helpers, views and action guards are mutated.
// "the owner column is the caller" on a table whose owner column is a uid column (the platform writes it); an UPDATE USING half is never covered by the SELECT rule: a statement with no WHERE reads nothing, and blind_update cells test that
function ownerPinned(spec, part, kind) {
  const t = spec.tables.find((x) => x.name === part.table);
  const c = t && t.owner && t.columns.find((x) => x.name === t.owner);
  if (!c || !c.serverSet || c.serverSet.kind !== 'uid') return false;
  const half = kind === 'using_true' ? part.using : part.check;
  return half === `"${t.owner}" = (select app_builder.uid())`;
}
// trg_bu is unreachable from a client where no client role may UPDATE the table at all (no table or column grant) and no permissive UPDATE policy exists
const noClientUpdatePath = (r) => !!r && r.u === false && r.p === false;
if (!noClientUpdatePath({ u: false, p: false }) || noClientUpdatePath({ u: true, p: false }) || noClientUpdatePath({ u: false, p: true }) || noClientUpdatePath(undefined)) throw new Error('mutants.js self-test: noClientUpdatePath is wrong');
// the column's line in the table's CREATE TABLE with `not null` removed (null when the column is not declared not null)
function stripNotNull(sql, app, table, col) {
  const i = sql.indexOf(`create table public."${app}__${table}" (`);
  const e = i < 0 ? -1 : sql.indexOf('\n);', i);
  if (e < 0) return null;
  const re = new RegExp(`(\n  "${col}" [^\n]*?) not null`);
  const block = sql.slice(i, e);
  return re.test(block) ? sql.slice(0, i) + block.replace(re, '$1') + sql.slice(e) : null;
}
// the CHECK constraint `name` of the table removed from its CREATE TABLE (null when it is not there)
function stripCheck(sql, app, table, name) {
  const i = sql.indexOf(`create table public."${app}__${table}" (`);
  const e = i < 0 ? -1 : sql.indexOf('\n);', i);
  if (e < 0) return null;
  const lines = sql.slice(i, e).split('\n');
  const k = lines.findIndex((l) => l.startsWith(`  constraint "${name}" check (`));
  if (k < 0) return null;
  const last = !lines[k].endsWith(',');
  lines.splice(k, 1);
  if (last) lines[k - 1] = lines[k - 1].replace(/,$/, '');
  return sql.slice(0, i) + lines.join('\n') + sql.slice(e);
}
async function runMutants(env, makeSpec, { tag, otherSpec, log = () => {}, limit, target = 'shared', slice } = {}) {
  const started = Date.now();
  const dedicated = target === 'dedicated';
  const cf = (spec) => compileFor(spec, { target });
  const fp = (spec) => fingerprint(spec, { dedicated });
  const ref = cf(makeSpec(`${tag}ref`));
  const list = [
    ...sqlMutants(ref).map((m) => ({ ...m, kind: 'sql' })),
    ...specMutants(makeSpec(`${tag}ref`)).map((m) => ({ ...m, kind: 'spec' })),
  ].slice(0, limit || undefined).filter((_, k) => !slice || k % slice[1] === slice[0]).filter((m) => !process.env.DATA_SPEC_MUTANT || new RegExp(process.env.DATA_SPEC_MUTANT).test(m.id));      // slice [i, n]: every n-th mutant (a long run is split over several calls)
  const otherCode = dedicated ? null : await prepareOther(env, otherSpec);
  if (process.env.DATA_SPEC_MUTANT || slice) console.log(`PARTIAL RUN (${tag}): ${process.env.DATA_SPEC_MUTANT ? `DATA_SPEC_MUTANT=${process.env.DATA_SPEC_MUTANT} ` : ''}${slice ? `slice ${slice.join('/')} ` : ''}only part of the mutants run: the scores below are partial`);
  const res = { total: 0, killed: 0, survivors: [], invalid: [], equivalent: [], listed: list.length, byKind: {}, pairsKilled: 0 };
  const baseFp = fp(makeSpec(`${tag}ref`));
  let n = 0;
  let sqlIdx = -1;
  const runOne = async (original, sql, app, inspect, { all, always } = {}) => {
    try {
      const ctx = dedicated ? await setupDedicated(env, original, { sql }) : await setup(env, original, otherSpec, { sql, otherReady: true, otherCode });
      const r = await runMatrix(env, ctx, { stopOnMismatch: !all });
      return { killed: r.mismatches.length > 0, by: r.mismatches[0] && r.mismatches[0].cell, cells: r.mismatches.map((x) => x.cell), mism: r.mismatches, inspected: (!r.mismatches.length || always) && inspect ? await inspect() : undefined };
    } finally {
      if (dedicated) await teardownDedicated(env, app).catch(() => {});
      else await env.admin.query(`select app_builder.teardown_app($1, true)`, [app]).catch(() => {});
    }
  };
  // required_off[T.c] survived: the NOT NULL is a second layer behind another one. Remove the other layer(s) together with the NOT NULL: the
  // matrix must then show a NULL landing (a create cell whose value for c is null, or the forged copy cell of c).
  const nullCoverage = async (m, app) => {
    const [, T, c] = /^required_off\[(.+?)\.(.+)\]$/.exec(m.id);
    const mut = JSON.parse(JSON.stringify(m.spec).split(`${tag}ref`).join(app)); mut.app = app;
    const mc = cf(mut);
    const t = mut.tables.find((x) => x.name === T);
    const col = t.columns.find((x) => x.name === c);
    const steps = [];                                       // each: [name, fn(sql) -> sql | null]
    for (const d of t.columns.filter((x) => x.name !== c && x.required && x.serverSet && x.serverSet.kind === 'copy' && x.serverSet.from.via === c)) steps.push([`${d.name} not null removed`, (q) => stripNotNull(q, app, T, d.name)]);
    // columns of any table that are copied from this column (a NULL here is copied on: their NOT NULL and the CHECKs over them refuse it too)
    const deps = [];
    for (const tt of mut.tables) for (const d of tt.columns) {
      if (!d.required || !d.serverSet || d.serverSet.kind !== 'copy' || (tt.name === T && d.name === c)) continue;
      const f = d.serverSet.from;
      if ((tt.name === T && f.via === c) || (f.table === T && f.column === c)) deps.push([tt.name, d.name]);
    }
    for (const [dt, dn] of deps) if (dt !== T) steps.push([`${dt}.${dn} not null removed`, (q) => stripNotNull(q, app, dt, dn)]);
    for (const tn of new Set([T, ...deps.map((x) => x[0])])) {
      const body = (mc.sql.split(`create table public."${app}__${tn}" (`)[1] || '').split('\n);')[0];
      for (const mm of body.matchAll(/^  constraint "([a-z0-9_]+)" check \((.*)\),?$/gm)) {
        if ([[T, c], ...deps].some(([xt, xc]) => xt === tn && mm[2].includes(`"${xc}"`))) steps.push([`check ${mm[1]} removed`, (q) => stripCheck(q, app, tn, mm[1])]);
      }
    }
    for (const p of mc.parts.policies.filter((x) => x.table === T && !x.wall && x.verb === 'create' && x.check && x.check.includes(`("${c}")`))) {
      steps.push([`policy ${p.name}: the rule on ${c} removed`, (q) => { const call = /"[a-z0-9_]+"\."chk_[a-z0-9_]+"\("[a-z0-9_]+"\)/.exec(p.check.split(' and ').find((z) => z.includes(`("${c}")`)) || ''); return call ? replaceOnce(q, p.sql, p.render(p.using, p.check.replace(call[0], 'true'))) : null; }]);
    }
    // the copy helper is only a covering layer when it cannot legitimately yield NULL: the via column and the copied source column are both required
    // (otherwise a NULL may land through the copy itself and the mutant is not provably the same app)
    const srcOk = (() => {
      if (!col.serverSet || col.serverSet.kind !== 'copy') return true;
      const f = col.serverSet.from;
      const vc = t.columns.find((x) => x.name === f.via);
      const st = mut.tables.find((x) => x.name === f.table);
      const sc = st && st.columns.find((x) => x.name === f.column);
      return !!(vc && vc.required && sc && sc.required);
    })();
    if (col.serverSet && col.serverSet.kind === 'copy' && !srcOk) return { ok: false, how: 'the copy source (via column or copied column) is optional: a NULL can land through the copy, not proved' };
    if (col.serverSet && col.serverSet.kind === 'copy') {
      const hm = new RegExp(`new\\."${c}" := "${app}"\\."(cpy_[a-z0-9_]+)"`).exec(mc.sql);
      const h = hm && mc.parts.helpers.find((x) => x.name === hm[1]);
      if (h) steps.push([`${h.name} copies nothing`, (q) => replaceOnce(q, h.sql, h.sql.replace(h.body, `select null::${h.ret};`))]);
    }
    if (!steps.length) return { ok: false, how: 'no other layer found' };
    const attempts = [...steps.map((x) => [x]), ...(steps.length > 1 ? [steps] : [])];
    for (const set of attempts) {
      let q = mc.sql;
      try { for (const [, f] of set) { q = f(q); if (q === null) throw new Error('anchor'); } } catch (e) { continue; }
      const pr = await runOne(makeSpec(app), q, app, null, { all: true }).catch(() => ({ killed: false, cells: [] }));
      // only a cell whose write was ACCEPTED and left NULL in the column counts (a refused write is the layer working)
      const hit = (pr.mism || []).find((x) => x.got === true && (x.cell.includes(`(${c}=null`) || (x.cell.includes(`forged ${c} `) && x.stored === null)));
      if (hit) return { ok: true, how: `with ${set.map((x) => x[0]).join(' + ')} a NULL lands: ${hit.cell}` };
    }
    return { ok: false, how: `tried ${attempts.map((a) => a.map((x) => x[0]).join(' + ')).join(' | ')}` };
  };
  for (const m of list) {
    n++;
    const app = `${tag}${n}`;
    const original = makeSpec(app);
    let sql;
    let base;
    let sameOracle = false;
    try {
      base = cf(original);
      if (m.kind === 'sql') sql = m.mutate(base);
      else {
        const mutated = JSON.parse(JSON.stringify(m.spec).split(`${tag}ref`).join(app)); mutated.app = app;       // the action bodies name the app's tables
        const v = validateSpec(mutated);
        if (!v.ok) { res.invalid.push(`${m.id} (spec invalid: ${v.errors[0].code})`); continue; }
        if (fp(mutated) === baseFp) sameOracle = true;                  // M4: still run it: the oracle cannot see everything the database can
        sql = cf(mutated).sql;
      }
    } catch (e) {
      if (e instanceof NotCompiledYet || e.code === 'not_compiled_yet' || e.code === 'invalid_spec') { res.invalid.push(`${m.id} (${e.code})`); continue; }
      throw e;
    }
    // dropping a permissive policy whose access line is already covered by other lines: the spec without that verb behaves the same
    if (m.kind === 'sql' && /^drop_policy/.test(m.id)) {
      const sm = /^drop_policy\[(.+?)\.(.+)\]$/.exec(m.id);
      const part = base.parts.policies.find((p) => p.table === sm[1] && p.name === sm[2]);
      if (part && !part.wall) {
        const reduced = clone(original);
        const line = reduced.access[part.line];
        line.can = line.can.filter((c) => c !== part.verb);
        if (line.can.length === 0) reduced.access.splice(part.line, 1);
        if (fp(reduced) === baseFp) sameOracle = true;
      }
    }
    if (sql === base.sql) { res.equivalent.push({ id: m.id, desc: m.desc, why: 'identical' }); continue; }
    // a derived view that runs with the view owner's rights is the same view when every actor that may see it can read every row anyway
    if (m.kind === 'sql' && /^view_definer/.test(m.id)) {
      const name = /^view_definer\[(.+)\]$/.exec(m.id)[1];
      const plan = buildPlan(original, (id) => `uid-${id}`, (() => { let k = 0; return () => `id-${++k}`; })(), { dedicated });
      const d = original.derived.find((x) => x.name === name);
      const same = plan.actors.every((a) => JSON.stringify(plan.oracle.derivedRows(d, a)) === JSON.stringify(plan.oracle.derivedRows(d, a, { ignoreRls: true })));
      if (same) { res.equivalent.push({ id: m.id, desc: m.desc, why: 'definer_same' }); continue; }
    }
    // the wall check of an action whose callers are all role holders: has_role already contains in_app (verified against the catalogue below)
    if (m.kind === 'sql' && /^guard_no_in_app/.test(m.id)) {
      const aname = /^guard_no_in_app\[(.+)\]$/.exec(m.id)[1];
      const act = original.actions.find((x) => x.name === aname);
      if (act.who.every((w) => w !== 'member')) {
        const def = (await env.admin.query(`select pg_get_functiondef('app_builder.has_role(text, text)'::regprocedure) d`)).rows[0].d;
        if (/app_builder\.in_app\(p\)/.test(def)) { res.equivalent.push({ id: m.id, desc: m.desc, why: 'guard_redundant' }); continue; }
      }
    }
    const k = res.byKind[m.kind] || (res.byKind[m.kind] = { total: 0, killed: 0 });
    let out;
    const part0 = m.kind === 'sql' ? (() => { const sm = /^(using_true|check_true|drop_policy)\[(.+?)\.(.+)\]$/.exec(m.id); return sm && base.parts.policies.find((p) => p.table === sm[2] && p.name === sm[3]); })() : null;
    const PARENT_CALL = /^"([a-z0-9_]+)"\."(chk_[a-z0-9_]+)"\("[a-z0-9_]+"\)$/;
    const half = part0 && part0.name !== 'app_builder_open' ? (/^using_true/.test(m.id) ? part0.using : /^check_true/.test(m.id) ? part0.check : null) : null;
    const pc = half && PARENT_CALL.exec(half);
    const inspect = pc
      ? () => env.admin.query(`select pg_get_functiondef(p.oid) d, (select count(*)::int from pg_constraint c where c.conrelid = $3::regclass and c.contype = 'f') fk
                                 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1 and p.proname = $2`, [app, pc[2], `public.${app}__${part0.table}`]).then((r) => r.rows[0])
      : part0 && /^app_builder_frozen_[iud]$/.test(part0.name)
      ? () => env.admin.query(`select count(*)::int n from pg_policy where polrelid = $1::regclass and polpermissive and polcmd in ($2, '*')`, [`public.${app}__${part0.table}`, { i: 'a', u: 'w', d: 'd' }[part0.name.slice(-1)]]).then((r) => r.rows[0])
      : dedicated && /^guard_no_(in_app|writable)\[(.+)\]$/.test(m.id)
      ? () => env.admin.query(`select coalesce(bool_or(has_function_privilege('anon', p.oid, 'execute')), false) a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`, [`${app}__${/^guard_no_(?:in_app|writable)\[(.+)\]$/.exec(m.id)[1]}`]).then((r) => r.rows[0])
      : /^drop_trigger\[(.+?)\.trg_bu\]$/.test(m.id)
      ? () => env.admin.query(`select (has_any_column_privilege('authenticated', $1::regclass, 'update') or has_any_column_privilege('anon', $1::regclass, 'update')) u,
                                      exists (select 1 from pg_policy where polrelid = $1::regclass and polpermissive and polcmd in ('w', '*')) p`, [`public.${app}__${/^drop_trigger\[(.+?)\.trg_bu\]$/.exec(m.id)[1]}`]).then((r) => r.rows[0])
      : /^drop_trigger\[(.+?)\.trg_bi\]$/.test(m.id)
      ? () => env.admin.query(`select count(*)::int n from pg_policy where polrelid = $1::regclass and polpermissive and polcmd in ('a', '*')`, [`public.${app}__${/^drop_trigger\[(.+?)\.trg_bi\]$/.exec(m.id)[1]}`]).then((r) => r.rows[0])
      : part0 && part0.name === 'app_builder_open'
      ? () => env.admin.query(`select has_table_privilege('anon', $1::regclass, 'select') s, exists (select 1 from pg_policy where polrelid = $1::regclass and polname = 'app_builder_wall') w`, [`public.${app}__${part0.table}`]).then((r) => r.rows[0])
      : null;
    try { out = await runOne(original, sql, app, inspect, { always: /^drop_trigger\[.+\.trg_bu\]$/.test(m.id) }); } catch (e) {
      // never dropped from the score: a mutant the database refused (a broken mutator) or one that applied and then broke the fixture/inspection is a failure to investigate
      const what = e.phase === 'apply' ? 'the database refused the mutant SQL' : 'the mutant applied, then the matrix run, seed or inspection failed';
      res.total++; res.survivors.push(`${m.id}: ${what}: ${String(e.message).slice(0, 100)}`);
      continue;
    }
    if (out.killed && out.inspected && /^drop_trigger\[.+\.trg_bu\]$/.test(m.id) && noClientUpdatePath(out.inspected) && !/\.owner(_acting)?[(:]/.test(out.by || '')) {
      // asserted control: with no client update path only an owner-role cell (owner: row rules with no acting member; owner_acting: with one) can see trg_bu go; a client cell killing it is unexpected
      res.total++; res.survivors.push(`${m.id}: control failed: no client update path, yet killed by ${out.by}, not by an owner-role cell`);
      continue;
    }
    if (out.killed && /^drop_trigger\[.+\.trg_bu\]$/.test(m.id)) (res.controls || (res.controls = [])).push(`${m.id} killed by ${out.by}${noClientUpdatePath(out.inspected) ? ' (no client update path)' : ''}`);
    if (out.killed) { res.total++; k.total++; res.killed++; k.killed++; (res.killedIds || (res.killedIds = [])).push(m.id); log(`killed ${m.id} by ${out.by}`); continue; }

    // survived: is it provably the same app?
    let why = null;
    if (m.kind === 'sql') {
      const sm = /^(using_true|check_true|drop_policy)\[(.+?)\.(.+)\]$/.exec(m.id);
      const part = sm && base.parts.policies.find((p) => p.table === sm[2] && p.name === sm[3]);
      if (part && /^app_builder_frozen_[iud]$/.test(part.name) && out.inspected && out.inspected.n === 0) {
        // no permissive policy lets anybody do this verb: the write-frozen policy has nothing left to restrict (verified against the catalogue)
        why = 'restrictive_moot';
      } else if (part && part.name === 'app_builder_open') {
        if (out.inspected && !out.inspected.s && out.inspected.w) why = 'open_wall';
      } else if (part && !part.wall && (sm[1] === 'using_true' || sm[1] === 'check_true') && ownerPinned(original, part, sm[1])) {
        // the weakened half is exactly "the row's owner column is the caller", and the platform pins that column too (a uid column is
        // written by the trigger). Not scored as equivalent unless proved:
        // with the OTHER layer removed as well the matrix must notice (so the attack the half guards against is really exercised).
        {
          const trg = base.parts.triggers.find((x) => x.table === part.table && x.name === (part.verb === 'create' ? 'trg_bi' : 'trg_bu'));
          if (trg && (part.verb === 'create' || (part.verb === 'update' && sm[1] === 'check_true'))) {
            const pairSql = replaceOnce(replaceOnce(base.sql, part.sql, sm[1] === 'using_true' ? part.render('true', part.check) : part.render(part.using, 'true')), trg.sql, '');
            const pr = await runOne(makeSpec(app), pairSql, app).catch(() => ({ killed: false }));
            if (pr.killed) { why = 'layered'; res.pairsKilled++; }
          }
        }
      } else if (part && out.inspected && /AND true\)/.test(out.inspected.d || '') && out.inspected.fk > 0) {
        // the rule is "the parent row exists and `all`": the foreign key already guarantees the parent, so true is the same rule
        why = 'parent_all';
      } else if (part && (sm[1] === 'using_true' || sm[1] === 'check_true') && part.using && part.check) {
        const pair = replaceOnce(base.sql, part.sql, part.render('true', 'true'));
        const pr = await runOne(makeSpec(app), pair, app).catch(() => ({ killed: false }));
        if (pr.killed) { why = 'redundant_half'; res.pairsKilled++; }
      }
    }
    // a parent rule whose inner rule is `all` (the helper only says "the parent row exists"): the foreign key already guarantees that
    if (!why && m.kind === 'sql' && /^helper_true\[chk\./.test(m.id)) {
      const h = base.parts.helpers.find((x) => `${x.kind}.${x.name}` === /^helper_true\[(.+)\]$/.exec(m.id)[1]);
      const rel = h && /from public\."?[a-z0-9_]+__([a-z0-9_]+)"? x/i.exec(h.body);
      if (h && /and true\)/i.test(h.body) && rel && original.tables.some((t) => t.columns.some((c) => c.type === 'ref' && c.ref.table === rel[1]))) why = 'parent_all';
    }
    // dedicated: a signed-in caller always passes in_app and app_writable (the project has no wall and no freeze), and anon has no EXECUTE on the action
    if (!why && dedicated && /^guard_no_(in_app|writable)\[/.test(m.id) && out.inspected && out.inspected.a === false) why = 'dedicated_constant';
    // a column that is no longer server-set, on a table no client may create rows in or update: no client can write the column, so the
    // platform has nothing to overwrite (checked against the spec's access lines)
    if (!why && m.kind === 'spec') {
      const sm = /^serverset_off\[(.+?)\.(.+)\]$/.exec(m.id);
      if (sm && !original.access.some((a) => a.what === sm[1] && a.who !== 'nobody' && a.can.some((v) => v === 'create' || v === 'update'))) why = 'unwritable';
    }
    // the before-insert trigger of a table nobody may insert into (no permissive insert policy, verified in the catalogue): it only acts on
    // client inserts (the owner role's inserts, which the owner_defaults cells check, are not changed by it)
    if (!why && m.kind === 'sql') {
      const tm = /^drop_trigger\[(.+?)\.trg_bi\]$/.exec(m.id);
      if (tm && out.inspected && out.inspected.n === 0) why = 'trigger_moot';
    }
    // a required column made optional: covered only when removing the other layer(s) that refuse the NULL as well lets a NULL land in a create cell
    if (!why && m.kind === 'spec' && /^required_off\[/.test(m.id)) {
      const cov = await nullCoverage(m, app);
      if (cov.ok) { why = 'null_covered_by_pair'; m.desc += ` [${cov.how}]`; res.pairsKilled++; }
      else if (cov.how) m.desc += ` [pair not killed: ${cov.how}]`;
    }
    if (!why && sameOracle) why = 'same_oracle';                  // the oracle sees no difference AND the database run showed none: unobservable by this matrix (not proved: see the report's list)
    if (why) res.equivalent.push({ id: m.id, desc: m.desc, why });
    else { res.total++; k.total++; res.survivors.push(m.desc); }
  }
  if (!dedicated) await env.admin.query(`select app_builder.teardown_app($1, true)`, [otherSpec.app]).catch(() => {});
  res.seconds = (Date.now() - started) / 1000;
  return res;
}

module.exports = { runMutants, specMutants, sqlMutants, fingerprint };
