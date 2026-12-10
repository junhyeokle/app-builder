// Probe for cancelled / killed discovery turns: runs the REAL analyze.js and
// freeform-analyze.js (their signal handlers, lib/state-paths.js beginTurn /
// recoverTurn) with three things stubbed by a preload (node -r), so nothing
// leaves the machine:
//   - @google/generative-ai: a fake chat that answers with PROBE_REPLY;
//   - lib/progress.js setProgress: a no-op (it writes to the platform DB);
//   - execFileSync('node', ['generate.js' | 'freeform.js', ...]): a short
//     child that marks the state dir, sleeps, and exits PROBE_CHILD_EXIT.
// Each script runs in its own process group (detached), signalled the way
// the platform's cancel does (kill(-pid)). State goes to a temp
// APP_BUILDER_STATE_DIR; no real session, spec or project is touched.
//
// Usage: node scripts/session-cancel-probe.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const GENERATOR = path.resolve(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'session-cancel-probe-'));
const STATE = path.join(TMP, 'state');
const SLUG = 'probe-session-cancel';
const freeformSession = path.join(STATE, 'sessions', `freeform-${SLUG}.json`);
const templateSession = path.join(STATE, 'sessions', `${SLUG}.json`);
const specFile = path.join(STATE, 'specs', `${SLUG}.json`);
const journalDir = path.join(STATE, 'journal');
const MARK = path.join(TMP, 'mark');
let failures = 0;
let last = null;
const check = (cond, msg) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond && last) console.log(`       exit ${last.code} signal ${last.sig} sent ${last.sent}: ${JSON.stringify(last.out.slice(-300))}`);
  if (!cond) failures++;
};

const PRELOAD = path.join(TMP, 'preload.js');
fs.writeFileSync(
  PRELOAD,
  `
const Module = require('module');
const fs = require('fs');
const path = require('path');
const realCp = require('child_process');
const MARK = ${JSON.stringify(MARK)};
async function answer() {
  if (process.env.PROBE_HANG_LLM) {
    fs.writeFileSync(MARK, 'llm');
    await new Promise((r) => setTimeout(r, 60000));
  }
  const reply = process.env.PROBE_REPLY;
  return { response: { text: () => reply, candidates: [{ finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } } };
}
const fakeAi = {
  GoogleGenerativeAI: class {
    getGenerativeModel() {
      return {
        async generateContent() {
          return answer();
        },
        startChat() {
          return { sendMessage: answer };
        },
      };
    }
  },
};
const fakeProgress = { setProgress: async () => {} };
const cp = {
  ...realCp,
  execFileSync(file, args, opts) {
    if (file === 'node' && (args[0] === 'generate.js' || args[0] === 'freeform.js')) {
      const child = "require('fs').writeFileSync(" + JSON.stringify(MARK) + ", 'generating');" +
        "process.on('SIGTERM', () => process.exit(1));" +
        "setTimeout(() => process.exit(Number(process.env.PROBE_CHILD_EXIT || 0)), Number(process.env.PROBE_CHILD_MS || 0));";
      return realCp.execFileSync(process.execPath, ['-e', child], { ...opts, cwd: undefined });
    }
    return realCp.execFileSync(file, args, opts);
  },
};
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@google/generative-ai') return fakeAi;
  if (request === 'child_process') return cp;
  if (request.endsWith('/lib/progress') || request.endsWith('/lib/progress.js')) return fakeProgress;
  return load.apply(this, arguments);
};
if (process.env.PROBE_HOLD_AFTER_RESULT) {
  const log = console.log;
  console.log = (...a) => {
    log(...a);
    if (String(a[0]).startsWith('RESULT_JSON:')) {
      fs.writeFileSync(MARK, 'result');
      setInterval(() => {}, 1000);
    }
  };
}
`
);

const FF_Q = '===STATE==={}===END===\n===GAPS===\n[]\n===END===\n===QUESTION===어떤 앱인가요?===END===';
const FF_FINAL = '===STATE==={}===END===\n===GAPS===\n[]\n===END===\n===DESCRIPTION===A small notes app.===END===';
const T_Q = '===QUESTION===어떤 앱인가요?===END===';
const T_SPEC = `===SPEC===${JSON.stringify({ appName: '메모' })}===END===`;

// Runs a script; `signal` is sent to its process group once MARK holds `when`.
function run(script, env, { when = null, signal = 'SIGTERM' } = {}) {
  fs.rmSync(MARK, { force: true });
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-r', PRELOAD, script, SLUG, '사용자 메시지', '--json'], {
      cwd: GENERATOR,
      detached: true,
      // The generator has no default models: this probe fakes Gemini, so it names Gemini models itself.
      env: { ...process.env, APP_BUILDER_CHAT_MODEL: 'gemini-3.1-flash-lite', APP_BUILDER_GENERATION_MODEL: process.env.APP_BUILDER_GENERATION_MODEL || 'gemini-3.1-pro-preview', APP_BUILDER_STATE_DIR: STATE, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    let sent = false;
    const poll = setInterval(() => {
      if (!when || sent) return;
      if (fs.existsSync(MARK) && fs.readFileSync(MARK, 'utf8') === when) {
        sent = true;
        try { process.kill(-child.pid, signal); } catch { /* gone */ }
      }
    }, 20);
    const guard = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, 20000);
    child.on('close', (code, sig) => {
      clearInterval(poll);
      clearTimeout(guard);
      last = { code, sig, out, sent };
      resolve(last);
    });
  });
}

const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
const journalEmpty = () => !fs.existsSync(journalDir) || fs.readdirSync(journalDir).length === 0;
const noTemp = () =>
  [path.join(STATE, 'sessions'), path.join(STATE, 'specs'), journalDir]
    .filter(fs.existsSync)
    .every((d) => fs.readdirSync(d).every((n) => !n.includes('.tmp-')));
const reset = () => fs.rmSync(STATE, { recursive: true, force: true });
const seed = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const BEFORE = JSON.stringify([{ role: 'user', parts: [{ text: 'earlier answer' }] }], null, 2);

(async () => {
  // freeform-analyze.js
  reset();
  let r = await run('freeform-analyze.js', { PROBE_REPLY: FF_Q, PROBE_HOLD_AFTER_RESULT: '1' }, { when: 'result' });
  check(r.sent && r.code === 1 && read(freeformSession) === null && journalEmpty(),
    'freeform: first question cancelled AFTER its session was written -> no session left, journal gone');

  reset();
  seed(freeformSession, BEFORE);
  r = await run('freeform-analyze.js', { PROBE_REPLY: FF_Q, PROBE_HANG_LLM: '1' }, { when: 'llm' });
  check(r.sent && r.code === 1 && read(freeformSession) === BEFORE && journalEmpty(), 'freeform: cancelled during the model call -> pre-turn bytes');

  reset();
  seed(freeformSession, BEFORE);
  r = await run('freeform-analyze.js', { PROBE_REPLY: FF_Q, PROBE_HOLD_AFTER_RESULT: '1' }, { when: 'result' });
  check(r.sent && r.code === 1 && read(freeformSession) === BEFORE && journalEmpty(), 'freeform: later question cancelled after the write -> pre-turn bytes');

  reset();
  seed(freeformSession, BEFORE);
  r = await run('freeform-analyze.js', { PROBE_REPLY: FF_Q });
  check(r.code === 0 && read(freeformSession).includes('사용자 메시지') && journalEmpty() && noTemp(), 'freeform: uncancelled question -> new history kept, journal gone, no temp files');

  reset();
  seed(freeformSession, BEFORE);
  // A signal that reaches this process while it waits in execFileSync is
  // dropped by Node (its handler never runs - checked separately); the
  // child dies, the script reports generateOk false and exits 0, which the
  // platform treats as a cancel (not durable). The state must still be right.
  r = await run('freeform-analyze.js', { PROBE_REPLY: FF_FINAL, PROBE_CHILD_MS: '3000' }, { when: 'generating' });
  check(r.sent && /"generateOk":false/.test(r.out) && read(freeformSession) === BEFORE && journalEmpty(), 'freeform: finalize cancelled during generation -> session kept as before');

  reset();
  seed(freeformSession, BEFORE);
  r = await run('freeform-analyze.js', { PROBE_REPLY: FF_FINAL });
  check(r.code === 0 && read(freeformSession) === null && journalEmpty() && /"generateOk":true/.test(r.out), 'freeform: finalize succeeded -> session removed, journal gone');

  // analyze.js (template: session AND spec)
  reset();
  seed(templateSession, BEFORE);
  r = await run('analyze.js', { PROBE_REPLY: T_SPEC, PROBE_CHILD_MS: '3000' }, { when: 'generating' });
  check(r.sent && /"generateOk":false/.test(r.out) && read(templateSession) === BEFORE && read(specFile) === null && journalEmpty(),
    'template: finalize cancelled during generation -> session back, no spec');

  reset();
  seed(templateSession, BEFORE);
  r = await run('analyze.js', { PROBE_REPLY: T_SPEC, PROBE_CHILD_EXIT: '1' });
  check(r.code === 0 && /"generateOk":false/.test(r.out) && read(templateSession) === BEFORE && read(specFile) === null && journalEmpty(),
    'template: generation failed (not cancelled) -> session back, no spec, conversation continues');

  reset();
  seed(templateSession, BEFORE);
  r = await run('analyze.js', { PROBE_REPLY: T_SPEC });
  check(r.code === 0 && read(templateSession) === null && read(specFile) !== null && journalEmpty(), 'template: finalize succeeded -> session removed, spec kept');

  // Killed outright (SIGKILL) mid-generation: the journal survives, and the
  // NEXT turn restores the state from before the killed one.
  reset();
  seed(templateSession, BEFORE);
  r = await run('analyze.js', { PROBE_REPLY: T_SPEC, PROBE_CHILD_MS: '5000' }, { when: 'generating', signal: 'SIGKILL' });
  check(r.sent && read(templateSession) === null && read(specFile) !== null && !journalEmpty(),
    'template: SIGKILL mid-generation leaves the post-write state AND its journal');
  r = await run('analyze.js', { PROBE_REPLY: T_Q, PROBE_HANG_LLM: '1' }, { when: 'llm' });
  check(r.out.includes('Restored the state from before an interrupted earlier turn') && read(templateSession) === BEFORE && read(specFile) === null && journalEmpty(),
    'template: next turn recovers the pre-kill state (and its own cancel keeps it)');

  reset();
  seed(freeformSession, BEFORE);
  r = await run('freeform-analyze.js', { PROBE_REPLY: FF_FINAL, PROBE_CHILD_MS: '5000' }, { when: 'generating', signal: 'SIGKILL' });
  check(r.sent && read(freeformSession) === BEFORE && !journalEmpty(), 'freeform: SIGKILL mid-generation leaves its journal');
  fs.writeFileSync(freeformSession, 'garbage written after the kill');
  r = await run('freeform-analyze.js', { PROBE_REPLY: FF_Q, PROBE_HANG_LLM: '1' }, { when: 'llm' });
  check(r.out.includes('Restored the conversation') && read(freeformSession) === BEFORE && journalEmpty(), 'freeform: next turn restores the pre-kill session from the journal');

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${failures} failure(s).`);
  process.exit(failures === 0 ? 0 : 1);
})();
