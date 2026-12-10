// Mutation testing of action BODIES, judged by the scenario tests (specs/scenarios.js). The access matrix cannot see what a body computes, so
// the bodies get their own mutants: the action made elevated / not elevated, every statement removed in turn, every require() removed, every
// integer literal changed by one, every comparison operator flipped. A mutant is KILLED when at least one scenario check fails (or the scenario
// cannot even run); a survivor is a hole in the scenarios and fails the probe unless it is proved equivalent below.
const { compileFor } = require('./test-env');
const { validateSpec } = require('./validate');
const { setup, prepareOther } = require('./matrix-run');

const clone = (x) => JSON.parse(JSON.stringify(x));

// The statements between BEGIN ATOMIC and END, split at the semicolons that end a line.
function statementsOf(body) {
  const m = /^\s*begin\s+atomic\s*([\s\S]*?)\s*end\s*;?\s*$/i.exec(body);
  const inner = m[1].trim();
  return inner.split(/;\s*\n/).map((x) => x.trim().replace(/;$/, '')).filter(Boolean);
}
const join = (stmts) => `begin atomic\n${stmts.map((x) => `  ${x};`).join('\n')}\nend`;

// literals outside quotes, and operators outside quotes
function tokensOf(stmt) {
  const out = [];
  const re = /'(?:[^']|'')*'|(\d+(?:\.\d+)?)|(>=|<=|<>|>|<|=)/g;
  let m;
  while ((m = re.exec(stmt))) {
    if (m[1] !== undefined) out.push({ kind: 'int', at: m.index, text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: 'op', at: m.index, text: m[2] });
  }
  return out;
}
const FLIP = { '>=': '>', '>': '>=', '<=': '<', '<': '<=', '=': '<>', '<>': '=' };

function bodyMutants(action) {
  const out = [];
  const stmts = statementsOf(action.body);
  const add = (id, desc, newStmts) => out.push({ id, desc, body: join(newStmts) });
  stmts.forEach((st, i) => {
    const isRequire = /^select app_builder\.require\(/i.test(st);
    if (stmts.length > 1) add(`${isRequire ? 'require' : 'stmt'}_removed[${action.name}#${i}]`, `${action.name}: statement ${i} removed (${st.slice(0, 50).replace(/\s+/g, ' ')}...)`, stmts.filter((_, j) => j !== i));
    for (const t of tokensOf(st)) {
      if (/^select 1 /i.test(st.slice(Math.max(0, t.at - 9), t.at + 3)) || (t.kind === 'int' && /select\s+$/i.test(st.slice(0, t.at)))) continue;     // "select 1 from ..." in an exists
      const repl = t.kind === 'int' ? String(Number(t.text) + 1) : FLIP[t.text];
      const changed = st.slice(0, t.at) + repl + st.slice(t.at + t.text.length);
      const ns = stmts.map((x, j) => (j === i ? changed : x));
      add(`${t.kind}[${action.name}#${i}@${t.at}:${t.text}->${repl}]`, `${action.name}: statement ${i}: ${t.text} -> ${repl}`, ns);
    }
  });
  return out;
}

// Runs the mutants of every action of `make(app)` against `scenario(env, ctx, T)`.
async function runActionMutants(env, make, { tag, otherSpec, scenario, log = () => {}, slice }) {
  const res = { total: 0, killed: 0, survivors: [], invalid: [], listed: 0 };
  const ref = make(`${tag}ref`);
  const list = [];
  ref.actions.forEach((a, ai) => {
    list.push({ id: `elevated[${a.name}]`, desc: `${a.name}: elevated -> ${!a.elevated}`, mutate: (s) => { s.actions[ai].elevated = !a.elevated; } });
    bodyMutants(a).forEach((m) => list.push({ id: m.id, desc: m.desc, mutate: (s) => { s.actions[ai].body = m.body.replace(new RegExp(`${tag}ref__`, 'g'), `${s.app}__`); } }));
  });
  res.listed = list.length;
  if (slice) list.splice(0, list.length, ...list.filter((_, k) => k % slice[1] === slice[0]));
  const otherCode = await prepareOther(env, otherSpec);
  let n = 0;
  for (const m of list) {
    n++;
    const app = `${tag}${n}`;
    const spec = make(app);
    m.mutate(spec);
    const v = validateSpec(spec);
    if (!v.ok) { res.invalid.push(`${m.id} (spec invalid: ${v.errors[0].code})`); continue; }
    let sql;
    try { sql = compileFor(spec).sql; } catch (e) { res.invalid.push(`${m.id} (${e.code || e.message})`); continue; }
    let killedBy = null;
    try {
      let ctx;
      try { ctx = await setup(env, spec, otherSpec, { sql, otherReady: true, otherCode }); } catch (e) { res.invalid.push(`${m.id} (the database refused it: ${String(e.message).slice(0, 60)})`); await env.admin.query(`select app_builder.teardown_app($1, true)`, [app]).catch(() => {}); continue; }
      const failures = [];
      try { await scenario(env, ctx, (cond, msg) => { if (!cond) failures.push(msg); return cond; }); } catch (e) { failures.push(`the scenario stopped: ${String(e.message).slice(0, 80)}`); }
      if (failures.length) killedBy = failures[0];
    } finally {
      await env.admin.query(`select app_builder.teardown_app($1, true)`, [app]).catch(() => {});
    }
    res.total++;
    if (killedBy) { res.killed++; log(`killed ${m.id} by ${killedBy}`); } else res.survivors.push(m.desc);
  }
  await env.admin.query(`select app_builder.teardown_app($1, true)`, [otherSpec.app]).catch(() => {});
  return res;
}

module.exports = { runActionMutants, bodyMutants, statementsOf };
