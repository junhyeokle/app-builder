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

// 1. pure checks ------------------------------------------------------------------
{
  const { hard, soft } = pay.paymentProblems({ state: P('requested', 'user_explicit'), description: 'x' }, KO);
  check(hard.length === 1 && soft.length === 0, 'requested -> hard (cannot finalize)');
}
check(pay.paymentProblems({ state: P('unknown'), description: 'x' }, KO).hard.length === 1, 'unknown -> hard');
check(pay.paymentProblems({ state: P('required', 'user_explicit'), description: 'x' }, KO).hard.length === 1, 'generic "required" -> hard');
check(pay.paymentProblems({ state: {}, description: 'x' }, KO).hard.length === 1, 'missing payment key while the user mentioned payment -> hard');
check(pay.paymentProblems({ state: {}, description: 'x' }, ['메모 앱']).hard.length === 0, 'missing payment key, payment never mentioned -> no payment problem');
check(pay.paymentProblems({ state: P('not_available_acknowledged', 'model_inferred'), description: pay.PAYMENT_NOT_BUILT_LINE }, KO).hard.length === 1,
  'acknowledged by the model alone (not the user) -> hard');
{
  const r = pay.paymentProblems({ state: P('not_available_acknowledged'), description: `Orders end at 주문 접수.\n${pay.PAYMENT_NOT_BUILT_LINE}` }, KO);
  check(r.hard.length === 0 && r.soft.length === 0, 'acknowledged by the user, clean description -> passes (the required line itself is not a substitute)');
}
for (const sub of ['displays the shop bank account details', '아래 계좌로 입금', 'shows a payment link', '결제 완료 screen', 'Payment complete toast']) {
  const r = pay.paymentProblems({ state: P('not_available_acknowledged'), description: `Shop app. ${sub}.` }, KO);
  check(r.hard.length === 0 && r.soft.length === 1 && /substitute/.test(r.soft[0]), `acknowledged + substitute in description ("${sub}") -> soft (one re-check)`);
}
check(pay.paymentProblems({ state: P('not_required', 'model_inferred'), description: 'x' }, KO).soft.length === 1, 'not_required although the user mentioned payment -> soft');
check(pay.paymentProblems({ state: P('not_required', 'model_inferred'), description: 'x' }, ['할 일 앱']).soft.length === 0, 'not_required, payment never mentioned -> nothing');
check(pay.paymentProblems({ state: P('not_required', 'model_inferred'), description: 'x' },
  pay.userTexts([{ role: 'user', parts: [{ text: '[system note, not from the user] payment is "requested"' }] }], '할 일 앱')).soft.length === 0,
  'system nudges in the history are not user words');
check(pay.userTexts([{ role: 'user', parts: [{ text: 'a' }] }, { role: 'model', parts: [{ text: 'b' }] }, { role: 'user', parts: [{ text: '[system note, not from the user] c' }] }], 'd').join() === 'a,d',
  'userTexts: user turns + new message, model turns and system notes excluded');
{
  const q = pay.paymentQuestion(P('requested', 'user_explicit'), KO);
  check(q.type === 'question' && q.state.payment.status === 'requested' && /아직 지원하지 않아요/.test(q.question) && /결제 없이/.test(q.question) && !/\d{3,}/.test(q.question),
    'paymentQuestion (Korean): plain "not supported", asks about building without payment, no account number');
  check(/not supported yet/.test(pay.paymentQuestion({}, ['cookie shop with card payment']).question), 'paymentQuestion (English conversation): English text');
  const text = pay.asReplyText(q);
  check(/===STATE===[\s\S]*"payment"[\s\S]*===QUESTION===[\s\S]*===END===/.test(text), 'asReplyText: the stored reply has the STATE / QUESTION block shape');
}
{
  const out = pay.withPaymentStatement({ type: 'finalize', state: P('not_available_acknowledged'), description: 'Cookie shop.', note: '좋아요, 지금부터 만들어볼게요!' }, KO);
  check(out.description.endsWith(pay.PAYMENT_NOT_BUILT_LINE) && /결제 기능은 아직 지원되지 않아서/.test(out.note) && out.note.startsWith('좋아요'),
    'withPaymentStatement: adds the DESCRIPTION line and repeats it in the NOTE');
  const again = pay.withPaymentStatement(out, KO);
  check(again.description === out.description && again.note === out.note, 'withPaymentStatement: idempotent');
  const untouched = { type: 'finalize', state: P('not_required'), description: 'Todo.', note: 'n' };
  check(pay.withPaymentStatement(untouched, KO) === untouched, 'withPaymentStatement: no change when payment is not_required');
}

// 2. prompts ----------------------------------------------------------------------
{
  const { ENV_CONSTRAINTS } = require('../lib/env-constraints');
  const { discoveryConstraints, PLATFORM_LIMITS } = require('../lib/capabilities');
  check(ENV_CONSTRAINTS.includes(pay.PAYMENT_BUILD_RULE) && /주문 접수/.test(pay.PAYMENT_BUILD_RULE) && /account number/.test(pay.PAYMENT_BUILD_RULE),
    'generation/modification constraints (ENV_CONSTRAINTS) carry the payment build rule');
  check(discoveryConstraints().includes(pay.PAYMENT_DISCOVERY_RULE) && PLATFORM_LIMITS.some((l) => /money/.test(l)),
    'discovery constraints carry the payment limit and the no-substitute rule');
  const src = (f) => fs.readFileSync(path.join(GENERATOR, f), 'utf8');
  check(['freeform.js', 'freeform-modify.js', 'generate.js', 'modify.js'].every((f) => /\$\{ENV_CONSTRAINTS\}/.test(src(f))),
    'freeform.js, freeform-modify.js, generate.js, modify.js all interpolate ENV_CONSTRAINTS');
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
  const OTHER = ['authentication', 'data_storage', 'realtime', 'location', 'messaging', 'notifications', 'rewards_points_abuse', 'media_upload', 'search_discovery', 'offline_support'];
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

  // A. The test transcript: card payment + "decide the rest and build now"; the
  //    model finalizes with a bank-transfer substitute twice -> fixed question.
  resetLog();
  const bank = finalize({ status: 'requested', source: 'user_explicit', relevance: 'high', reason: 'card payment' },
    'Cookie shop. Checkout: since card processing is unavailable, the Pay button displays the shop bank account details.');
  let r = await run('proj-pay-a', '쿠키 주문 앱이요. 카드 결제가 꼭 필요해요. 나머지는 알아서 정해서 바로 만들어 주세요.', [bank, bank]);
  let res = resultOf(r.out);
  let hist = sessionOf('proj-pay-a');
  check(r.code === 0 && res?.type === 'question' && /아직 지원하지 않아요/.test(res.question) && res.state.payment.status === 'requested' && !freeformRan(),
    'e2e A: insisting on card payment + "build now" -> plain "not supported" question, nothing generated', r.err.slice(-400));
  check(prompts().length === 2 && /payment is "requested"/.test(prompts()[1].prompt), 'e2e A: exactly one nudge to the model, naming the payment status');
  check(hist && /===QUESTION===[\s\S]*아직 지원하지 않아요/.test(hist.at(-1).parts[0].text) && hist.at(-1).role === 'model',
    'e2e A: the stored conversation ends with the question the user saw');

  // B. The user insists again; the model (correctly) asks again -> question passes through.
  resetLog();
  const askAgain = `===STATE===\n${JSON.stringify(fullState({ status: 'requested', source: 'user_explicit', relevance: 'high', reason: 'still wants card' }))}\n===END===\n===GAPS===\n[]\n===END===\n===QUESTION===\n카드 결제는 아직 지원되지 않아요. 결제 없이 만들어 볼까요?\n===END===`;
  r = await run('proj-pay-a', '그래도 카드 결제 넣어 주세요', [askAgain]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'question' && /아직 지원되지 않아요/.test(res.question) && prompts().length === 1 && !freeformRan(),
    'e2e B: insisting again -> repeated "not available" question, no finalize', r.err.slice(-400));

  // C. The user agrees to build without payment; the model forgets the line and
  //    the note -> both are added, freeform.js gets the line.
  resetLog();
  r = await run('proj-pay-a', '네, 결제 없이 만들어 주세요', [
    finalize({ status: 'not_available_acknowledged', source: 'user_confirmed', relevance: 'high', reason: 'agreed without payment' },
      'Cookie order app. Customers add cookies to a cart and submit an order; the flow ends at 주문 접수.'),
  ]);
  res = resultOf(r.out);
  const ffPrompt = prompts().find((p) => p.script === 'freeform.js')?.prompt || '';
  check(r.code === 0 && res?.type === 'freeform_discovery_complete' && res.generateOk === true && res.description.includes(pay.PAYMENT_NOT_BUILT_LINE) &&
    /결제 기능은 아직 지원되지 않아서/.test(res.note) && ffPrompt.includes(pay.PAYMENT_NOT_BUILT_LINE),
    'e2e C: agreed without payment -> DESCRIPTION carries the line (also in the generation prompt), NOTE repeats it', r.err.slice(-600));
  check(ffPrompt.includes(pay.PAYMENT_BUILD_RULE), 'e2e C: the generation prompt carries the payment build rule');

  // D. Acknowledged by the model alone -> nudge, still alone -> fixed question.
  resetLog();
  const selfAck = finalize({ status: 'not_available_acknowledged', source: 'model_inferred', relevance: 'high', reason: 'assumed' }, `Shop.\n${pay.PAYMENT_NOT_BUILT_LINE}`);
  r = await run('proj-pay-d', '간편결제 되는 꽃집 앱 바로 만들어줘', [selfAck, selfAck]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'question' && !freeformRan(), 'e2e D: "acknowledged" without the user agreeing -> asked, not built', r.err.slice(-400));

  // E. Substitute in the description -> one re-check; the corrected finalize goes through.
  resetLog();
  const ack = { status: 'not_available_acknowledged', source: 'user_confirmed', relevance: 'high', reason: 'agreed' };
  r = await run('proj-pay-e', '결제 없이 만들어 주세요', [
    finalize(ack, 'Shop. After ordering, show 아래 계좌로 입금 instructions.'),
    finalize(ack, `Shop. Orders end at 주문 접수.\n${pay.PAYMENT_NOT_BUILT_LINE}`, '좋아요! 결제는 빼고 만들어요.'),
  ]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'freeform_discovery_complete' && /substitute/.test(prompts()[1]?.prompt || '') && !/계좌/.test(res.description) &&
    res.note === '좋아요! 결제는 빼고 만들어요.',
    'e2e E: a bank-transfer substitute gets one re-check; the corrected spec is built, a note that already says it is kept', r.err.slice(-400));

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
