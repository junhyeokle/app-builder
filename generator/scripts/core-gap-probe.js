// Zero-cost probe for core gaps (lib/core-gaps.js, freeform-analyze.js): a
// missing platform capability that makes the app ANOTHER KIND of app must be
// told to the user plainly and confirmed before any build - enforced in code,
// with the state kept in a file between processes.
//
// No network, nothing billed, no database: the SDK is the fake of
// scripts/fixtures/fake-llm-sdk.js, `pg` an empty client, the build validation
// a stub (same preload as payment-decline-probe.js). Every scenario runs the
// REAL freeform-analyze.js (and freeform.js) as child processes, one process
// per user message, so "state survives a second invocation" is the normal case.
//
// Usage: node scripts/core-gap-probe.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const GENERATOR = path.resolve(__dirname, '..');
const gaps = require('../lib/core-gaps');

let failures = 0;
let checks = 0;
const check = (cond, msg, detail = '') => {
  checks++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}${!cond && detail ? `\n       ${String(detail).slice(0, 700)}` : ''}`);
  if (!cond) failures++;
};

// 1. the pure parts ------------------------------------------------------------
const CAFE = {
  capability: 'shared_data',
  feature: '손님이 각자 폰으로 주문하기',
  whyMissing: '앱마다 계정이 따로라서 손님이 넣은 주문을 사장님 화면에서 볼 수 없어요',
  whatYouGetInstead: '손님이 각자 폰으로 주문하는 앱이 아니라, 매장 기기 한 대에서 쓰는 주문 앱이 됩니다',
  productChange: 'different_product',
};
const CAFE_REWORDED = { ...CAFE, feature: '고객이 자기 휴대폰으로 주문', whyMissing: '계정끼리 정보를 볼 수 없습니다' };
const LIVE = { capability: 'realtime_between_people', feature: '주문 상태를 실시간으로 보기', whyMissing: '다른 폰의 변화를 바로 받을 수 없어요', whatYouGetInstead: '실시간으로 바뀌는 화면이 아니라, 새로고침해야 바뀌는 화면이 됩니다', productChange: 'different_product' };
const BOARD = { capability: 'realtime_between_people', feature: '친구와 순위 겨루기', whyMissing: '다른 사람의 점수를 볼 수 없어요', whatYouGetInstead: '내 최고 기록만 보여요', productChange: 'reduced' };
const block = (v) => `===GAPS===\n${typeof v === 'string' ? v : JSON.stringify(v)}\n===END===`;

function unit() {
  let r = gaps.readGaps(`===STATE===\n{}\n===END===\n${block([CAFE, LIVE])}\n===QUESTION===\nx\n===END===`);
  check(r.status === 'ok' && r.gaps.length === 2 && r.gaps[0].productChange === 'different_product' && r.gaps[0].capability === 'shared_data', 'reader: a valid block gives its gaps, with their capability ids');
  check(gaps.readGaps('no block here').status === 'missing', 'reader: no block -> missing');
  check(gaps.readGaps(block('not json')).status === 'malformed' && gaps.readGaps(block('{"a":1}')).status === 'malformed', 'reader: not JSON / not a list -> malformed');
  check(gaps.readGaps(block([{ feature: 'x' }])).status === 'malformed', 'reader: a non-empty list without one valid item -> malformed');
  r = gaps.readGaps(block([{ ...CAFE, productChange: 'bogus', capability: 'made_up' }, { feature: 'only a name' }]));
  check(r.status === 'ok' && r.gaps.length === 1 && r.gaps[0].productChange === 'different_product' && r.gaps[0].capability === 'other', 'reader: an unknown productChange counts as different_product (told, not hidden), an unknown capability as "other", an item without its texts is dropped');
  check(gaps.readGaps(block('```json\n[]\n```')).status === 'ok', 'reader: a code fence around the list is tolerated');
  check(gaps.readGaps(block([CAFE, CAFE_REWORDED, LIVE])).gaps.length === 2, 'reader: one gap per capability id (a reworded repeat replaces, it does not add)');

  // identity (review M2/M3)
  check(gaps.sameGap(CAFE, CAFE_REWORDED) && !gaps.sameGap(CAFE, LIVE), 'identity: the same capability is the same gap whatever the wording; another capability is another gap');
  const o = (feature) => ({ ...CAFE, capability: 'other', feature });
  check(!gaps.sameGap(o('!!!'), o('???')) && !gaps.sameGap(o(''), o('')) && gaps.sameGap(o('Same Thing'), o('same thing!')), 'identity: for "other" the feature text decides; text that normalises to nothing never matches');
  const st0 = gaps.emptyState();
  st0.acknowledged = [CAFE];
  check(gaps.unacknowledgedDifferentProduct(st0, [CAFE_REWORDED]).length === 0 && gaps.unacknowledgedDifferentProduct(st0, [LIVE]).length === 1,
    'acknowledgement is per capability: a reworded gap is covered, a NEW capability is not');
  check(gaps.mergeGaps([CAFE], [{ ...LIVE, productChange: 'reduced' }]).length === 2 && gaps.mergeGaps([CAFE], []).length === 1, 'merge: nothing is ever removed by a later report');

  // N1: severity only ratchets up; N2: unconfirmed different_product is never evicted
  check(gaps.mergeGaps([CAFE], [{ ...CAFE, productChange: 'reduced' }])[0].productChange === 'different_product', 'merge: a later "reduced" report never downgrades a stored different_product gap');
  check(gaps.mergeGaps([{ ...CAFE, productChange: 'reduced' }], [CAFE])[0].productChange === 'different_product', 'merge: a different_product report does upgrade a reduced one');
  const others = [1, 2, 3, 4, 5].map((n) => ({ ...CAFE, capability: 'other', feature: `기능 ${n}`, productChange: 'reduced' }));
  const crowded = gaps.mergeGaps([CAFE], others);
  check(crowded.length === 4 && crowded.some((g) => g.capability === 'shared_data') && crowded.filter((g) => g.productChange === 'reduced').length === 3, 'merge: over the cap the oldest REDUCED gaps go first, the different_product gap stays');
  const manyDp = [1, 2, 3, 4, 5].map((n) => ({ ...CAFE, capability: 'other', feature: `핵심 ${n}` }));
  check(gaps.mergeGaps([], manyDp).length === 5 && gaps.mergeGaps(manyDp, others).every((g) => g.productChange === 'different_product'), 'merge: different_product gaps are never evicted (the list may exceed the cap)');

  // N6: the modify gap counts only when it quotes the request
  const req = '손님이 각자 자기 폰으로 주문하게 해줘';
  check(gaps.modifyGapOf(undefined, req) === undefined && gaps.modifyGapOf(null, req) === null, 'modify gap: absent field -> ask again; null -> none');
  check(gaps.modifyGapOf({ ...CAFE, evidence: '자기 폰으로  주문' }, req)?.capability === 'shared_data', 'modify gap: evidence found in the request (whitespace-insensitive) -> the gap');
  // A product-changing flag whose quote is not in the request is asked about once more
  // (undefined), never dropped in silence; with no quote at all, or for a smaller gap, the edit proceeds.
  check(gaps.modifyGapOf({ ...CAFE, evidence: '손님 계정' }, req) === undefined && gaps.modifyGapOf({ ...CAFE, evidence: '버튼 색을 바꿔' }, '버튼 색을 파랗게') === undefined,
    'modify gap: a different_product flag whose quote is not in the request -> asked once more, not silently dropped');
  check(gaps.modifyGapOf(CAFE, req) === null && gaps.modifyGapOf({ ...CAFE, productChange: 'reduced', evidence: '손님 계정' }, req) === null,
    'modify gap: no quote, or a reduced gap with a quote not in the request -> ignored, the edit proceeds');
  check(gaps.modifyGapOf({ ...CAFE, evidence: '자기폰으로주문' }, req)?.capability === 'shared_data' && gaps.modifyGapOf({ ...CAFE, evidence: '손님이 ... 주문하게 해줘' }, req)?.capability === 'shared_data'
    && gaps.modifyGapOf({ ...CAFE, evidence: '주문하게 ... 손님이' }, req) === undefined && gaps.modifyGapOf({ ...CAFE, evidence: '손 … 줘' }, req) === undefined,
    'modify gap: spacing differences and an ellipsis-shortened quote still match; pieces out of order or one character long do not');

  // consent is the button only: no model-judged decision exists, and the prompt forbids accepting typed consent
  check(typeof gaps.readDecision === 'undefined' && !/GAPDECISION/.test(gaps.GAP_PROMPT_RULE) && /can NEVER accept it/.test(gaps.GAP_PROMPT_RULE) && /Never ask the user to type an agreement phrase/.test(gaps.GAP_PROMPT_RULE),
    'consent: there is no typed/model decision route; the prompt says the model can never accept consent nor ask for a typed phrase');
  check(gaps.choiceId('reduced') === 'reduced' && gaps.choiceId('만들어줘') === null && gaps.choiceId(undefined) === null && gaps.choiceId('__proto__') === null, 'choice id: only the three structured ids');
  check(typeof gaps.classifyChoice === 'undefined', 'no keyword classifier of typed text exists any more');

  // structured evidence when the report is unusable
  const stt = (k, status = 'required', relevance = 'high') => ({ [k]: { status, relevance } });
  check(gaps.stateEvidenceGaps(stt('messaging'))[0]?.capability === 'messaging' && gaps.stateEvidenceGaps(stt('messaging'))[0].productChange === 'different_product', 'state evidence: messaging required + high -> a different_product gap');
  check(gaps.stateEvidenceGaps(stt('messaging', 'required', 'low')).length === 0 && gaps.stateEvidenceGaps(stt('notifications')).length === 0 && gaps.stateEvidenceGaps({}).length === 0 && gaps.stateEvidenceGaps(null).length === 0,
    'state evidence: low relevance, notifications (the phone\'s own reminders exist) and an empty state give nothing');
  check(gaps.stateEvidenceGaps({ ...stt('realtime'), device_feed: { status: 'required' } }).length === 0 && gaps.stateEvidenceGaps(stt('realtime')).length === 1, 'state evidence: realtime counts except for a device-feed app');

  const confirmation = gaps.confirmationText([CAFE], ['카페 앱'], { asks: 1 });
  check(confirmation.includes(CAFE.whatYouGetInstead) && !/RLS|서버|백엔드|DB|API/.test(confirmation), 'confirmation: plain Korean, states what the app will be, no jargon');
  check(gaps.gapChoices(['카페']).map((c) => c.id).join() === 'reduced,wait,change' && gaps.gapChoices(['a cafe app'])[0].label === 'Build the reduced version', 'choices: three, in the user\'s language');
  const st = { ...gaps.emptyState(), gaps: [CAFE] };
  let threw = false;
  try {
    gaps.assertBuildAllowed(st);
  } catch {
    threw = true;
  }
  check(threw, 'assertBuildAllowed: throws while a different_product gap is open');
  st.acknowledged = [CAFE];
  gaps.assertBuildAllowed(st);
  check(true, 'assertBuildAllowed: passes once the gap is acknowledged');
}

// 2. end to end -----------------------------------------------------------------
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
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'core-gap-probe-'));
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
  const gapFile = (slug) => path.join(STATE, 'sessions', `freeform-${slug}.gaps.json`);
  const gapStateOf = (slug) => (fs.existsSync(gapFile(slug)) ? JSON.parse(fs.readFileSync(gapFile(slug), 'utf8')) : null);
  const sessionOf = (slug) => {
    const f = path.join(STATE, 'sessions', `freeform-${slug}.json`);
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
  };
  const KEYS = ['authentication', 'data_storage', 'realtime', 'location', 'messaging', 'notifications', 'rewards_points_abuse', 'media_upload', 'search_discovery', 'offline_support', 'payment', 'device_feed'];
  const state = (over = {}) => ({ ...Object.fromEntries(KEYS.map((k) => [k, { status: 'not_required', source: 'model_inferred', relevance: 'low', reason: 'probe' }])), ...over });
  const gapsPart = (g) => (g === undefined ? '' : `${block(g)}\n`);
  // gapsValue undefined = no GAPS block at all
  const question = (text, gapsValue, st = state()) => `===STATE===\n${JSON.stringify(st)}\n===END===\n${gapsPart(gapsValue)}===QUESTION===\n${text}\n===END===`;
  const finalize = (gapsValue, description = 'Cafe order app.', note = '좋아요, 지금부터 만들어볼게요!', st = state()) =>
    `===STATE===\n${JSON.stringify(st)}\n===END===\n${gapsPart(gapsValue)}===DESCRIPTION===\n${description}\n===END===\n===NOTE===\n${note}\n===END===`;
  const gapsOnly = (g) => `${block(g)}`; // the answer to the re-check call
  const freeformApp = JSON.stringify({ appName: '카페', note: 'probe', schemaSql: '', files: { 'src/app/index.tsx': 'export default function Index() { return null; }\n' } });
  const run = (slug, message, replies, extraArgs = []) =>
    runNode(['freeform-analyze.js', slug, message, ...extraArgs, '--json'], { ...env, PROBE_REPLIES: JSON.stringify({ 'freeform-analyze.js': replies, 'freeform.js': [freeformApp] }) });
  const freeformRan = () => prompts().some((p) => p.script === 'freeform.js');
  const analyzeCalls = () => prompts().filter((p) => p.script === 'freeform-analyze.js').length;
  const CAFE_REQUEST = '동네 카페 주문 앱이야. 손님이 각자 자기 폰으로 주문하고 사장님은 주문 목록을 봐. 바로 만들어줘.';
  const CHOICE = (id) => ['--gap-choice=' + id];
  const REDUCED_TEXT = gaps.gapChoices(['카페'])[0].reply;
  const gate = async (slug) => {
    resetLog();
    const r = await run(slug, CAFE_REQUEST, [finalize([CAFE], 'Cafe order app: customers order on their own phones.')]);
    return resultOf(r.out);
  };

  // A. no gap: the flow and the number of turns are unchanged ---------------------
  resetLog();
  let r = await run('proj-gap-a', '독서 기록 앱 만들어줘', [question('어떤 정보를 기록할까요?', [])]);
  let res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'question' && res.question === '어떤 정보를 기록할까요?' && !('coreGaps' in res) && !('gapChoices' in res) && analyzeCalls() === 1,
    'A: no gap -> the model\'s question passes untouched (no block, no buttons), one model call', r.err.slice(-400));
  r = await run('proj-gap-a', '제목이랑 별점이요. 이제 만들어줘', [finalize([], 'Reading log.', '좋아요, 만들게요!')]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'freeform_discovery_complete' && res.generateOk === true && Array.isArray(res.coreGaps) && res.coreGaps.length === 0 && analyzeCalls() === 2 && freeformRan() &&
    !/Core gaps/.test(res.description), 'A: no gap -> built on the second turn exactly as before, nothing about gaps in the description or result', r.err.slice(-400));
  check(gapStateOf('proj-gap-a') === null, 'A: no gap state file is left');
  resetLog();
  r = await run('proj-gap-a2', '메모 앱', [question('어떤 메모요?', [])], CHOICE('reduced'));
  res = resultOf(r.out);
  check(res?.type === 'question' && !freeformRan() && analyzeCalls() === 1, 'A: a structured choice with nothing pending is ignored (normal turn)', r.err.slice(-300));

  // B. a reduced gap: listed, the build goes on ---------------------------------------
  resetLog();
  r = await run('proj-gap-b', '혼자 하는 퍼즐 게임. 친구랑 순위도 겨루게 해줘', [question('퍼즐은 어떤 종류가 좋을까요?', [BOARD])]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'question' && res.coreGaps?.length === 1 && res.coreGaps[0].productChange === 'reduced' && !res.gapChoices && /퍼즐은 어떤/.test(res.question),
    'B: reduced gap -> listed with the normal question, no confirmation, no buttons', r.err.slice(-400));
  r = await run('proj-gap-b', '블록 퍼즐이요. 만들어줘', [finalize([BOARD], 'Block puzzle.')]);
  res = resultOf(r.out);
  const ffB = prompts().find((p) => p.script === 'freeform.js')?.prompt || '';
  check(r.code === 0 && res?.type === 'freeform_discovery_complete' && freeformRan() && res.coreGaps.length === 1 && res.coreGaps[0].confirmedByUser === false && /Core gaps/.test(res.description) && ffB.includes(BOARD.whatYouGetInstead),
    'B: reduced gap -> build proceeds; the gap is in the description (and so the build prompt) and in RESULT_JSON', r.err.slice(-400));

  // C. different_product on a precise "build it now" request ------------------------
  res = await gate('proj-gap-c');
  check(res?.type === 'question' && !freeformRan() && res.coreGaps?.[0]?.productChange === 'different_product' && res.gapChoices?.length === 3 &&
    res.question.includes(CAFE.whatYouGetInstead) && /어떻게 할까요/.test(res.question),
    'C: the model finalizes on turn 1 -> NOT built; one plain confirmation with the three choices');
  check(gapStateOf('proj-gap-c')?.pending?.asks === 1 && gapStateOf('proj-gap-c').pending.gaps.length === 1, 'C: the open confirmation is kept in the state file');
  check(/===GAPS===/.test(sessionOf('proj-gap-c')?.at(-1)?.parts?.[0]?.text || '') && sessionOf('proj-gap-c').at(-1).role === 'model', 'C: the stored conversation ends with the confirmation the user saw');

  // D. typed replies (review H1/M5): never approved by words; the model reads them ------
  let before = analyzeCalls();
  r = await run('proj-gap-c', '이대로 만들어줘', [finalize([], 'Cafe.', '만들게요!')]);
  res = resultOf(r.out);
  check(res?.type === 'question' && !freeformRan() && analyzeCalls() === before + 1 && res.gapChoices?.length === 3 && res.coreGaps?.[0]?.capability === 'shared_data' && /버튼으로 선택하지 않으셨어요/.test(res.question),
    'D: "이대로 만들어줘" even when the model finalizes and its report says [] -> not built; the gap is sticky, the confirmation comes back with the choices', r.err.slice(-400));
  resetLog();
  r = await run('proj-gap-c', '그 버전이 뭔데요?', [question('매장에 둔 기기 한 대에서만 주문을 받는 앱이에요. 손님 폰에서는 주문할 수 없어요. 어떻게 할까요?', undefined), gapsOnly([])]);
  res = resultOf(r.out);
  check(res?.type === 'question' && /매장에 둔 기기 한 대/.test(res.question) && res.gapChoices?.length === 3 && res.coreGaps?.length >= 1 && !freeformRan() && analyzeCalls() === 2,
    'D: a question about the gap is ANSWERED by the model (its words shown), the gate stays closed, choices and block come back, and even a re-check that says [] cannot erase the open gap (sticky)', r.err.slice(-400));
  resetLog();
  r = await run('proj-gap-c', '네', [question('좋아요.', [], undefined)]);
  res = resultOf(r.out);
  check(res?.type === 'question' && !freeformRan() && /만들지 않아요/.test(res.question) && gapStateOf('proj-gap-c').pending.notApproved === true,
    'D: after the second re-ask it says plainly that nothing is built until they press a button', r.err.slice(-400));

  // E. the explicit choices ---------------------------------------------------------------
  resetLog();
  r = await run('proj-gap-c', REDUCED_TEXT, [finalize([CAFE_REWORDED], 'Cafe order app on one shop device.', '좋아요, 지금부터 만들어볼게요!')], CHOICE('reduced'));
  res = resultOf(r.out);
  const ffC = prompts().find((p) => p.script === 'freeform.js')?.prompt || '';
  check(r.code === 0 && res?.type === 'freeform_discovery_complete' && res.generateOk === true && analyzeCalls() === 1 && freeformRan(),
    'E: the button (structured choice) in a later process -> one model call, then the build runs; the model REWORDED the gap (same capability) and is not asked again', r.err.slice(-500));
  check(res.coreGaps?.length === 1 && res.coreGaps[0].confirmedByUser === true && res.coreGaps[0].productChange === 'different_product' && res.coreGaps[0].capability === 'shared_data',
    'E: the confirmed gap is in RESULT_JSON (confirmedByUser) for the platform\'s spec');
  check(/Core gaps/.test(res.description) && /user confirmed/.test(res.description) && ffC.includes(CAFE_REWORDED.whatYouGetInstead) && ffC.includes('Do not fake the missing capability'),
    'E: the description and the build prompt carry the gap and "no faking"');
  check(gapStateOf('proj-gap-c') === null, 'E: state file removed after the successful build');

  // E2. typed consent never unlocks, however it is phrased and whatever the model does
  await gate('proj-gap-e2');
  const phrasings = ['응 만들어줘', '네', 'ㅇㅇ', '이대로 만들어줘', '그대로 진행해', '줄어든 버전으로 만들어 주세요', REDUCED_TEXT, 'Build the reduced version', 'yes, go ahead', '손님 폰 말고 매장 기기 한 대짜리 앱으로 만들어 주세요', '좋아요. 동의합니다.'];
  let unlocked = 0;
  for (const phrase of phrasings) {
    resetLog();
    // the model "accepts": it finalizes, and even writes the old decision block
    r = await run('proj-gap-e2', phrase, [`${finalize([CAFE], 'Cafe.', '좋아요!')}\n===GAPDECISION===\nreduced\n===END===`]);
    res = resultOf(r.out);
    if (r.code !== 0 || res?.type !== 'question' || freeformRan() || res.gapChoices?.length !== 3 || !gapStateOf('proj-gap-e2')?.pending) {
      unlocked++;
      console.log(`       not held for: ${phrase} -> ${r.out.slice(-200)} ${r.err.slice(-200)}`);
    }
  }
  check(unlocked === 0, `E2: ${phrasings.length} typed phrasings (yes, exact button words, English, a description of the reduced app) with a model that finalizes -> never built, confirmation and buttons come back, state still pending`);
  check(gapStateOf('proj-gap-e2').acknowledged.length === 0, 'E2: nothing was acknowledged by typing');
  resetLog();
  r = await run('proj-gap-e2', REDUCED_TEXT, [finalize([CAFE], 'Cafe.')], CHOICE('reduced'));
  res = resultOf(r.out);
  check(res?.type === 'freeform_discovery_complete' && freeformRan() && res.gapChoiceUsed === 'reduced' && res.coreGaps?.[0]?.confirmedByUser === true, 'E2: the same conversation, the button -> built, recorded as confirmed', r.err.slice(-300));

  // E4. forged / stale structured choices
  resetLog();
  r = await run('proj-gap-e4', CAFE_REQUEST, [finalize([], 'Cafe.')], CHOICE('reduced'));
  res = resultOf(r.out);
  check(res?.type === 'freeform_discovery_complete' && !res.gapChoiceUsed && res.coreGaps.length === 0, 'E4: a forged "reduced" with no gap open is not consumed (nothing to confirm; a gap-free request builds as always)');
  await gate('proj-gap-e5');
  for (const bad of ['--gap-choice=build', '--gap-choice=', '--gap-choice=__proto__', '--gap-choice=Reduced']) {
    resetLog();
    r = await run('proj-gap-e5', '확인', [finalize([CAFE], 'Cafe.')], [bad]);
    res = resultOf(r.out);
    if (res?.type !== 'question' || freeformRan() || res.gapChoiceUsed) check(false, `E4: forged ${bad} unlocked or was consumed`);
  }
  check(!freeformRan() && gapStateOf('proj-gap-e5')?.pending, 'E4: unknown / malformed choice ids do nothing');
  r = await run('proj-gap-e5', REDUCED_TEXT, [finalize([CAFE], 'Cafe.')], CHOICE('reduced'));
  res = resultOf(r.out);
  r = await run('proj-gap-e5', REDUCED_TEXT, [question('또 뭐가 필요해요?', [])], CHOICE('reduced'));
  check(res?.type === 'freeform_discovery_complete' && gapStateOf('proj-gap-e5') === null && resultOf(r.out)?.gapChoiceUsed === undefined, 'E4: a stale second press (nothing pending any more) is not consumed');

  // E3. a NEW capability reported on the choice turn is a new question
  await gate('proj-gap-e3');
  resetLog();
  r = await run('proj-gap-e3', REDUCED_TEXT, [finalize([CAFE, LIVE], 'Cafe.')], CHOICE('reduced'));
  res = resultOf(r.out);
  check(res?.type === 'question' && !freeformRan() && res.gapChoices?.length === 3 && res.coreGaps?.some((g) => g.capability === 'realtime_between_people') && !res.coreGaps?.some((g) => g.capability === 'shared_data'),
    'E3: after "reduced", a gap of ANOTHER capability is asked about (the confirmed one is not asked again)', r.err.slice(-400));

  // F. wait -------------------------------------------------------------------------------
  await gate('proj-gap-g');
  resetLog();
  r = await run('proj-gap-g', '이 기능이 가능해질 때까지 기다릴게요', [question('x', [])], CHOICE('wait'));
  res = resultOf(r.out);
  check(res?.type === 'question' && /만들지 않을게요/.test(res.question) && analyzeCalls() === 0 && !freeformRan() && gapStateOf('proj-gap-g')?.pending && res.gapChoices?.length === 3,
    'F: the "wait" button -> told plainly it is not built, no model call, state still pending (a later choice still works)', r.err.slice(-400));
  resetLog();
  r = await run('proj-gap-g', '일단 나중에 할게요', [question('알겠어요. 선택은 경고 아래 버튼으로 해 주세요.', [])]);
  res = resultOf(r.out);
  check(res?.type === 'question' && /버튼/.test(res.question) && !freeformRan() && gapStateOf('proj-gap-g')?.pending && res.gapChoices?.length === 3, 'F: typed "wait" words are just a message: the model answers, the choice stays open', r.err.slice(-400));

  // G. change the idea ----------------------------------------------------------------------
  await gate('proj-gap-h');
  resetLog();
  r = await run('proj-gap-h', '아이디어를 바꿔 볼게요', [question('좋아요, 어떤 앱으로 바꿀까요?', [CAFE])], CHOICE('change'));
  res = resultOf(r.out);
  check(res?.type === 'question' && /어떤 앱으로 바꿀까요/.test(res.question) && !res.gapChoices && analyzeCalls() === 1 && gapStateOf('proj-gap-h') === null,
    'G: the "change" button -> the model answers (not re-gated on the old gap), the state is clean (no file left)', r.err.slice(-400));
  await gate('proj-gap-h2');
  resetLog();
  r = await run('proj-gap-h2', '카페 말고 독서 기록 앱으로 할래요', [question('좋아요, 독서 기록이군요. 무엇을 적을까요?', [])]);
  res = resultOf(r.out);
  check(res?.type === 'question' && /독서 기록/.test(res.question) && res.gapChoices?.length === 3 && gapStateOf('proj-gap-h2')?.pending && !freeformRan(),
    'G: a typed NEW idea is analysed by the model (its reply shows), but the old gap stays open (sticky) until a button: "아이디어 바꾸기" starts over', r.err.slice(-400));
  r = await run('proj-gap-h2', '손님이 각자 폰으로 주문하는 걸로 다시 바꿀게요. 바로 만들어줘', [finalize([CAFE])]);
  check(resultOf(r.out)?.type === 'question' && !freeformRan(), 'G: a finalize that reports the gap again is gated again');

  // H. sticky within a turn (review H2): the nudged re-reply forgets the block ---------------
  resetLog();
  const unresolved = state({ location: { status: 'unknown', source: 'model_inferred', relevance: 'high', reason: 'open' } });
  r = await run('proj-gap-n', CAFE_REQUEST, [finalize([CAFE], 'Cafe.', '만들게요', unresolved), finalize(undefined, 'Cafe.', '만들게요')]);
  res = resultOf(r.out);
  check(res?.type === 'question' && !freeformRan() && analyzeCalls() >= 2 && res.gapChoices?.length === 3 && /\[system note/.test(prompts()[1].prompt) && /Keep your ===GAPS=== block/.test(prompts()[1].prompt),
    'H: a nudge makes the model reply again; the second reply without ===GAPS=== does not erase the first reply\'s gap (and the nudge says to keep the block)', `${analyzeCalls()} ${r.err.slice(-300)}`);

  // I. the field left out or unusable ---------------------------------------------------------
  resetLog();
  r = await run('proj-gap-i', CAFE_REQUEST, [question('어떤 메뉴가 있나요?', undefined), gapsOnly([CAFE])]);
  res = resultOf(r.out);
  check(res?.type === 'question' && analyzeCalls() === 2 && /RE-?CHECK|only a ===GAPS===|ONLY a ===GAPS===/i.test(prompts()[1].prompt) && res.gapChoices?.length === 3 && !freeformRan(),
    'I: no GAPS block -> ONE re-check call for just the block (history untouched), its answer is used -> gated', r.err.slice(-400));
  resetLog();
  r = await run('proj-gap-i2', '메모 앱', [question('이름은 나중에 바꿀 수 없어요. 괜찮을까요? 그리고 카드 결제는 지원되지 않아요.', 'not json'), 'still nothing useful']);
  res = resultOf(r.out);
  check(res?.type === 'question' && analyzeCalls() === 2 && !('coreGaps' in res) && !res.gapChoices,
    'I: unusable twice and nothing structured says a capability is missing -> proceeds; sentences like "바꿀 수 없어요" are NOT guessed into gaps', r.err.slice(-400));
  resetLog();
  const msgState = state({ messaging: { status: 'required', source: 'user_explicit', relevance: 'high', reason: 'chat between users' } });
  r = await run('proj-gap-i3', '동네 사람들끼리 채팅하는 앱 바로 만들어줘', [finalize(undefined, 'Chat app.', '만들게요', msgState), 'nope']);
  res = resultOf(r.out);
  check(res?.type === 'question' && !freeformRan() && res.gapChoices?.length === 3 && res.coreGaps?.[0]?.capability === 'messaging' && /사용자끼리/.test(res.question),
    'I: unusable twice but the structured state says messaging is required + highly relevant -> confirmation from the structured list, not built', r.err.slice(-400));
  resetLog();
  r = await run('proj-gap-j', CAFE_REQUEST, [question('어때요?', [{ ...CAFE, productChange: 'whatever' }])]);
  res = resultOf(r.out);
  check(res?.type === 'question' && res.gapChoices?.length === 3, 'J: a gap with an unknown productChange is treated as different_product (the user is asked)', r.err.slice(-400));

  // L. corrupt state fails closed, never crashes (review M7) -------------------------------------
  await gate('proj-gap-l');
  fs.writeFileSync(gapFile('proj-gap-l'), '{"pending": {"asks": "x"}, "gaps": []');
  resetLog();
  r = await run('proj-gap-l', '응', [finalize([], 'Cafe.', '만들게요'), gapsOnly([CAFE])]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'question' && !freeformRan() && res.gapChoices?.length === 3 && analyzeCalls() === 2,
    'L: an unparsable state file -> no crash, the gaps are re-established by a re-check, a "reduced" typed in that turn does not count (acknowledgements were lost), asked again', `${r.code} ${r.err.slice(-300)}`);
  await gate('proj-gap-l2');
  fs.writeFileSync(gapFile('proj-gap-l2'), JSON.stringify({ version: 1, gaps: [], acknowledged: [], pending: { asks: 1 } }));
  resetLog();
  r = await run('proj-gap-l2', '네', [question('음', []), gapsOnly([CAFE])]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'question' && res.gapChoices?.length === 3 && !freeformRan(), 'L: valid JSON with a malformed pending (no gaps/state) -> same: closed, no TypeError', `${r.code} ${r.err.slice(-300)}`);

  // M. a modification that needs a missing capability is declined (review M5) ----------------------
  resetLog();
  let mod = await runNode(['freeform-modify.js', 'proj-gap-a', '손님이 각자 자기 폰으로 주문하게 해줘', '--json'], {
    ...env,
    PROBE_REPLIES: JSON.stringify({ 'freeform-modify.js': [JSON.stringify({ supported: true, coreGap: { ...CAFE, evidence: '각자 자기 폰으로 주문' }, note: 'ok', files: { 'src/app/index.tsx': 'export default function A() { return null; }\n' } })] }),
  });
  let modRes = resultOf(mod.out);
  const modPrompt = prompts().find((p) => p.script === 'freeform-modify.js')?.prompt || '';
  check(modRes?.type === 'declined' && modRes.reason.includes(CAFE.whatYouGetInstead) && /아직 넣을 수 없어요/.test(modRes.reason) && /CORE GAP CHECK/.test(modPrompt),
    'M: freeform-modify.js declines (plain words, what it would be instead) a change the model flags as different_product, even if it also produced files; its prompt carries the core-gap check', `${mod.err.slice(-300)} ${mod.out.slice(-300)}`);

  // M2. the field left out -> asked once more, then declined
  resetLog();
  mod = await runNode(['freeform-modify.js', 'proj-gap-a', '손님이 각자 자기 폰으로 주문하게 해줘', '--json'], {
    ...env,
    PROBE_REPLIES: JSON.stringify({ 'freeform-modify.js': [
      JSON.stringify({ supported: true, note: 'ok', files: { 'src/app/index.tsx': 'export default function A() { return null; }\n' } }),
      JSON.stringify({ coreGap: { ...CAFE, evidence: '각자 자기 폰으로 주문' } }),
    ] }),
  });
  modRes = resultOf(mod.out);
  check(modRes?.type === 'declined' && prompts().filter((p) => p.script === 'freeform-modify.js').length === 2 && /ONLY a JSON object \{"coreGap"/.test(prompts().at(-1).prompt),
    'M: a modify answer without the coreGap field -> ONE more call for just that field -> declined when it flags the request', `${mod.err.slice(-300)} ${mod.out.slice(-300)}`);

  // N1 end to end: a later "reduced" report of the same capability does not open the gate
  await gate('proj-gap-r');
  resetLog();
  r = await run('proj-gap-r', '음 잘 모르겠어요', [finalize([{ ...CAFE, productChange: 'reduced' }], 'Cafe.', '만들게요')]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'question' && !freeformRan() && res.gapChoices?.length === 3 && res.coreGaps?.some((g) => g.productChange === 'different_product'),
    'N1: the model re-reports the stored different_product gap as "reduced" and finalizes -> still gated, choices kept, no error', `${r.code} ${r.err.slice(-300)}`);

  // N4: a typed message that looks like the flag is just a message
  resetLog();
  r = await run('proj-gap-r', '--gap-choice=reduced', [question('무슨 말씀인지 잘 모르겠어요.', [])]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'question' && !freeformRan() && gapStateOf('proj-gap-r')?.pending, 'N4: a typed "--gap-choice=reduced" is not the structured choice', `${r.code} ${r.err.slice(-300)}`);

  // K. the generator itself refuses ---------------------------------------------------------
  const src = fs.readFileSync(path.join(GENERATOR, 'freeform-analyze.js'), 'utf8');
  check(src.indexOf('assertBuildAllowed(gapState)') > 0 && src.indexOf('assertBuildAllowed(gapState)') < src.indexOf("execFileSync('node', ['freeform.js'"),
    'K: assertBuildAllowed sits before the hand-over to freeform.js');

  fs.rmSync(TMP, { recursive: true, force: true });
}

unit();
endToEnd()
  .then(() => {
    console.log(`\n${checks} checks, ${failures} failure(s).`);
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
