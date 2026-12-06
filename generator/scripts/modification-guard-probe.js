// Probe for lib/modification-guard.js and the preview staging in
// lib/build-validate.js: runs them against throwaway git repos in a temp
// directory and exits non-zero on any failed check. No network, no database,
// no generated project is touched.
//
// Usage: node scripts/modification-guard-probe.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const GUARD = path.resolve(__dirname, '..', 'lib', 'modification-guard.js');
const BUILD_VALIDATE = path.resolve(__dirname, '..', 'lib', 'build-validate.js');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'modification-guard-probe-'));
let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) failures++; };
const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' });

function makeRepo(name, { commit = true } = {}) {
  const dir = path.join(ROOT, name);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.gitignore'), 'dist/\n.expo/\n');
  fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'original\n');
  fs.writeFileSync(path.join(dir, 'app.json'), '{"v":1}\n');
  fs.mkdirSync(path.join(dir, 'supabase'));
  fs.writeFileSync(path.join(dir, 'supabase', 'schema.sql'), '-- original\n');
  git(['init', '-q'], dir);
  if (commit) {
    git(['add', '-A'], dir);
    git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'base'], dir);
  }
  return dir;
}

// Child: arm the guard, make model-style edits, optionally enter the commit
// phase, report "ready", then wait for a signal.
const CHILD = `
const fs = require('fs'); const path = require('path'); const { execFileSync } = require('child_process');
const { guardModification, commitModification } = require(${JSON.stringify(GUARD)});
const dir = process.argv[1]; const mode = process.argv[2];
const guard = guardModification(dir);
fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'edited by model\\n');
fs.writeFileSync(path.join(dir, 'src', 'new.ts'), 'new file\\n');
fs.appendFileSync(path.join(dir, 'supabase', 'schema.sql'), 'create table x ();\\n');
fs.writeFileSync(path.join(dir, 'app.json'), '{"v":1,"eas":"pipeline"}\\n');
fs.mkdirSync(path.join(dir, '.expo', 'preview-next'), { recursive: true });
fs.writeFileSync(path.join(dir, '.expo', 'preview-next', 'index.html'), 'staged');
if (mode === 'committing') guard.committing();
console.log('ready');
setTimeout(() => {
  if (mode === 'committing') {
    commitModification(dir, 'mod');
    console.log('RESULT_JSON:{"type":"applied"}');
    guard.done();
  }
}, 800);
if (mode !== 'committing') setTimeout(() => {}, 5000);
`;

function runChild(dir, mode) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', CHILD, dir, mode], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    let out = '';
    child.stderr.on('data', (d) => (err += d));
    child.stdout.on('data', (d) => { out += d; if (String(d).includes('ready')) child.kill('SIGTERM'); });
    child.on('close', (code) => resolve({ code, err, out }));
  });
}

(async () => {
  // 1. SIGTERM while editing -> restored, untracked src gone, ignored kept, exit 1.
  let dir = makeRepo('editing');
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'dist', 'index.html'), 'live preview');
  let r = await runChild(dir, 'editing');
  check(r.code === 1, `editing: exit code 1 (got ${r.code})`);
  check(git(['status', '--porcelain', '--', 'src', 'supabase'], dir).trim() === '', 'editing: src/ and schema.sql clean');
  check(fs.readFileSync(path.join(dir, 'supabase', 'schema.sql'), 'utf8') === '-- original\n', 'editing: schema.sql restored');
  check(fs.readFileSync(path.join(dir, 'app.json'), 'utf8').includes('pipeline'), 'editing: change outside src/schema.sql kept');
  check(fs.readFileSync(path.join(dir, 'src', 'a.ts'), 'utf8') === 'original\n', 'editing: tracked file restored');
  check(!fs.existsSync(path.join(dir, 'src', 'new.ts')), 'editing: untracked model file removed');
  check(fs.readFileSync(path.join(dir, 'dist', 'index.html'), 'utf8') === 'live preview', 'editing: ignored dist/ untouched');
  check(!fs.existsSync(path.join(dir, '.expo', 'preview-next')), 'editing: staged preview dropped');

  // 2. SIGTERM in commit phase -> ignored: commit lands, result printed, exit 0.
  dir = makeRepo('committing');
  r = await runChild(dir, 'committing');
  check(r.code === 0, `committing: exit code 0 (got ${r.code})`);
  check(r.out.includes('RESULT_JSON:'), 'committing: normal RESULT_JSON printed');
  check(git(['log', '--format=%s', '-1'], dir).trim() === 'mod', 'committing: commit landed');
  check(git(['status', '--porcelain'], dir).trim() === '', 'committing: tree clean');

  // 3. cleanStart after a SIGKILLed run.
  const { cleanStart } = require(GUARD);
  dir = makeRepo('dirty');
  fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'leftover edit\n');
  fs.writeFileSync(path.join(dir, 'src', 'stray.ts'), 'leftover file\n');
  fs.writeFileSync(path.join(dir, 'app.json'), '{"v":1,"eas":"kept"}\n');
  check(cleanStart(dir) === 'restored', 'cleanStart: reports restored');
  check(fs.readFileSync(path.join(dir, 'src', 'a.ts'), 'utf8') === 'original\n', 'cleanStart: src edit reverted');
  check(!fs.existsSync(path.join(dir, 'src', 'stray.ts')), 'cleanStart: stray src file removed');
  check(fs.readFileSync(path.join(dir, 'app.json'), 'utf8').includes('kept'), 'cleanStart: non-src change kept');
  check(cleanStart(dir) === 'clean', 'cleanStart: second call is clean');
  fs.appendFileSync(path.join(dir, 'supabase', 'schema.sql'), 'create table leftover ();\n');
  check(cleanStart(dir) === 'restored', 'cleanStart: dirty schema.sql -> restored');
  check(fs.readFileSync(path.join(dir, 'supabase', 'schema.sql'), 'utf8') === '-- original\n', 'cleanStart: schema.sql reverted');

  // 3b. restoreLastCommit on a project whose HEAD has no schema.sql: an
  // untracked one (written by this modification) is removed, no git error.
  const { restoreLastCommit, commitModification } = require(GUARD);
  dir = makeRepo('noschema');
  git(['rm', '-q', '--cached', 'supabase/schema.sql'], dir);
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'drop schema'], dir);
  fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'edit\n');
  let threw = null;
  try { restoreLastCommit(dir); } catch (e) { threw = e; }
  check(!threw, `restore without tracked schema.sql: no error${threw ? ' (' + threw.message + ')' : ''}`);
  check(!fs.existsSync(path.join(dir, 'supabase', 'schema.sql')), 'restore: untracked schema.sql removed');
  check(fs.readFileSync(path.join(dir, 'src', 'a.ts'), 'utf8') === 'original\n', 'restore: src reverted');
  fs.rmSync(path.join(dir, 'supabase'), { recursive: true, force: true });
  threw = null;
  try { restoreLastCommit(dir); } catch (e) { threw = e; }
  check(!threw, 'restore with no supabase/ at all: no error');

  // 3c. commitModification: nothing changed still commits; a lasting failure
  // retries once, throws, and leaves the files uncommitted (not reverted).
  dir = makeRepo('commit');
  commitModification(dir, 'empty change');
  check(git(['log', '--format=%s', '-1'], dir).trim() === 'empty change', 'commit: no-change modification still commits');
  fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'applied\n');
  fs.writeFileSync(path.join(dir, '.git', 'index.lock'), '');
  threw = null;
  const t0 = Date.now();
  try { commitModification(dir, 'blocked'); } catch (e) { threw = e; }
  check(!!threw && /failed twice/.test(threw.message) && Date.now() - t0 >= 900, 'commit: lasting failure retries once, then throws');
  check(fs.readFileSync(path.join(dir, 'src', 'a.ts'), 'utf8') === 'applied\n', 'commit: files left as applied (not reverted)');
  fs.rmSync(path.join(dir, '.git', 'index.lock'));

  // 4. cleanStart on a project with no commit -> baseline of what is there.
  dir = makeRepo('nohead', { commit: false });
  check(cleanStart(dir) === 'baseline', 'cleanStart: no HEAD -> baseline');
  check(fs.readFileSync(path.join(dir, 'src', 'a.ts'), 'utf8') === 'original\n', 'cleanStart: baseline keeps files');
  check(git(['status', '--porcelain'], dir).trim() === '', 'cleanStart: baseline leaves tree clean');

  // 5. publishPreview / discardPreview.
  const { publishPreview, discardPreview } = require(BUILD_VALIDATE);
  dir = makeRepo('preview');
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'dist', 'index.html'), 'old');
  check(publishPreview(dir) === false, 'publish: nothing staged -> false, dist kept');
  fs.mkdirSync(path.join(dir, '.expo', 'preview-next'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.expo', 'preview-next', 'index.html'), 'new');
  check(publishPreview(dir) === true, 'publish: staged -> true');
  check(fs.readFileSync(path.join(dir, 'dist', 'index.html'), 'utf8') === 'new', 'publish: dist replaced');
  check(!fs.existsSync(path.join(dir, '.expo', 'preview-prev')), 'publish: previous output removed');
  fs.mkdirSync(path.join(dir, '.expo', 'preview-next'), { recursive: true });
  discardPreview(dir);
  check(!fs.existsSync(path.join(dir, '.expo', 'preview-next')) && fs.existsSync(path.join(dir, 'dist', 'index.html')), 'discard: staged dropped, dist kept');

  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`);
  process.exit(failures ? 1 : 0);
})();
