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
const { setup, runMatrix, prepareOther } = require('./matrix-run');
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
  return out;
}

// SQL-level mutants: [{ id, desc, mutate(compiled) -> sql }]. The compile happens per prefix (the names are inside the SQL).
function sqlMutants(reference) {
  const out = [];
  reference.parts.policies.forEach((p, idx) => {
    const id = `${p.table}.${p.name}`;
    if (p.using) out.push({ id: `using_true[${id}]`, desc: `policy ${id}: USING -> true`, mutate: (c) => replaceOnce(c.sql, c.parts.policies[idx].sql, c.parts.policies[idx].render('true', c.parts.policies[idx].check)) });
    if (p.check) out.push({ id: `check_true[${id}]`, desc: `policy ${id}: WITH CHECK -> true`, mutate: (c) => replaceOnce(c.sql, c.parts.policies[idx].sql, c.parts.policies[idx].render(c.parts.policies[idx].using, 'true')) });
    out.push({ id: `drop_policy[${id}]`, desc: `policy ${id}: dropped`, mutate: (c) => replaceOnce(c.sql, c.parts.policies[idx].sql, '') });
  });
  reference.parts.triggers.forEach((t, idx) => {
    out.push({ id: `drop_trigger[${t.table}.${t.name}]`, desc: `trigger ${t.table}.${t.name}: dropped`, mutate: (c) => replaceOnce(c.sql, c.parts.triggers[idx].sql, '') });
  });
  return out;
}

// The oracle's verdict for every cell of a spec, with deterministic ids: two
// specs with the same fingerprint behave identically as far as the matrix can
// tell, so a mutant with the original's fingerprint is not a wrong version of
// the app (it is the same access policy written differently).
function fingerprint(spec) {
  let n = 0;
  const plan = buildPlan(spec, (id) => `uid-${id}`, () => `id-${++n}`);
  return JSON.stringify(plan.cells.map((c) => [c.actor, c.table, c.op, c.variant || '', c.column || '', c.noop ? 1 : 0, c.expected, c.expectedCount]));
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
async function runMutants(env, makeSpec, { tag, otherSpec, log = () => {}, limit } = {}) {
  const started = Date.now();
  const ref = compileFor(makeSpec(`${tag}ref`));
  const list = [
    ...sqlMutants(ref).map((m) => ({ ...m, kind: 'sql' })),
    ...specMutants(makeSpec(`${tag}ref`)).map((m) => ({ ...m, kind: 'spec' })),
  ].slice(0, limit || undefined);
  await prepareOther(env, otherSpec);
  const res = { total: 0, killed: 0, survivors: [], invalid: [], equivalent: [], listed: list.length, byKind: {}, pairsKilled: 0 };
  const baseFp = fingerprint(makeSpec(`${tag}ref`));
  let n = 0;
  let sqlIdx = -1;
  const runOne = async (original, sql, app, inspect) => {
    try {
      const ctx = await setup(env, original, otherSpec, { sql, otherReady: true });
      const r = await runMatrix(env, ctx, { stopOnMismatch: true });
      return { killed: r.mismatches.length > 0, by: r.mismatches[0] && r.mismatches[0].cell, inspected: !r.mismatches.length && inspect ? await inspect() : undefined };
    } finally {
      await env.admin.query(`select app_builder.teardown_app($1, true)`, [app]).catch(() => {});
    }
  };
  for (const m of list) {
    n++;
    const app = `${tag}${n}`;
    const original = makeSpec(app);
    let sql;
    let base;
    try {
      base = compileFor(original);
      if (m.kind === 'sql') sql = m.mutate(base);
      else {
        const mutated = clone(m.spec); mutated.app = app;
        const v = validateSpec(mutated);
        if (!v.ok) { res.invalid.push(`${m.id} (spec invalid: ${v.errors[0].code})`); continue; }
        if (fingerprint(mutated) === baseFp) { res.equivalent.push({ id: m.id, desc: m.desc, why: 'same_oracle' }); continue; }
        sql = compileFor(mutated).sql;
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
        if (fingerprint(reduced) === baseFp) { res.equivalent.push({ id: m.id, desc: m.desc, why: 'same_oracle' }); continue; }
      }
    }
    if (sql === base.sql) { res.equivalent.push({ id: m.id, desc: m.desc, why: 'identical' }); continue; }
    const k = res.byKind[m.kind] || (res.byKind[m.kind] = { total: 0, killed: 0 });
    let out;
    const part0 = m.kind === 'sql' ? (() => { const sm = /^(using_true|check_true|drop_policy)\[(.+?)\.(.+)\]$/.exec(m.id); return sm && base.parts.policies.find((p) => p.table === sm[2] && p.name === sm[3]); })() : null;
    const PARENT_CALL = /^"([a-z0-9_]+)"\."(chk_[a-z0-9_]+)"\("[a-z0-9_]+"\)$/;
    const half = part0 && part0.name !== 'app_builder_open' ? (/^using_true/.test(m.id) ? part0.using : /^check_true/.test(m.id) ? part0.check : null) : null;
    const pc = half && PARENT_CALL.exec(half);
    const inspect = pc
      ? () => env.admin.query(`select pg_get_functiondef(p.oid) d, (select count(*)::int from pg_constraint c where c.conrelid = $3::regclass and c.contype = 'f') fk
                                 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1 and p.proname = $2`, [app, pc[2], `public.${app}__${part0.table}`]).then((r) => r.rows[0])
      : part0 && part0.name === 'app_builder_open'
      ? () => env.admin.query(`select has_table_privilege('anon', $1::regclass, 'select') s, exists (select 1 from pg_policy where polrelid = $1::regclass and polname = 'app_builder_wall') w`, [`public.${app}__${part0.table}`]).then((r) => r.rows[0])
      : null;
    try { out = await runOne(original, sql, app, inspect); } catch (e) {
      res.invalid.push(`${m.id} (database refused it: ${String(e.message).slice(0, 60)})`);
      continue;
    }
    if (out.killed) { res.total++; k.total++; res.killed++; k.killed++; log(`killed ${m.id} by ${out.by}`); continue; }

    // survived: is it provably the same app?
    let why = null;
    if (m.kind === 'sql') {
      const sm = /^(using_true|check_true|drop_policy)\[(.+?)\.(.+)\]$/.exec(m.id);
      const part = sm && base.parts.policies.find((p) => p.table === sm[2] && p.name === sm[3]);
      if (part && part.name === 'app_builder_open') {
        if (out.inspected && !out.inspected.s && out.inspected.w) why = 'open_wall';
      } else if (part && out.inspected && /AND true\)/.test(out.inspected.d || '') && out.inspected.fk > 0) {
        // the rule is "the parent row exists and `all`": the foreign key already guarantees the parent, so true is the same rule
        why = 'parent_all';
      } else if (part && (sm[1] === 'using_true' || sm[1] === 'check_true') && part.using && part.check) {
        const pair = replaceOnce(base.sql, part.sql, part.render('true', 'true'));
        const pr = await runOne(makeSpec(app), pair, app).catch(() => ({ killed: false }));
        if (pr.killed) { why = 'redundant_half'; res.pairsKilled++; }
      }
    }
    if (why) res.equivalent.push({ id: m.id, desc: m.desc, why });
    else { res.total++; k.total++; res.survivors.push(m.desc); }
  }
  res.seconds = (Date.now() - started) / 1000;
  return res;
}

module.exports = { runMutants, specMutants, sqlMutants, fingerprint };
