// Probe for the payment rule (lib/payment-policy.js): payment is not built,
// and a request for it gets a plain "not available yet" - never a silent
// substitute. Offline: the model SDKs, pg, progress and build validation are
// replaced by fakes (preload, as in llm-layer-probe.js), nothing is billed,
// no database is contacted, no generated app code is run.
//
//   1. the pure checks (paymentProblems / paymentQuestion / withPaymentStatement)
//   2. every prompt that needs the rule carries it
//   3. freeform-analyze.js end to end with scripted model replies
//
// Usage: node scripts/payment-decline-probe.js
// The generator refuses to write an app without a named model; these probes run on the faked Gemini provider.
process.env.APP_BUILDER_GENERATION_MODEL = process.env.APP_BUILDER_GENERATION_MODEL || 'gemini-3.1-pro-preview';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const GENERATOR = path.resolve(__dirname, '..');
const pay = require('../lib/payment-policy');

let failures = 0;
let checks = 0;
const check = (cond, msg, detail = '') => {
  checks++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}${!cond && detail ? `\n       ${detail}` : ''}`);
  if (!cond) failures++;
};

const P = (status, source = 'user_confirmed') => ({ payment: { status, source, relevance: 'high', reason: 'probe' } });
const KO = ['쿠키 주문 앱, 카드 결제 필요해요'];

// 1. pure checks (owner decision 2026-12-11: payment is told, never asked) ----------
check(['requested', 'unknown', 'required', 'not_available_acknowledged'].every((st) => pay.paymentProblems({ state: P(st, 'user_explicit'), description: 'x' }, KO).hard.length === 0) &&
  pay.paymentProblems({ state: {}, description: 'x' }, KO).hard.length === 0,
  'no payment state ever blocks a finalize (no hard problems)');
check(pay.PAYMENT_FINAL_STATUSES.includes('requested'), '"requested" may finalize: the app is built without in-app payment');
{
  const r = pay.paymentProblems({ state: P('requested'), description: `Orders end at 주문 접수.\n${pay.PAYMENT_NOT_BUILT_LINE}` }, KO);
  check(r.soft.length === 0, 'payment left out, clean description -> passes (the required line itself is not a fake payment)');
}
for (const ok of ['displays the shop bank account details the owner entered', '아래 계좌로 입금 안내', 'owner marks 입금 확인']) {
  check(pay.paymentProblems({ state: P('requested'), description: `Shop app. ${ok}.` }, KO).soft.length === 0, `allowed now: "${ok}" (the creator's own transfer details / a hand-set status)`);
}
for (const sub of ['shows a payment link', '결제 완료 screen', 'Payment complete toast', 'card form with 카드 번호']) {
  const r = pay.paymentProblems({ state: P('requested'), description: `Shop app. ${sub}.` }, KO);
  check(r.hard.length === 0 && r.soft.length === 1 && /fake in-app payment/.test(r.soft[0]), `fake in-app payment in description ("${sub}") -> soft (one re-check)`);
}
check(pay.paymentProblems({ state: P('not_required', 'model_inferred'), description: 'x' }, KO).soft.length === 1, 'not_required although the user mentioned payment -> soft');
check(pay.paymentProblems({ state: P('not_required', 'model_inferred'), description: 'x' }, ['할 일 앱']).soft.length === 0, 'not_required, payment never mentioned -> nothing');
check(pay.userTexts([{ role: 'user', parts: [{ text: 'a' }] }, { role: 'model', parts: [{ text: 'b' }] }, { role: 'user', parts: [{ text: '[system note, not from the user] c' }] }], 'd').join() === 'a,d',
  'userTexts: user turns + new message, model turns and system notes excluded');
check(typeof pay.paymentQuestion === 'undefined', 'there is no fixed payment question any more');
{
  const out = pay.withPaymentStatement({ type: 'finalize', state: P('requested', 'user_explicit'), description: 'Cookie shop.', note: '' }, KO);
  check(out.description.endsWith(pay.PAYMENT_NOT_BUILT_LINE) && /카드로 결제받는 기능은 아직 지원하지 않아요/.test(out.note) && /계좌 안내/.test(out.note) && /입금 확인/.test(out.note),
    'withPaymentStatement: adds the DESCRIPTION line and tells the creator: no card payment, orders + 계좌 안내 + 입금 확인 instead', out.note);
  const again = pay.withPaymentStatement(out, KO);
  check(again.description === out.description && again.note === out.note, 'withPaymentStatement: idempotent');
  const untouched = { type: 'finalize', state: P('not_required'), description: 'Todo.', note: 'n' };
  check(pay.withPaymentStatement(untouched, KO) === untouched, 'withPaymentStatement: no change when payment is not_required');
}
check(/never ask whether to build without it/.test(pay.PAYMENT_DISCOVERY_RULE) && /You may finalize on the same turn/.test(pay.PAYMENT_DISCOVERY_RULE),
  'discovery rule: told once in the reply, never a blocking question');
check(/bank-transfer details/.test(pay.PAYMENT_BUILD_RULE) && /입금 완료/.test(pay.PAYMENT_BUILD_RULE) && /never an invented number/.test(pay.PAYMENT_BUILD_RULE) && /결제 완료/.test(pay.PAYMENT_BUILD_RULE),
  'build rule: the creator\'s own transfer details and a hand-set 입금 완료 are allowed; an invented account number and "결제 완료" are not');

// 2. prompts ----------------------------------------------------------------------
{
  const { ENV_CONSTRAINTS } = require('../lib/env-constraints');
  const { discoveryConstraints, PLATFORM_LIMITS } = require('../lib/capabilities');
  check(ENV_CONSTRAINTS.includes(pay.PAYMENT_BUILD_RULE) && /주문 접수/.test(pay.PAYMENT_BUILD_RULE),
    'generation/modification constraints (ENV_CONSTRAINTS) carry the payment build rule');
  check(discoveryConstraints().includes(pay.PAYMENT_DISCOVERY_RULE) && PLATFORM_LIMITS.some((l) => /money/.test(l)),
    'discovery constraints carry the payment limit and rule');
  const src = (f) => fs.readFileSync(path.join(GENERATOR, f), 'utf8');
  // freeform.js uses envConstraints({ supabaseSignUp }) (the e-mail sign-up line only for its own Supabase Auth); the payment rule is in both forms.
  const envModule = require('../lib/env-constraints');
  check(['generate.js', 'modify.js'].every((f) => /\$\{ENV_CONSTRAINTS\}/.test(src(f))) && /\$\{envConstraints\(\{ supabaseSignUp \}\)\}/.test(src('freeform.js')) &&
    /envRules = envConstraints\(\{ supabaseSignUp:/.test(src('freeform-modify.js')) && /\$\{envRules\}/.test(src('freeform-modify.js')) &&
    [true, false].every((supabaseSignUp) => envModule.envConstraints({ supabaseSignUp }).includes(pay.PAYMENT_BUILD_RULE)),
    'freeform.js (envConstraints), freeform-modify.js, generate.js, modify.js all interpolate the environment constraints with the payment rule');
  check(/\$\{PAYMENT_MODIFY_RULE\}/.test(src('freeform-modify.js')) && /\$\{PAYMENT_MODIFY_RULE\}/.test(src('modify.js')),
    'both modification prompts decline payment requests');
  check(/\$\{PAYMENT_DISCOVERY_RULE\}/.test(src('analyze.js')), 'template discovery (analyze.js) carries the discovery rule');
  check(/  'payment',\n/.test(src('freeform-analyze.js')) && /\$\{PAYMENT_NOT_BUILT_LINE\}/.test(src('freeform-analyze.js')),
    'freeform-analyze.js: payment is a checklist key and the DESCRIPTION rule names the exact line');
}

// 3. freeform-analyze.js end to end ---------------------------------------------------
function runNode(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: GENERATOR, env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    const guard = setTimeout(() => child.kill('SIGKILL'), 120000);
    child.on('close', (code) => {
      clearTimeout(guard);
      resolve({ code, out, err });
    });
  });
}

async function endToEnd() {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'payment-probe-'));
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
const GEN = ${JSON.stringify(GENERATOR)};
const script = path.basename(process.argv[1] || '');
const replies = JSON.parse(process.env.PROBE_REPLIES || '{}')[script] || [];
let n = 0;
const next = () => replies[Math.min(n++, replies.length - 1)];
const SDK = require(${JSON.stringify(path.join(__dirname, 'fixtures', 'fake-llm-sdk.js'))});
const fakeGemini = { GoogleGenerativeAI: class {
  getGenerativeModel(params) {
    const answer = async (prompt) => {
      // freeform.js sends its rules as the system instruction; the probe looks for them in the prompt.
      const full = (script === 'freeform.js' ? String((params && params.systemInstruction) || '') + '\\n' : '') + String(prompt);
      fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ script, prompt: full }) + '\\n');
      const raw = next();
      const reply = script === 'freeform.js' ? SDK.appJsonToBlocks(raw, full) : raw;
      return { response: { text: () => reply, candidates: [{ finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 } } };
    };
    const answerStream = async (prompt) => SDK.geminiStream((await answer(prompt)).response);
    return { generateContent: answer, generateContentStream: answerStream, startChat: () => ({ sendMessage: answer, sendMessageStream: answerStream }) };
  }
} };
class FakeClient { async connect() {} async end() {} async query() { return { rows: [] }; } escapeIdentifier(s) { return '"' + s + '"'; } escapeLiteral(s) { return "'" + s + "'"; } }
const stubs = {
  [path.join(GEN, 'lib/progress.js')]: { setProgress: async () => {} },
  [path.join(GEN, 'lib/build-validate.js')]: { validateBuild: () => ({ ok: true }), publishPreview: () => true, discardPreview: () => {}, setPreviewBaseUrl: () => {}, buildEnv: () => ({}) },
};
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@google/generative-ai') return fakeGemini;
  if (request === '@anthropic-ai/sdk') return class { constructor() { throw new Error('no Claude in this probe'); } };
  if (request === 'pg') return { Client: FakeClient };
  if (request === 'dotenv') return { config: () => ({}) };
  if (parent && (request.startsWith('.') || request.startsWith('/'))) {
    try { const r = Module._resolveFilename(request, parent, isMain); if (stubs[r]) return stubs[r]; } catch {}
  }
  return load.apply(this, arguments);
};
`
  );
  const env = {
    APP_BUILDER_GENERATION_MODEL: process.env.APP_BUILDER_GENERATION_MODEL,
    APP_BUILDER_CHAT_MODEL: 'gemini-3.1-flash-lite',
    NODE_OPTIONS: `--require ${PRELOAD}`,
    GENERATED_PROJECTS_DIR: PROJECTS,
    APP_BUILDER_STATE_DIR: STATE,
    GEMINI_API_KEY: 'probe-key-not-real',
  };
  const prompts = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const resetLog = () => fs.rmSync(LOG, { force: true });
  const resultOf = (out) => {
    const line = out.split('\n').find((l) => l.startsWith('RESULT_JSON:'));
    return line ? JSON.parse(line.slice('RESULT_JSON:'.length)) : null;
  };
  const sessionOf = (slug) => {
    const f = path.join(STATE, 'sessions', `freeform-${slug}.json`);
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
  };
  const OTHER = ['authentication', 'data_storage', 'realtime', 'location', 'messaging', 'notifications', 'rewards_points_abuse', 'media_upload', 'search_discovery', 'offline_support', 'device_feed'];
  const fullState = (payment) => {
    const s = {};
    for (const k of OTHER) s[k] = { status: 'not_required', source: 'model_inferred', relevance: 'low', reason: 'probe' };
    s.payment = payment;
    return s;
  };
  const finalize = (payment, description, note = '좋아요, 지금부터 만들어볼게요!') =>
    `===STATE===\n${JSON.stringify(fullState(payment))}\n===END===\n===GAPS===\n[]\n===END===\n===DESCRIPTION===\n${description}\n===END===\n===NOTE===\n${note}\n===END===`;
  const freeformApp = JSON.stringify({ appName: '쿠키', note: 'probe', schemaSql: '', files: { 'src/app/index.tsx': 'export default function Index() { return null; }\n' } });
  const run = (slug, message, replies) =>
    runNode(['freeform-analyze.js', slug, message, '--json'], { ...env, PROBE_REPLIES: JSON.stringify({ 'freeform-analyze.js': replies, 'freeform.js': [freeformApp] }) });
  const freeformRan = () => prompts().some((p) => p.script === 'freeform.js');

  // A. The test transcript: card payment + "decide the rest and build now" -> built
  //    at once without in-app payment, the creator is told; no question.
  resetLog();
  const req = { status: 'requested', source: 'user_explicit', relevance: 'high', reason: 'card payment' };
  let r = await run('proj-pay-a', '쿠키 주문 앱이요. 카드 결제가 꼭 필요해요. 나머지는 알아서 정해서 바로 만들어 주세요.', [
    finalize(req, 'Cookie order app. Orders end at 주문 접수; the shop\'s own bank-transfer details are shown after ordering.', ''),
  ]);
  let res = resultOf(r.out);
  const ffPrompt = prompts().find((p) => p.script === 'freeform.js')?.prompt || '';
  check(r.code === 0 && res?.type === 'freeform_discovery_complete' && res.generateOk === true && prompts().filter((p) => p.script === 'freeform-analyze.js').length === 1,
    'e2e A: card payment + "build now" -> built on that turn, no blocking payment question, no nudge', `${prompts().map((p) => p.script).join(',')} ${(prompts()[1]?.prompt || '').slice(0, 300)} ${r.err.slice(-300)}`);
  check(res?.description.includes(pay.PAYMENT_NOT_BUILT_LINE) && /카드로 결제받는 기능은 아직 지원하지 않아요/.test(res.note) && ffPrompt.includes(pay.PAYMENT_NOT_BUILT_LINE) && ffPrompt.includes(pay.PAYMENT_BUILD_RULE),
    'e2e A: the DESCRIPTION (and generation prompt) carry the line and the build rule; the reply tells the creator what happens instead', res?.note);

  // B. A fake in-app payment in the description -> one re-check; the corrected finalize goes through.
  resetLog();
  r = await run('proj-pay-b', '꽃집 주문 앱, 카드 결제도', [
    finalize(req, 'Shop. After ordering, a 결제 완료 screen.'),
    finalize(req, `Shop. Orders end at 주문 접수.\n${pay.PAYMENT_NOT_BUILT_LINE}`, '카드 결제는 아직 안 돼요. 주문은 앱으로 받아요.'),
  ]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'freeform_discovery_complete' && /fake in-app payment/.test(prompts()[1]?.prompt || '') && !/결제 완료 screen/.test(res.description) &&
    res.note === '카드 결제는 아직 안 돼요. 주문은 앱으로 받아요.',
    'e2e B: a fake "결제 완료" gets one re-check; the corrected spec is built, a note that already says it is kept', r.err.slice(-400));

  // F. A household-budget app that mentions 결제 but takes no money: one re-check, then built.
  resetLog();
  const budget = finalize({ status: 'not_required', source: 'model_inferred', relevance: 'low', reason: 'records spending only' }, 'Budget app recording card spending.');
  r = await run('proj-pay-f', '카드 결제 내역을 기록하는 가계부 앱', [budget, budget]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'freeform_discovery_complete' && prompts().filter((p) => p.script === 'freeform-analyze.js').length === 2 &&
    !res.description.includes(pay.PAYMENT_NOT_BUILT_LINE),
    'e2e F: payment words in a no-payment app -> one re-check, then built without the payment line', r.err.slice(-400));

  fs.rmSync(TMP, { recursive: true, force: true });
}

endToEnd()
  .then(() => {
    console.log(`\n${checks} checks, ${failures} failure(s).`);
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
