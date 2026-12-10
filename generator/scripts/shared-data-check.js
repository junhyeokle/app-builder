// Checks a generated shared-data app THROUGH ITS OWN CLIENT CODE: the
// project's src/lib/data/{db,client,schema}.ts are transpiled and loaded in
// Node (once per person, so each has their own session), against the app's
// .env (Supabase URL, anon key, relay URL, app credential). Accounts go
// through the relay (auth.signUp / signIn), as in the app. Only the phone
// storage is swapped for memory. The last part races writes through real
// PostgREST to show what SERIALIZABLE does without and with the client's retry.
//
//   node scripts/shared-data-check.js <projectDir> [--signup]
//
// People: the owner (claims the owner seat with the owner code, computed from
// APPS_JWT_SECRET like the platform does) and two customers. With --signup
// (local stand-in: confirmation off) the accounts are created by signing up;
// otherwise they come from SHARED_CHECK_{OWNER,A,B}_{EMAIL,PASSWORD} (hosted B
// needs pre-confirmed accounts). What is tested is read from the app's data
// spec (supabase/data-spec.json): the table whose state moves (an enum with
// transitions) that members create.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { ownerCodeFor } = require('../../relay/core');

const TEMPLATE = path.resolve(__dirname, '..', '..', 'app-template');
const ts = require(path.join(TEMPLATE, 'node_modules', 'typescript'));

function readEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(line); if (m) out[m[1]] = m[2]; }
  return out;
}

// A tiny module loader: one instance of the app's modules per person.
function loadApp(projectDir) {
  const cache = new Map();
  const storage = new Map();
  const shims = {
    '@react-native-async-storage/async-storage': { __esModule: true, default: { getItem: async (k) => (storage.has(k) ? storage.get(k) : null), setItem: async (k, v) => { storage.set(k, v); }, removeItem: async (k) => { storage.delete(k); } } },
    'react-native-url-polyfill/auto': {},
  };
  const resolveFile = (base) => ['.ts', '.tsx', '/index.ts'].map((e) => base + e).find((f) => fs.existsSync(f)) || (fs.existsSync(base) ? base : null);
  const load = (file) => {
    if (cache.has(file)) return cache.get(file).exports;
    const src = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
    const mod = { exports: {} };
    cache.set(file, mod);
    const req = (spec) => {
      if (shims[spec]) return shims[spec];
      if (spec.startsWith('@/')) return load(resolveFile(path.join(projectDir, 'src', spec.slice(2))));
      if (spec.startsWith('.')) return load(resolveFile(path.resolve(path.dirname(file), spec)));
      return Module.createRequire(path.join(TEMPLATE, 'package.json'))(spec);
    };
    new Function('require', 'module', 'exports', src)(req, mod, mod.exports);
    return mod.exports;
  };
  return { db: load(path.join(projectDir, 'src', 'lib', 'data', 'db.ts')), client: load(path.join(projectDir, 'src', 'lib', 'data', 'client.ts')) };
}

const ok = (label, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); if (!cond) process.exitCode = 1; return cond; };

function valueFor(c, table, refs) {
  const range = (table.checks || []).find((k) => k.kind === 'range' && k.column === c.name);
  switch (c.type) {
    case 'text': return '확인용';
    case 'int': return range && range.min !== undefined ? range.min : 1;
    case 'money': return 1000;
    case 'numeric': return 1;
    case 'bool': return false;
    case 'date': return '2026-12-11';
    case 'timestamp': return new Date(Date.now() + 3600_000).toISOString();
    case 'enum': return c.default !== undefined ? c.default : c.values[0];
    case 'ref': return refs[c.ref.table];
    default: return undefined;
  }
}
const insertValues = (table, refs) => {
  const v = {};
  for (const c of table.columns) if (!c.serverSet && (c.required || c.type === 'ref')) { const x = valueFor(c, table, refs); if (x !== undefined) v[c.name] = x; }
  return v;
};

async function main() {
  const [projectDir, ...flags] = process.argv.slice(2);
  if (!projectDir) { console.error('usage: shared-data-check.js <projectDir> [--signup]'); process.exit(2); }
  const signup = flags.includes('--signup');
  const env = readEnv(path.join(projectDir, '.env'));
  Object.assign(process.env, env);
  const spec = JSON.parse(fs.readFileSync(path.join(projectDir, 'supabase', 'data-spec.json'), 'utf8'));
  const tables = new Map(spec.tables.map((t) => [t.name, t]));
  const tr = spec.transitions || [];
  const target = spec.tables.find((t) => tr.some((x) => x.table === t.name) && spec.access.some((a) => a.what === t.name && a.who === 'member' && a.can.includes('create')));
  if (!target) { console.log('FAIL  no table with a moving state that members create'); process.exit(1); }
  const col = tr.find((x) => x.table === target.name).column;
  const def = target.columns.find((c) => c.name === col).default;
  const ownerMoves = tr.filter((x) => x.table === target.name && x.column === col && (x.from === def || x.from === '*') && x.who.some((w) => w.role === 'owner'));
  const memberCanMove = (to) => tr.some((x) => x.table === target.name && x.column === col && (x.from === def || x.from === '*') && x.to === to && x.who.includes('member'));
  const move = ownerMoves.find((x) => !memberCanMove(x.to)) || ownerMoves[0];
  console.log(`app ${spec.app}: table ${target.name}, ${col} starts at "${def}", owner moves it to "${move && move.to}"`);

  const people = {};
  const stamp = Date.now().toString(36);
  for (const who of ['owner', 'a', 'b']) {
    const app = loadApp(projectDir);
    const email = signup ? `${who}-${stamp}@example.com` : process.env[`SHARED_CHECK_${who.toUpperCase()}_EMAIL`];
    const password = signup ? `pw-${stamp}-${who}-x9` : process.env[`SHARED_CHECK_${who.toUpperCase()}_PASSWORD`];
    const r = signup ? await app.db.auth.signUp(email, password) : await app.db.auth.signIn(email, password);
    ok(`${who}: signed ${signup ? 'up' : 'in'} through the relay (auth.${signup ? 'signUp' : 'signIn'})`, r.ok && r.signedIn, JSON.stringify(r));
    people[who] = app;
  }
  const { owner, a, b } = people;

  const code = ownerCodeFor(process.env.APPS_JWT_SECRET, spec.app);
  const claim = await owner.db.membership.claimOwner(code);
  ok('owner: claimed the owner seat with the owner code', claim.ok, JSON.stringify(claim));
  const roles = await owner.db.membership.myRoles();
  ok('owner: myRoles() = ["owner"]', JSON.stringify(roles) === '["owner"]', JSON.stringify(roles));
  const members = await owner.client.appClient.rpc('app_builder_members', { p_prefix: spec.app });
  ok('owner: is the app\'s creator (creator-only app_builder_members answers)', !members.error && members.data && members.data.ok === true, JSON.stringify(members.error || members.data).slice(0, 120));
  const again = await a.db.membership.claimOwner(code);
  ok('customer A: the same code does not make a second owner', !again.ok, JSON.stringify(again));

  for (const who of ['a', 'b']) { const j = await people[who].db.membership.join(); ok(`customer ${who.toUpperCase()}: joined the app`, j.ok, JSON.stringify(j)); }
  ok('customer A: myRoles() = []', JSON.stringify(await a.db.membership.myRoles()) === '[]');

  // rows the order needs (menu items etc.), made by the owner
  const refs = {};
  for (const c of target.columns.filter((x) => x.type === 'ref' && (x.required || !x.serverSet))) {
    const pt = tables.get(c.ref.table);
    const r = await owner.db.db[pt.name].insert(insertValues(pt, refs));
    ok(`owner: created a ${pt.name} row`, !r.error, r.error && JSON.stringify(r.error));
    if (r.data) refs[pt.name] = r.data.id;
  }
  const ins = await a.db.db[target.name].insert(insertValues(target, refs));
  ok(`customer A: created a ${target.name} row`, !ins.error && ins.data && ins.data[col] === def, ins.error ? JSON.stringify(ins.error) : `${col}=${ins.data && ins.data[col]}`);
  if (!ins.data) {
    const raw = await a.client.appClient.from(`${spec.app}__${target.name}`).insert(insertValues(target, refs)).select();
    console.log('raw insert answer:', JSON.stringify({ error: raw.error, status: raw.status }));
    return;
  }
  const id = ins.data.id;

  let race = null;
  // child rows (order items) the customer adds to their own row
  for (const child of spec.tables.filter((t) => t.columns.some((c) => c.type === 'ref' && c.ref.table === target.name))) {
    if (!spec.access.some((x) => x.what === child.name && x.who === 'member' && x.can.includes('create'))) continue;
    const crefs = { ...refs, [target.name]: id };
    for (const c of child.columns.filter((x) => x.type === 'ref' && x.ref.table !== target.name && !crefs[x.ref.table])) {
      const r = await owner.db.db[c.ref.table].insert(insertValues(tables.get(c.ref.table), crefs));
      if (r.data) crefs[c.ref.table] = r.data.id;
    }
    const r = await a.db.db[child.name].insert(insertValues(child, crefs));
    ok(`customer A: added a ${child.name} row to the ${target.name} row`, !r.error, r.error && JSON.stringify(r.error));
    race = { child, crefs };
    const rB = await b.db.db[child.name].insert(insertValues(child, crefs));
    ok(`customer B: cannot add a ${child.name} row to A's ${target.name} row`, !!rB.error, rB.error ? rB.error.code : 'inserted!');
  }

  // Concurrency through real PostgREST (review F1): the owner changes a menu row while the customer adds items that copy from it.
  if (race) {
    const src = race.child.columns.find((c) => c.type === 'ref' && c.ref.table !== target.name && spec.access.some((x) => x.what === c.ref.table && x.who.role === 'owner' && x.can.includes('update')));
    const srcTable = src && tables.get(src.ref.table);
    const numCol = srcTable && srcTable.columns.find((c) => ['int', 'money', 'numeric'].includes(c.type) && !c.serverSet);
    if (srcTable && numCol) {
      const rel = (t) => `${spec.app}__${t}`;
      const N = Number(process.env.SHARED_CHECK_RACE_N) || 12;
      const raw = await Promise.all([
        ...Array.from({ length: N }, (_, i) => owner.client.appClient.from(rel(srcTable.name)).update({ [numCol.name]: 1000 + i }).eq('id', race.crefs[srcTable.name]).select()),
        ...Array.from({ length: N }, () => a.client.appClient.from(rel(race.child.name)).insert(insertValues(race.child, race.crefs)).select()),
      ]);
      const rawErr = raw.filter((r) => r.error);
      const raw40001 = rawErr.filter((r) => r.error.code === '40001').length;
      console.log(`race without retry (supabase-js straight to PostgREST): ${raw.length - rawErr.length} ok, ${raw40001} x 40001, ${rawErr.length - raw40001} other error(s)`);
      const viaDb = await Promise.all([
        ...Array.from({ length: N }, (_, i) => owner.db.db[srcTable.name].update(race.crefs[srcTable.name], { [numCol.name]: 2000 + i })),
        ...Array.from({ length: N }, () => a.db.db[race.child.name].insert(insertValues(race.child, race.crefs))),
      ]);
      const dbErr = viaDb.filter((r) => r.error);
      ok(`race through the app's db (retries 40001): ${viaDb.length - dbErr.length}/${viaDb.length} succeeded`, dbErr.length === 0, dbErr.map((r) => r.error.code).join(','));
    }
  }

  if (move) {
    const up = await a.db.db[target.name].update(id, { [col]: move.to });
    ok(`customer A: cannot move ${col} to "${move.to}"`, !!up.error, up.error ? `${up.error.code}: ${up.error.message}` : 'it changed!');
  }
  const listB = await b.db.db[target.name].list();
  ok(`customer B: does not see A's ${target.name} row`, !listB.error && !listB.data.some((r) => r.id === id), listB.error ? JSON.stringify(listB.error) : `B sees ${listB.data.length} row(s)`);
  const getB = await b.db.db[target.name].get(id);
  ok(`customer B: get(A's id) returns nothing`, !getB.error && getB.data === null);
  const listO = await owner.db.db[target.name].list();
  ok(`owner: sees A's ${target.name} row`, !listO.error && listO.data.some((r) => r.id === id), listO.error ? JSON.stringify(listO.error) : `owner sees ${listO.data.length} row(s)`);
  if (move) {
    const up = await owner.db.db[target.name].update(id, { [col]: move.to });
    ok(`owner: moved ${col} "${def}" -> "${move.to}"`, !up.error && up.data[col] === move.to, up.error && JSON.stringify(up.error));
    const next = tr.find((x) => x.table === target.name && x.column === col && x.from === move.to && x.who.some((w) => w.role === 'owner'));
    if (next) {
      const up2 = await owner.db.db[target.name].update(id, { [col]: next.to });
      ok(`owner: moved ${col} "${move.to}" -> "${next.to}"`, !up2.error && up2.data[col] === next.to, up2.error && JSON.stringify(up2.error));
    }
    const seen = await a.db.db[target.name].get(id);
    ok('customer A: sees the new state', !seen.error && seen.data && seen.data[col] !== def, seen.data && `${col}=${seen.data[col]}`);
    // child rows follow the parent's state: once the order moved on, the customer can no longer add items to it, but still sees them
    if (race) {
      const late = await a.db.db[race.child.name].insert(insertValues(race.child, race.crefs));
      ok(`customer A: cannot add a ${race.child.name} row after ${col} moved on`, !!late.error, late.error ? late.error.code : 'inserted!');
      const kept = await a.db.db[race.child.name].list();
      ok(`customer A: still sees the ${race.child.name} rows of the moved ${target.name} row`, !kept.error && kept.data.some((r) => r[race.child.columns.find((c) => c.type === 'ref' && c.ref.table === target.name).name] === id), kept.error ? JSON.stringify(kept.error) : `${kept.data.length} row(s)`);
    }
  }
  const anonOther = loadApp(projectDir);
  const anonList = await anonOther.db.db[target.name].list();
  ok(`signed out: sees no ${target.name} rows`, !!anonList.error || anonList.data.length === 0, anonList.error ? anonList.error.code : `${anonList.data.length} row(s)`);
}

// login-methods-check.js reuses the loader and the row values
module.exports = { loadApp, insertValues, readEnv };

if (require.main === module) main().then(() => setTimeout(() => process.exit(process.exitCode || 0), 100)).catch((e) => { console.error(e); process.exit(1); });
