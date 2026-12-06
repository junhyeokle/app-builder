// Offline probe for server-only project writes, usage limits, concurrency
// caps, generator-run lifecycle and account deletion. Transpiles the
// platform's own TS sources and runs the real route handlers against
// in-memory fake Supabase clients. Generator runs are either faked or small
// stand-in node scripts in a temp "generator" directory - never the real
// generator. No network, no database, no paid call.
// Run from platform/: node scripts/probe-server.mjs     (about 2 minutes:
// two cases wait out the 45 s account-deletion timeout on purpose)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const PLATFORM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ts = require(path.join(PLATFORM, 'node_modules/typescript'));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'probe-server-')));
const OUT = path.join(ROOT, 'out');
const CWD = path.join(ROOT, 'platform');
const GEN = path.join(ROOT, 'generator');
const PROJECTS = path.join(ROOT, 'projects');
for (const d of [OUT, CWD, GEN, PROJECTS]) fs.mkdirSync(d, { recursive: true });
process.chdir(CWD);
Object.assign(process.env, {
  GENERATED_PROJECTS_DIR: PROJECTS,
  APP_BUILDER_STATE_DIR: path.join(PROJECTS, '.state'),
  NEXT_PUBLIC_SUPABASE_URL: 'http://fake',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
  NODE_ENV: 'development',
});
const STATE = process.env.APP_BUILDER_STATE_DIR;
const TOMBS = path.join(STATE, 'account-deletions');

// ---------- stand-in generator script (behaviour from PROBE_MODE) ----------
const RESULT = (o) => `console.log('RESULT_JSON:' + JSON.stringify(${JSON.stringify(o)}));`;
fs.writeFileSync(path.join(GEN, 'freeform-analyze.js'), `
const mode = process.env.PROBE_MODE || 'question';
if (mode === 'question') { ${RESULT({ type: 'question', question: 'q?' })} }
else if (mode === 'hang') { setTimeout(() => {}, 120000); }
else if (mode === 'term-slow') { process.on('SIGTERM', () => setTimeout(() => process.exit(1), 600)); setTimeout(() => {}, 120000); }
else if (mode === 'exit-early') {
  ${RESULT({ type: 'question', question: 'early' })}
  require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1500)'], { stdio: 'inherit' });
  process.exit(0);
}
else if (mode === 'echo-model') {
  // What the generation model env looks like here AND in a grandchild started
  // the way freeform-analyze.js starts freeform.js (execFileSync, no env).
  const grandchild = require('child_process').execFileSync(process.execPath,
    ['-e', 'process.stdout.write(process.env.APP_BUILDER_GENERATION_MODEL || "none")'], { encoding: 'utf8' });
  const own = process.env.APP_BUILDER_GENERATION_MODEL || 'none';
  const served = process.env.PROBE_SERVED || own;
  console.log('RESULT_JSON:' + JSON.stringify({ type: 'freeform_discovery_complete', generateOk: true, note: 'built',
    appName: 'App', description: own + '|' + grandchild,
    llmUsage: [{ role: 'chat', model: 'gemini-3.1-flash-lite', requestedModel: 'gemini-3.1-flash-lite' },
      { role: 'generation', model: served, requestedModel: own }] }));
}
`);
// Stand-in for the generator's catalogue script (the real one is checked
// separately below, without printing anything from it).
fs.mkdirSync(path.join(GEN, 'scripts'), { recursive: true });
const g = (id, family, version, displayName, extra = {}) => ({ id, provider: 'gemini', family, familyLabel: family, version, displayName,
  roles: ['generation', 'chat'], inputUsdPerMTok: null, outputUsdPerMTok: null, maxOutputTokens: 65536, tier: 'standard', status: 'available', selectable: true, ...extra });
const c = (id, family, version, displayName, out, extra = {}) => ({ ...g(id, family, version, displayName, extra), provider: 'claude', inputUsdPerMTok: out / 5, outputUsdPerMTok: out, maxOutputTokens: 128000, ...extra });
const FIXTURE = {
  schemaVersion: 1,
  defaults: { generation: 'gemini-3.1-pro-preview', chat: 'gemini-3.1-flash-lite' },
  effectiveDefaults: { generation: 'gemini-3.1-pro-preview', chat: 'gemini-3.1-flash-lite' },
  keys: { claude: false, gemini: true },
  models: [
    g('gemini-3.1-pro-preview', 'pro', '3.1', 'Gemini 3.1 Pro Preview'),
    g('gemini-3.1-flash-lite', 'flash-lite', '3.1', 'Gemini 3.1 Flash Lite'),
    g('gemini-3.8-flash', 'flash', '3.8', 'Gemini 3.8 Flash', { status: 'hidden', selectable: false }),
    g('gemini-chat-only', 'flash', '9.9', 'Gemini Chat Only', { roles: ['chat'] }),
    c('claude-opus-5-5', 'opus', '5.5', 'Claude Opus 5.5', 20),
    c('claude-opus-4-8', 'opus', '4.8', 'Claude Opus 4.8', 25),
    c('claude-sonnet-5-5', 'sonnet', '5.5', 'Claude Sonnet 5.5', 10),
    c('claude-haiku-5-5', 'haiku', '5.5', 'Claude Haiku 5.5', 0.5),
    c('claude-fable-5-2', 'fable', '5.2', 'Claude Fable 5.2', 40, { tier: 'premium', status: 'hidden', selectable: false }),
  ],
};
fs.writeFileSync(path.join(GEN, 'scripts', 'print-model-catalog.js'),
  `process.stdout.write(process.env.PROBE_CATALOG_KEYS === 'all' ? ${JSON.stringify(JSON.stringify({ ...FIXTURE, keys: { claude: true, gemini: true } }))} : ${JSON.stringify(JSON.stringify(FIXTURE))});`);

// Stand-in for generator/scripts/device-admin.js (device link). Records every
// call (argv and the APP_BUILDER_DEVICE_KEY it saw) and answers per command
// from DEVICE_MODE_FILE: 'missing' = the device tables are not there
// (internal + 42P01 on stderr), 'denied' (internal + 42501), 'config',
// 'fail' (internal, other code), 'exists' (provision only), 'empty' (status:
// no device), 'slow' (a normal answer after 700 ms), 'hang' (5 s, for the
// timeout), otherwise a normal answer. It also records the names of any
// platform secrets that reached its environment.
const DEVICE_CALLS = path.join(ROOT, 'device-calls.jsonl');
const DEVICE_MODE_FILE = path.join(ROOT, 'device-mode.json');
const DEVICE_KEY = 'f00dfeedcafe' + '0123456789abcdef'.repeat(3) + '5eed';
const DEVICE_CODE = 'ABCD-EFGHJ-KLMN';
fs.writeFileSync(path.join(GEN, 'scripts', 'device-admin.js'), `
const fs = require('fs');
const [cmd, ...rest] = process.argv.slice(2);
const key = process.env.APP_BUILDER_DEVICE_KEY || null;
const leaked = Object.keys(process.env).filter((n) => /SERVICE_ROLE|SECRET|API_KEY|PROBE_/.test(n));
fs.appendFileSync(${JSON.stringify(DEVICE_CALLS)}, JSON.stringify({ cmd, rest, key, leaked }) + '\\n');
let modes = {};
try { modes = JSON.parse(fs.readFileSync(${JSON.stringify(DEVICE_MODE_FILE)}, 'utf8')); } catch {}
const mode = modes[cmd] || modes.all || 'ok';
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (mode === 'slow') sleep(700);
if (mode === 'hang') sleep(5000);
const out = (o, code) => { console.log('RESULT_JSON:' + JSON.stringify(o)); process.exitCode = code; };
if (mode === 'missing') { console.error('device-admin failed (42P01)'); out({ ok: false, error: 'internal', message: 'device operation failed' }, 1); }
else if (mode === 'denied') { console.error('device-admin failed (42501)'); out({ ok: false, error: 'internal', message: 'device operation failed' }, 1); }
else if (mode === 'empty' && cmd === 'status') out({ ok: true, devices: [] }, 0);
else if (mode === 'fail') { console.error('device-admin failed (ECONNRESET)'); out({ ok: false, error: 'internal', message: 'device operation failed' }, 1); }
else if (mode === 'config') out({ ok: false, error: 'config', message: 'APPS_DATABASE_URL is not set' }, 1);
else if (mode === 'exists' && cmd === 'provision') out({ ok: false, error: 'device_exists', message: 'exists' }, 1);
else if (cmd === 'provision') out({ ok: true, deviceId: 'dev-1', deviceKey: ${JSON.stringify(DEVICE_KEY)}, claimCode: ${JSON.stringify(DEVICE_CODE)}, claimCodeExpiresAt: '2026-12-07T00:00:00.000Z' }, 0);
else if (cmd === 'guide') {
  if (!key) out({ ok: false, error: 'config', message: 'APP_BUILDER_DEVICE_KEY is not set' }, 1);
  else out({ ok: true, sketch: '// sketch\\nconst char* DEVICE_KEY = "' + key + '";', curl: "curl -d '{\\"p_key\\":\\"" + key + "\\"}'", pushUrl: 'https://apps.example.supabase.co/rest/v1/rpc/app_builder_device_push', payloadRules: ['한 번에 JSON 객체 하나'], payloadExample: { status: 'normal' } }, 0);
}
else if (cmd === 'status') out({ ok: true, devices: [{ deviceId: 'dev-1', label: null, createdAt: '2026-12-06T00:00:00Z', lastSeenAt: null, revokedAt: null, claimCodeExpiresAt: '2026-12-07T00:00:00Z', claimCodeActive: true, todayCount: 7, viewerCount: 2, stateUpdatedAt: '2026-12-06T00:00:01Z' }] }, 0);
else if (cmd === 'info') out({ ok: true, pushUrl: 'https://apps.example.supabase.co/rest/v1/rpc/app_builder_device_push', payloadRules: ['한 번에 JSON 객체 하나'], payloadExample: { status: 'normal' } }, 0);
else if (cmd === 'rotate-key') out({ ok: true, deviceId: 'dev-1', deviceKey: ${JSON.stringify(DEVICE_KEY)}.split('').reverse().join('') }, 0);
else if (cmd === 'rotate-code') out({ ok: true, deviceId: 'dev-1', claimCode: 'ZZZZ-YYYYY-XXXX', claimCodeExpiresAt: '2026-12-07T00:00:00.000Z', viewersRemoved: rest.includes('--clear-viewers') ? 2 : 0 }, 0);
else if (cmd === 'send-test') out({ ok: true, via: key ? 'rpc' : 'direct', updatedAt: '2026-12-06T00:00:01Z' }, 0);
else if (cmd === 'remove') out({ ok: true, removed: 1 }, 0);
else out({ ok: false, error: 'usage', message: 'unknown' }, 2);
`);
const deviceCalls = () => (fs.existsSync(DEVICE_CALLS) ? fs.readFileSync(DEVICE_CALLS, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const resetDevice = (modes = {}) => { fs.rmSync(DEVICE_CALLS, { force: true }); fs.writeFileSync(DEVICE_MODE_FILE, JSON.stringify(modes)); };
resetDevice();

// ---------- transpile ----------
const SOURCES = [
  'lib/supabase/admin.ts', 'lib/usage-limits.ts', 'lib/project-store.ts', 'lib/generated-projects.ts',
  'lib/generator-runs.ts', 'lib/account.ts', 'lib/user-errors.ts', 'lib/account-marker.ts', 'lib/account-deletion.ts',
  'lib/model-catalog.ts', 'lib/project-model.ts', 'app/api/models/route.ts',
  'app/api/projects/route.ts', 'app/api/projects/[slug]/route.ts', 'app/api/projects/[slug]/chat/route.ts',
  'app/api/projects/[slug]/apk/route.ts', 'app/api/projects/[slug]/cancel/route.ts', 'app/api/account/route.ts',
  'app/page.tsx',
  'lib/device-link.ts', 'lib/device-route.ts', 'app/api/projects/[slug]/device/route.ts', 'app/api/projects/[slug]/device/[action]/route.ts',
];
for (const rel of SOURCES) {
  const src = fs.readFileSync(path.join(PLATFORM, rel), 'utf8');
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX },
    fileName: rel,
  }).outputText;
  const dest = path.join(OUT, rel.replace(/\.tsx?$/, '.js'));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, js);
}
const stub = (name, body) => fs.writeFileSync(path.join(OUT, name), body);
stub('empty.js', '');
stub('lib/generator-runs-fake.js', `const real = require('./generator-runs.js');
module.exports = { ...real, runGeneratorScript: (...a) => (global.__fakeRun ? global.__fakeRun(...a) : real.runGeneratorScript(...a)) };`);
stub('next-server.js', 'exports.NextResponse = { json: (body, init) => ({ body, status: (init && init.status) || 200 }) };');
stub('supabase-js.js', `exports.createClient = (url, key) => (key === process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ? global.__anon : global.__admin);`);
stub('supabase-server.js', 'exports.createClient = async () => global.__user;');
stub('child-process.js', `const real = require('node:child_process');
exports.execFile = real.execFile;
const { EventEmitter } = require('node:events');
exports.spawn = (cmd, args, opts) => {
  if (args[0] === 'build-apk-and-record.js') {
    global.__spawned.push(args);
    const child = new EventEmitter();
    child.unref = () => {};
    child.pid = 1;
    if (global.__apkSpawnError) setTimeout(() => child.emit('error', new Error('spawn node EAGAIN')), 10);
    return child;
  }
  return real.spawn(cmd, args, opts);
};`);
stub('next-navigation.js', "exports.redirect = (url) => { const e = new Error('NEXT_REDIRECT'); e.redirectTo = url; throw e; };");
stub('next-link.js', "exports.default = function Link(props) { return { link: props.href, children: props.children }; };");

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (parent?.filename?.startsWith(OUT)) {
    const map = {
      'server-only': 'empty.js', 'next/server': 'next-server.js', '@supabase/supabase-js': 'supabase-js.js',
      child_process: 'child-process.js', '@/lib/supabase/server': 'supabase-server.js',
      '@/lib/generator-runs': 'lib/generator-runs-fake.js',
      'next/navigation': 'next-navigation.js', 'next/link': 'next-link.js',
    };
    if (map[request]) return path.join(OUT, map[request]);
    if (request === 'react/jsx-runtime') return require.resolve('react/jsx-runtime', { paths: [PLATFORM] });
    if (request.startsWith('@/')) return path.join(OUT, request.slice(2) + '.js');
  }
  return origResolve.call(this, request, parent, ...rest);
};
const load = (rel) => require(path.join(OUT, rel));

// ---------- fake Supabase ----------
function parseOr(str) {
  return str.match(/(?:[^,"]|"[^"]*")+/g).map((p) => {
    const [col, op, ...v] = p.split('.');
    const val = v.join('.').replace(/^"|"$/g, '');
    if (op === 'is' && val === 'null') return (r) => r[col] === null || r[col] === undefined;
    if (op === 'lt') return (r) => r[col] < val;
    throw new Error('unsupported or ' + p);
  });
}
class Query {
  constructor(ref, table) {
    Object.assign(this, { ref, table, op: 'select', filters: [], eqs: {}, opts: {}, mode: 'many', ord: null, lim: null });
  }
  select(cols, opts) { if (this.op === 'select') this.opts = opts || {}; return this; }
  insert(p) { this.op = 'insert'; this.payload = p; return this; }
  update(p) { this.op = 'update'; this.payload = p; return this; }
  delete() { this.op = 'delete'; return this; }
  rpcCall(name, args) { this.op = 'rpc'; this.rpcName = name; this.payload = args; return this; }
  eq(c, v) { this.eqs[c] = v; this.filters.push((r) => r[c] === v); return this; }
  neq(c, v) { this.filters.push((r) => r[c] !== v); return this; }
  in(c, vs) { this.filters.push((r) => vs.includes(r[c])); return this; }
  gte(c, v) { this.filters.push((r) => r[c] >= v); return this; }
  lt(c, v) { this.filters.push((r) => r[c] < v); return this; }
  is(c, v) { this.filters.push((r) => r[c] === v); return this; }
  or(s) { const f = parseOr(s); this.filters.push((r) => f.some((g) => g(r))); return this; }
  order(c, o) { this.ord = [c, o && o.ascending === false ? -1 : 1]; return this; }
  limit(n) { this.lim = n; return this; }
  single() { this.mode = 'single'; return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }
  then(res, rej) { return Promise.resolve().then(() => this.exec()).then(res, rej); }
  exec() {
    const db = this.ref.db;
    const rls = this.ref.rlsUser;
    const isUser = this.ref.name === 'user';
    db.log.push({ client: this.ref.name, op: this.op, table: this.table, eqs: { ...this.eqs } });
    if (isUser && this.table === 'platform_usage_events') return { data: null, error: { message: 'permission denied' } };
    if (isUser && this.op !== 'select' && db.revoked) return { data: null, error: { code: '42501', message: 'permission denied' } };
    if (this.table === 'platform_usage_events' && db.noUsageTable) return { data: null, error: { message: 'relation does not exist' } };
    const now = new Date().toISOString();
    const newProject = (p) => ({ id: 'id-' + ++db.seq, messages: [], preview_version: 0, progress_stage: null, status: 'chatting', updated_at: now, created_at: now, ...p });
    let out;
    if (this.op === 'delete' && db.beforeDelete) db.beforeDelete(this.table);
    if (db.noModelColumn && this.op === 'update' && this.payload && 'generation_model' in this.payload) {
      return { data: null, error: { code: 'PGRST204', message: "Could not find the 'generation_model' column of 'platform_projects' in the schema cache" } };
    }
    if (this.op === 'rpc') {
      if (isUser) return { data: null, error: { code: '42501', message: 'permission denied for function' } };
      if (db.noRpc) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
      const a = this.payload;
      db.rpcCalls.push(a);
      if (db.platform_projects.filter((r) => r.user_id === a.p_user_id).length >= a.p_max_projects) {
        return { data: null, error: { code: 'P0001', message: 'platform_project_limit' } };
      }
      if (db.platform_projects.some((r) => r.slug === a.p_slug)) return { data: null, error: { code: '23505', message: 'dup' } };
      const r = newProject({ user_id: a.p_user_id, slug: a.p_slug, app_name: a.p_app_name, mode: a.p_mode });
      db.platform_projects.push(r);
      out = [r];
    } else if (this.op === 'insert') {
      if (this.table === 'platform_projects') {
        const p = this.payload;
        if (rls && p.user_id !== rls) return { data: null, error: { message: 'rls' } };
        if (db.platform_projects.some((r) => r.slug === p.slug)) return { data: null, error: { code: '23505', message: 'dup' } };
        out = [newProject(p)];
      } else {
        out = [{ ...this.payload, id: ++db.seq, created_at: now }];
      }
      db[this.table].push(out[0]);
    } else {
      const visible = (r) => (rls ? r.user_id === rls : true) && this.filters.every((f) => f(r));
      out = db[this.table].filter(visible);
      if (this.op === 'update') out.forEach((r) => Object.assign(r, this.payload));
      if (this.op === 'delete') db[this.table] = db[this.table].filter((r) => !out.includes(r));
      if (this.op === 'select') {
        if (this.ord) { const [c, d] = this.ord; out = [...out].sort((a, b) => (a[c] < b[c] ? -d : a[c] > b[c] ? d : 0)); }
        if (this.lim !== null) out = out.slice(0, this.lim);
        if (this.opts.head) return { data: null, count: out.length, error: null };
      }
    }
    out = out.map((r) => ({ ...r }));
    if (this.mode === 'single') return out.length === 1 ? { data: out[0], error: null } : { data: null, error: { message: 'not single' } };
    if (this.mode === 'maybe') return { data: out[0] ?? null, error: null };
    return { data: out, error: null };
  }
}
const USERS = {
  A: { id: '00000000-0000-4000-8000-00000000000a', email: 'Alice+x@Mail.com' },
  B: { id: '00000000-0000-4000-8000-00000000000b', email: 'bob@mail.com' },
  C: { id: '00000000-0000-4000-8000-00000000000c', email: 'carol@mail.com' },
};
function makeDb() {
  return { platform_projects: [], platform_usage_events: [], seq: 0, log: [], rpcCalls: [], revoked: false, deletedUsers: [], signOuts: 0, failDelete: false, noUsageTable: false };
}
function userClient(db, u) {
  const ref = { name: 'user', db, rlsUser: u ? u.id : null };
  return {
    from: (t) => new Query(ref, t),
    auth: { getUser: async () => ({ data: { user: u && !db.deletedUsers.includes(u.id) ? u : null } }), signOut: async () => ({}) },
  };
}
function adminClient(db) {
  const ref = { name: 'admin', db, rlsUser: null };
  return {
    from: (t) => new Query(ref, t),
    rpc: (name, args) => new Query(ref, 'platform_projects').rpcCall(name, args),
    auth: { admin: {
      deleteUser: async (id) => {
        if (db.failDelete) return { error: { message: 'boom' } };
        db.deletedUsers.push(id);
        db.platform_projects = db.platform_projects.filter((r) => r.user_id !== id); // on delete cascade
        db.platform_usage_events.forEach((e) => { if (e.user_id === id) e.user_id = null; }); // on delete set null
        return { error: null };
      },
      getUserById: async (id) => (db.deletedUsers.includes(id) || !Object.values(USERS).some((u) => u.id === id)
        ? { data: { user: null }, error: { status: 404, message: 'User not found' } }
        : { data: { user: { id } }, error: null }),
    } },
  };
}
function anonClient(db) {
  return { auth: {
    signInWithPassword: async ({ password }) => (password === 'pw' ? { error: null } : { error: { status: 400, message: 'Invalid login credentials' } }),
    signOut: async () => { db.signOuts++; return {}; },
  } };
}
function setup(db, u) { global.__user = userClient(db, u); global.__admin = adminClient(db); global.__anon = anonClient(db); }

// ---------- harness ----------
let pass = 0;
let fail = 0;
// A request that never settles empties the event loop and node exits 0
// without the summary - which must not read as a pass.
let finished = false;
process.on('exit', () => {
  if (finished) return;
  console.log('INCOMPLETE - the probe stopped before the end (a request never settled)');
  process.exitCode = 1;
});
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`ok - ${name}`); } else { fail++; console.log(`FAIL - ${name}`, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); }
}
const warns = [];
console.warn = (...a) => warns.push(a.join(' '));
const errors = [];
console.error = (...a) => errors.push(a.join(' '));
function fresh() { for (const k of Object.keys(require.cache)) if (k.startsWith(OUT)) delete require.cache[k]; }
const req = (body, method = 'POST') => new Request('http://x/', { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const params = (slug) => ({ params: Promise.resolve({ slug }) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function row(db, fields) {
  const r = { id: 'id-' + ++db.seq, messages: [], preview_version: 0, progress_stage: null, mode: 'freeform', app_name: null, status: 'chatting', updated_at: new Date(Date.now() - 1000).toISOString(), created_at: new Date().toISOString(), ...fields };
  db.platform_projects.push(r);
  return r;
}
const dir = (slug) => path.join(PROJECTS, slug);
const userWrites = (db) => db.log.filter((l) => l.client === 'user' && l.op !== 'select');
const unscopedAdminWrites = (db) => db.log.filter((l) => l.client === 'admin' && l.table === 'platform_projects' && (l.op === 'update' || l.op === 'delete') && !l.eqs.user_id);
const events = (db, kind) => db.platform_usage_events.filter((e) => !kind || e.kind === kind);
/** A fake run that stays pending until release() is called. */
function heldRun(result = { type: 'question', question: 'q?' }) {
  let release;
  const started = new Promise((s) => { global.__fakeRun = () => { s(); return new Promise((r) => { release = () => r(result); }); }; });
  return { started, release: () => release() };
}
const ok = (fn) => { global.__fakeRun = fn; };

async function main() {
  global.__spawned = [];

  // =============== development, no service-role key ===============
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  fresh();
  {
    const db = makeDb(); setup(db, USERS.A);
    const admin = load('lib/supabase/admin.js');
    check('nokey: admin client is null', admin.getAdminClient() === null);
    admin.getAdminClient();
    check('nokey: warned once', warns.filter((w) => w.includes('SUPABASE_SERVICE_ROLE_KEY is not set')).length === 1, warns);
    const store = load('lib/project-store.js');
    process.env.APP_BUILDER_MAX_PROJECTS_PER_USER = '2';
    const r1 = await store.createProject(global.__user, USERS.A.id, { mode: 'freeform', columns: 'slug' });
    check('nokey: create ok, random slug, user-session insert', r1.ok && /^proj-[a-z0-9]{12}$/.test(r1.project.slug) && userWrites(db).some((l) => l.op === 'insert'), r1);
    await store.createProject(global.__user, USERS.A.id, { mode: 'freeform', columns: 'slug' });
    const r3 = await store.createProject(global.__user, USERS.A.id, { mode: 'freeform', columns: 'slug' });
    check('nokey: project cap 429', !r3.ok && r3.status === 429, r3);
    delete process.env.APP_BUILDER_MAX_PROJECTS_PER_USER;
    const s = store.randomSlug();
    check('leftover: clean slug', !store.slugHasLeftovers(s));
    fs.mkdirSync(dir(s));
    check('leftover: directory detected', store.slugHasLeftovers(s));
    check('leftover: invalid slug counts as taken', store.slugHasLeftovers('../x'));
    const pr = await load('app/api/projects/route.js').POST(req({ slug: 'proj-chosen' }));
    check('POST /api/projects ignores a client slug', pr.status === 200 && pr.body.slug !== 'proj-chosen', pr);
    const usage = load('lib/usage-limits.js');
    const c = await usage.claimUsage(USERS.A, 'question', 'proj-x');
    check('nokey: daily limits skipped with one warning', c.ok && c.eventId === null && warns.filter((w) => w.includes('daily limits are NOT enforced')).length === 1);
  }

  // =============== M1: production without the key ===============
  process.env.NODE_ENV = 'production';
  fresh();
  {
    const db = makeDb(); setup(db, USERS.A);
    row(db, { slug: 'proj-prod1', user_id: USERS.A.id, status: 'ready' });
    const create = await load('app/api/projects/route.js').POST(req({}));
    const chat = await load('app/api/projects/[slug]/chat/route.js').POST(req({ message: 'hi' }), params('proj-prod1'));
    const apk = await load('app/api/projects/[slug]/apk/route.js').POST(req(), params('proj-prod1'));
    const rename = await load('app/api/projects/[slug]/route.js').PATCH(req({ app_name: 'x' }, 'PATCH'), params('proj-prod1'));
    check('M1: production without key -> 503 on create/chat/apk/rename', [create, chat, apk, rename].every((r) => r.status === 503), [create, chat, apk, rename]);
    check('M1: no row written', userWrites(db).length === 0 && db.platform_projects.length === 1);
    check('M1: refusal logged', errors.some((e) => e.includes('refused a project write')));
    process.env.APP_BUILDER_ALLOW_NO_SERVICE_KEY = '1';
    ok(async () => ({ type: 'question', question: 'q?' }));
    row(db, { slug: 'proj-prod2', user_id: USERS.A.id });
    const chat2 = await load('app/api/projects/[slug]/chat/route.js').POST(req({ message: 'hi' }), params('proj-prod2'));
    check('M1: escape env restores the dev behaviour', chat2.status === 200, chat2);
    delete process.env.APP_BUILDER_ALLOW_NO_SERVICE_KEY;
  }
  process.env.NODE_ENV = 'development';

  // =============== with the key ===============
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-key';
  const SALT = 'probe-salt-0123456789abcdef0123456789';
  process.env.APP_BUILDER_USAGE_KEY_SALT = SALT;
  fresh(); warns.length = 0;
  const chatMod = () => load('app/api/projects/[slug]/chat/route.js');
  {
    const db = makeDb(); db.revoked = true; setup(db, USERS.A);
    check('key: no warning', warns.length === 0, warns);

    // ---- M5: project cap in the database (fake RPC) ----
    process.env.APP_BUILDER_MAX_PROJECTS_PER_USER = '20';
    for (let i = 0; i < 19; i++) row(db, { slug: `proj-cap${i}`, user_id: USERS.A.id, app_name: 'x' });
    const projects = load('app/api/projects/route.js');
    const many = await Promise.all(Array.from({ length: 50 }, () => projects.POST(req({}))));
    check('M5: 50 parallel creates at 19/20 -> exactly one created', many.filter((r) => r.status === 200).length === 1 && many.filter((r) => r.status === 429).length === 49, many.map((r) => r.status));
    check('M5: A holds exactly 20 projects', db.platform_projects.filter((r) => r.user_id === USERS.A.id).length === 20);
    check('M5: created through the RPC with the cap passed from env', db.rpcCalls.every((a) => a.p_max_projects === 20 && a.p_user_id === USERS.A.id) && !db.log.some((l) => l.op === 'insert' && l.table === 'platform_projects'));
    db.platform_projects = db.platform_projects.filter((r) => !r.slug.startsWith('proj-cap'));
    delete process.env.APP_BUILDER_MAX_PROJECTS_PER_USER;

    // ---- H-1: key set, function not created yet -> count + insert fallback ----
    db.noRpc = true; warns.length = 0;
    db.platform_projects = db.platform_projects.filter((r) => r.user_id !== USERS.A.id);
    process.env.APP_BUILDER_MAX_PROJECTS_PER_USER = '1';
    const fb1 = await projects.POST(req({}));
    const fb2 = await projects.POST(req({}));
    check('H-1: missing RPC -> created via count + insert, one warning', fb1.status === 200 && warns.filter((w) => w.includes('platform_create_project is missing')).length === 1 && db.log.some((l) => l.client === 'admin' && l.op === 'insert' && l.table === 'platform_projects'), [fb1, warns]);
    check('H-1: fallback still enforces the cap', fb2.status === 429, fb2);
    // "/" renders the reason instead of throwing (A is at the cap of 1; the
    // project is named so "/" does not just reuse it as a blank one)
    db.platform_projects.find((r) => r.slug === fb1.body.slug).app_name = 'named';
    const page = load('app/page.js').default;
    const rendered = await page().then((v) => v, (e) => e);
    check('H-1: "/" at the cap renders a message (no throw)', !(rendered instanceof Error) && JSON.stringify(rendered).includes('개까지'), String(rendered));
    delete process.env.APP_BUILDER_MAX_PROJECTS_PER_USER;
    db.platform_projects = db.platform_projects.filter((r) => r.user_id !== USERS.A.id);
    const adminObj = global.__admin; // the instance lib/supabase/admin.ts cached
    const realFrom = adminObj.from;
    adminObj.from = (t) => (t === 'platform_projects' ? { select: () => ({ eq: async () => ({ count: null, error: { message: 'db down' } }) }) } : realFrom(t));
    const broken = await page().then((v) => v, (e) => e);
    adminObj.from = realFrom;
    check('H-1: "/" on a database error renders a message (no throw)', !(broken instanceof Error) && JSON.stringify(broken).includes('프로젝트를 만들지 못했어요'), String(broken));
    db.platform_projects = db.platform_projects.filter((r) => r.user_id !== USERS.A.id);
    db.noRpc = false;

    // ---- L4: question vs generation ----
    const chat = chatMod();
    process.env.APP_BUILDER_MAX_QUESTIONS_PER_DAY = '3';
    process.env.APP_BUILDER_MAX_GENERATIONS_PER_DAY = '1';
    row(db, { slug: 'proj-q1', user_id: USERS.A.id });
    ok(async () => ({ type: 'question', question: 'q?' }));
    const q1 = await chat.POST(req({ message: 'a' }), params('proj-q1'));
    check('L4: discovery turn counts as question only', q1.status === 200 && events(db, 'question').length === 1 && events(db, 'generation').length === 0, events(db));
    ok(async () => ({ type: 'freeform_discovery_complete', generateOk: true, note: 'built', appName: 'App', description: 'd' }));
    const g1 = await chat.POST(req({ message: 'b' }), params('proj-q1'));
    check('L4: building turn counts as question + generation', g1.status === 200 && events(db, 'question').length === 2 && events(db, 'generation').length === 1, [g1, events(db)]);
    row(db, { slug: 'proj-q2', user_id: USERS.A.id });
    let ran = 0;
    ok(async () => { ran++; return { type: 'question', question: 'q?' }; });
    const g2 = await chat.POST(req({ message: 'c' }), params('proj-q2'));
    check('L4: generation budget used up -> pre-build turn 429 before the generator', g2.status === 429 && /앱 생성은 24시간에 1번까지/.test(g2.body.error) && ran === 0, g2);
    process.env.APP_BUILDER_MAX_GENERATIONS_PER_DAY = '10';
    db.platform_usage_events = [];
    // a failure after building started still counts as a generation
    ok(async (script, slug) => { db.platform_projects.find((r) => r.slug === slug).progress_stage = '코드를 작성하고 있어요...'; throw new Error('model failed'); });
    await chat.POST(req({ message: 'd' }), params('proj-q2'));
    check('L4: failed after build start -> generation recorded', events(db, 'generation').length === 1, events(db));
    ok(async (script, slug) => { db.platform_projects.find((r) => r.slug === slug).progress_stage = '대화를 이어가고 있어요...'; throw new Error('model failed'); });
    await chat.POST(req({ message: 'e' }), params('proj-q2'));
    check('L4: failed during discovery -> no generation recorded', events(db, 'generation').length === 1 && events(db, 'question').length === 2, events(db));
    const { GeneratorStartError } = load('lib/generator-runs.js');
    ok(async () => { throw new GeneratorStartError(new Error('spawn node ENOENT')); });
    const se = await chat.POST(req({ message: 'f' }), params('proj-q2'));
    check('L4: generator could not start -> usage event given back', se.status === 200 && events(db, 'question').length === 2, [se, events(db)]);
    process.env.APP_BUILDER_MAX_QUESTIONS_PER_DAY = '2';
    ok(async () => ({ type: 'question', question: 'q?' }));
    const qx = await chat.POST(req({ message: 'g' }), params('proj-q2'));
    check('L4: question limit -> 429 Korean message', qx.status === 429 && /앱 만들기 대화는 24시간에 2번까지/.test(qx.body.error), qx);
    delete process.env.APP_BUILDER_MAX_QUESTIONS_PER_DAY;
    // modification limit
    process.env.APP_BUILDER_MAX_MODIFICATIONS_PER_DAY = '1';
    row(db, { slug: 'proj-m1', user_id: USERS.A.id, status: 'ready' });
    ok(async () => ({ type: 'applied', note: 'ok' }));
    const m1 = await chat.POST(req({ message: 'm' }), params('proj-m1'));
    const m2 = await chat.POST(req({ message: 'm' }), params('proj-m1'));
    check('key: modification limit', m1.status === 200 && m2.status === 429 && /앱 수정은/.test(m2.body.error), [m1, m2]);
    delete process.env.APP_BUILDER_MAX_MODIFICATIONS_PER_DAY;

    // ---- M-b(1): accounts sharing a usage key cannot overshoot generations ----
    const usageMod = load('lib/usage-limits.js');
    const alias1 = { id: '00000000-0000-4000-8000-0000000000a1', email: 'dup+1@mail.com' };
    const alias2 = { id: '00000000-0000-4000-8000-0000000000a2', email: 'dup+2@mail.com' };
    check('M-b: aliases share one usage key', usageMod.usageKey(alias1) === usageMod.usageKey(alias2));
    process.env.APP_BUILDER_MAX_GENERATIONS_PER_DAY = '1';
    row(db, { slug: 'proj-al1', user_id: alias1.id });
    row(db, { slug: 'proj-al2', user_id: alias2.id });
    global.__user = userClient(db, alias1);
    const heldAlias = heldRun({ type: 'question', question: 'q?' });
    const pAl = chat.POST(req({ message: 'a' }), params('proj-al1'));
    await heldAlias.started;
    global.__user = userClient(db, alias2);
    const al2 = await chat.POST(req({ message: 'b' }), params('proj-al2'));
    check('M-b: generation claimed up front -> alias refused while the first turn may build', al2.status === 429 && /앱 생성은/.test(al2.body.error), al2);
    heldAlias.release(); await pAl;
    ok(async () => ({ type: 'question', question: 'q?' }));
    const al3 = await chat.POST(req({ message: 'c' }), params('proj-al2'));
    check('M-b: claim given back when the turn ended as a question', al3.status === 200 && events(db, 'generation').filter((e) => e.usage_key === usageMod.usageKey(alias1)).length === 0, al3);
    delete process.env.APP_BUILDER_MAX_GENERATIONS_PER_DAY;
    global.__user = userClient(db, USERS.A);

    // ---- M-b(2): server-wide daily caps ----
    process.env.APP_BUILDER_MAX_GLOBAL_PAID_TURNS_PER_DAY = '2';
    for (let i = 0; i < 2; i++) db.platform_usage_events.push({ id: ++db.seq, user_id: null, usage_key: 'someone-else', kind: 'modification', created_at: new Date().toISOString() });
    row(db, { slug: 'proj-glob', user_id: USERS.A.id, status: 'ready' });
    ok(async () => ({ type: 'applied', note: 'ok' }));
    const before = events(db).length;
    const gl = await chat.POST(req({ message: 'm' }), params('proj-glob'));
    check('M-b: server-wide paid-turn cap -> 429 Korean, event released', gl.status === 429 && /서비스 전체 사용량/.test(gl.body.error) && events(db).length === before, gl);
    delete process.env.APP_BUILDER_MAX_GLOBAL_PAID_TURNS_PER_DAY;
    db.platform_usage_events = db.platform_usage_events.filter((e) => e.usage_key !== 'someone-else');

    // ---- M4: usage key ----
    const usage = load('lib/usage-limits.js');
    check('M4: e-mail normalised (case, +tag)', usage.usageKey({ id: '1', email: ' Alice+x@Mail.com ' }) === usage.usageKey({ id: '2', email: 'alice@mail.com' }));
    check('M4: different addresses differ', usage.usageKey(USERS.A) !== usage.usageKey(USERS.B));
    check('M4: events carry a key, never the address', db.platform_usage_events.every((e) => /^[0-9a-f]{64}$/.test(e.usage_key) && !JSON.stringify(e).includes('mail.com')));
    delete process.env.APP_BUILDER_USAGE_KEY_SALT;
    const noSalt = await chat.POST(req({ message: 'x' }), params('proj-m1'));
    check('M4: key set but no salt -> 503', noSalt.status === 503, noSalt);
    process.env.APP_BUILDER_USAGE_KEY_SALT = 'too-short';
    errors.length = 0;
    const shortSalt = await chat.POST(req({ message: 'x' }), params('proj-m1'));
    await chat.POST(req({ message: 'x' }), params('proj-m1'));
    check('M-a: salt shorter than 32 -> 503, one clear error', shortSalt.status === 503 && errors.filter((e) => e.includes('APP_BUILDER_USAGE_KEY_SALT')).length === 1, [shortSalt, errors]);
    process.env.APP_BUILDER_USAGE_KEY_SALT = SALT;

    // ---- usage table missing -> fail closed ----
    db.noUsageTable = true;
    ran = 0;
    ok(async () => { ran++; return { type: 'question', question: 'q?' }; });
    const nt = await chat.POST(req({ message: 'x' }), params('proj-q2'));
    check('key: usage table missing -> 503, generator not run', nt.status === 503 && ran === 0, nt);
    db.noUsageTable = false;

    // ---- H2: per-user and global concurrency ----
    process.env.APP_BUILDER_MAX_CONCURRENT_GENERATIONS = '2';
    row(db, { slug: 'proj-h1', user_id: USERS.A.id });
    row(db, { slug: 'proj-h2', user_id: USERS.A.id });
    row(db, { slug: 'proj-hb', user_id: USERS.B.id });
    row(db, { slug: 'proj-hc', user_id: USERS.C.id });
    const held = heldRun();
    const pA = chat.POST(req({ message: 'a' }), params('proj-h1'));
    await held.started;
    const a2 = await chat.POST(req({ message: 'a' }), params('proj-h2'));
    check('H2: same user, second project -> 429 user-busy', a2.status === 429 && a2.body.error === usage.USER_BUSY_MESSAGE, a2);
    global.__user = userClient(db, USERS.B);
    const heldB = heldRun();
    const pB = chat.POST(req({ message: 'b' }), params('proj-hb'));
    await heldB.started;
    check('H2: another user still gets a slot', true);
    global.__user = userClient(db, USERS.C);
    const c1 = await chat.POST(req({ message: 'c' }), params('proj-hc'));
    check('H2: global cap reached -> 429 server-busy (distinct message)', c1.status === 429 && c1.body.error === usage.SERVER_BUSY_MESSAGE && usage.SERVER_BUSY_MESSAGE !== usage.USER_BUSY_MESSAGE, c1);
    held.release(); heldB.release();
    await Promise.all([pA, pB]);
    ok(async () => ({ type: 'question', question: 'q?' }));
    const c2 = await chat.POST(req({ message: 'c' }), params('proj-hc'));
    check('H2: slots released after the turns', c2.status === 200, c2);
    ok(async () => { throw new Error('boom'); });
    global.__user = userClient(db, USERS.A);
    await chat.POST(req({ message: 'x' }), params('proj-h1'));
    ok(async () => ({ type: 'question', question: 'q?' }));
    const after = await chat.POST(req({ message: 'x' }), params('proj-h2'));
    check('H2: per-user slot released after a failing turn', after.status === 200, after);
    delete process.env.APP_BUILDER_MAX_CONCURRENT_GENERATIONS;

    // ---- L7: writes conditional on the lock token ----
    row(db, { slug: 'proj-l7', user_id: USERS.A.id });
    ok(async (script, slug) => {
      const r = db.platform_projects.find((x) => x.slug === slug);
      r.updated_at = 'taken-over-token'; r.messages = [{ role: 'user', text: 'newer turn' }];
      return { type: 'question', question: 'late' };
    });
    await chat.POST(req({ message: 'old turn' }), params('proj-l7'));
    const l7 = db.platform_projects.find((r) => r.slug === 'proj-l7');
    check('L7: a turn whose lock was taken over writes nothing', l7.messages.length === 1 && l7.messages[0].text === 'newer turn', l7.messages);

    // ---- scoping ----
    row(db, { slug: 'proj-other', user_id: USERS.B.id });
    const n0 = db.log.length;
    const o = await chat.POST(req({ message: 'a' }), params('proj-other'));
    check('key: other user\'s project 404 without writes', o.status === 404 && db.log.slice(n0).every((l) => l.op === 'select'), o);

    // ---- APK ----
    const apk = load('app/api/projects/[slug]/apk/route.js');
    process.env.APP_BUILDER_MAX_APK_BUILDS_PER_DAY = '1';
    row(db, { slug: 'proj-apk1', user_id: USERS.A.id, status: 'ready' });
    row(db, { slug: 'proj-apk2', user_id: USERS.A.id, status: 'ready' });
    const ap1 = await apk.POST(req(), params('proj-apk1'));
    const ap2 = await apk.POST(req(), params('proj-apk2'));
    check('apk: limit 1 -> second 429, one spawn', ap1.status === 200 && ap2.status === 429 && global.__spawned.length === 1, [ap1, ap2]);
    delete process.env.APP_BUILDER_MAX_APK_BUILDS_PER_DAY;
    process.env.APP_BUILDER_MAX_GLOBAL_APK_BUILDS_PER_DAY = '1';
    row(db, { slug: 'proj-apk3', user_id: USERS.A.id, status: 'ready' });
    const ap3 = await apk.POST(req(), params('proj-apk3'));
    check('M-b: server-wide APK cap -> 429 Korean', ap3.status === 429 && /전체 APK 빌드 한도/.test(ap3.body.error), ap3);
    delete process.env.APP_BUILDER_MAX_GLOBAL_APK_BUILDS_PER_DAY;
    // L-e: asynchronous spawn error
    global.__apkSpawnError = true;
    const apkEvents = events(db, 'apk_build').length;
    const ap4 = await apk.POST(req(), params('proj-apk3'));
    await sleep(100);
    const r4 = db.platform_projects.find((r) => r.slug === 'proj-apk3');
    check('L-e: spawn error -> apk_failed (claim token), usage released, no crash', ap4.status === 200 && r4.status === 'apk_failed' && /could not start/.test(r4.last_error) && events(db, 'apk_build').length === apkEvents, [ap4, r4.status, events(db, 'apk_build').length, apkEvents]);
    global.__apkSpawnError = false;
    check('L-f: APK build counts as stale after 90 minutes', load('lib/generator-runs.js').APK_BUILD_STALE_MS === 90 * 60 * 1000);

    // ---- rename / delete ----
    const one = load('app/api/projects/[slug]/route.js');
    const rn = await one.PATCH(req({ app_name: 'n' }, 'PATCH'), params('proj-other'));
    fs.mkdirSync(dir('proj-other'), { recursive: true });
    const dl = await one.DELETE(req(), params('proj-other'));
    check('key: rename/delete of another user\'s project 404, directory kept', rn.status === 404 && dl.status === 404 && fs.existsSync(dir('proj-other')));
    fs.mkdirSync(dir('proj-q1'), { recursive: true });
    const dOwn = await one.DELETE(req(), params('proj-q1'));
    check('key: delete own project', dOwn.status === 200 && !fs.existsSync(dir('proj-q1')), dOwn);
    // L-a: an APK claim landing between the busy check and the delete
    row(db, { slug: 'proj-race', user_id: USERS.A.id, status: 'ready' });
    fs.mkdirSync(dir('proj-race'), { recursive: true });
    db.beforeDelete = (table) => { if (table === 'platform_projects') db.platform_projects.find((r) => r.slug === 'proj-race').status = 'building_apk'; };
    const dRace = await one.DELETE(req(), params('proj-race'));
    db.beforeDelete = null;
    check('L-a: delete refused when a build was claimed meanwhile, directory kept', dRace.status === 409 && db.platform_projects.some((r) => r.slug === 'proj-race') && fs.existsSync(dir('proj-race')), dRace);
    // a stale build (past 90 min) is expired and the project can be deleted
    const raceRow = db.platform_projects.find((r) => r.slug === 'proj-race');
    raceRow.updated_at = new Date(Date.now() - 91 * 60 * 1000).toISOString();
    const dStale = await one.DELETE(req(), params('proj-race'));
    check('L-a: stale build expired, then deleted', dStale.status === 200 && !fs.existsSync(dir('proj-race')), dStale);
    check('key: no user-session writes at all', userWrites(db).length === 0, userWrites(db));
    check('key: every admin update/delete scoped by user_id', unscopedAdminWrites(db).length === 0, unscopedAdminWrites(db));
  }

  // =============== L3 / M6 / M2 with real child processes ===============
  fresh();
  {
    const runs = load('lib/generator-runs.js');
    const { toUserMessage } = load('lib/user-errors.js');
    global.__fakeRun = null;
    process.env.PROBE_MODE = 'question';
    const r = await runs.runGeneratorScript('freeform-analyze.js', 'proj-real1', 'm', 'U1');
    check('real run: result returned', r.type === 'question', r);
    check('L3: cancel after the run finished -> false', runs.cancelGeneratorRun('proj-real1') === false);

    process.env.PROBE_MODE = 'exit-early';
    const pe = runs.runGeneratorScript('freeform-analyze.js', 'proj-real2', 'm', 'U1');
    await sleep(400); // child exited, grandchild still holds its output open
    const cancelledLate = runs.cancelGeneratorRun('proj-real2');
    const early = await pe.then((v) => v, (e) => e);
    check('L3: exited-but-not-closed child is not reported cancelled', cancelledLate === false && early.type === 'question', [cancelledLate, String(early)]);

    process.env.PROBE_MODE = 'term-slow';
    const ps = runs.runGeneratorScript('freeform-analyze.js', 'proj-real3', 'm', 'U2');
    await sleep(300);
    const t0 = Date.now();
    const n = runs.cancelUserRuns('U2');
    const gone = await runs.waitForUserRuns('U2', 10_000);
    const slow = await ps.then((v) => v, (e) => e);
    check('M2: cancelUserRuns signals, waitForUserRuns waits for the real exit', n === 1 && gone && Date.now() - t0 >= 500 && slow instanceof runs.CancelledError, [n, gone, Date.now() - t0, String(slow)]);

    // The overall limit is clamped to [1, 120] minutes; timers of a minute or
    // more are shortened to 300 ms here and their requested delays recorded.
    const realSetTimeout = globalThis.setTimeout;
    const delays = [];
    globalThis.setTimeout = (fn, ms, ...a) => { if (ms >= 60_000) { delays.push(ms); ms = 300; } return realSetTimeout(fn, ms, ...a); };
    process.env.PROBE_MODE = 'question';
    process.env.APP_BUILDER_GENERATOR_TIMEOUT_MINUTES = '0.01';
    await runs.runGeneratorScript('freeform-analyze.js', 'proj-clamp1', 'm', 'U3');
    process.env.APP_BUILDER_GENERATOR_TIMEOUT_MINUTES = '5000';
    await runs.runGeneratorScript('freeform-analyze.js', 'proj-clamp2', 'm', 'U3');
    delete process.env.APP_BUILDER_GENERATOR_TIMEOUT_MINUTES;
    await runs.runGeneratorScript('freeform-analyze.js', 'proj-clamp3', 'm', 'U3');
    check('L-d: timeout clamped to [1, 120] min, default 20', delays.join(',') === [60_000, 7_200_000, 1_200_000].join(','), delays);
    delays.length = 0;
    process.env.PROBE_MODE = 'hang';
    const ph = runs.runGeneratorScript('freeform-analyze.js', 'proj-real4', 'm', 'U3');
    const to = await ph.then((v) => v, (e) => e);
    check('M6: hung run killed after the overall limit, reported as a timeout failure', to instanceof runs.GeneratorTimeoutError && !(to instanceof runs.CancelledError), String(to));
    check('M6: Korean timeout message', /너무 오래 걸려서 중단했어요/.test(toUserMessage((to.stdout || '') + 'rate limit ' + to.message)));
    check('M6: registry entry gone after timeout', runs.cancelGeneratorRun('proj-real4') === false);

    // M6 through the chat route: slot and lock released
    const db = makeDb(); setup(db, USERS.C);
    row(db, { slug: 'proj-hang', user_id: USERS.C.id });
    const chat = load('app/api/projects/[slug]/chat/route.js');
    const hr = await chat.POST(req({ message: 'x' }), params('proj-hang'));
    const hangRow = db.platform_projects.find((x) => x.slug === 'proj-hang');
    check('M6: chat turn on a hung generator ends with the timeout message, lock released', hr.status === 200 && /너무 오래 걸려서/.test(hr.body.note || '') && hangRow.progress_stage === null, [hr, hangRow.progress_stage]);
    globalThis.setTimeout = realSetTimeout;
    process.env.PROBE_MODE = 'question';
    const hr2 = await chat.POST(req({ message: 'y' }), params('proj-hang'));
    check('M6: user slot free again after the timeout', hr2.status === 200, hr2);

    // L3 through the cancel route
    const cancel = load('app/api/projects/[slug]/cancel/route.js');
    const cr = await cancel.POST(req(), params('proj-hang'));
    check('L3: cancel route answers cancelled:false when nothing runs', cr.status === 200 && cr.body.cancelled === false, cr);
  }

  // =============== account deletion ===============
  fresh();
  {
    const db = makeDb(); setup(db, USERS.A);
    const account = () => load('app/api/account/route.js');
    const del = (body) => account().DELETE(req(body, 'DELETE'));
    row(db, { slug: 'proj-acc1', user_id: USERS.A.id, status: 'ready' });
    row(db, { slug: 'proj-accb', user_id: USERS.B.id });
    fs.mkdirSync(dir('proj-acc1'), { recursive: true });
    fs.mkdirSync(dir('proj-accb'), { recursive: true });

    const wrongPhrase = await del({ confirm: '삭제', password: 'pw' });
    const noPw = await del({ confirm: '계정 삭제' });
    const badPw = await del({ confirm: '계정 삭제', password: 'nope' });
    check('L6: phrase + password required; wrong password 403', wrongPhrase.status === 400 && noPw.status === 400 && badPw.status === 403 && db.deletedUsers.length === 0, [wrongPhrase, noPw, badPw]);
    check('L6: password never logged', !errors.join('\n').includes('nope'));

    // APK in flight -> 409, nothing deleted, marker cleared
    const apkRow = db.platform_projects.find((r) => r.slug === 'proj-acc1');
    apkRow.status = 'building_apk'; apkRow.updated_at = new Date().toISOString();
    const d1 = await del({ confirm: '계정 삭제', password: 'pw' });
    check('account: APK building -> 409, nothing deleted', d1.status === 409 && db.deletedUsers.length === 0 && fs.existsSync(dir('proj-acc1')), d1);
    apkRow.status = 'ready';
    check('L6: the verification session was signed out', db.signOuts >= 1);

    // auth delete failure -> 500, files and tombstone gone
    db.failDelete = true;
    const d2 = await del({ confirm: '계정 삭제', password: 'pw' });
    check('L-b: auth delete error -> 500, files kept, tombstone kept for the sweep', d2.status === 500 && fs.existsSync(dir('proj-acc1')) && fs.existsSync(path.join(TOMBS, `${USERS.A.id}.json`)), d2);
    db.failDelete = false;

    // M2: a turn in flight is waited for; new work is refused meanwhile
    const chat = load('app/api/projects/[slug]/chat/route.js');
    row(db, { slug: 'proj-acc2', user_id: USERS.A.id });
    const held = heldRun();
    const turn = chat.POST(req({ message: 'a' }), params('proj-acc2'));
    await held.started;
    const t0 = Date.now();
    const deleting = del({ confirm: '계정 삭제', password: 'pw' });
    await sleep(300);
    const during = await chat.POST(req({ message: 'b' }), params('proj-acc1'));
    const apkDuring = await load('app/api/projects/[slug]/apk/route.js').POST(req(), params('proj-acc1'));
    const createDuring = await load('app/api/projects/route.js').POST(req({}));
    check('M2: while deleting, chat / APK / create are refused', during.status === 409 && apkDuring.status === 409 && createDuring.status === 409, [during, apkDuring, createDuring]);
    check('M2: user not deleted while the turn runs', db.deletedUsers.length === 0);
    setTimeout(() => held.release(), 1200);
    const d3 = await deleting;
    await turn;
    check('M2: deletion waited for the turn, then succeeded', d3.status === 200 && Date.now() - t0 >= 1100 && db.deletedUsers.includes(USERS.A.id), [d3, Date.now() - t0]);
    check('account: A rows gone, files gone, tombstone gone; B untouched', !db.platform_projects.some((r) => r.user_id === USERS.A.id) && !fs.existsSync(dir('proj-acc1')) && fs.existsSync(dir('proj-accb')) && !fs.existsSync(path.join(TOMBS, `${USERS.A.id}.json`)));
    check('L9: no fallback row delete in the account route', !db.log.some((l) => l.client === 'admin' && l.op === 'delete' && l.table === 'platform_projects' && l.eqs.user_id === USERS.A.id));
  }

  // M4: usage survives deletion and re-registration with the same address
  fresh();
  {
    const db = makeDb(); setup(db, USERS.B);
    process.env.APP_BUILDER_MAX_QUESTIONS_PER_DAY = '1';
    row(db, { slug: 'proj-m4', user_id: USERS.B.id });
    ok(async () => ({ type: 'question', question: 'q?' }));
    const chat = load('app/api/projects/[slug]/chat/route.js');
    const b1 = await chat.POST(req({ message: 'a' }), params('proj-m4'));
    const d = await load('app/api/account/route.js').DELETE(req({ confirm: '계정 삭제', password: 'pw' }, 'DELETE'));
    check('M4: usage kept after deletion without user id', b1.status === 200 && d.status === 200 && events(db).length === 1 && events(db)[0].user_id === null, events(db));
    const reborn = { id: '00000000-0000-4000-8000-0000000000bb', email: 'BOB@mail.com' };
    setup(db, reborn);
    row(db, { slug: 'proj-m4b', user_id: reborn.id });
    const b2 = await chat.POST(req({ message: 'a' }), params('proj-m4b'));
    check('M4: re-registered same address is still at the limit', b2.status === 429, b2);
    delete process.env.APP_BUILDER_MAX_QUESTIONS_PER_DAY;
  }

  // M3: tombstones and the sweep
  fresh();
  {
    const db = makeDb(); setup(db, USERS.C);
    row(db, { slug: 'proj-m3', user_id: USERS.C.id });
    const stuck = path.join(dir('proj-m3'), 'locked');
    fs.mkdirSync(stuck, { recursive: true });
    fs.writeFileSync(path.join(stuck, 'f'), 'x');
    fs.chmodSync(stuck, 0o500); // rmSync fails inside
    const d = await load('app/api/account/route.js').DELETE(req({ confirm: '계정 삭제', password: 'pw' }, 'DELETE'));
    const tomb = path.join(TOMBS, `${USERS.C.id}.json`);
    check('M3: removal failure after deleteUser -> 200, tombstone kept with the slug', d.status === 200 && fs.existsSync(tomb) && JSON.parse(fs.readFileSync(tomb, 'utf8')).slugs.includes('proj-m3'), d);
    fs.chmodSync(stuck, 0o700);
    const { sweepAccountDeletions } = load('lib/account-deletion.js');
    const res = await sweepAccountDeletions(global.__admin);
    check('M3: sweep finishes it', res.finished === 1 && !fs.existsSync(dir('proj-m3')) && !fs.existsSync(tomb), res);
    // a tombstone for a user that still exists is dropped, files kept
    const OLD = new Date(Date.now() - 3600_000).toISOString();
    fs.mkdirSync(TOMBS, { recursive: true });
    fs.writeFileSync(path.join(TOMBS, `${USERS.B.id}.json`), JSON.stringify({ userId: USERS.B.id, slugs: ['proj-keep'], createdAt: OLD }));
    fs.mkdirSync(dir('proj-keep'), { recursive: true });
    // and one for a gone user, swept by the next deletion request of anyone
    const gone = '00000000-0000-4000-8000-0000000000ee';
    fs.writeFileSync(path.join(TOMBS, `${gone}.json`), JSON.stringify({ userId: gone, slugs: ['proj-orphan', '../escape'], createdAt: OLD }));
    fs.mkdirSync(dir('proj-orphan'), { recursive: true });
    fs.mkdirSync(path.join(ROOT, 'escape'), { recursive: true });
    setup(db, USERS.A);
    await load('app/api/account/route.js').DELETE(req({ confirm: '계정 삭제', password: 'wrong' }, 'DELETE'));
    check('L-c: no sweep on a wrong password', fs.existsSync(dir('proj-orphan')) && fs.existsSync(path.join(TOMBS, `${gone}.json`)));
    await load('app/api/account/route.js').DELETE(req({ confirm: '계정 삭제', password: 'pw' }, 'DELETE'));
    check('M3: next deletion request sweeps a gone user\'s tombstone; invalid slugs ignored', !fs.existsSync(dir('proj-orphan')) && fs.existsSync(path.join(ROOT, 'escape')) && !fs.existsSync(path.join(TOMBS, `${gone}.json`)));
    check('M3: tombstone of an existing user dropped, files kept', !fs.existsSync(path.join(TOMBS, `${USERS.B.id}.json`)) && fs.existsSync(dir('proj-keep')));
    // the operator script, same rules
    const script = await import(path.join(PLATFORM, 'scripts/sweep-account-deletions.mjs'));
    fs.writeFileSync(path.join(TOMBS, `${gone}.json`), JSON.stringify({ userId: gone, slugs: ['proj-orphan2'], createdAt: OLD }));
    fs.writeFileSync(path.join(TOMBS, `${USERS.B.id}.json`), JSON.stringify({ userId: USERS.B.id, slugs: ['proj-keep'], createdAt: OLD }));
    fs.mkdirSync(dir('proj-orphan2'), { recursive: true });
    const young = '00000000-0000-4000-8000-0000000000ff';
    fs.writeFileSync(path.join(TOMBS, `${young}.json`), JSON.stringify({ userId: young, slugs: ['proj-young'], createdAt: new Date().toISOString() }));
    fs.mkdirSync(dir('proj-young'), { recursive: true });
    const sres = await script.sweep(global.__admin, script.paths(process.env, CWD), { error() {} });
    check('M3: sweep script finishes / discards like the server', sres.finished === 1 && sres.discarded === 1 && !fs.existsSync(dir('proj-orphan2')) && fs.existsSync(dir('proj-keep')), sres);
    check('L-h: script skips a tombstone younger than 10 minutes', sres.skipped === 1 && fs.existsSync(dir('proj-young')) && fs.existsSync(path.join(TOMBS, `${young}.json`)), sres);
  }

  // =============== model picker ===============
  fresh();
  {
    const db = makeDb(); setup(db, USERS.C);
    global.__fakeRun = null;
    delete process.env.APP_BUILDER_GENERATION_MODEL;
    const models = load('app/api/models/route.js');
    global.__user = userClient(db, null);
    const anon = await models.GET();
    check('models: signed-out -> 401', anon.status === 401, anon);
    global.__user = userClient(db, USERS.C);
    const res = await models.GET();
    const list = res.body.models ?? [];
    const byId = (id) => list.find((m) => m.id === id);
    const FIELDS = ['id', 'provider', 'family', 'familyLabel', 'version', 'sortKey', 'displayName', 'tier', 'selectable', 'available', 'unavailableReason', 'inputUsdPerMTok', 'outputUsdPerMTok', 'maxOutputTokens'];
    check('models: 200 with every field; Claude key missing -> default falls back to the generator default', res.status === 200 && list.length > 0 && list.every((m) => FIELDS.every((f) => f in m)) && res.body.defaultModelId === 'gemini-3.1-pro-preview', res.body);
    check('models: hidden and chat-only models not returned', !byId('gemini-3.8-flash') && !byId('gemini-chat-only'));
    check('models: premium shown locked', byId('claude-fable-5-2')?.available === false && byId('claude-fable-5-2')?.unavailableReason === '상위 요금제 전용');
    check('models: provider key missing -> 준비 중', byId('claude-sonnet-5-5')?.available === false && byId('claude-sonnet-5-5')?.unavailableReason === '준비 중' && byId('gemini-3.1-pro-preview')?.available === true);
    check('models: prices and max output passed through; unknown price is null', byId('claude-sonnet-5-5').inputUsdPerMTok === 2 && byId('claude-sonnet-5-5').outputUsdPerMTok === 10 &&
      byId('claude-sonnet-5-5').maxOutputTokens === 128000 && byId('gemini-3.1-pro-preview').inputUsdPerMTok === null && byId('gemini-3.1-pro-preview').outputUsdPerMTok === null &&
      byId('gemini-3.1-pro-preview').maxOutputTokens === 65536 && !('costHint' in byId('claude-sonnet-5-5')), [byId('claude-sonnet-5-5'), byId('gemini-3.1-pro-preview')]);

    // refused before any lock or claim
    row(db, { slug: 'proj-mp1', user_id: USERS.C.id });
    let ran = 0;
    global.__fakeRun = async () => { ran++; return { type: 'question', question: 'q?' }; };
    let chat = load('app/api/projects/[slug]/chat/route.js');
    const n0 = db.log.length;
    const bad = [];
    for (const [model, re] of [['nope-model', /찾을 수 없어요/], ['gemini-3.8-flash', /찾을 수 없어요/], ['gemini-chat-only', /찾을 수 없어요/],
      ['claude-fable-5-2', /상위 요금제/], ['claude-sonnet-5-5', /준비 중/], [42, /찾을 수 없어요/]]) {
      const r = await chat.POST(req({ message: 'x', model }), params('proj-mp1'));
      if (r.status !== 400 || !re.test(r.body.error)) bad.push([model, r]);
    }
    check('chat: unknown / hidden / wrong role / premium / key-missing model -> 400 Korean', bad.length === 0, bad);
    check('chat: refused before any lock, claim or generator run', ran === 0 && db.log.slice(n0).every((l) => l.op === 'select') && events(db).length === 0, db.log.slice(n0));

    // a valid model reaches the generator and its grandchild; recorded and named
    global.__fakeRun = null;
    process.env.PROBE_MODE = 'echo-model';
    process.env.PROBE_SERVED = 'gemini-3.1-pro-preview';
    const ok1 = await chat.POST(req({ message: 'x', model: 'gemini-3.1-flash-lite' }), params('proj-mp1'));
    const mp1 = db.platform_projects.find((r) => r.slug === 'proj-mp1');
    check('chat: chosen model reaches the child and the grandchild', ok1.status === 200 && mp1.spec?.description === 'gemini-3.1-flash-lite|gemini-3.1-flash-lite', [ok1, mp1.spec]);
    check('chat: stored as the project model', mp1.generation_model === 'gemini-3.1-flash-lite');
    check('chat: served model named, with the requested one when they differ', ok1.body.model === 'Gemini 3.1 Pro Preview (Gemini 3.1 Flash Lite 대신 응답)' && mp1.messages.at(-1).model === ok1.body.model, [ok1.body, mp1.messages.at(-1)]);
    delete process.env.PROBE_SERVED;
    row(db, { slug: 'proj-mp2', user_id: USERS.C.id });
    const def = await chat.POST(req({ message: 'x' }), params('proj-mp2'));
    const mp2 = db.platform_projects.find((r) => r.slug === 'proj-mp2');
    check('chat: no model sent, Claude key missing -> generator default, nothing stored', def.status === 200 && mp2.spec?.description === 'none|none' && mp2.generation_model === undefined && def.body.model === 'none', [def.body, mp2.spec]);

    // Claude key configured: the platform default (Sonnet 5.5) is passed like a
    // choice when none is sent, shown as the default, and not stored.
    process.env.PROBE_CATALOG_KEYS = 'all';
    fresh();
    {
      const allModels = await load('app/api/models/route.js').GET();
      check('models: Claude key set -> default is claude-sonnet-5-5', allModels.body.defaultModelId === 'claude-sonnet-5-5', allModels.body.defaultModelId);
      const chatAll = load('app/api/projects/[slug]/chat/route.js');
      row(db, { slug: 'proj-mp5', user_id: USERS.C.id });
      const d5 = await chatAll.POST(req({ message: 'x' }), params('proj-mp5'));
      const mp5 = db.platform_projects.find((r) => r.slug === 'proj-mp5');
      check('chat: no model sent, Claude key set -> claude-sonnet-5-5 reaches child and grandchild, not stored', d5.status === 200 &&
        mp5.spec?.description === 'claude-sonnet-5-5|claude-sonnet-5-5' && mp5.generation_model === undefined && d5.body.model === 'Claude Sonnet 5.5', [d5.body, mp5.spec, mp5.generation_model]);
      row(db, { slug: 'proj-mp6', user_id: USERS.C.id });
      const d6 = await chatAll.POST(req({ message: 'x', model: 'claude-haiku-5-5' }), params('proj-mp6'));
      const mp6 = db.platform_projects.find((r) => r.slug === 'proj-mp6');
      check('chat: explicit choice still wins over the default and is stored', d6.status === 200 && mp6.spec?.description === 'claude-haiku-5-5|claude-haiku-5-5' && mp6.generation_model === 'claude-haiku-5-5', [d6.body, mp6.spec]);
    }
    delete process.env.PROBE_CATALOG_KEYS;
    fresh();
    chat = load('app/api/projects/[slug]/chat/route.js');

    // column not there yet: tolerated, warned once, not retried
    db.noModelColumn = true; warns.length = 0;
    row(db, { slug: 'proj-mp3', user_id: USERS.C.id });
    row(db, { slug: 'proj-mp4', user_id: USERS.C.id });
    const m3 = await chat.POST(req({ message: 'x', model: 'gemini-3.1-pro-preview' }), params('proj-mp3'));
    const before = db.log.length;
    const m4 = await chat.POST(req({ message: 'x', model: 'gemini-3.1-pro-preview' }), params('proj-mp4'));
    check('chat: missing generation_model column tolerated, one warning, no retry', m3.status === 200 && m4.status === 200 &&
      warns.filter((w) => w.includes('generation_model is not available')).length === 1 &&
      db.platform_projects.find((r) => r.slug === 'proj-mp4').spec?.description.startsWith('gemini-3.1-pro-preview') &&
      db.log.slice(before).filter((l) => l.op === 'update').length >= 1, [m3.body, m4.body, warns]);
    process.env.PROBE_MODE = 'question';
  }

  // The real generator catalogue, through the same mapping (nothing printed).
  {
    const { toPicker } = load('lib/model-catalog.js');
    const { execFileSync } = await import('node:child_process');
    const raw = JSON.parse(execFileSync(process.execPath, ['scripts/print-model-catalog.js'], { cwd: path.join(PLATFORM, '..', 'generator'), encoding: 'utf8' }));
    const picker = toPicker(raw);
    const fable = picker.models.find((m) => m.family === 'fable');
    check('real catalogue: script shape (keys are booleans, models carry the fields the platform reads)',
      typeof raw.keys?.claude === 'boolean' && typeof raw.keys?.gemini === 'boolean' && raw.effectiveDefaults && Array.isArray(raw.models) &&
      raw.models.every((m) => ['id', 'provider', 'family', 'version', 'displayName', 'roles', 'outputUsdPerMTok', 'tier', 'status', 'selectable'].every((f) => f in m)));
    check('real catalogue: Fable listed and locked; no hidden standard model shown; Claude and Gemini both present',
      fable && !fable.available && fable.unavailableReason === '상위 요금제 전용' &&
      picker.models.every((m) => raw.models.find((r) => r.id === m.id).status === 'available' || m.tier === 'premium') &&
      picker.models.some((m) => m.provider === 'claude') && picker.models.some((m) => m.provider === 'gemini'));
  }

  // M2 timeout: a turn that never finishes -> 409 after 45 s, nothing deleted, marker cleared
  fresh();
  {
    const db = makeDb(); setup(db, USERS.B);
    row(db, { slug: 'proj-stuck', user_id: USERS.B.id });
    fs.mkdirSync(dir('proj-stuck'), { recursive: true });
    const held = heldRun();
    const chat = load('app/api/projects/[slug]/chat/route.js');
    const turn = chat.POST(req({ message: 'a' }), params('proj-stuck'));
    await held.started;
    const t0 = Date.now();
    const d = await load('app/api/account/route.js').DELETE(req({ confirm: '계정 삭제', password: 'pw' }, 'DELETE'));
    check('M2: work that does not stop -> 409 after the wait, nothing deleted', d.status === 409 && Date.now() - t0 >= 44_000 && db.deletedUsers.length === 0 && fs.existsSync(dir('proj-stuck')), [d, Date.now() - t0]);
    held.release();
    await turn;
    ok(async () => ({ type: 'question', question: 'q?' }));
    const again = await chat.POST(req({ message: 'b' }), params('proj-stuck'));
    check('M2: account unblocked after the 409', again.status === 200, again);
  }

  // =============== device link (lib/device-link.ts, /device routes) ===============
  {
    const CONTRACT = { fields: [
      { name: 'status', type: 'string', meaning: '판정', values: ['normal', 'warning', 'danger'], example: 'normal' },
      { name: 'confidence', type: 'number', meaning: '확신도', example: 0.97 },
      { name: 'window_id', type: 'integer', meaning: '구간 번호' },
    ], accounts: false, staleAfterSeconds: 15 };
    const infos = [];
    const realInfo = console.info;
    console.info = (...a) => infos.push(a.join(' '));
    const secretsIn = (text) => [DEVICE_KEY, DEVICE_CODE, DEVICE_CODE.replace(/-/g, ''), DEVICE_KEY.split('').reverse().join('')].filter((x) => text.includes(x));
    const built = { type: 'freeform_discovery_complete', generateOk: true, note: 'built', appName: 'Sensor', description: 'd', requirementState: {}, deviceFeed: { contract: CONTRACT } };
    const dev = (slug) => ({ params: Promise.resolve({ slug }) });
    const act = (slug, action) => ({ params: Promise.resolve({ slug, action }) });
    const rawReq = (text) => new Request('http://x/', { method: 'POST', body: text, headers: { 'content-type': 'application/json' } });

    fresh();
    resetDevice();
    const db = makeDb(); setup(db, USERS.A);
    warns.length = 0; errors.length = 0;
    row(db, { slug: 'proj-dev1', user_id: USERS.A.id });
    ok(async () => built);
    const chat = load('app/api/projects/[slug]/chat/route.js');
    const b1 = await chat.POST(req({ message: 'esp32 앱' }), params('proj-dev1'));
    const r1 = db.platform_projects.find((r) => r.slug === 'proj-dev1');
    const calls1 = deviceCalls();
    check('device: finished build provisions one device and returns key + code + guide once', b1.status === 200 && b1.body.device?.issued?.deviceKey === DEVICE_KEY &&
      b1.body.device.issued.claimCode === DEVICE_CODE && b1.body.device.issued.guide?.sketch.includes(DEVICE_KEY) && b1.body.deviceFeed?.contract?.fields?.length === 3, b1.body);
    check('device: contract, provisionedAt, push address and rules kept in spec.deviceFeed', r1.spec?.deviceFeed?.contract?.fields?.length === 3 && !!r1.spec.deviceFeed.provisionedAt &&
      r1.spec.deviceFeed.pushUrl?.startsWith('https://') && r1.spec.deviceFeed.payloadRules?.length === 1, r1.spec);
    check('device: provision with a 24 h code, key passed to guide through env only', calls1.map((c) => c.cmd).join(',') === 'provision,guide' &&
      calls1[0].rest.includes('--code-ttl-hours=24') && calls1[0].key === null && calls1[1].key === DEVICE_KEY && calls1.every((c) => secretsIn(c.rest.join(' ')).length === 0), calls1);
    check('device: key and code never stored in the platform database', secretsIn(JSON.stringify(db)).length === 0);
    check('device: the device-admin child gets no platform secret in its environment', calls1.every((c) => Array.isArray(c.leaked) && c.leaked.length === 0), calls1.map((c) => c.leaked));

    // status
    let status = load('app/api/projects/[slug]/device/route.js');
    const st = await status.GET(req(undefined, 'GET'), dev('proj-dev1'));
    check('device: status answers counts, phones and code expiry, no secret', st.status === 200 && st.body.available === true && st.body.device?.todayCount === 7 &&
      st.body.device.viewerCount === 2 && st.body.device.claimCodeActive === true && secretsIn(JSON.stringify(st.body)).length === 0 && st.body.feed?.contract, st.body);
    check('device: "last received" is the device\'s own push only (lastSeenAt), never the state row a test also writes', st.body.device.lastSeenAt === null &&
      !('stateUpdatedAt' in st.body.device) && st.body.lastTestAt === null, st.body);
    // many open panels polling one project: one device-admin process
    resetDevice();
    fresh();
    status = load('app/api/projects/[slug]/device/route.js');
    const many = await Promise.all(Array.from({ length: 8 }, () => status.GET(req(undefined, 'GET'), dev('proj-dev1'))));
    check('device: 8 concurrent status polls of one project -> one status process (shared answer)', many.every((r) => r.status === 200 && r.body.device?.todayCount === 7) &&
      deviceCalls().filter((c) => c.cmd === 'status').length === 1, deviceCalls());

    // ownership and gates: no CLI call for any of them
    let action = load('app/api/projects/[slug]/device/[action]/route.js');
    resetDevice();
    global.__user = userClient(db, USERS.B);
    const other = await status.GET(req(undefined, 'GET'), dev('proj-dev1'));
    const otherPost = await action.POST(req({ payload: { status: 'danger' } }), act('proj-dev1', 'send-test'));
    global.__user = userClient(db, null);
    const anon = await status.GET(req(undefined, 'GET'), dev('proj-dev1'));
    global.__user = userClient(db, USERS.A);
    const badSlug = await status.GET(req(undefined, 'GET'), dev('../x'));
    row(db, { slug: 'proj-nofeed', user_id: USERS.A.id, status: 'ready', spec: { mode: 'freeform' } });
    const noFeed = await status.GET(req(undefined, 'GET'), dev('proj-nofeed'));
    check('device: other user 404, signed out 401, bad slug 400, no feed 404 - and no device-admin call', other.status === 404 && otherPost.status === 404 &&
      anon.status === 401 && badSlug.status === 400 && noFeed.status === 404 && noFeed.body.noFeed === true && deviceCalls().length === 0, [other, otherPost, anon, badSlug, noFeed]);

    // validation (each request counts against the per-user budget, so the
    // module state is reloaded between groups)
    const reload = () => { fresh(); status = load('app/api/projects/[slug]/device/route.js'); action = load('app/api/projects/[slug]/device/[action]/route.js'); };
    const bad = [];
    const expect400 = async (name, r) => { const res = await r; if (res.status !== 400) bad.push([name, res]); };
    await expect400('rotate-key without confirm', action.POST(req({}), act('proj-dev1', 'rotate-key')));
    await expect400('disconnect without confirm', action.POST(req({ disconnectAll: true }), act('proj-dev1', 'rotate-code')));
    await expect400('disconnect not boolean', action.POST(req({ disconnectAll: 'yes', confirm: true }), act('proj-dev1', 'rotate-code')));
    await expect400('not json', action.POST(rawReq('{nope'), act('proj-dev1', 'send-test')));
    await expect400('array body', action.POST(rawReq('[1]'), act('proj-dev1', 'send-test')));
    await expect400('huge body', action.POST(rawReq(JSON.stringify({ payload: { status: 'x'.repeat(9000) } })), act('proj-dev1', 'send-test')));
    reload();
    for (const [name, payload] of [
      ['unknown field', { status: 'normal', hacked: 1 }], ['wrong type', { confidence: 'high' }], ['not in values', { status: 'boom' }],
      ['integer with fraction', { window_id: 1.5 }], ['too large number', { confidence: 1e16 }], ['too small number', { confidence: 1e-16 }],
      ['empty', {}], ['array', [1]], ['missing', undefined],
    ]) await expect400(name, action.POST(req({ payload }), act('proj-dev1', 'send-test')));
    const unknownAction = await action.POST(req({}), act('proj-dev1', 'revoke'));
    check('device: invalid requests -> 400 (unknown action 404), no device-admin call', bad.length === 0 && unknownAction.status === 404 && deviceCalls().length === 0, bad.map(([n, r]) => [n, r.status, r.body]));

    // actions (fresh module state: the request budget above is spent)
    reload();
    resetDevice();
    const rk = await action.POST(req({ confirm: true }), act('proj-dev1', 'rotate-key'));
    const newKey = DEVICE_KEY.split('').reverse().join('');
    const rc = await action.POST(req({}), act('proj-dev1', 'rotate-code'));
    const dc = await action.POST(req({ disconnectAll: true, confirm: true }), act('proj-dev1', 'rotate-code'));
    const stt = await action.POST(req({ payload: { status: 'danger', confidence: 0.5, window_id: 3 } }), act('proj-dev1', 'send-test'));
    const calls2 = deviceCalls();
    check('device: rotate-key returns the new key and guide; guide gets it via env', rk.status === 200 && rk.body.issued?.deviceKey === newKey && rk.body.issued.guide?.sketch.includes(newKey) &&
      calls2[1]?.cmd === 'guide' && calls2[1].key === newKey, [rk.body, calls2.slice(0, 2)]);
    check('device: rotate-code (24 h) and disconnect-all (--clear-viewers, confirmed)', rc.status === 200 && rc.body.issued?.claimCode === 'ZZZZ-YYYYY-XXXX' && dc.status === 200 && dc.body.viewersRemoved === 2 &&
      calls2[2]?.rest.join(' ') === 'proj-dev1 --code-ttl-hours=24' && calls2[3]?.rest.includes('--clear-viewers'), [rc.body, dc.body, calls2]);
    check('device: send-test passes the checked payload, without any key', stt.status === 200 && calls2[4]?.cmd === 'send-test' && calls2[4].key === null &&
      JSON.parse(calls2[4].rest[1]).status === 'danger', [stt, calls2[4]]);
    const afterTest = await status.GET(req(undefined, 'GET'), dev('proj-dev1'));
    check('device: a test value is recorded apart (lastTestAt) and the cached status is dropped after it', !!db.platform_projects.find((r) => r.slug === 'proj-dev1').spec.deviceFeed.lastTestAt &&
      afterTest.body.lastTestAt === '2026-12-06T00:00:01Z' && afterTest.body.device?.lastSeenAt === null && deviceCalls().filter((c) => c.cmd === 'status').length === 1, [afterTest.body, deviceCalls().map((c) => c.cmd)]);
    check('device: no secret in any server log', secretsIn([...warns, ...errors, ...infos].join('\n')).length === 0, [warns, errors]);
    check('device: no secret stored after the actions', secretsIn(JSON.stringify(db)).length === 0);

    // missing tables: everything degrades to "not available yet"
    reload();
    resetDevice({ all: 'missing' });
    row(db, { slug: 'proj-dev2', user_id: USERS.A.id });
    const b2 = await chat.POST(req({ message: 'esp32 앱' }), params('proj-dev2'));
    const r2 = db.platform_projects.find((r) => r.slug === 'proj-dev2');
    const st2 = await status.GET(req(undefined, 'GET'), dev('proj-dev2'));
    const send2 = await action.POST(req({ payload: { status: 'normal' } }), act('proj-dev2', 'send-test'));
    const prov2 = await action.POST(req({}), act('proj-dev2', 'provision'));
    check('device: tables missing -> build still succeeds, device marked unavailable, contract kept', b2.status === 200 && b2.body.generateOk === true &&
      b2.body.device?.issue === 'unavailable' && r2.status === 'ready' && r2.spec?.deviceFeed?.contract && !r2.spec.deviceFeed.provisionedAt, [b2.body, r2.spec]);
    check('device: tables missing -> status 200 "아직 사용할 수 없어요" with a plain reason, actions 503 with the same words', st2.status === 200 && st2.body.available === false &&
      /아직 사용할 수 없어요/.test(st2.body.message) && /저장소/.test(st2.body.reason) && send2.status === 503 && /아직 사용할 수 없어요/.test(send2.body.error) && prov2.status === 503, [st2.body, send2, prov2]);
    check('device: provisioning that never created anything leaves no "may have a device" mark', !r2.spec.deviceFeed.provisionStartedAt &&
      !db.platform_projects.find((r) => r.slug === 'proj-dev2').spec.deviceFeed.provisionStartedAt, r2.spec);
    reload();
    resetDevice({ all: 'config' });
    const st3 = await status.GET(req(undefined, 'GET'), dev('proj-dev2'));
    check('device: apps database not configured -> status shows unavailable with its own reason', st3.status === 200 && st3.body.available === false && /설정/.test(st3.body.reason), st3.body);
    // the address and rules come back without any key (device-admin info)
    reload();
    resetDevice({ status: 'missing' });
    const st4 = await status.GET(req(undefined, 'GET'), dev('proj-dev2'));
    const infoCall = deviceCalls().find((c) => c.cmd === 'info');
    check('device: no address recorded -> keyless info fills address and rules, recorded once', st4.body.feed?.pushUrl?.startsWith('https://') && st4.body.feed.payloadRules?.length === 1 &&
      infoCall?.key === null && db.platform_projects.find((r) => r.slug === 'proj-dev2').spec.deviceFeed.pushUrl?.startsWith('https://'), [st4.body, deviceCalls()]);

    // provision later (tables now there), device cap, existing device
    resetDevice();
    const prov3 = await action.POST(req({}), act('proj-dev2', 'provision'));
    check('device: provision from the panel issues key + code once, records provisionedAt', prov3.status === 200 && prov3.body.issued?.deviceKey === DEVICE_KEY &&
      !!db.platform_projects.find((r) => r.slug === 'proj-dev2').spec.deviceFeed.provisionedAt && secretsIn(JSON.stringify(db)).length === 0, prov3.body);
    process.env.APP_BUILDER_MAX_DEVICES_PER_USER = '2';
    row(db, { slug: 'proj-dev3', user_id: USERS.A.id, status: 'ready', spec: { mode: 'freeform', deviceFeed: { contract: CONTRACT } } });
    resetDevice();
    const cap = await action.POST(req({}), act('proj-dev3', 'provision'));
    check('device: per-user device cap -> 409, nothing provisioned', cap.status === 409 && cap.body.reason === 'cap' && /2대까지/.test(cap.body.error) && deviceCalls().length === 0, [cap, deviceCalls()]);
    process.env.APP_BUILDER_MAX_DEVICES_PER_USER = '5';
    resetDevice({ provision: 'exists' });
    const ex = await action.POST(req({}), act('proj-dev3', 'provision'));
    check('device: existing device -> 409 "이미 등록", provisionedAt recorded', ex.status === 409 && ex.body.reason === 'exists' &&
      !!db.platform_projects.find((r) => r.slug === 'proj-dev3').spec.deviceFeed.provisionedAt, ex);
    delete process.env.APP_BUILDER_MAX_DEVICES_PER_USER;

    // rate limit (fresh module state): 10 actions a minute, then 429
    fresh();
    resetDevice();
    const action2 = load('app/api/projects/[slug]/device/[action]/route.js');
    const codes = [];
    for (let i = 0; i < 11; i++) codes.push((await action2.POST(req({ payload: { status: 'normal' } }), act('proj-dev1', 'send-test'))).status);
    check('device: 11th action within a minute -> 429', codes.slice(0, 10).every((c) => c === 200) && codes[10] === 429 && deviceCalls().length === 10, codes);

    // project deletion removes the app's devices
    const one = load('app/api/projects/[slug]/route.js');
    resetDevice({ remove: 'fail' });
    const del1 = await one.DELETE(req(), params('proj-dev1'));
    check('device: delete with a device feed and a failing remove -> 503, project kept', del1.status === 503 && db.platform_projects.some((r) => r.slug === 'proj-dev1'), del1);
    // removal is strict: only "tables / schema do not exist" counts as nothing to remove
    const strict = [];
    for (const mode of ['config', 'denied']) {
      resetDevice({ remove: mode });
      strict.push([mode, (await one.DELETE(req(), params('proj-dev1'))).status]);
    }
    process.env.APP_BUILDER_DEVICE_TIMEOUT_MS = '1500';
    resetDevice({ remove: 'hang' });
    strict.push(['timeout', (await one.DELETE(req(), params('proj-dev1'))).status]);
    delete process.env.APP_BUILDER_DEVICE_TIMEOUT_MS;
    check('device: remove failing with config / permission denied (42501) / a CLI timeout -> 503, project kept', strict.every(([, c]) => c === 503) &&
      db.platform_projects.some((r) => r.slug === 'proj-dev1'), strict);
    resetDevice();
    const del2 = await one.DELETE(req(), params('proj-dev1'));
    check('device: project deletion calls remove <slug> before deleting', del2.status === 200 && deviceCalls()[0]?.cmd === 'remove' && deviceCalls()[0].rest[0] === 'proj-dev1' &&
      !db.platform_projects.some((r) => r.slug === 'proj-dev1'), [del2, deviceCalls()]);
    resetDevice({ remove: 'missing' });
    const del3 = await one.DELETE(req(), params('proj-dev2'));
    resetDevice({ remove: 'fail' });
    const del4 = await one.DELETE(req(), params('proj-nofeed'));
    check('device: tables missing -> deletion proceeds; an app that never provisioned is deleted without any device-admin call', del3.status === 200 && del4.status === 200 &&
      !db.platform_projects.some((r) => r.slug === 'proj-dev2' || r.slug === 'proj-nofeed') && deviceCalls().length === 0, [del3, del4, deviceCalls()]);

    // account deletion removes every project's devices; a failure keeps the tombstone
    fresh();
    resetDevice();
    const adb = makeDb(); setup(adb, USERS.C);
    const provisioned = (extra = {}) => ({ mode: 'freeform', deviceFeed: { contract: CONTRACT, provisionedAt: '2026-12-06T00:00:00Z', ...extra } });
    row(adb, { slug: 'proj-acd1', user_id: USERS.C.id, status: 'ready', spec: provisioned() });
    row(adb, { slug: 'proj-acd2', user_id: USERS.C.id, status: 'ready', spec: { mode: 'freeform', deviceFeed: { contract: CONTRACT, provisionStartedAt: '2026-12-06T00:00:00Z' } } });
    row(adb, { slug: 'proj-acd3', user_id: USERS.C.id, status: 'ready', spec: { mode: 'freeform', deviceFeed: { contract: CONTRACT } } });
    row(adb, { slug: 'proj-acd4', user_id: USERS.C.id, status: 'ready' });
    resetDevice({ remove: 'slow' });
    const adStart = Date.now();
    const ad = await load('app/api/account/route.js').DELETE(req({ confirm: '계정 삭제', password: 'pw' }, 'DELETE'));
    const adMs = Date.now() - adStart;
    const removed = deviceCalls().filter((c) => c.cmd === 'remove').map((c) => c.rest[0]).sort();
    check('device: account deletion removes the devices of every project that may hold one (and only those)', ad.status === 200 && removed.join(',') === 'proj-acd1,proj-acd2' &&
      !fs.existsSync(path.join(TOMBS, `${USERS.C.id}.json`)), [ad, removed]);
    check('device: account deletion removes devices in parallel (2 slow removals < 2 x 700 ms)', adMs < 1350, adMs);
    fresh();
    resetDevice({ remove: 'config' });
    const bdb = makeDb(); setup(bdb, USERS.B);
    row(bdb, { slug: 'proj-bcd1', user_id: USERS.B.id, status: 'ready', spec: provisioned() });
    const bd = await load('app/api/account/route.js').DELETE(req({ confirm: '계정 삭제', password: 'pw' }, 'DELETE'));
    const tomb = path.join(TOMBS, `${USERS.B.id}.json`);
    check('device: account deletion with remove failing on config keeps the tombstone for the sweep', bd.status === 200 && fs.existsSync(tomb) &&
      JSON.parse(fs.readFileSync(tomb, 'utf8')).deviceSlugs?.join(',') === 'proj-bcd1', bd);
    resetDevice();
    const { sweepAccountDeletions } = load('lib/account-deletion.js');
    const sw = await sweepAccountDeletions(adminClient(bdb));
    check('device: the sweep retries the device removal and then drops the tombstone', sw.finished === 1 && !fs.existsSync(tomb) &&
      deviceCalls().some((c) => c.cmd === 'remove' && c.rest[0] === 'proj-bcd1'), [sw, deviceCalls()]);
    // the operator script: same strict rule, same allow-listed environment
    const sweepScript = await import(path.join(PLATFORM, 'scripts/sweep-account-deletions.mjs'));
    const sp = sweepScript.paths(process.env, CWD);
    const scriptRule = {};
    for (const mode of ['ok', 'missing', 'config', 'denied', 'fail']) {
      resetDevice({ remove: mode });
      scriptRule[mode] = sweepScript.removeDevices('proj-x', sp);
    }
    resetDevice();
    sweepScript.removeDevices('proj-x', sp);
    check('device: sweep script removal is strict (only ok / tables missing count) and passes no platform secret', scriptRule.ok === true && scriptRule.missing === true &&
      scriptRule.config === false && scriptRule.denied === false && scriptRule.fail === false && deviceCalls()[0]?.leaked?.length === 0, [scriptRule, deviceCalls()]);

    // ---- process pool: status polls cannot starve provisioning or deletion
    fresh();
    resetDevice();
    const qdb = makeDb(); setup(qdb, USERS.C);
    for (let i = 1; i <= 6; i++) row(qdb, { slug: `proj-q${i}`, user_id: USERS.C.id, status: 'ready', spec: provisioned({ pushUrl: 'https://apps.example.supabase.co/rest/v1/rpc/app_builder_device_push' }) });
    row(qdb, { slug: 'proj-qnew', user_id: USERS.C.id, status: 'ready', spec: { mode: 'freeform', deviceFeed: { contract: CONTRACT, pushUrl: 'https://apps.example.supabase.co/rest/v1/rpc/app_builder_device_push' } } });
    process.env.APP_BUILDER_MAX_DEVICES_PER_USER = '20';
    resetDevice({ status: 'slow' });
    const qStatus = load('app/api/projects/[slug]/device/route.js');
    const qAction = load('app/api/projects/[slug]/device/[action]/route.js');
    const polls = Array.from({ length: 6 }, (_, i) => qStatus.GET(req(undefined, 'GET'), dev(`proj-q${i + 1}`)));
    await new Promise((r) => setTimeout(r, 50));
    const provQ = await qAction.POST(req({}), act('proj-qnew', 'provision'));
    const pollRes = await Promise.all(polls);
    const order = deviceCalls().map((c) => c.cmd);
    check('device: 6 slow status polls on 6 projects + a provision -> provision runs at once on the reserved slot, every poll still answers',
      provQ.status === 200 && order.indexOf('provision') >= 0 && order.indexOf('provision') <= 3 && pollRes.every((r) => r.status === 200), [provQ.body, order, pollRes.map((r) => r.status)]);
    // every slot taken by slow high-priority work: the next one waits instead of failing with "busy"
    fresh();
    resetDevice({ 'rotate-code': 'slow' });
    const qAction2 = load('app/api/projects/[slug]/device/[action]/route.js');
    const burst = await Promise.all(Array.from({ length: 6 }, (_, i) => qAction2.POST(req({}), act(`proj-q${i + 1}`, 'rotate-code'))));
    check('device: 6 slow actions with 4 process slots -> all succeed (queued, not 429 busy)', burst.every((r) => r.status === 200), burst.map((r) => [r.status, r.body.error]));
    // a deletion while slow polls fill the low-priority slots
    fresh();
    resetDevice({ status: 'slow' });
    const qStatus3 = load('app/api/projects/[slug]/device/route.js');
    const polls3 = Array.from({ length: 5 }, (_, i) => qStatus3.GET(req(undefined, 'GET'), dev(`proj-q${i + 1}`)));
    await new Promise((r) => setTimeout(r, 50));
    const delQ = await load('app/api/projects/[slug]/route.js').DELETE(req(), params('proj-q6'));
    await Promise.all(polls3);
    check('device: project deletion during slow status polls is not refused', delQ.status === 200 && !qdb.platform_projects.some((r) => r.slug === 'proj-q6'), delQ);

    // ---- device cap: parallel provisions cannot both pass; an unrecorded outcome is asked of the apps database
    fresh();
    resetDevice({ provision: 'slow' });
    const cdb = makeDb(); setup(cdb, USERS.C);
    process.env.APP_BUILDER_MAX_DEVICES_PER_USER = '1';
    row(cdb, { slug: 'proj-c1', user_id: USERS.C.id, status: 'ready', spec: { mode: 'freeform', deviceFeed: { contract: CONTRACT } } });
    row(cdb, { slug: 'proj-c2', user_id: USERS.C.id, status: 'ready', spec: { mode: 'freeform', deviceFeed: { contract: CONTRACT } } });
    const cAction = load('app/api/projects/[slug]/device/[action]/route.js');
    const race = await Promise.all([cAction.POST(req({}), act('proj-c1', 'provision')), cAction.POST(req({}), act('proj-c2', 'provision'))]);
    const raceCodes = race.map((r) => r.status).sort().join(',');
    check('device: two parallel provisions with room for one -> one 200, one 409 cap', raceCodes === '200,409' && deviceCalls().filter((c) => c.cmd === 'provision').length === 1, [race.map((r) => r.body), deviceCalls()]);
    fresh();
    resetDevice();
    const ldb = makeDb(); setup(ldb, USERS.C);
    row(ldb, { slug: 'proj-l1', user_id: USERS.C.id, status: 'ready', spec: { mode: 'freeform', deviceFeed: { contract: CONTRACT, provisionStartedAt: '2026-12-06T00:00:00Z' } } });
    row(ldb, { slug: 'proj-l2', user_id: USERS.C.id, status: 'ready', spec: { mode: 'freeform', deviceFeed: { contract: CONTRACT } } });
    const lAction = load('app/api/projects/[slug]/device/[action]/route.js');
    const lost = await lAction.POST(req({}), act('proj-l2', 'provision'));
    check('device: a provisioning whose outcome was never recorded is counted from the apps database (cap holds) and recorded',
      lost.status === 409 && lost.body.reason === 'cap' && deviceCalls().map((c) => c.cmd).join(',') === 'status' &&
      !!ldb.platform_projects.find((r) => r.slug === 'proj-l1').spec.deviceFeed.provisionedAt, [lost.body, deviceCalls()]);
    fresh();
    resetDevice({ status: 'empty' });
    const ldb2 = makeDb(); setup(ldb2, USERS.C);
    row(ldb2, { slug: 'proj-l3', user_id: USERS.C.id, status: 'ready', spec: { mode: 'freeform', deviceFeed: { contract: CONTRACT, provisionStartedAt: '2026-12-06T00:00:00Z' } } });
    row(ldb2, { slug: 'proj-l4', user_id: USERS.C.id, status: 'ready', spec: { mode: 'freeform', deviceFeed: { contract: CONTRACT } } });
    const free = await load('app/api/projects/[slug]/device/[action]/route.js').POST(req({}), act('proj-l4', 'provision'));
    check('device: ... and one the apps database says has no device does not count (mark cleared)', free.status === 200 &&
      !ldb2.platform_projects.find((r) => r.slug === 'proj-l3').spec.deviceFeed.provisionStartedAt, [free.body, deviceCalls()]);
    // provision timing out: the device may exist, so the mark stays and deletion stays strict
    fresh();
    process.env.APP_BUILDER_DEVICE_TIMEOUT_MS = '1500';
    resetDevice({ provision: 'hang' });
    const tdb = makeDb(); setup(tdb, USERS.C);
    row(tdb, { slug: 'proj-t1', user_id: USERS.C.id, status: 'ready', spec: { mode: 'freeform', deviceFeed: { contract: CONTRACT } } });
    const tout = await load('app/api/projects/[slug]/device/[action]/route.js').POST(req({}), act('proj-t1', 'provision'));
    delete process.env.APP_BUILDER_DEVICE_TIMEOUT_MS;
    check('device: provision timing out -> 502, provisionStartedAt kept (a device may exist)', tout.status === 502 &&
      !!tdb.platform_projects.find((r) => r.slug === 'proj-t1').spec.deviceFeed.provisionStartedAt, [tout.body, tdb.platform_projects.find((r) => r.slug === 'proj-t1').spec]);
    delete process.env.APP_BUILDER_MAX_DEVICES_PER_USER;

    // ---- a rebuild without a contract keeps a feed whose device may exist
    fresh();
    resetDevice();
    const rdb = makeDb(); setup(rdb, USERS.C);
    row(rdb, { slug: 'proj-r1', user_id: USERS.C.id, spec: provisioned() });
    ok(async () => ({ ...built, deviceFeed: null }));
    await load('app/api/projects/[slug]/chat/route.js').POST(req({ message: '다시' }), params('proj-r1'));
    check('device: a rebuild without a device contract keeps the recorded device (so deletion still removes it)',
      !!rdb.platform_projects.find((r) => r.slug === 'proj-r1').spec?.deviceFeed?.provisionedAt && deviceCalls().length === 0, [rdb.platform_projects.find((r) => r.slug === 'proj-r1').spec, deviceCalls()]);

    // ---- round 2: deletion vs an in-flight provision
    // The provision is held in its cap check (a slow apps-database answer for
    // another project) before it writes its mark - the window in which a
    // delete reading the spec would see no mark and skip the removal.
    fresh();
    resetDevice({ provision: 'slow', status: 'slow' });
    const xdb = makeDb(); setup(xdb, USERS.C);
    const unmarked = () => ({ mode: 'freeform', deviceFeed: { contract: CONTRACT, pushUrl: 'https://apps.example.supabase.co/rest/v1/rpc/app_builder_device_push' } });
    const unsure = () => ({ mode: 'freeform', deviceFeed: { contract: CONTRACT, provisionStartedAt: '2026-12-06T00:00:00Z' } });
    row(xdb, { slug: 'proj-xu', user_id: USERS.C.id, status: 'ready', spec: unsure() });
    row(xdb, { slug: 'proj-x1', user_id: USERS.C.id, status: 'ready', spec: unmarked() });
    const xAction = load('app/api/projects/[slug]/device/[action]/route.js');
    const xProv = xAction.POST(req({}), act('proj-x1', 'provision'));
    await sleep(150);
    const xDel = await load('app/api/projects/[slug]/route.js').DELETE(req(), params('proj-x1'));
    const xRes = await xProv;
    const xOrder = deviceCalls().map((c) => c.cmd);
    check('device: a project delete during a provision waits for it (provision completes), then removes that device', xDel.status === 200 && xRes.status === 200 &&
      xOrder.indexOf('provision') >= 0 && xOrder.lastIndexOf('remove') > xOrder.indexOf('provision') && !xdb.platform_projects.some((r) => r.slug === 'proj-x1'), [xDel, xRes.status, xOrder]);
    // the row disappears behind the platform's back mid-provision: no key, device removed again
    fresh();
    resetDevice({ provision: 'slow' });
    row(xdb, { slug: 'proj-x2', user_id: USERS.C.id, status: 'ready', spec: unmarked() });
    const yProv = load('app/api/projects/[slug]/device/[action]/route.js').POST(req({}), act('proj-x2', 'provision'));
    await sleep(150);
    xdb.platform_projects = xdb.platform_projects.filter((r) => r.slug !== 'proj-x2');
    const yRes = await yProv;
    check('device: provision whose row vanished -> 502, key and code withheld, device removed again', yRes.status === 502 && !yRes.body.issued &&
      secretsIn(JSON.stringify(yRes.body)).length === 0 && deviceCalls().some((c) => c.cmd === 'remove' && c.rest[0] === 'proj-x2'), [yRes, deviceCalls()]);
    // account deletion during a provision
    fresh();
    resetDevice({ provision: 'slow', status: 'slow' });
    const zdb = makeDb(); setup(zdb, USERS.C);
    row(zdb, { slug: 'proj-zu', user_id: USERS.C.id, status: 'ready', spec: unsure() });
    row(zdb, { slug: 'proj-z1', user_id: USERS.C.id, status: 'ready', spec: unmarked() });
    const zProv = load('app/api/projects/[slug]/device/[action]/route.js').POST(req({}), act('proj-z1', 'provision'));
    await sleep(150);
    const zDel = await load('app/api/account/route.js').DELETE(req({ confirm: '계정 삭제', password: 'pw' }, 'DELETE'));
    const zRes = await zProv;
    const zOrder = deviceCalls().map((c) => c.cmd);
    check('device: account deletion during a provision waits for it (provision completes) and removes that device', zDel.status === 200 && zRes.status === 200 &&
      zOrder.lastIndexOf('remove') > zOrder.indexOf('provision') && deviceCalls().some((c) => c.cmd === 'remove' && c.rest[0] === 'proj-z1'), [zDel, zOrder]);

    // ---- round 3: a compensating removal that fails is left for the sweep
    fresh();
    resetDevice({ provision: 'slow', remove: 'fail' });
    const odb = makeDb(); setup(odb, USERS.C);
    row(odb, { slug: 'proj-o1', user_id: USERS.C.id, status: 'ready', spec: unmarked() });
    const oProv = load('app/api/projects/[slug]/device/[action]/route.js').POST(req({}), act('proj-o1', 'provision'));
    await sleep(150);
    odb.platform_projects = odb.platform_projects.filter((r) => r.slug !== 'proj-o1');
    const oRes = await oProv;
    const orphanFile = path.join(STATE, 'orphan-devices', 'proj-o1.json');
    check('device: failed compensating removal -> no secrets, orphan recorded for the sweep', oRes.status === 502 && !oRes.body.issued && fs.existsSync(orphanFile), [oRes, fs.existsSync(orphanFile)]);
    resetDevice({ remove: 'fail' });
    const sw1 = await load('lib/account-deletion.js').sweepAccountDeletions(adminClient(odb));
    const kept = fs.existsSync(orphanFile);
    resetDevice();
    const sw2 = await load('lib/account-deletion.js').sweepAccountDeletions(adminClient(odb));
    check('device: the sweep retries an orphan device until removal succeeds', kept && sw1.failed >= 1 && !fs.existsSync(orphanFile) &&
      deviceCalls().some((c) => c.cmd === 'remove' && c.rest[0] === 'proj-o1'), [sw1, sw2, deviceCalls()]);
    fs.mkdirSync(path.dirname(orphanFile), { recursive: true });
    fs.writeFileSync(path.join(STATE, 'orphan-devices', 'proj-o2.json'), '{}');
    resetDevice();
    const orphanScript = await import(path.join(PLATFORM, 'scripts/sweep-account-deletions.mjs'));
    await orphanScript.sweep(global.__admin, orphanScript.paths(process.env, CWD), { error() {} });
    check('device: the operator sweep script retries orphan devices too', !fs.existsSync(path.join(STATE, 'orphan-devices', 'proj-o2.json')) &&
      deviceCalls().some((c) => c.cmd === 'remove' && c.rest[0] === 'proj-o2'), deviceCalls());

    // ---- round 3: the user's own request turns are kept in the spec
    fresh();
    resetDevice();
    const udb = makeDb(); setup(udb, USERS.C);
    row(udb, { slug: 'proj-u1', user_id: USERS.C.id });
    const USER_WORDS = '침입 감지 모니터 - 배경은 회색, 초록색 쓰지 마세요 (원문 그대로)';
    ok(async () => ({ ...built, deviceFeed: null, userRequest: { turns: [USER_WORDS, '두 번째 답'], omittedTurns: 0 } }));
    warns.length = 0; errors.length = 0; infos.length = 0;
    const u1 = await load('app/api/projects/[slug]/chat/route.js').POST(req({ message: 'x' }), params('proj-u1'));
    const uSpec = udb.platform_projects.find((r) => r.slug === 'proj-u1').spec;
    check('chat: a finished freeform build stores userRequest verbatim in spec, not in the response or any log', u1.status === 200 &&
      uSpec.userRequest?.turns?.[0] === USER_WORDS && uSpec.userRequest.turns.length === 2 && uSpec.userRequest.omittedTurns === 0 &&
      !JSON.stringify(u1.body).includes(USER_WORDS) && ![...warns, ...errors, ...infos].join('\n').includes(USER_WORDS), [u1.body, uSpec.userRequest]);
    ok(async () => ({ ...built, deviceFeed: null, description: 'rebuilt' }));
    udb.platform_projects.find((r) => r.slug === 'proj-u1').status = 'chatting';
    await load('app/api/projects/[slug]/chat/route.js').POST(req({ message: 'y' }), params('proj-u1'));
    const uSpec2 = udb.platform_projects.find((r) => r.slug === 'proj-u1').spec;
    row(udb, { slug: 'proj-u2', user_id: USERS.C.id });
    await load('app/api/projects/[slug]/chat/route.js').POST(req({ message: 'z' }), params('proj-u2'));
    check('chat: a result without userRequest keeps the stored one, or stores null for a project that never had it', uSpec2.description === 'rebuilt' && uSpec2.userRequest?.turns?.[0] === USER_WORDS &&
      udb.platform_projects.find((r) => r.slug === 'proj-u2').spec.userRequest === null, [uSpec2.userRequest]);

    // ---- round 2: feed writes
    fresh();
    resetDevice();
    const wdb = makeDb(); setup(wdb, USERS.C);
    row(wdb, { slug: 'proj-w1', user_id: USERS.C.id, status: 'ready', spec: unmarked() });
    const dl = load('lib/device-link.js');
    const admin = adminClient(wdb);
    await Promise.all([
      dl.saveDeviceFeed(admin, USERS.C.id, 'proj-w1', { provisionStartedAt: 'a' }),
      dl.saveDeviceFeed(admin, USERS.C.id, 'proj-w1', { lastTestAt: 'b' }, undefined, { background: true }),
      dl.saveDeviceFeed(admin, USERS.C.id, 'proj-w1', { provisionedAt: 'c' }),
    ]);
    const wFeed = wdb.platform_projects.find((r) => r.slug === 'proj-w1').spec.deviceFeed;
    check('device: concurrent feed writes to one project keep every key', wFeed.provisionStartedAt === 'a' && wFeed.lastTestAt === 'b' && wFeed.provisionedAt === 'c', wFeed);
    wdb.platform_projects.find((r) => r.slug === 'proj-w1').progress_stage = 'generating';
    const bg = await dl.saveDeviceFeed(admin, USERS.C.id, 'proj-w1', { lastTestAt: 'late' }, undefined, { background: true });
    check('device: a background feed write is skipped while a chat turn holds the project', bg === false &&
      wdb.platform_projects.find((r) => r.slug === 'proj-w1').spec.deviceFeed.lastTestAt === 'b', bg);
    const gone = await dl.saveDeviceFeed(admin, USERS.C.id, 'proj-none', { provisionedAt: 'x' }, { contract: CONTRACT });
    check('device: a feed write to a missing project reports false', gone === false, gone);

    // ---- round 2: a synchronous spawn error releases its slot
    fresh();
    resetDevice();
    const dl2 = load('lib/device-link.js');
    const spawnErr = [];
    for (let i = 0; i < 6; i++) spawnErr.push(await dl2.runDeviceAdmin('scripts/device-admin.js', ['status', 'bad\u0000slug']));
    const good = await dl2.runDeviceAdmin('scripts/device-admin.js', ['status', 'proj-ok']);
    check('device: synchronous execFile errors do not leak process slots', spawnErr.every((r) => !r.ok && r.code === 'internal') && good.ok === true, [spawnErr[0], good]);

    // ---- contract: allowed values exist only on string fields
    const { sanitizeContract, checkTestPayload } = load('lib/device-link.js');
    const numEnum = sanitizeContract({ fields: [{ name: 'level', type: 'number', meaning: 'x', values: ['1', '2'] }], accounts: false, staleAfterSeconds: 15 });
    check('device: values on a non-string field are dropped, so a number test value is accepted', !!numEnum && !numEnum.fields[0].values &&
      checkTestPayload({ level: 3 }, numEnum) === null, numEnum);
    console.info = realInfo;
  }

  finished = true;
  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(ROOT, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.log('CRASH', e);
  process.exit(2);
});
