// Zero-cost probe for the staged freeform generation (stage 1 of
// docs/research/generation-pipeline-design.md): streaming to disk file by
// file, continuation when an answer is cut, metering of cut-off calls, stall
// detection, the build budget, cancellation.
//
// No network, nothing billed, no database: both SDKs are replaced by the fake
// streams of scripts/fixtures/fake-llm-sdk.js, `pg` by an empty client, and
// the build validation by a stub (preload, as in llm-layer-probe.js). Every
// scenario runs the REAL freeform.js / freeform-modify.js as a child process.
//
// Usage: node scripts/generation-pipeline-probe.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const GENERATOR = path.resolve(__dirname, '..');
const FIXTURE = path.join(__dirname, 'fixtures', 'fake-llm-sdk.js');
const llm = require('../lib/llm');
const { claudeStream } = require(FIXTURE);
const { createBlockParser, createBuildStream } = require('../lib/file-stream');
const { missingLabels } = require('../lib/user-request');

let failures = 0;
let checks = 0;
const check = (cond, msg, detail = '') => {
  checks++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}${!cond && detail ? `\n       ${String(detail).slice(0, 700)}` : ''}`);
  if (!cond) failures++;
};

// --- the answer format ------------------------------------------------------
const PATHS = ['src/lib/types.ts', 'src/components/Card.tsx', 'src/app/index.tsx', 'src/app/_layout.tsx'];
const body = (p, v = '') => `// ${p}${v}\nexport const x = 1;`;
// {{T}} is the build's boundary token: the fake fills it in from the prompt (fixtures/fake-llm-sdk.js).
const T = '{{T}}';
const manifest = (paths = PATHS) => `===${T}:MANIFEST===\n${JSON.stringify({ appName: '프로브앱', files: paths.map((p) => ({ path: p, exports: 'x', size: 'S' })) })}\n===${T}:END===\n`;
const schema = `===${T}:SCHEMA===\n===${T}:END===\n`;
const file = (p, v = '') => `===${T}:FILE: ${p}===\n${body(p, v)}\n===${T}:END ${p}===\n`;
const note = `===${T}:NOTE===\n만들었어요.\n===${T}:END===\n`;
const cutFile = (p) => `===${T}:FILE: ${p}===\n${body(p)}\nconst unfinished = {`; // no end line
const full = (paths = PATHS) => manifest(paths) + schema + paths.map((p) => file(p)).join('') + note;
// A spec for the fake stream (the fake cuts the text into pieces).
const spec = (text, extra = {}) => ({ text, usage: { input: 5000, output: 3000 }, ...extra });
const cut = (text, extra = {}) => spec(text, { stopReason: 'max_tokens', ...extra });
const U = (t) => t.replaceAll(T, 'tk'); // for the unit tests, with the token "tk"

// --- 1. the block reader and the store, in process ---------------------------
function parserTests() {
  const blocks = [];
  const text = `chatter before\n${U(manifest(['src/a.ts']))}${U(schema)}${U(file('src/a.ts'))}${U(cutFile('src/b.ts'))}`;
  // Any way of cutting the stream into pieces gives the same blocks.
  const results = new Set();
  for (const size of [1, 2, 3, 7, 50, 10000]) {
    const got = [];
    const parser = createBlockParser((b) => got.push(b), 'tk');
    for (let i = 0; i < text.length; i += size) parser.push(text.slice(i, i + size));
    parser.finish();
    results.add(JSON.stringify(got));
    if (size === 10000) blocks.push(...got);
  }
  check(results.size === 1, 'reader: the same blocks however the stream is cut into pieces');
  const kinds = blocks.map((b) => `${b.kind}${b.unterminated ? '!' : ''}`).join(',');
  check(kinds === 'manifest,schema,file,file!', 'reader: manifest, schema, file closed; the file cut before its end line is unterminated', kinds);
  check(!blocks.some((b) => b.kind === 'file' && b.path === 'src/b.ts' && 'content' in b), 'reader: an unterminated file carries no content (never stored as whole)');

  const got = [];
  const p2 = createBlockParser((b) => got.push(b), 'tk');
  p2.push('===tk:FILE: src/a.ts===\r\nline one\r\n===tk:FILE: src/b.ts===\nbody\n===tk:END src/b.ts===');
  p2.finish();
  check(got.length === 2 && got[0].unterminated && got[0].path === 'src/a.ts' && got[1].content === 'body\n', 'reader: a file followed by another marker without its end is unterminated; a final end line with no newline still closes');

  // M1: lines that look like markers inside a file are plain content; only this build's token counts
  const tricky = ['const a = `', '===END===', '===FILE: x.ts===', '===zz:END src/a.ts===', '`;'].join('\n');
  const g3 = [];
  const p3 = createBlockParser((b) => g3.push(b), 'tk');
  p3.push(`===tk:FILE: src/a.ts===\n${tricky}\nlast line\n===tk:END src/a.ts===\n`);
  p3.finish();
  check(g3.length === 1 && !g3[0].unterminated && g3[0].content === `${tricky}\nlast line\n`, 'reader: a file containing ===END===, ===FILE: x=== and another token\'s end line is stored whole (it is not truncated at them)');
  const g4 = [];
  const p4 = createBlockParser((b) => g4.push(b), 'tk');
  p4.push('===tk:FILE: src/a.ts===\nhalf\n===tk:END===\nrest of the file\n===tk:END src/a.ts===\n===tk:FILE: src/b.ts===\nx\n===tk:END src/other.ts===\n');
  p4.finish();
  check(g4.length === 2 && g4.every((b) => b.unterminated), 'reader: an end line that does not name the file it closes leaves that file unfinished (never half-stored as complete)');
}

function storeTests() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-store-'));
  const logs = [];
  const progress = [];
  const build = createBuildStream({
    dir,
    token: 'tk',
    log: (m) => logs.push(m),
    onProgress: (p) => progress.push(`${p.done}/${p.total}`),
    acceptPath: (rel) => (rel.startsWith('src/') && !rel.startsWith('src/lib/platform/') ? { ok: true } : { ok: false, reason: 'not allowed' }),
  });
  build.beginCall({});
  build.push(U(manifest(['src/a.ts', 'src/b.ts', 'package.json']) + schema + file('src/a.ts') + file('src/extra.ts') + file('src/a.ts', ' second') + file('package.json')));
  build.push(U(cutFile('src/b.ts')));
  build.endCall();
  check(build.state.expected.join(',') === 'src/a.ts,src/b.ts,src/extra.ts', 'store: a path the rule refuses is not expected; a file the manifest did not list is added to the list (first answer)', build.state.expected.join(','));
  check(fs.existsSync(path.join(dir, 'src/a.ts')) && fs.existsSync(path.join(dir, 'src/extra.ts')) && !fs.existsSync(path.join(dir, 'src/b.ts')) && !fs.existsSync(path.join(dir, 'package.json')),
    'store: finished files are on disk, the cut file and the refused path are not');
  check(build.state.files.get('src/a.ts') === `${body('src/a.ts')}\n`, 'store: a finished file is never overwritten by a later copy');
  check(build.missing().join(',') === 'src/b.ts' && !build.isComplete(), 'store: the cut file is missing, so the build is not complete');
  check(progress.join(',') === '0/2,1/2,2/3', 'store: progress counts finished files of the announced list', progress.join(','));

  build.beginCall({ continuation: true, wanted: build.missing() });
  build.push(U(manifest(['src/zzz.ts']) + file('src/b.ts') + file('src/other.ts') + file('src/a.ts', ' again') + note));
  build.endCall();
  check(build.isComplete() && build.state.files.has('src/b.ts') && !build.state.files.has('src/other.ts') && build.state.dropped.join(',') === 'src/other.ts' && build.state.expected.length === 3,
    'store: a continuation takes only what was asked for - a file not asked for is dropped, a second manifest ignored, a finished file kept');
  fs.rmSync(dir, { recursive: true, force: true });
}

// --- 2. the llm layer, in process ----------------------------------------------
function factoryOf(make) {
  const calls = [];
  const api = (beta) => ({
    stream(params, options) {
      calls.push({ beta, params, options });
      return make(calls.length, params, options);
    },
  });
  return { calls, factory: () => ({ messages: api(false), beta: { messages: api(true) } }) };
}

async function layerTests() {
  process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || 'probe-key-not-real';
  const M = 'claude-opus-5-5';
  const entries = [];
  const call = (extra = {}) => llm.generateText({ model: M, role: 'generation', prompt: 'P', onUsage: (u) => entries.push(u), ...extra });
  const rejected = async (p) => {
    try {
      await p;
      return null;
    } catch (err) {
      return err;
    }
  };

  check(llm.callCeilingMs('generation', M, 128000) === 90000 + Math.ceil((128000 / 60) * 1000) && llm.callCeilingMs('generation', M, 64000) < llm.callCeilingMs('generation', M, 128000) &&
    llm.callCeilingMs('chat', M) === 90000 && llm.callCeilingMs('generation', M, 128000) > 30 * 60_000,
    'ceiling: a generation call is allowed 90 s + its output at 60 tokens/s (37 min for 128k), no longer a flat 10 minutes; chat stays 90 s');

  // truncated: metered from the final usage, and the error says how it ended
  let f = factoryOf((i, p, o) => claudeStream({ chunks: ['half of an ans'], stopReason: 'max_tokens', usage: { input: 5000, output: 3000 }, model: M }, o));
  llm._setClientFactory('claude', f.factory);
  entries.length = 0;
  let got = [];
  let err = await rejected(call({ onText: (d) => got.push(d) }));
  check(err instanceof llm.LlmTruncatedError && err.llmOutcome === 'truncated' && got.join('') === 'half of an ans',
    'cut at max_tokens: LlmTruncatedError with llmOutcome "truncated"; the text had reached onText as it streamed');
  check(entries.length === 1 && entries[0].outcome === 'truncated' && entries[0].costUsd === 0.08 && entries[0].outputTokens === 3000 && !entries[0].estimated,
    'cut at max_tokens: one usage entry, outcome truncated, priced from the real counts ($0.08)', JSON.stringify(entries));

  // thinking volume and the effort override reach the request / entry
  f = factoryOf((i, p, o) => claudeStream({ chunks: ['answer'], thinking: ['t'.repeat(60), 'u'.repeat(40)], usage: { input: 10, output: 10 }, model: M }, o));
  llm._setClientFactory('claude', f.factory);
  entries.length = 0;
  await call({ onText: () => {}, effort: 'medium' });
  check(entries[0]?.thinkingChars === 100 && f.calls[0].params.output_config.effort === 'medium', 'thinking volume: the usage entry carries thinkingChars (100 here); effort passed by the caller replaces the default (medium, not high)', JSON.stringify(entries));
  await call({});
  check(f.calls[1].params.output_config.effort === 'high', 'effort: without an override the role default (high) is unchanged');
  f = factoryOf((i, p, o) => claudeStream({ chunks: ['x'.repeat(300)], thinking: ['t'.repeat(300)], stall: true, usage: { input: 10, output: 10 }, model: M }, o));
  llm._setClientFactory('claude', f.factory);
  entries.length = 0;
  await rejected(call({ onText: () => {}, stall: { eventMs: 5000, progressMs: 300 } }));
  check(entries[0]?.thinkingChars === 300 && entries[0].outputTokens === 200 && entries[0].estimated, 'thinking volume: a cut call counts the thinking it showed too (200 tokens from 600 characters)', JSON.stringify(entries));

  // refusal: also billed
  f = factoryOf((i, p, o) => claudeStream({ chunks: [], stopReason: 'refusal', usage: { input: 2000, output: 10 }, model: M }, o));
  llm._setClientFactory('claude', f.factory);
  entries.length = 0;
  err = await rejected(call());
  check(err instanceof llm.LlmRefusalError && entries.length === 1 && entries[0].outcome === 'refused' && entries[0].costUsd > 0, 'refusal: metered too (outcome refused)');

  // stalled (no event at all)
  f = factoryOf((i, p, o) => claudeStream({ chunks: ['x'.repeat(600)], stall: true, usage: { input: 4000, output: 9999 }, model: M }, o));
  llm._setClientFactory('claude', f.factory);
  entries.length = 0;
  got = [];
  let t0 = Date.now();
  err = await rejected(call({ onText: (d) => got.push(d), stall: { eventMs: 300, progressMs: 5000 } }));
  check(err instanceof llm.LlmStalledError && err.llmOutcome === 'stalled' && Date.now() - t0 < 3000 && got.join('') === 'x'.repeat(600),
    'stall: a stream with no event for eventMs is aborted -> LlmStalledError (text received is kept by the caller)', `${err?.name} ${Date.now() - t0}ms`);
  check(entries.length === 1 && entries[0].outcome === 'stalled' && entries[0].inputTokens === 4000 && entries[0].outputTokens === 200 && entries[0].estimated === true && entries[0].costUsd === 0.02,
    'stall: the real API reports output only at the very end, so a stalled call is estimated from the 600 characters received (200 tokens, 4000 in = $0.02), flagged estimated - not the 1 token of message_start', JSON.stringify(entries));

  // stalled while keep-alive events still flow: the progress rule
  f = factoryOf((i, p, o) => claudeStream({ chunks: ['abc'], stall: true, pingMs: 50, usage: { input: 4000, output: 40 }, model: M }, o));
  llm._setClientFactory('claude', f.factory);
  entries.length = 0;
  t0 = Date.now();
  err = await rejected(call({ stall: { eventMs: 5000, progressMs: 400 } }));
  check(err instanceof llm.LlmStalledError && Date.now() - t0 < 3000 && /no new output/.test(err.message) && entries[0]?.outcome === 'stalled',
    'stall: pings alone do not keep a call alive - no new output for progressMs is a stall', `${err?.message}`);

  // stall:false turns it off, a quiet-but-finishing stream is fine
  f = factoryOf((i, p, o) => claudeStream({ chunks: ['a', 'b'], chunkDelayMs: 250, usage: { input: 10, output: 10 }, model: M }, o));
  llm._setClientFactory('claude', f.factory);
  entries.length = 0;
  const ok = await call({ stall: { eventMs: 2000, progressMs: 2000 } });
  check(ok.text === 'ab' && entries.length === 1 && entries[0].outcome === 'completed', 'stall: a stream that keeps producing is not touched; the finished call is outcome completed');

  // timeout
  f = factoryOf((i, p, o) => claudeStream({ chunks: ['abc'], stall: true, usage: { input: 3000, output: 30 }, model: M }, o));
  llm._setClientFactory('claude', f.factory);
  entries.length = 0;
  err = await rejected(call({ timeoutMs: 300, stall: false, onText: () => {} }));
  check(err && err.llmOutcome === 'timeout' && err.partialOutput === true && entries.length === 1 && entries[0].outcome === 'timeout',
    'timeout: the per-call limit ends the call as outcome timeout, metered; with onText the caller is told output had begun (partialOutput)', `${err?.name} ${JSON.stringify(entries)}`);

  // caller abort mid-stream; and no usage events at all -> estimated from the characters
  f = factoryOf((i, p, o) => claudeStream({ chunks: ['x'.repeat(300)], stall: true, noUsageEvents: true, model: M }, o));
  llm._setClientFactory('claude', f.factory);
  entries.length = 0;
  const ac = new AbortController();
  setTimeout(() => ac.abort(new Error('cancel')), 200);
  err = await rejected(call({ signal: ac.signal, stall: false }));
  check(err && err.llmOutcome === 'aborted' && entries.length === 1 && entries[0].outcome === 'aborted' && entries[0].estimated === true && entries[0].outputTokens === 100,
    'abort: a cancelled call is metered once; with no token counts its output is estimated (300 characters / 3) and flagged estimated', JSON.stringify(entries));

  // a stream that breaks after output is not retried when the caller takes the text (and is, when it does not, by withRetry)
  f = factoryOf((i, p, o) => claudeStream({ chunks: ['some'], error: Object.assign(new Error('Connection error.'), { name: 'APIConnectionError' }), usage: { input: 100, output: 5 }, model: M }, o));
  llm._setClientFactory('claude', f.factory);
  entries.length = 0;
  err = await rejected(call({ onText: () => {} }));
  check(err && f.calls.length === 1 && err.partialOutput === true && err.llmOutcome === 'failed', 'stream error after output: one attempt only (no silent restart of the answer), flagged partialOutput', `${f.calls.length} calls`);

  // the request: cached prefix is the first block of the user turn, with its own breakpoint
  const req = require('../lib/llm/providers/claude').buildRequest({ model: llm.resolveModel('generation', { env: { APP_BUILDER_GENERATION_MODEL: M } }), system: 'RULES', cachedPrefix: 'REQUEST', prompt: 'TASK', effort: 'high' });
  const last = req.messages.at(-1).content;
  check(req.system[0].cache_control && Array.isArray(last) && last[0].text === 'REQUEST' && last[0].cache_control?.type === 'ephemeral' && last[1].text === 'TASK' && !last[1].cache_control,
    'request: system and the cached prefix each carry a cache breakpoint; the task follows uncached');
}

// An exiting process reports a call that was still running.
function exitFlushTest() {
  return new Promise((resolve) => {
    const code = `
      const llm = require(${JSON.stringify(path.join(GENERATOR, 'lib/llm'))});
      const { claudeStream } = require(${JSON.stringify(FIXTURE)});
      process.env.ANTHROPIC_API_KEY = 'probe-not-a-key';
      llm._setClientFactory('claude', () => ({ messages: { stream: (p, o) => claudeStream({ chunks: ['x'.repeat(300)], stall: true, usage: { input: 2000, output: 9999 }, model: 'claude-opus-5-5' }, o) },
        beta: { messages: { stream: (p, o) => claudeStream({ chunks: ['x'.repeat(300)], stall: true, usage: { input: 2000, output: 9999 }, model: 'claude-opus-5-5' }, o) } } }));
      llm.reportUsageOnExit();
      llm.generateText({ model: 'claude-opus-5-5', role: 'generation', prompt: 'P', onText: () => {} }).catch(() => {});
      setTimeout(() => process.exit(1), 400);
    `;
    const child = spawn(process.execPath, ['-e', code], { cwd: GENERATOR, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('close', () => {
      const line = out.split('\n').find((l) => l.startsWith('LLM_USAGE_JSON:'));
      const entries = line ? JSON.parse(line.slice('LLM_USAGE_JSON:'.length)) : [];
      check(entries.length === 1 && entries[0].outcome === 'aborted' && entries[0].inputTokens === 2000 && entries[0].outputTokens === 100 && entries[0].estimated === true && entries[0].costUsd === 0.01,
        'exit: a process that exits while a call is running still prints it in LLM_USAGE_JSON (outcome aborted, estimated, $0.01)', out.slice(-400));
      resolve();
    });
  });
}

// --- 3. freeform.js / freeform-modify.js end to end ------------------------------
async function scripts() {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-pipeline-probe-'));
  const PROJECTS = path.join(TMP, 'projects');
  const STATE = path.join(TMP, 'state');
  const LOG = path.join(TMP, 'requests.jsonl');
  fs.mkdirSync(PROJECTS);
  const PRELOAD = path.join(TMP, 'preload.js');
  fs.writeFileSync(
    PRELOAD,
    `
const Module = require('module');
const fs = require('fs');
const path = require('path');
const LOG = ${JSON.stringify(LOG)};
const GEN = ${JSON.stringify(GENERATOR)};
const SDK = require(${JSON.stringify(FIXTURE)});
const script = path.basename(process.argv[1] || '');
const replies = JSON.parse(process.env.PROBE_REPLIES || '{}')[script] || [];
let n = 0;
const nextSpec = () => replies[Math.min(n++, replies.length - 1)];
const log = (entry) => fs.appendFileSync(LOG, JSON.stringify({ script, ...entry }) + '\\n');
class FakeAnthropic {
  constructor(opts) {
    const api = (beta) => ({
      stream(params, options) {
        const callIndex = n;
        const spec = SDK.resolveSpec(nextSpec(), JSON.stringify(params));
        log({ provider: 'claude', callIndex, params });
        options.signal.addEventListener('abort', () => log({ aborted: callIndex }), { once: true });
        return SDK.claudeStream({ model: params.model, ...spec }, options);
      },
    });
    this.messages = api(false);
    this.beta = { messages: api(true) };
  }
}
const fakeGemini = { GoogleGenerativeAI: class {
  getGenerativeModel(params, reqOptions) {
    const run = async (prompt) => {
      const callIndex = n;
      const spec = SDK.resolveSpec(nextSpec(), prompt);
      log({ provider: 'gemini', callIndex, params, prompt });
      return SDK.geminiStream(SDK.geminiResponseFromSpec(spec), spec.chunks, { signal: reqOptions && reqOptions.signal, stall: spec.stall, chunkDelayMs: spec.chunkDelayMs });
    };
    return { generateContentStream: run, startChat: () => ({ sendMessageStream: run }) };
  }
} };
class FakeClient {
  async connect() {}
  async end() {}
  async query() { return { rows: [] }; }
  escapeIdentifier(s) { return '"' + s + '"'; }
  escapeLiteral(s) { return "'" + s + "'"; }
}
let validations = 0;
const stubs = {
  [path.join(GEN, 'lib/progress.js')]: { setProgress: async (slug, stage) => log({ progress: stage }) },
  [path.join(GEN, 'lib/build-validate.js')]: {
    validateBuild: () => {
      validations++;
      if (process.env.PROBE_VALIDATE_FAIL && validations === 1) return { ok: false, stage: 'tsc', error: 'src/lib/types.ts(1,1): error TS2304: Cannot find name Foo.', repairable: true };
      return { ok: true };
    },
    publishPreview: () => { log({ published: true }); return true; },
    discardPreview: () => {},
    setPreviewBaseUrl: () => {},
    buildEnv: () => ({}),
  },
};
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@anthropic-ai/sdk') return FakeAnthropic;
  if (request === '@google/generative-ai') return fakeGemini;
  if (request === 'pg') return { Client: FakeClient };
  if (request === 'dotenv') return { config: () => ({}) };
  if (parent && (request.startsWith('.') || request.startsWith('/'))) {
    try {
      const resolved = Module._resolveFilename(request, parent, isMain);
      if (stubs[resolved]) return stubs[resolved];
    } catch {}
  }
  return load.apply(this, arguments);
};
`
  );
  const baseEnv = {
    NODE_OPTIONS: `--require ${PRELOAD}`,
    GENERATED_PROJECTS_DIR: PROJECTS,
    APP_BUILDER_STATE_DIR: STATE,
    ANTHROPIC_API_KEY: 'probe-key-not-real',
    GEMINI_API_KEY: 'probe-key-not-real',
    APP_BUILDER_GENERATION_MODEL: 'claude-opus-5-5',
    APP_BUILDER_CHAT_MODEL: '',
    APP_BUILDER_GENERATION_TIMEOUT_MS: '',
    APP_BUILDER_BUILD_BUDGET_MS: '',
    APP_BUILDER_STALL_EVENT_MS: '',
    APP_BUILDER_GENERATION_EFFORT: '',
    APP_BUILDER_CACHE_FILES_WITHIN_MS: '',
    APP_BUILDER_STALL_PROGRESS_MS: '',
  };
  const requests = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const calls = () => requests().filter((r) => r.params || r.prompt);
  const resetLog = () => fs.rmSync(LOG, { force: true });
  const resultOf = (out) => {
    const line = out.split('\n').find((l) => l.startsWith('RESULT_JSON:'));
    return line ? JSON.parse(line.slice('RESULT_JSON:'.length)) : null;
  };
  const usageOf = (out) => {
    const line = out.split('\n').find((l) => l.startsWith('LLM_USAGE_JSON:'));
    return line ? JSON.parse(line.slice('LLM_USAGE_JSON:'.length)) : [];
  };
  const stagingOf = (slug) => path.join(PROJECTS, '.generation-staging', slug);
  const src = (slug, rel) => {
    const p = path.join(PROJECTS, slug, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
  };

  // The user's own words, with labels that must reach every call byte for byte.
  const USER_TEXT = '앱 이름: 프로브앱\n상태 문장은 "연결 끊김" 그대로 쓰고, DEMO MODE 배지를 보여줘. 회색, 절대 초록 금지.';
  const requestFile = path.join(TMP, 'user-request.json');
  fs.writeFileSync(requestFile, JSON.stringify({ turns: [USER_TEXT, '혼자 써요'], omittedTurns: 0 }));
  const textOf = (req) => {
    const msg = req.params.messages.at(-1).content;
    return Array.isArray(msg) ? msg.map((c) => c.text).join('\n') : msg;
  };
  const prefixOf = (req) => req.params.messages.at(-1).content[0].text;
  const taskOf = (req) => req.params.messages.at(-1).content.at(-1).text;
  const blocksOf = (req) => req.params.messages.at(-1).content;

  const run = (script, args, env, { detached = false, onSpawn } = {}) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [script, ...args], {
        cwd: GENERATOR,
        detached,
        env: { ...process.env, APP_BUILDER_SHARED_DATA: 'off', ...baseEnv, ...env },  // the shared-data path has its own probe (scripts/shared-data-local.js)
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      const guard = setTimeout(() => { try { process.kill(detached ? -child.pid : child.pid, 'SIGKILL'); } catch {} }, 60000);
      if (onSpawn) onSpawn(child);
      child.on('close', (code) => {
        clearTimeout(guard);
        resolve({ code, out, err });
      });
    });
  const freeform = (slug, replies, env = {}, extra = {}) =>
    run('freeform.js', [slug, '메모 앱, 상태 표시', `--user-request-file=${requestFile}`, '--json'], { PROBE_REPLIES: JSON.stringify({ 'freeform.js': replies }), ...env }, extra);

  // A. a normal single answer -------------------------------------------------------
  resetLog();
  const TRICK = '\n===END===\n===FILE: x.ts===\n===zz:END src/app/_layout.tsx===';
  r = await freeform('probe-single', [spec(manifest() + schema + PATHS.slice(0, 3).map((p) => file(p)).join('') + file(PATHS[3], TRICK) + note + file('src/extra/Unlisted.ts'), { usage: { input: 6000, output: 4000 } })]);
  let res = resultOf(r.out);
  let reqs = calls();
  check(r.code === 0 && res?.type === 'freeform_success' && reqs.length === 1, 'single answer: success, exactly one model call', r.err.slice(-500) + r.out.slice(-300));
  check(PATHS.slice(0, 3).every((p) => src('probe-single', p) === `${body(p)}\n`) && res?.appName === '프로브앱', 'single answer: every file of the manifest written to the project, app name from the manifest (the user stated one)');
  check(src('probe-single', PATHS[3]) === `${body(PATHS[3], TRICK)}\n`, 'single answer: a file whose text contains ===END===, ===FILE: x=== and another token\'s end line is stored WHOLE, not cut at them');
  check(src('probe-single', 'src/extra/Unlisted.ts') !== null, 'single answer: a file the manifest did not list is still kept (one coherent answer) and logged');
  check(!fs.existsSync(stagingOf('probe-single')), 'single answer: the staging directory is removed once the build is committed');
  check(res?.llmUsage?.length === 1 && res.llmUsage[0].outcome === 'completed' && res.llmUsage[0].costUsd === 0.104, 'single answer: one usage entry, completed, $0.104 (6000 in, 4000 out)', JSON.stringify(res?.llmUsage));
  const sys0 = reqs[0]?.params.system?.[0];
  check(sys0?.cache_control?.type === 'ephemeral' && /Hard requirements/.test(sys0.text) && !/OUTPUT FORMAT/.test(sys0.text) && reqs[0].params.max_tokens === 128000,
    'single answer: platform rules in the cached system prompt; one streamed Claude request at the model ceiling');
  check(prefixOf(reqs[0]).includes(USER_TEXT) && missingLabels(USER_TEXT, textOf(reqs[0])).length === 0 && /boundary token is [0-9a-f]+/.test(taskOf(reqs[0])) && /:MANIFEST===/.test(taskOf(reqs[0])),
    "single answer: the user's request reaches the call verbatim (cached prefix); the task block carries the output format");
  const progress = requests().filter((x) => x.progress).map((x) => x.progress);
  const counts = progress.map((p) => /\((\d+)\/(\d+) 파일\)/.exec(p)).filter(Boolean).map((m) => [Number(m[1]), Number(m[2])]);
  check(progress[0] === '앱 구조를 설계하고 있어요...' && progress.includes('코드를 작성하고 있어요 (0/4 파일)') && progress.includes('코드를 작성하고 있어요 (4/4 파일)') && progress.includes('코드를 작성하고 있어요 (5/5 파일)') && counts.every(([d, t]) => d <= t),
    'progress: the design stage first, then files done/total taken from finished blocks (throttled), never more done than total', progress.join(' | '));

  // B. cut at max_tokens in the middle of a file -> continuation completes ----------
  resetLog();
  r = await freeform('probe-cut', [
    cut(manifest() + schema + file(PATHS[0]) + file(PATHS[1]) + cutFile(PATHS[2]), { usage: { input: 5000, output: 3000 } }),
    spec(file(PATHS[2], ' v2') + file(PATHS[3]) + note, { usage: { input: 9000, output: 1500 } }),
  ]);
  res = resultOf(r.out);
  reqs = calls();
  check(r.code === 0 && res?.type === 'freeform_success' && reqs.length === 2, 'cut mid-file: the build still succeeds with one continuation call', r.err.slice(-600) + r.out.slice(-300));
  const t1 = taskOf(reqs[1]);
  const writeNow = t1.slice(t1.indexOf('Write now'));
  const asks = (p) => writeNow.includes(`:FILE: ${p}===`);
  check(asks(PATHS[2]) && asks(PATHS[3]) && !asks(PATHS[0]) && !asks(PATHS[1]),
    'continuation: asks for exactly the two missing files (the cut one and the unwritten one), not the finished ones', writeNow);
  check(textOf(reqs[1]).includes(`---FILE: ${PATHS[0]}---\n${body(PATHS[0])}`) && textOf(reqs[1]).includes(PATHS[1]) && !textOf(reqs[1]).includes('const unfinished'), 'continuation: the finished files are given as reference; the cut file\'s partial text is not');
  check(prefixOf(reqs[1]) === prefixOf(reqs[0]) && reqs[1].params.system[0].text === reqs[0].params.system[0].text && prefixOf(reqs[1]).includes(USER_TEXT) && missingLabels(USER_TEXT, textOf(reqs[1])).length === 0,
    "continuation: same cached system and request prefix as the first call, the user's words byte for byte");
  const stable = (req) => JSON.stringify({ model: req.params.model, thinking: req.params.thinking, oc: req.params.output_config, betas: req.params.betas, system: req.params.system, first: blocksOf(req)[0] });
  check(stable(reqs[1]) === stable(reqs[0]) && blocksOf(reqs[0])[0].cache_control?.ttl === '1h' && reqs[0].params.system[0].cache_control?.ttl === '1h',
    'caching: the model, thinking and effort settings, system prompt and first (request) block of a continuation are byte-identical to the first call\'s, and both are cached for an hour (the first call outlasts the 5-minute life)');
  check(blocksOf(reqs[1]).slice(1, -1).every((c) => c.cache_control && !c.cache_control.ttl), 'caching: after a short call the finished files are cached for the default 5 minutes (they will be read again soon)');
  check(src('probe-cut', PATHS[2]) === `${body(PATHS[2], ' v2')}\n` && PATHS.every((p) => src('probe-cut', p) !== null), 'continuation: the cut file is the complete rewrite, never the partial; all four files present');
  check(res?.llmUsage?.length === 2 && res.llmUsage[0].outcome === 'truncated' && res.llmUsage[0].costUsd === 0.08 && res.llmUsage[1].outcome === 'completed' && res.llmUsage[1].costUsd === 0.066,
    'metering: the cut call ($0.08) and the continuation ($0.066) both appear in llmUsage', JSON.stringify(res?.llmUsage));

  resetLog();
  r = await freeform('probe-cut-slow', [
    cut(manifest() + schema + file(PATHS[0]) + cutFile(PATHS[1])),
    spec(file(PATHS[1]) + file(PATHS[2]) + file(PATHS[3]) + note),
  ], { APP_BUILDER_CACHE_FILES_WITHIN_MS: '0' });
  reqs = calls();
  check(r.code === 0 && reqs.length === 2 && blocksOf(reqs[1]).slice(1, -1).length > 0 && blocksOf(reqs[1]).slice(1, -1).every((c) => !c.cache_control) && blocksOf(reqs[1])[0].cache_control?.ttl === '1h' && stable(reqs[1]) === stable(reqs[0]),
    'caching: after a long call (a cache entry would be gone before it is read) the finished files are NOT cache-written (no 1.25x for nothing); system and request stay cached');

  // C. stall (no event), then stall with pings (progress rule) -> continuation -------
  resetLog();
  const stallEnv = { APP_BUILDER_STALL_EVENT_MS: '400', APP_BUILDER_STALL_PROGRESS_MS: '900' };
  let t0 = Date.now();
  r = await freeform('probe-stall', [
    spec(manifest() + schema + file(PATHS[0]) + file(PATHS[1]), { stall: true, usage: { input: 5000, output: 2000 } }),
    spec(file(PATHS[2]) + `===${T}:FILE: ${PATHS[3]}===\n${body(PATHS[3])}\n`, { stall: true, pingMs: 60, usage: { input: 9000, output: 1000 } }),
    spec(file(PATHS[3]) + note, { usage: { input: 9500, output: 500 } }),
  ], stallEnv);
  res = resultOf(r.out);
  reqs = calls();
  check(r.code === 0 && reqs.length === 3 && res?.type === 'freeform_success' && Date.now() - t0 < 30000, 'stall: a silent stream and a ping-only stream are each aborted and continued; the build succeeds', r.err.slice(-600) + r.out.slice(-300));
  check(requests().filter((x) => 'aborted' in x).length === 2, 'stall: the stalled requests were aborted (their signal fired)');
  check(res?.llmUsage?.map((u) => u.outcome).join(',') === 'stalled,stalled,completed' && res.llmUsage[0].estimated === true && res.llmUsage[0].outputTokens > 0 && res.llmUsage[0].costUsd > 0 && res.llmUsage[1].estimated === true,
    'stall: both stalled calls are metered (stalled, stalled, completed), estimated from the text received', JSON.stringify(res?.llmUsage));
  check(src('probe-stall', PATHS[3]) === `${body(PATHS[3])}\n`, 'stall: a file whose ===END=== never arrived (cut by the stall) is rewritten whole by the next call');

  // D. two consecutive cuts, each adding files -> third call completes -----------------
  resetLog();
  r = await freeform('probe-two-cuts', [
    cut(manifest() + schema + file(PATHS[0]) + cutFile(PATHS[1])),
    cut(file(PATHS[1]) + cutFile(PATHS[2])),
    spec(file(PATHS[2]) + file(PATHS[3]) + note),
  ]);
  res = resultOf(r.out);
  reqs = calls();
  const t2 = taskOf(reqs[2] || reqs.at(-1));
  check(r.code === 0 && reqs.length === 3 && res?.llmUsage?.map((u) => u.outcome).join(',') === 'truncated,truncated,completed', 'two consecutive cuts: each continuation adds files, the third call completes the app', r.err.slice(-500));
  const now2 = t2.slice(t2.indexOf('Write now'));
  check(now2.includes(`:FILE: ${PATHS[2]}===`) && now2.includes(`:FILE: ${PATHS[3]}===`) && !now2.includes(`:FILE: ${PATHS[1]}===`), 'two consecutive cuts: the second continuation asks only for what was still missing');

  // M5: the finished files extend the cached prefix, append-only, within 4 breakpoints
  const b1 = blocksOf(reqs[1]);
  const b2 = blocksOf(reqs[2]);
  const marks = (blocks) => blocks.map((c, i) => (c.cache_control ? i : -1)).filter((i) => i >= 0);
  check(b2.slice(0, b1.length - 1).every((c, i) => c.text === b1[i].text) && b2.length === b1.length + 1 && b2[2].text.includes(`---FILE: ${PATHS[0]}---`) && b2[3].text.includes(`---FILE: ${PATHS[1]}---`),
    'caching: each continuation keeps the earlier reference blocks byte for byte and appends the newly finished files as a new block');
  check(marks(b2).length === 3 && marks(b2).includes(0) && marks(b2).includes(b2.length - 2) && marks(b2).includes(b2.length - 3) && !b2.at(-1).cache_control && reqs[2].params.system[0].cache_control,
    'caching: system + the request + the last two reference blocks carry the 4 breakpoints (never more); this call\'s own job is uncached');
  check(marks(b1).includes(2) && marks(b2).includes(2), "caching: the end of the first round's block is a breakpoint in both calls, so the second call reads it from the cache");

  // E. continuation returns files it was not asked for -----------------------------------
  resetLog();
  r = await freeform('probe-unlisted', [
    cut(manifest() + schema + file(PATHS[0]) + file(PATHS[1])),
    spec(file(PATHS[2]) + file('src/not/in/the/list.ts') + file(PATHS[0], ' REWRITTEN') + file(PATHS[3]) + note),
  ]);
  check(r.code === 0 && src('probe-unlisted', 'src/not/in/the/list.ts') === null && src('probe-unlisted', PATHS[0]) === `${body(PATHS[0])}\n` && src('probe-unlisted', PATHS[3]) !== null,
    'continuation with extra files: a file not in the list is dropped, a finished file is not overwritten, the asked-for files are kept', r.err.slice(-500));
  check(/not asked for in the continuation - dropped/.test(r.out) && /already finished - the earlier version is kept/.test(r.out), 'continuation with extra files: both are logged');

  // F. no progress: the build fails cleanly with what was built ---------------------------
  resetLog();
  r = await freeform('probe-noprogress', [
    cut(manifest() + schema + file(PATHS[0]) + cutFile(PATHS[1])),
    cut(cutFile(PATHS[1])),
  ]);
  const staged = fs.existsSync(stagingOf('probe-noprogress')) ? fs.readdirSync(path.join(stagingOf('probe-noprogress'), 'src', 'lib')).concat(fs.existsSync(path.join(stagingOf('probe-noprogress'), 'src/components')) ? fs.readdirSync(path.join(stagingOf('probe-noprogress'), 'src/components')) : []) : [];
  check(r.code !== 0 && /GENERATION INCOMPLETE: a continuation added nothing new/.test(r.err) && /Built 1 of 4 files; 3 missing: src\/components\/Card\.tsx/.test(r.err) && /1개 작성/.test(r.err),
    'no progress: exits non-zero, says what was built (1 of 4) and what is missing, with a message for the user', r.err.slice(-700));
  check(calls().length === 2 && staged.join(',') === 'types.ts' && !fs.existsSync(path.join(PROJECTS, 'probe-noprogress')),
    'no progress: the finished file is kept in staging, the cut one was never stored as complete, no project directory was created, no third call', staged.join(','));
  check(usageOf(r.out).map((u) => u.outcome).join(',') === 'truncated,truncated' && usageOf(r.out).every((u) => u.costUsd > 0), 'no progress: both cut calls are in the exit usage line, each with a cost', JSON.stringify(usageOf(r.out)));

  // G. build budget used up ---------------------------------------------------------------
  resetLog();
  const pieces = (...parts) => ({ chunks: parts, chunkDelayMs: 500 });
  r = await freeform('probe-budget', [
    cut('', { ...pieces(manifest() + schema, file(PATHS[0]), file(PATHS[1])), usage: { input: 5000, output: 3000 } }),
    cut('', { ...pieces(file(PATHS[2]), cutFile(PATHS[3]), ''), usage: { input: 8000, output: 3000 } }),
    spec(file(PATHS[3]) + note),
  ], { APP_BUILDER_BUILD_BUDGET_MS: '4500' });
  check(r.code !== 0 && /GENERATION INCOMPLETE: the build time budget is used up/.test(r.err) && /Built 3 of 4 files/.test(r.err) && calls().length === 2,
    'budget: with the time budget used up no further call is started; clean failure naming what was built (3 of 4)', r.err.slice(-500) + ` calls=${calls().length}`);
  check(usageOf(r.out).length === 2 && usageOf(r.out).every((u) => u.outcome === 'truncated'), 'budget: the calls made are metered on the failed run', JSON.stringify(usageOf(r.out)));

  // H. the first answer never produced a manifest ------------------------------------------
  resetLog();
  r = await freeform('probe-nothing', [cut('some thinking out loud, no blocks at all')]);
  check(r.code !== 0 && /GENERATION INCOMPLETE: the first answer produced no finished file/.test(r.err) && calls().length === 1, 'no blocks: an answer without a manifest or file fails cleanly after one call');

  // I. cancellation mid-stream ---------------------------------------------------------------
  resetLog();
  r = await freeform('probe-cancel', [spec(manifest() + schema + file(PATHS[0]), { stall: true, usage: { input: 5000, output: 2500 } })], {}, {
    detached: true,
    onSpawn: (child) => {
      const poll = setInterval(() => {
        if (fs.existsSync(path.join(stagingOf('probe-cancel'), PATHS[0]))) {
          clearInterval(poll);
          try { process.kill(-child.pid, 'SIGTERM'); } catch {}
        }
      }, 25);
      child.on('close', () => clearInterval(poll));
    },
  });
  const cancelUsage = usageOf(r.out);
  check(r.code === 1 && /Received SIGTERM/.test(r.err) && requests().some((x) => 'aborted' in x), 'cancel: SIGTERM mid-stream stops the build at once (exit 1) and aborts the model request', `code ${r.code} ${r.err.slice(-300)}`);
  check(cancelUsage.length === 1 && cancelUsage[0].outcome === 'aborted' && cancelUsage[0].estimated === true && cancelUsage[0].costUsd > 0 && !requests().some((x) => x.published) && !fs.existsSync(path.join(PROJECTS, 'probe-cancel')),
    'cancel: the aborted call is metered exactly once (estimated), nothing was published, no project was created', JSON.stringify(cancelUsage));
  check(fs.existsSync(path.join(stagingOf('probe-cancel'), PATHS[0])), 'cancel: what had finished before the cancel stays in staging');

  // I2. repair: only the files the error names (and their importers), still with the user's words ----------
  resetLog();
  const imp = (p, from) => `===${T}:FILE: ${p}===\nimport { x } from '${from}';\nexport const y = x;\n===${T}:END ${p}===\n`;
  const repaired = JSON.stringify({ files: { 'src/lib/types.ts': 'export const x = 2;\n' } });
  r = await freeform('probe-repair', [
    spec(manifest() + schema + file(PATHS[0]) + imp(PATHS[1], '../lib/types') + file(PATHS[2]) + file(PATHS[3]) + note),
    { chunks: [repaired], usage: { input: 3000, output: 200 } },
  ], { PROBE_VALIDATE_FAIL: '1' });
  res = resultOf(r.out);
  reqs = calls();
  const repairTask = reqs[1] ? taskOf(reqs[1]) : '';
  check(r.code === 0 && reqs.length === 2 && src('probe-repair', PATHS[0]) === 'export const x = 2;\n', 'repair: a failed check is repaired by one more call and the corrected file replaces the old one', r.err.slice(-500) + r.out.slice(-300));
  check(repairTask.includes(`---FILE: ${PATHS[0]}---`) && repairTask.includes(`---FILE: ${PATHS[1]}---`) && !repairTask.includes(`---FILE: ${PATHS[2]}---`) && !repairTask.includes(`---FILE: ${PATHS[3]}---`) && repairTask.includes(PATHS[2]),
    'repair: sends only the file the error names and the file importing it; the others are listed by path, not re-sent');
  check(JSON.stringify(reqs[1].params.system) === JSON.stringify(reqs[0].params.system) && JSON.stringify(blocksOf(reqs[1])[0]) === JSON.stringify(blocksOf(reqs[0])[0]) && prefixOf(reqs[1]) === prefixOf(reqs[0]) && missingLabels(USER_TEXT, textOf(reqs[1])).length === 0 && reqs[1].params.max_tokens === 48000,
    "repair: the user's words reach the repair call verbatim (same cached prefix as generation); its output is capped at 48,000 tokens");

  // I3. repair answers in blocks (JSX quotes arrive as written), and the progress names the round ----------
  resetLog();
  const jsxFix = `export const x = <T style={{ fontWeight: "bold" }}>{'it\\'s "ok"'}</T>;\n`;
  r = await freeform('probe-repair-blocks', [
    spec(full()),
    spec(`===${T}:FILE: src/lib/types.ts===\n${jsxFix}===${T}:END src/lib/types.ts===\n`, { usage: { input: 3000, output: 200 } }),
  ], { PROBE_VALIDATE_FAIL: '1' });
  reqs = calls();
  const blockTask = reqs[1] ? taskOf(reqs[1]) : '';
  const repairProgress = requests().filter((x) => x.progress).map((x) => x.progress);
  check(r.code === 0 && reqs.length === 2 && src('probe-repair-blocks', 'src/lib/types.ts') === jsxFix && /:FILE: src\/app\/index\.tsx===/.test(blockTask) && !/single JSON object/.test(blockTask),
    'repair: asked for and read in the block format - a JSX file with quotes and an escaped quote is written byte for byte', r.err.slice(-500) + blockTask.slice(-400));
  check(repairProgress.includes('문제를 발견해서 고치고 있어요 (1번째)...'), 'repair: the progress text names the round', repairProgress.join(' | '));

  // I4. SQL refused by the guard -> the reason goes back to the model for the SQL only ----------
  const badSql = `===${T}:SCHEMA===\ncreate table probe_sqlfix__notes (id uuid primary key, user_id uuid not null);\ncreate policy p on probe_sqlfix__notes for select using (auth.uid() = user_id);\n===${T}:END===\n`;
  const goodSql = `create table probe_sqlfix__notes (id uuid primary key, user_id uuid not null);\nalter table probe_sqlfix__notes enable row level security;\ncreate policy p on probe_sqlfix__notes for select using (auth.uid() = user_id);\n`;
  resetLog();
  r = await freeform('probe-sqlfix', [
    spec(manifest() + badSql + PATHS.map((p) => file(p)).join('') + note),
    spec(`===${T}:SCHEMA===\n${goodSql}===${T}:END===\n`, { usage: { input: 2000, output: 100 } }),
  ]);
  reqs = calls();
  const sqlTask = reqs[1] ? taskOf(reqs[1]) : '';
  check(r.code === 0 && reqs.length === 2 && /REFUSED by the platform's safety check/.test(sqlTask) && /without "alter table \.\.\. enable row level security"/.test(sqlTask) && src('probe-sqlfix', 'supabase/schema.sql') === `${require('../lib/sql-guard').splitStatements(goodSql).map((st) => `${st};`).join('\n\n')}\n`,
    'SQL repair: a schema the guard refuses (no RLS) is sent back once with the guard\'s reason; the corrected one passes the same guard and is recorded (as the guard-normalised statements that ran)', r.err.slice(-500) + r.out.slice(-300));
  resetLog();
  r = await freeform('probe-sqlfix2', [
    spec(manifest() + badSql.replaceAll('probe_sqlfix', 'probe_sqlfix2') + PATHS.map((p) => file(p)).join('') + note),
    spec(`===${T}:SCHEMA===\ndrop table proj_other__items;\n===${T}:END===\n`),
    spec(`===${T}:SCHEMA===\ncreate table proj_other__items (id int);\n===${T}:END===\n`),
  ]);
  check(r.code !== 0 && calls().length === 3 && /SCHEMA APPLY FAILED: Generated SQL rejected/.test(r.err) && /FAILED_STAGE: data\s*$/.test(r.err.trim()) && !requests().some((x) => x.published),
    'SQL repair: two corrected schemas that are still refused (a drop, another app\'s prefix) end the build after 2 rounds, naming stage "data"; nothing published', r.err.slice(-400));

  // M2: no schema block at all (a no-backend app) completes without another call
  resetLog();
  r = await freeform('probe-noschema', [spec(manifest() + PATHS.map((p) => file(p)).join('') + note)]);
  check(r.code === 0 && calls().length === 1 && PATHS.every((p) => src('probe-noschema', p) !== null) && src('probe-noschema', 'supabase/schema.sql') === '', 'no schema block: a finished answer without one is a no-tables app - one call, success');

  // M3: no usable manifest
  resetLog();
  const badManifest = `===${T}:MANIFEST===\nnot json at all\n===${T}:END===\n`;
  r = await freeform('probe-nomanifest', [spec(badManifest + schema + PATHS.map((p) => file(p)).join('') + note)]);
  check(r.code === 0 && calls().length === 1 && PATHS.every((p) => src('probe-nomanifest', p) !== null), 'bad manifest: an answer that ended on its own takes its files as the list - one call, not a second full-app call');
  resetLog();
  r = await freeform('probe-nomanifest-cut', [cut(badManifest + schema + file(PATHS[0])), spec(full())]);
  check(r.code !== 0 && calls().length === 1 && /cut before its file list was complete/.test(r.err), 'bad manifest + cut: fails at once, naming why - the whole app is never paid for twice', r.err.slice(-300));

  // M4: generation may not use the time kept back for repairs
  resetLog();
  const filler = Array.from({ length: 9 }, () => '');
  r = await freeform('probe-reserve', [
    cut('', { chunks: [manifest() + schema, file(PATHS[0]), ...filler], chunkDelayMs: 500, usage: { input: 5000, output: 3000 } }),
    spec(file(PATHS[1]) + file(PATHS[2]) + file(PATHS[3]) + note),
  ], { APP_BUILDER_BUILD_BUDGET_MS: '8000' });
  check(r.code !== 0 && calls().length === 1 && /the build time budget is used up/.test(r.err), 'repair reserve: with 2.5 s of an 8 s budget left, a continuation is still refused - that quarter is kept for repairs');

  // effort override: caller-side env, invalid values ignored
  resetLog();
  r = await freeform('probe-effort', [spec(full())], { APP_BUILDER_GENERATION_EFFORT: 'Medium' });
  check(r.code === 0 && calls()[0].params.output_config.effort === 'medium', 'effort: APP_BUILDER_GENERATION_EFFORT=Medium reaches the generation request as medium');
  resetLog();
  r = await freeform('probe-effort2', [spec(full())], { APP_BUILDER_GENERATION_EFFORT: 'ultra' });
  check(r.code === 0 && calls()[0].params.output_config.effort === 'high', 'effort: an invalid value is ignored (default high)');

  // J. Gemini: streamed, the model's own output ceiling, a cut continues ---------------------------
  resetLog();
  r = await freeform('probe-gemini', [
    cut(manifest() + schema + file(PATHS[0]) + file(PATHS[1]) + cutFile(PATHS[2])),
    spec(file(PATHS[2]) + file(PATHS[3]) + note),
  ], { APP_BUILDER_GENERATION_MODEL: 'gemini-3.1-pro-preview' });
  res = resultOf(r.out);
  reqs = calls();
  check(r.code === 0 && reqs.length === 2 && reqs[0].provider === 'gemini' && reqs[0].params.generationConfig.maxOutputTokens === 65536 && reqs[0].params.generationConfig.temperature === 0,
    'gemini: streamed generation with the model\'s 65,536 output ceiling (was 32,768) and the same sampling', r.err.slice(-500));
  check(reqs[0].params.systemInstruction.includes('Hard requirements') && reqs[0].prompt.includes(USER_TEXT) && reqs[1].prompt.includes(USER_TEXT) && PATHS.every((p) => src('probe-gemini', p)) && res?.llmUsage?.length === 2 && res.llmUsage.every((u) => u.costUsd === null),
    "gemini: rules as the system instruction, the user's words verbatim in every call; the cut continues; cost stays null (unpriced), not 0", JSON.stringify(res?.llmUsage));
  resetLog();
  r = await freeform('probe-gemini-stall', [
    spec(manifest() + schema + file(PATHS[0]), { stall: true }),
    spec(file(PATHS[1]) + file(PATHS[2]) + file(PATHS[3]) + note),
  ], { APP_BUILDER_GENERATION_MODEL: 'gemini-3.1-pro-preview', APP_BUILDER_STALL_EVENT_MS: '400', APP_BUILDER_STALL_PROGRESS_MS: '900' });
  check(r.code === 0 && calls().length === 2 && resultOf(r.out)?.llmUsage?.length === 2, 'gemini: a stalled stream is aborted and continued', r.err.slice(-500));

  // K. the modification path, which shares lib/llm ---------------------------------------------------
  const modOk = JSON.stringify({ supported: true, coreGap: null, files: { 'src/app/index.tsx': 'export default function Index() { return null; } // v2\n' }, newTablesSql: null, note: 'done' });
  const mod = (replies, env = {}) => run('freeform-modify.js', ['probe-single', '제목을 바꿔줘', '--json'], { PROBE_REPLIES: JSON.stringify({ 'freeform-modify.js': replies }), ...env });
  resetLog();
  r = await mod([spec(modOk, { usage: { input: 3000, output: 500 }, chunks: [modOk] })]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'applied' && res.llmUsage?.length === 1 && res.llmUsage[0].outcome === 'completed' && src('probe-single', 'src/app/index.tsx').includes('// v2'),
    'modification: a normal change is applied through the same layer', r.err.slice(-500) + r.out.slice(-300));
  resetLog();
  r = await mod([spec(modOk, { chunks: [modOk] })], { APP_BUILDER_GENERATION_EFFORT: 'low' });
  check(r.code === 0 && calls()[0].params.output_config.effort === 'low', 'modification: APP_BUILDER_GENERATION_EFFORT is honoured by freeform-modify.js too');
  resetLog();
  r = await mod([cut('{"supported": true, "files": {"src/app/index.tsx": "export def', { usage: { input: 3000, output: 4000 } })]);
  check(r.code !== 0 && /LLM_TRUNCATED/.test(r.err + r.out) && usageOf(r.out).length === 1 && usageOf(r.out)[0].outcome === 'truncated' && usageOf(r.out)[0].costUsd === 0.092,
    'modification: an answer cut at max_tokens fails as before, and the cut call is now metered ($0.092)', r.err.slice(-300) + JSON.stringify(usageOf(r.out)));

  fs.rmSync(TMP, { recursive: true, force: true });
}

(async () => {
  parserTests();
  storeTests();
  await layerTests();
  await exitFlushTest();
  await scripts();
  console.log(`\n${checks} checks, ${failures} failure(s).`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
