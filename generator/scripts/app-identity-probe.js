// Probe for appIdentifiers (lib/slug.js), writeAppIdentity /
// writeScaffoldIgnores / ensureOwnRepo (lib/scaffold.js) and cleanStart's use of it, in temp directories. No network,
// no database, no generated project is touched.
//
// Usage: node scripts/app-identity-probe.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { appIdentifiers } = require('../lib/slug');
const { execFileSync } = require('child_process');
const { writeAppIdentity, writeScaffoldIgnores, ensureOwnRepo, SCAFFOLD_JUNK } = require('../lib/scaffold');
const { cleanStart } = require('../lib/modification-guard');

let failures = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures++;
};

// Identifiers: valid shapes, and no two slugs share one.
const SLUGS = [
  'proj-4w01ru', 'proj-abc123', 'a', 'a-b', 'a-b-c', 'ab', '1abc', 'app-1abc', 'app1abc', 'class', 'app-class',
  'int', 'app-int', 'new', 'app-new', '123', 'app-123', 'app', 'app-app', 'x1-2y', 'x1-2-y',
  // Kotlin hard keywords (second review) and their app- twins.
  'fun', 'app-fun', 'val', 'var', 'when', 'object', 'typealias', 'typeof', 'as', 'is', 'in', 'interface',
];
const KOTLIN_HARD = ['as', 'break', 'class', 'continue', 'do', 'else', 'false', 'for', 'fun', 'if', 'in', 'interface', 'is',
  'null', 'object', 'package', 'return', 'super', 'this', 'throw', 'true', 'try', 'typealias', 'typeof', 'val', 'var', 'when', 'while'];
const ids = SLUGS.map((slug) => [slug, appIdentifiers(slug)]);
const JAVA_SEGMENT = /^[a-zA-Z][a-zA-Z0-9_]*$/;
check(ids.every(([, i]) => /^[a-z][a-z0-9+.-]*$/.test(i.scheme)), 'every scheme is a valid URI scheme');
check(
  ids.every(([, i]) => i.androidPackage.split('.').every((seg) => JAVA_SEGMENT.test(seg))),
  'every Android package segment is a Java identifier'
);
check(ids.every(([, i]) => /^[A-Za-z0-9.-]+$/.test(i.iosBundleIdentifier)), 'every iOS bundle id uses only letters, digits, "-" and "."');
check(
  KOTLIN_HARD.every((k) => !appIdentifiers(k).androidPackage.split('.').includes(k)),
  'no Android package segment is a Kotlin hard keyword'
);
for (const key of ['scheme', 'androidPackage', 'iosBundleIdentifier']) {
  const seen = new Map();
  const clashes = [];
  for (const [slug, i] of ids) {
    if (seen.has(i[key])) clashes.push(`${seen.get(i[key])} / ${slug} -> ${i[key]}`);
    seen.set(i[key], slug);
  }
  check(clashes.length === 0, `no two slugs share a ${key}${clashes.length ? `: ${clashes.join('; ')}` : ''}`);
}
check(appIdentifiers('proj-4w01ru').androidPackage === 'com.appbuilder.proj_4w01ru', 'existing package name kept (installed apps still upgrade)');
let threw = false;
try {
  appIdentifiers('../x');
} catch {
  threw = true;
}
check(threw, 'invalid slug rejected');

// writeAppIdentity on a copy of the template's app.json.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'app-identity-probe-'));
const dir = path.join(tmp, 'proj-abc');
fs.mkdirSync(dir);
fs.copyFileSync(path.resolve(__dirname, '..', '..', 'app-template', 'app.json'), path.join(dir, 'app.json'));
writeAppIdentity(dir, 'proj-abc', '  독서 기록  ');
const expo = JSON.parse(fs.readFileSync(path.join(dir, 'app.json'), 'utf8')).expo;
check(
  expo.name === '독서 기록' && expo.scheme === 'appbuilder-proj-abc' && expo.android.package === 'com.appbuilder.proj_abc' &&
    expo.ios.bundleIdentifier === 'com.appbuilder.proj-abc',
  'writeAppIdentity: name, scheme, package, bundle id'
);
check(!!expo.android.adaptiveIcon && expo.ios.icon === './assets/expo.icon', 'writeAppIdentity: other android / ios settings kept');

// writeScaffoldIgnores: baseline always present, idempotent, .easignore == .gitignore.
const lines = (file) => new Set(fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()));
const MUST = ['node_modules', '.env', '.env*.local', '.expo/', 'dist/', '.git.broken-*', ...SCAFFOLD_JUNK];
const cases = [
  ['no .gitignore at all', null],
  ['the template .gitignore', fs.readFileSync(path.resolve(__dirname, '..', '..', 'app-template', '.gitignore'), 'utf8')],
  ['a .gitignore with only "dist/"', 'dist/\n'],
  ['an old "node_modules/" (does not match the symlink)', 'node_modules/\n'],
];
for (const [name, content] of cases) {
  const d = fs.mkdtempSync(path.join(tmp, 'ign-'));
  if (content !== null) fs.writeFileSync(path.join(d, '.gitignore'), content);
  writeScaffoldIgnores(d);
  const first = fs.readFileSync(path.join(d, '.gitignore'), 'utf8');
  writeScaffoldIgnores(d);
  const got = lines(path.join(d, '.gitignore'));
  check(MUST.every((l) => got.has(l)), `ignores (${name}): baseline and junk present`);
  check(first === fs.readFileSync(path.join(d, '.gitignore'), 'utf8'), `ignores (${name}): second run changes nothing`);
  check(first === fs.readFileSync(path.join(d, '.easignore'), 'utf8'), `ignores (${name}): .easignore equals .gitignore`);
}

// ensureOwnRepo: a .git without HEAD inside an enclosing repo must not let
// git act on the enclosing one (build-apk.js, modification-guard cleanStart).
const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const outer = path.join(tmp, 'outer');
fs.mkdirSync(outer);
git(['init', '-q'], outer);
const toplevel = (d) => fs.realpathSync(git(['rev-parse', '--show-toplevel'], d));
for (const [name, run] of [
  ['ensureOwnRepo', (d) => ensureOwnRepo(d)],
  ['modification-guard cleanStart', (d) => cleanStart(d)],
]) {
  const inner = path.join(outer, name.replace(/\W+/g, '-'));
  fs.mkdirSync(path.join(inner, '.git', 'objects', 'ab'), { recursive: true });
  fs.writeFileSync(path.join(inner, '.git', 'objects', 'ab', 'cd'), 'old object');
  fs.mkdirSync(path.join(inner, 'src'));
  fs.writeFileSync(path.join(inner, 'src', 'a.ts'), 'x\n');
  const before = toplevel(inner);
  const log = console.log;
  console.log = () => {};
  try {
    run(inner);
  } finally {
    console.log = log;
  }
  const aside = fs.readdirSync(inner).filter((n) => n.startsWith('.git.broken-'));
  check(before === fs.realpathSync(outer), `${name}: setup - git resolves the broken .git to the enclosing repo`);
  check(toplevel(inner) === fs.realpathSync(inner) && aside.length === 1 && fs.existsSync(path.join(inner, aside[0], 'objects')),
    `${name}: broken .git moved aside (kept), project is its own repo`);
  check(git(['status', '--porcelain'], outer).split('\n').every((l) => !l.includes('src/a.ts')) && git(['log', '--oneline', '--all'], outer) === '' ,
    `${name}: enclosing repo untouched (no commit)`);
  check(git(['ls-files'], inner).split('\n').every((l) => !l.startsWith('.git.broken-')), `${name}: moved-aside .git never tracked`);
}
// M5: only a .git that git calls "not a git repository" is moved aside.
// Inherited GIT_DIR / GIT_WORK_TREE must not make a healthy repo look
// broken (or let git act on the enclosing repo), and any other git error
// (here: git not on PATH) stops without touching anything.
const envRepo = path.join(tmp, 'env-repo');
fs.mkdirSync(envRepo);
git(['init', '-q'], envRepo);
const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE, PATH: process.env.PATH };
process.env.GIT_DIR = path.join(outer, '.git');
process.env.GIT_WORK_TREE = outer;
let threwEnv = null;
try {
  ensureOwnRepo(envRepo);
} catch (e) {
  threwEnv = e;
}
delete process.env.GIT_DIR;
delete process.env.GIT_WORK_TREE;
check(!threwEnv && fs.readdirSync(envRepo).every((n) => !n.startsWith('.git.broken')), 'ensureOwnRepo: inherited GIT_DIR / GIT_WORK_TREE do not make a healthy repo "broken"');
process.env.PATH = path.join(tmp, 'no-such-bin');
let threwPath = null;
try {
  ensureOwnRepo(envRepo);
} catch (e) {
  threwPath = e;
}
process.env.PATH = saved.PATH;
check(!!threwPath && /git cannot use/.test(threwPath.message) && fs.readdirSync(envRepo).every((n) => !n.startsWith('.git.broken')),
  'ensureOwnRepo: any other git failure (git missing) throws and moves nothing');
if (saved.GIT_DIR !== undefined) process.env.GIT_DIR = saved.GIT_DIR;
if (saved.GIT_WORK_TREE !== undefined) process.env.GIT_WORK_TREE = saved.GIT_WORK_TREE;

const healthy = path.join(tmp, 'healthy');
fs.mkdirSync(healthy);
git(['init', '-q'], healthy);
const headBefore = fs.readFileSync(path.join(healthy, '.git', 'HEAD'), 'utf8');
ensureOwnRepo(healthy);
check(fs.readFileSync(path.join(healthy, '.git', 'HEAD'), 'utf8') === headBefore && fs.readdirSync(healthy).every((n) => !n.startsWith('.git.broken')),
  'ensureOwnRepo: a healthy repo is left alone');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${failures} failure(s).`);
process.exit(failures === 0 ? 0 : 1);
