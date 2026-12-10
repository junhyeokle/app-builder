// Zero-cost probe for "things that cannot be made yet" (lib/core-gaps.js,
// freeform-analyze.js), owner decision 2026-12-11: what the platform cannot
// build is told in the conversation with a workaround offer, a typed yes
// approves it, and nothing ever blocks the build - the sheet only lists it.
//
// No network, nothing billed, no database: the SDK is the fake of
// scripts/fixtures/fake-llm-sdk.js, `pg` an empty client, the build validation
// a stub (same preload as payment-decline-probe.js). Every scenario runs the
// REAL freeform-analyze.js (and freeform.js) as child processes, one process
// per user message, so "state survives a second invocation" is the normal case.
//
// Usage: node scripts/core-gap-probe.js
// The generator refuses to run without named models; these probes run on the faked Gemini provider.
process.env.APP_BUILDER_GENERATION_MODEL = process.env.APP_BUILDER_GENERATION_MODEL || 'gemini-3.1-pro-preview';
const PROBE_CHAT_MODEL = 'gemini-3.1-flash-lite';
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
const TTS = {
  capability: 'content',
  feature: '원어민 목소리로 읽어주기',
  whyMissing: '녹음된 원어민 목소리는 넣을 수 없어요',
  whatYouGetInstead: '대신 폰의 영어 읽기 목소리로 읽어 드릴까요?',
};
const TTS_APPROVED = { ...TTS, whatYouGetInstead: '폰의 영어 읽기 목소리로 읽어 줘요' };
const PUSH = { capability: 'server_push', feature: '친구가 글을 쓰면 알림', whyMissing: '다른 사람이 보내는 알림은 아직 안 돼요', whatYouGetInstead: '앱을 열면 새 글 표시를 보여 줘요' };
const block = (v) => `===GAPS===\n${typeof v === 'string' ? v : JSON.stringify(v)}\n===END===`;

function unit() {
  let r = gaps.readGaps(`===STATE===\n{}\n===END===\n${block([TTS, { ...PUSH, productChange: 'different_product' }])}\n===QUESTION===\nx\n===END===`);
  check(r.status === 'ok' && r.gaps.length === 2 && r.gaps.every((g) => g.productChange === 'reduced') && r.gaps[0].capability === 'content',
    'reader: a valid block gives its gaps; in discovery every gap is informational ("reduced"), whatever the model wrote');
  check(gaps.readGaps('no block here').status === 'missing', 'reader: no block -> missing');
  check(gaps.readGaps(block('not json')).status === 'malformed' && gaps.readGaps(block('{"a":1}')).status === 'malformed', 'reader: not JSON / not a list -> malformed');
  check(gaps.readGaps(block([{ feature: 'x' }])).status === 'malformed', 'reader: a non-empty list without one valid item -> malformed');
  r = gaps.readGaps(block([{ ...TTS, capability: 'made_up' }, { feature: 'only a name' }]));
  check(r.status === 'ok' && r.gaps.length === 1 && r.gaps[0].capability === 'other', 'reader: an unknown capability is "other", an item without its texts is dropped');
  check(gaps.readGaps(block('```json\n[]\n```')).status === 'ok', 'reader: a code fence around the list is tolerated');

  check(gaps.sameGap(TTS, TTS_APPROVED) && !gaps.sameGap(TTS, PUSH), 'identity: the same capability is the same gap whatever the wording');
  const o = (feature) => ({ ...TTS, capability: 'other', feature });
  check(!gaps.sameGap(o('!!!'), o('???')) && gaps.sameGap(o('Same Thing'), o('same thing!')), 'identity: for "other" the feature text decides; text that normalises to nothing never matches');
  check(gaps.mergeGaps([TTS], [TTS_APPROVED])[0].whatYouGetInstead === TTS_APPROVED.whatYouGetInstead && gaps.mergeGaps([TTS], []).length === 1,
    'merge: the creator\'s answer updates what they get instead; a report that leaves a gap out removes nothing');
  const many = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ ...TTS, capability: 'other', feature: `기능 ${n}` }));
  check(gaps.mergeGaps([], many).length === 6, 'merge: the list stays short (at most 6)');

  // no gate any more: no buttons, no consent rule, no build refusal
  for (const name of ['choiceId', 'gapChoices', 'confirmationText', 'notApprovedLine', 'waitingText', 'assertBuildAllowed', 'acknowledge', 'unacknowledgedDifferentProduct', 'stateEvidenceGaps']) {
    if (typeof gaps[name] !== 'undefined') check(false, `the gate is gone: ${name} should not exist`);
  }
  check(!/BUTTON|button/.test(gaps.GAP_PROMPT_RULE) && /typed answer decides/.test(gaps.GAP_PROMPT_RULE) && /"ㅇㅇ"/.test(gaps.GAP_PROMPT_RULE) && /do not finalize yet/.test(gaps.GAP_PROMPT_RULE),
    'prompt: told in the reply with a workaround question; a typed yes ("ㅇㅇ") approves; no buttons');
  check(/chat between users and updates that show up within a few seconds are possible/.test(gaps.GAP_PROMPT_RULE) && /needs no key/.test(gaps.GAP_PROMPT_RULE),
    'prompt: chat between users, near-real-time updates and keyless public services are NOT gaps');

  // what counts as unavailable
  const caps = require('../lib/capabilities');
  check(caps.GAP_CAPABILITIES.find((c) => c.id === 'outside_service').meaning.includes('needs no key is NOT a gap') &&
    caps.PLATFORM_LIMITS.some((l) => /need NO key or account CAN be called/.test(l)) && !caps.PLATFORM_LIMITS.some((l) => /no way to call third-party APIs/.test(l)),
    'capabilities: keyless public HTTPS services are allowed; keyed services are explained (a key would ship inside the app)');
  check(typeof caps.UNAVAILABLE_STATE_GAPS === 'undefined', 'capabilities: no state-guessed gaps (only what the creator asked for and was told)');

  // modification: an impossibility is explained with an alternative offered
  const req = '친구가 글을 쓰면 알림이 오게 해줘';
  check(gaps.modifyGapOf(undefined, req) === undefined && gaps.modifyGapOf(null, req) === null, 'modify gap: absent field -> ask again; null -> none');
  check(gaps.modifyGapOf({ ...PUSH, productChange: 'different_product', evidence: '글을 쓰면  알림' }, req)?.capability === 'server_push', 'modify gap: evidence found in the request (whitespace-insensitive) -> the gap');
  check(gaps.modifyGapOf({ ...PUSH, productChange: 'different_product', evidence: '다른 말' }, req) === undefined && gaps.modifyGapOf({ ...PUSH, evidence: '다른 말' }, req) === null,
    'modify gap: a request-wide flag whose quote is not in the request is asked about once more; a partial one is ignored');
  const decline = gaps.modifyDeclineText(gaps.modifyGapOf({ ...PUSH, productChange: 'different_product', evidence: '알림이 오게' }, req), req);
  check(/아직 만들 수 없어요/.test(decline) && decline.includes(PUSH.whatYouGetInstead) && /까요\?/.test(decline) && !/습니다|됩니다/.test(decline),
    'modify decline: what cannot be made, the alternative, and a question offering it - in 해요체', decline);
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
    APP_BUILDER_GENERATION_MODEL: process.env.APP_BUILDER_GENERATION_MODEL,
    APP_BUILDER_CHAT_MODEL: PROBE_CHAT_MODEL,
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
  const SHEET = JSON.stringify({
    appName: '영단어',
    summary: '영단어를 외워요',
    features: [
      { id: 'f1', title: '단어 외우기', what: '카드로 외워요', source: 'creator', on: true },
      { id: 'f2', title: '원어민 목소리로 읽어주기', what: '읽어 줘요', source: 'creator', on: true },
      { id: 'f3', title: '단어 기록 저장', what: '저장해요', source: 'ai', on: false },
      { id: 'f4', title: '오늘의 퀴즈', what: '뜻 고르기 퀴즈', source: 'ai', reason: '복습에 좋아요', on: false },
    ],
    screens: [{ name: '홈', shows: '오늘 단어', features: ['f1', 'f2', 'f3', 'f4'] }],
    data: ['단어 (영어, 뜻)'],
    look: { mood: 'playful', scheme: 'light', primary: '#7744ff', source: 'ai', reason: '학습 앱이에요' },
    login: { method: 'none', source: 'ai', reason: '혼자 써요' },
    sharing: { shared: false, source: 'ai', reason: '혼자 써요', access: [] },
    answered: [{ question: '로그인이 필요한가요?', answer: '이메일로 가입해요' }, { question: '하루 몇 개?', answer: '10개' }],
  });
  const planRun = (slug, message, replies, extraArgs = []) => run(slug, message, replies, ['--plan', ...extraArgs]);

  // A. no gap: the flow is unchanged ----------------------------------------------
  resetLog();
  let r = await run('proj-gap-a', '독서 기록 앱 만들어줘', [question('어떤 정보를 기록할까요?', [])]);
  let res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'question' && res.question === '어떤 정보를 기록할까요?' && !('coreGaps' in res) && !('gapChoices' in res) && analyzeCalls() === 1,
    'A: no gap -> the model\'s question passes untouched, one model call', r.err.slice(-400));
  r = await run('proj-gap-a', '제목이랑 별점이요. 이제 만들어줘', [finalize([], 'Reading log.', '좋아요, 만들게요!')]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'freeform_discovery_complete' && res.generateOk === true && Array.isArray(res.coreGaps) && res.coreGaps.length === 0 && freeformRan() && !/Not possible yet/.test(res.description),
    'A: no gap -> built, nothing about gaps in the description or result', r.err.slice(-400));
  check(gapStateOf('proj-gap-a') === null, 'A: no gap state file is left');

  // B. told + workaround offered, then a typed "ㅇㅇ" approves it ---------------------
  resetLog();
  r = await run('proj-gap-b', '영단어 앱인데 원어민 목소리로 읽어줘', [question('녹음된 원어민 목소리는 넣을 수 없어요. 대신 폰의 영어 읽기 목소리로 읽어 드릴까요?', [TTS])]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'question' && /대신 폰의 영어 읽기 목소리로/.test(res.question) && !res.gapChoices && !res.coreGaps && gapStateOf('proj-gap-b')?.gaps?.length === 1 && !gapStateOf('proj-gap-b').pending,
    'B: the reply tells it and offers the workaround as a question; no buttons, no warning block, no pending gate (the list is kept)', r.err.slice(-400));
  resetLog();
  r = await run('proj-gap-b', 'ㅇㅇ', [finalize([TTS_APPROVED], 'Word app. Reads words aloud with the phone\'s English voice (expo-speech).', '')]);
  res = resultOf(r.out);
  const ffB = prompts().find((p) => p.script === 'freeform.js')?.prompt || '';
  check(r.code === 0 && res?.type === 'freeform_discovery_complete' && res.generateOk === true && freeformRan() && analyzeCalls() === 1,
    'B: a typed "ㅇㅇ" is enough - the model finalizes and the build runs (no button, no extra turn)', r.err.slice(-400));
  check(res?.coreGaps?.length === 1 && res.coreGaps[0].whatYouGetInstead === TTS_APPROVED.whatYouGetInstead && /Not possible yet/.test(res.description) && ffB.includes(TTS_APPROVED.whatYouGetInstead) && ffB.includes('Do not fake the missing part'),
    'B: what was told is in RESULT_JSON and the build prompt (with "do not fake it")');

  // C. plan mode: the sheet is made, the gap only listed; storage pseudo-feature gone; AI features ON
  resetLog();
  r = await planRun('proj-gap-c', '원어민 목소리로 읽어주는 영단어 앱', [finalize([TTS_APPROVED], 'Word app.', '원어민 녹음은 못 넣어서 폰의 영어 읽기 목소리로 읽어 줘요.'), SHEET], ['--gap-choice=reduced']);
  res = resultOf(r.out);
  const titles = (res?.sheet?.features || []).map((f) => f.title);
  check(r.code === 0 && res?.type === 'plan' && res.sheet.limits.length === 1 && res.sheet.limits[0].feature === TTS.feature && !res.gapChoiceUsed,
    'C: plan mode -> the sheet is made at once; the told gap is listed (informational); a stale --gap-choice is ignored', r.err.slice(-500));
  check(!titles.includes('원어민 목소리로 읽어주기') && !titles.includes('단어 기록 저장') && res.sheet.features.every((f) => f.on),
    'C: nothing is both a feature and "아직 안 되는 것"; the storage pseudo-feature is not on the sheet; AI-added features are ON', JSON.stringify(titles));
  check(res.sheet.look.primary === '#7744ff' && res.sheet.answered.length === 1 && res.sheet.answered[0].question === '하루 몇 개?',
    'C: the AI\'s colour is kept; an "answered" line about login is dropped (login has its own item)', JSON.stringify(res?.sheet?.answered));
  check(/원어민 녹음은 못 넣어서/.test(res.note) && /설계서를 만들었어요/.test(res.note),
    'C: the reply carries what cannot be made as asked, then the fixed "sheet ready" text', res?.note);

  // D. the history keeps what the creator saw: a nudged re-answer replaces the unseen one
  resetLog();
  const unresolved = state({ location: { status: 'unknown', source: 'model_inferred', relevance: 'high', reason: 'open' } });
  r = await planRun('proj-gap-d', '동네 산책 기록 앱', [finalize([], 'Walk app.', '', unresolved), finalize([], 'Walk app. Location: required (AI default).', ''), SHEET]);
  res = resultOf(r.out);
  const sessionD = sessionOf('proj-gap-d') || [];
  check(r.code === 0 && res?.type === 'plan' && analyzeCalls() === 3 && sessionD.length === 2 && !sessionD.some((m) => /\[system note/.test(m.parts?.[0]?.text || '')),
    'D: after a nudge the stored conversation is just the creator\'s message and the answer they saw (no system note, no unseen first answer)', `${analyzeCalls()} ${sessionD.length} ${r.err.slice(-300)}`);

  // E. an old gap file from the former gate (pending, acknowledged) -> read for its list, never blocks
  fs.mkdirSync(path.join(STATE, 'sessions'), { recursive: true });
  fs.writeFileSync(gapFile('proj-gap-e'), JSON.stringify({ version: 1, gaps: [{ ...PUSH, productChange: 'different_product' }], acknowledged: [], pending: { asks: 2, gaps: [], state: null } }));
  resetLog();
  r = await run('proj-gap-e', '그냥 만들어줘', [finalize([], 'Board app.', '')]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'freeform_discovery_complete' && freeformRan() && res.coreGaps?.[0]?.feature === PUSH.feature && res.coreGaps[0].productChange === 'reduced',
    'E: an old pending "different product" confirmation no longer blocks anything; its gap is kept as information', r.err.slice(-400));
  fs.writeFileSync(gapFile('proj-gap-e2'), '{ not json');
  resetLog();
  r = await run('proj-gap-e2', '메모 앱 만들어줘', [finalize([], 'Notes.', '')]);
  check(r.code === 0 && resultOf(r.out)?.type === 'freeform_discovery_complete' && analyzeCalls() === 1, 'E: an unreadable gap file -> logged, no extra model call, nothing blocked', r.err.slice(-300));

  // F. no GAPS block at all -> no re-check call (the list is informational)
  resetLog();
  r = await run('proj-gap-f', '메모 앱', [question('어떤 메모요?', undefined)]);
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'question' && analyzeCalls() === 1, 'F: a reply without the block costs no second call', r.err.slice(-300));

  // M. a modification whose whole point is impossible: explained with an alternative, nothing changed
  resetLog();
  let mod = await runNode(['freeform-modify.js', 'proj-gap-a', '친구가 글을 쓰면 알림이 오게 해줘', '--json'], {
    ...env,
    PROBE_REPLIES: JSON.stringify({ 'freeform-modify.js': [JSON.stringify({ supported: true, coreGap: { ...PUSH, productChange: 'different_product', evidence: '글을 쓰면 알림' }, note: 'ok', files: { 'src/app/index.tsx': 'export default function A() { return null; }\n' } })] }),
  });
  let modRes = resultOf(mod.out);
  const modPrompt = prompts().find((p) => p.script === 'freeform-modify.js')?.prompt || '';
  check(modRes?.type === 'declined' && modRes.reason.includes(PUSH.whatYouGetInstead) && /까요\?/.test(modRes.reason) && /CORE GAP CHECK/.test(modPrompt),
    'M: freeform-modify.js explains what cannot be made and offers the alternative as a question; its prompt carries the check', `${mod.err.slice(-300)} ${mod.out.slice(-300)}`);
  check(!/Rewriting the app into something different/.test(modPrompt) && /Change only what was asked/.test(modPrompt) && /Never delete, reset or overwrite the data/.test(modPrompt) && /원래대로/.test(modPrompt),
    'M: the modify prompt has no "refuse a different app" rule and carries the new change rules (only what was asked, say what changed, keep data, undo exactly)');

  resetLog();
  mod = await runNode(['freeform-modify.js', 'proj-gap-a', '친구가 글을 쓰면 알림이 오게 해줘', '--json'], {
    ...env,
    PROBE_REPLIES: JSON.stringify({ 'freeform-modify.js': [
      JSON.stringify({ supported: true, note: 'ok', files: { 'src/app/index.tsx': 'export default function A() { return null; }\n' } }),
      JSON.stringify({ coreGap: { ...PUSH, productChange: 'different_product', evidence: '글을 쓰면 알림' } }),
    ] }),
  });
  modRes = resultOf(mod.out);
  check(modRes?.type === 'declined' && prompts().filter((p) => p.script === 'freeform-modify.js').length === 2 && /ONLY a JSON object \{"coreGap"/.test(prompts().at(-1).prompt),
    'M: a modify answer without the coreGap field -> ONE more call for just that field', `${mod.err.slice(-300)} ${mod.out.slice(-300)}`);

  // K. no gate in the generator any more
  const src = fs.readFileSync(path.join(GENERATOR, 'freeform-analyze.js'), 'utf8');
  check(!/assertBuildAllowed|gapChoices|confirmationText|RECHECK_PROMPT/.test(src), 'K: freeform-analyze.js has no build gate, no buttons, no fixed confirmation and no re-check call');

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
