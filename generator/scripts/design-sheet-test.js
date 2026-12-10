// Zero-cost test of the design sheet (lib/design-sheet.js, lib/sheet-prompt.js)
// and of the platform's twin validator (platform/lib/design-sheet.ts): the
// same inputs must give the same sheet on both sides. No network, no model.
//
// Usage: node scripts/design-sheet-test.js
const path = require('path');
const assert = require('assert');
const ds = require('../lib/design-sheet');
const { sheetPromptSection } = require('../lib/sheet-prompt');

let failures = 0;
let checks = 0;
function check(name, fn) {
  checks++;
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL ${name}\n       ${String(err.message).slice(0, 600)}`);
  }
}

const moods = ds.loadMoods();
const GOOD = {
  appName: '하루 습관',
  summary: '매일 지키고 싶은 습관을 체크해요',
  features: [
    { id: 'f1', title: '습관 추가', what: '지키고 싶은 습관을 적어요', source: 'creator', on: true },
    { id: 'f2', title: '오늘 체크', what: '오늘 한 습관에 표시해요', source: 'ai', reason: '습관 앱의 기본이에요', on: true },
    { id: 'f3', title: '주간 통계', what: '일주일 기록을 보여 줘요', source: 'ai', reason: '꾸준함을 보기 좋아요', on: false },
  ],
  screens: [
    { name: '오늘', shows: '오늘 할 습관 목록과 체크 버튼', features: ['f1', 'f2'] },
    { name: '기록', shows: '지난 기록', features: ['f3', 'nope'] },
  ],
  data: ['습관 (이름, 만든 날)', '체크 기록 (날짜, 습관)'],
  look: { mood: 'clean', scheme: 'light', source: 'ai', reason: '깔끔하게 보기 좋아요' },
  answered: [{ question: '알림을 보낼까요?', answer: '이번에는 넣지 않았어요' }],
};

// --- validator ----------------------------------------------------------------
check('a good sheet passes and keeps its content', () => {
  const { sheet, errors } = ds.validateSheet(GOOD, { moods });
  assert.deepStrictEqual(errors, []);
  assert.strictEqual(sheet.appName, '하루 습관');
  assert.strictEqual(sheet.features.length, 3);
  assert.strictEqual(sheet.features[2].on, false);
  assert.deepStrictEqual(sheet.screens[1].features, ['f3'], 'unknown feature refs dropped');
  assert.strictEqual(sheet.screens[0].source, 'ai', 'screen source defaults to ai');
  assert.deepStrictEqual(sheet.limits, []);
  assert.deepStrictEqual(sheet.changed, []);
});

check('rejects what is not a sheet', () => {
  for (const raw of [null, 'x', [], {}, { appName: '이름' }, { appName: '이름', features: [{ title: 'a' }] }]) {
    const { sheet, errors } = ds.validateSheet(raw, { moods });
    assert.strictEqual(sheet, null, JSON.stringify(raw));
    assert.ok(errors.length > 0);
  }
});

check('repairs instead of passing raw: ids, sources, lengths, mood, colour, extra keys', () => {
  const raw = {
    appName: `  긴\n이름 ${'가'.repeat(80)}`,
    features: [
      { id: 'BAD ID!', title: '하나', source: 'god', reason: 'r', on: 'yes', extra: '<script>' },
      { id: 'f2', title: '둘' },
      { id: 'f2', title: '셋 (같은 id)' },
      { title: '' },
    ],
    screens: [{ name: '홈', features: ['f2'] }, { name: '홈' }],
    look: { mood: 'neon', scheme: 'purple', primary: 'red' },
    injected: { a: 1 },
  };
  const { sheet, repairs, notices } = ds.validateSheet(raw, { moods });
  assert.ok(sheet);
  assert.ok(sheet.appName.length <= ds.MAX_TEXT.appName && !sheet.appName.includes('\n'));
  assert.deepStrictEqual(sheet.features.map((f) => f.id), ['f1', 'f2', 'f3']);
  assert.strictEqual(sheet.features[0].source, 'ai');
  assert.strictEqual(sheet.features[0].on, true, 'anything but false is on');
  assert.ok(!('extra' in sheet.features[0]));
  assert.ok(!('injected' in sheet));
  assert.strictEqual(sheet.screens.length, 1, 'duplicate screen name dropped');
  assert.strictEqual(sheet.look.mood, 'night', 'an unknown mood becomes the closest one ("neon" -> 네온 밤)');
  assert.ok(notices.some((n) => n.includes('"neon"') && n.includes('네온 밤')), 'and the creator is told');
  assert.ok(notices.some((n) => /너무 긴 글 1곳/.test(n)), 'a cut text is reported, not silent');
  assert.strictEqual(sheet.look.scheme, 'light');
  assert.ok(!('primary' in sheet.look));
  assert.ok(repairs.length >= 4);
});

check('caps: features 40, screens 30, data 30, long text kept up to ~600; over the cap is reported', () => {
  assert.deepStrictEqual([ds.MAX_ITEMS.features, ds.MAX_ITEMS.screens, ds.MAX_ITEMS.data, ds.MAX_TEXT.what], [40, 30, 30, 600]);
  const long = '가'.repeat(500);
  const { sheet, notices } = ds.validateSheet({ ...GOOD, features: [{ id: 'f1', title: '긴 설명', what: long }, ...Array(44).fill(0).map((_, i) => ({ title: `기능 ${i}` }))] }, { moods });
  assert.strictEqual(sheet.features[0].what, long, 'a 500-character description is kept whole');
  assert.strictEqual(sheet.features.length, 40);
  assert.ok(notices.some((n) => /기능이 너무 많아서 40개까지만/.test(n)));
  assert.deepStrictEqual(ds.validateSheet(GOOD, { moods }).notices, [], 'a normal sheet has nothing to report');
  assert.strictEqual(ds.closestMood('귀여운 느낌', moods).key, 'playful');
  assert.strictEqual(ds.closestMood('zzz', moods).key, moods[0].key);
});

check('look.colors: a described palette is kept (hex only, known keys only)', () => {
  const { sheet } = ds.validateSheet({ ...GOOD, look: { mood: 'clean', colors: { primary: '#FF0000', bg: '#000000', text: 'white', glow: '#00ff00' } } }, { moods });
  assert.deepStrictEqual(sheet.look.colors, { primary: '#ff0000', bg: '#000000' });
  assert.ok(!('colors' in ds.validateSheet(GOOD, { moods }).sheet.look));
});

check('creator items carry no AI reason', () => {
  const { sheet } = ds.validateSheet({ ...GOOD, features: [{ id: 'f1', title: 'a', source: 'creator', reason: 'x' }] }, { moods });
  assert.ok(!('reason' in sheet.features[0]));
});

check('limits are checked like core gaps', () => {
  const { sheet } = ds.validateSheet(
    {
      ...GOOD,
      limits: [
        { feature: '친구와 공유', whyMissing: '계정끼리 볼 수 없어요', whatYouGetInstead: '내 기록만 봐요', productChange: 'reduced', confirmedByUser: 'true' },
        { feature: '빈 칸' },
      ],
    },
    { moods }
  );
  assert.strictEqual(sheet.limits.length, 1);
  assert.strictEqual(sheet.limits[0].confirmedByUser, false, 'only true is true');
});

check('moodsFrom reads an array or an object catalogue and ignores bad entries', () => {
  const fromArray = ds.moodsFrom([{ key: 'warm', name: '따뜻', character: 'c', primary: { light: '#aa0000', dark: 'nope' } }, { key: 'BAD', name: 'x' }]);
  assert.deepStrictEqual(fromArray, [{ key: 'warm', name: '따뜻', character: 'c', primary: { light: '#aa0000', dark: null } }]);
  const fromObject = ds.moodsFrom({ calm: { name: '차분', primary: { light: '#112233', dark: '#445566' } } });
  assert.strictEqual(fromObject[0].key, 'calm');
  assert.strictEqual(ds.moodsFrom([]), null);
  assert.strictEqual(ds.moodsFrom({ moods: [{ key: 'calm', name: '고요' }] })[0].key, 'calm', 'the kit catalogue shape { moods: [...] }');
  assert.strictEqual(moods.length, 14, 'all 14 moods of app-template/src/ui/moods.catalog.json');
  assert.ok(moods.every((m) => m.name && m.character && m.primary.light), 'each with a Korean name, a description and a colour');
});

// --- updates ------------------------------------------------------------------
check('changedRefs marks what an update changed', () => {
  const prev = ds.validateSheet(GOOD, { moods }).sheet;
  const next = ds.validateSheet(
    {
      ...GOOD,
      features: [...GOOD.features, { id: 'f4', title: '장바구니', what: '담아 둬요', source: 'creator' }],
      data: [...GOOD.data, '장바구니 (물건)'],
      look: { ...GOOD.look, mood: 'cozy' },
    },
    { moods }
  ).sheet;
  assert.deepStrictEqual(ds.changedRefs(prev, next), ['look', 'feature:f4', 'data:장바구니 (물건)']);
  assert.deepStrictEqual(ds.changedRefs(null, next), []);
});

check('keepDroppedItems brings back a feature and a screen the update lost', () => {
  const prev = ds.validateSheet(GOOD, { moods }).sheet;
  const next = ds.validateSheet({ ...GOOD, features: GOOD.features.slice(1), screens: GOOD.screens.slice(0, 1) }, { moods }).sheet;
  const kept = ds.keepDroppedItems(prev, next);
  assert.deepStrictEqual(kept.features.map((f) => f.id).sort(), ['f1', 'f2', 'f3']);
  assert.deepStrictEqual(kept.screens.map((x) => x.name), ['오늘', '기록']);
  assert.strictEqual(ds.keepDroppedItems(null, next), next);
});

// --- 해요체 and scope, in code ---------------------------------------------------
check('toHaeyo rewrites 합니다체 / 해라체 endings and leaves 해요체 alone', () => {
  const cases = {
    '습관을 추가합니다.': '습관을 추가해요.',
    '기록이 저장됩니다.': '기록이 저장돼요.',
    '나만 쓰는 앱입니다.': '나만 쓰는 앱이에요.',
    '목록이 보입니다.': '목록이 보여요.',
    '폰에만 있습니다. 다음 화면을 보여줍니다.': '폰에만 있어요. 다음 화면을 보여줘요.',
    '통계를 확인한다.': '통계를 확인해요.',
    '기록이 남는다': '기록이 남아요',
    '편하게 볼 수 있어요.': '편하게 볼 수 있어요.',
    '깔끔하게 정리된 목록': '깔끔하게 정리된 목록',
  };
  for (const [from, to] of Object.entries(cases)) assert.deepStrictEqual(ds.toHaeyo(from), { text: to, ok: true }, from);
  const { sheet, rewritten, left } = ds.haeyoSheet(ds.validateSheet({ ...GOOD, summary: '습관 앱입니다.' }, { moods }).sheet);
  assert.strictEqual(sheet.summary, '습관 앱이에요.');
  assert.strictEqual(rewritten, 1);
  assert.deepStrictEqual(left, []);
});

check('prepareModelSheet: AI features come in ON, storage pseudo-features go, the AI colour stays', () => {
  const raw = {
    features: [
      { id: 'f1', title: '알림', source: 'ai', on: false },
      { id: 'f2', title: '단어 추가', source: 'creator', on: true },
      { id: 'f3', title: '단어 기록 저장', source: 'ai', on: true },
      { id: 'f4', title: '자동 저장', source: 'creator' },
      { id: 'f5', title: '단어장 내보내기', source: 'ai' },
      { id: 'f6', title: '오늘 복습', source: 'creator', on: false },
    ],
    look: { mood: 'clean', primary: '#2196f3', source: 'ai' },
  };
  const { dropped } = ds.prepareModelSheet(raw);
  assert.deepStrictEqual(dropped, ['단어 기록 저장', '자동 저장']);
  assert.deepStrictEqual(raw.features.map((f) => [f.id, f.on]), [['f2', true], ['f6', false], ['f1', true], ['f5', true]]);
  assert.strictEqual(raw.look.primary, '#2196f3', "the AI's colour is kept");
  assert.ok(!('primaryPicked' in raw.look));
  const asked = { features: [], look: { mood: 'cozy', primary: '#aa3300', source: 'creator' } };
  ds.prepareModelSheet(asked);
  assert.strictEqual(asked.look.primaryPicked, true, 'a colour the creator described is theirs');
  // An update keeps the on/off of a feature already on the sheet (the creator's switch).
  const prev = { features: [{ id: 'f1', title: '알림', source: 'ai', on: false }] };
  const upd = { features: [{ id: 'f1', title: '알림', source: 'ai', on: false }, { id: 'f9', title: '통계', source: 'ai', on: false }] };
  ds.prepareModelSheet(upd, { previous: prev });
  assert.deepStrictEqual(upd.features.map((f) => f.on), [false, true]);
  const { sheet } = ds.validateSheet({ ...GOOD, features: raw.features }, { moods });
  assert.ok(sheet.features.filter((f) => f.source === 'ai').every((f) => f.on));
});

check('consistentSheet: nothing both a feature and not possible; answered never about login, sharing or an off feature', () => {
  const sheet = ds.validateSheet({
    ...GOOD,
    features: [...GOOD.features, { id: 'f4', title: '원어민 발음 듣기', source: 'creator' }],
    screens: [{ name: '오늘', features: ['f1', 'f4'] }],
    answered: [
      { question: '로그인은 어떻게 하나요?', answer: '이메일로 가입해요' },
      { question: '주간 통계를 보여 줄까요?', answer: '네, 보여 줘요' },
      { question: '다른 사람과 함께 쓰나요?', answer: '혼자 써요' },
      { question: '하루 목표는?', answer: '10개로 정했어요' },
    ],
  }, { moods }).sheet;
  const out = ds.consistentSheet(sheet, [{ feature: '원어민 발음', whyMissing: 'x', whatYouGetInstead: 'y' }]);
  assert.deepStrictEqual(out.features.map((f) => f.id), ['f1', 'f2', 'f3']);
  assert.deepStrictEqual(out.screens[0].features, ['f1']);
  assert.deepStrictEqual(out.answered.map((a) => a.question), ['하루 목표는?']);
});

check('plainNote: the build note in plain words (no storage/API names, mood by its Korean name)', () => {
  const { plainNote } = require('../lib/user-note');
  assert.strictEqual(
    plainNote('로그인 없이 기기 안(AsyncStorage)에만 저장하는 습관 앱을 만들었어요. 룩은 cozy 무드(라이트/다크 자동)를 썼어요. 디자인 시트대로 통계를 넣었습니다.', 'x'),
    '로그인 없이 기기 안에만 저장하는 습관 앱을 만들었어요. 분위기는 포근한 카페풍 분위기(폰 밝기 모드에 맞춰)를 썼어요. 설계서대로 통계를 넣었어요.'
  );
  assert.strictEqual(plainNote('**습관 앱**을 만들었어요. Supabase 테이블에 저장해요.', 'x'), '습관 앱을 만들었어요.');
  assert.strictEqual(plainNote('React Native로 만들었어요.', '기본 문장'), '기본 문장');
});

// --- login method -------------------------------------------------------------
check('login: kept with a known method, dropped otherwise; reason only for ai; absent stays absent', () => {
  for (const m of ['none', 'simple', 'email', 'id']) {
    const { sheet } = ds.validateSheet({ ...GOOD, login: { method: m, source: 'ai', reason: '여러 사람이 써요' } }, { moods });
    assert.deepStrictEqual(sheet.login, { method: m, source: 'ai', reason: '여러 사람이 써요' });
  }
  assert.deepStrictEqual(ds.validateSheet({ ...GOOD, login: { method: 'simple', source: 'creator', reason: 'x' } }, { moods }).sheet.login, { method: 'simple', source: 'creator' });
  const bad = ds.validateSheet({ ...GOOD, login: { method: 'phone' } }, { moods });
  assert.strictEqual(bad.sheet.login, undefined);
  assert.ok(bad.repairs.some((r) => r.includes('login')));
  assert.strictEqual(ds.validateSheet(GOOD, { moods }).sheet.login, undefined);
  assert.strictEqual(ds.validateSheet({ ...GOOD, login: 'simple' }, { moods }).sheet.login, undefined);
});

check('login: a phone request becomes simple (the caller lists the limit), labels in Korean', () => {
  const raw = { ...GOOD, login: { method: 'phone', source: 'creator' } };
  assert.strictEqual(ds.phoneLoginToSimple(raw), true);
  assert.strictEqual(raw.login.method, 'simple');
  assert.ok(/아직 지원하지 않아/.test(raw.login.reason) && /요\.$/.test(raw.login.reason));
  assert.ok(/가입만 하면 바로/.test(ds.PHONE_LOGIN_LIMIT.whatYouGetInstead) && !/이메일 확인/.test(ds.PHONE_LOGIN_LIMIT.whatYouGetInstead));
  assert.strictEqual(ds.phoneLoginToSimple({ ...GOOD, login: { method: 'simple' } }), false);
  assert.ok(ds.validateSheet({ ...GOOD, limits: [ds.PHONE_LOGIN_LIMIT] }, { moods }).sheet.limits.length === 1);
  assert.deepStrictEqual(ds.LOGIN_LABEL, { none: '로그인 없음', simple: '가입만 하면 바로 사용', email: '이메일 확인 후 사용', id: '아이디만 입력 (비밀번호 없음)' });
});

check('login: changedRefs marks it, keepDroppedItems keeps a dropped one', () => {
  const a = ds.validateSheet({ ...GOOD, login: { method: 'simple', source: 'ai' } }, { moods }).sheet;
  const b = ds.validateSheet({ ...GOOD, login: { method: 'none', source: 'creator' } }, { moods }).sheet;
  assert.ok(ds.changedRefs(a, b).includes('login'));
  assert.ok(!ds.changedRefs(a, a).includes('login'));
  const dropped = ds.validateSheet(GOOD, { moods }).sheet;
  assert.deepStrictEqual(ds.keepDroppedItems(b, dropped).login, b.login);
});

check('sheetPromptSection: the login line for every build (rule 1 on the data service, rule 3 otherwise)', () => {
  const sheet = ds.validateSheet({ ...GOOD, login: { method: 'simple', source: 'creator' } }, { moods }).sheet;
  assert.ok(sheetPromptSection({ ...sheet, login: { method: 'none', source: 'ai' } }, moods).includes('Login [AI default]: 로그인 없음') && sheetPromptSection(sheet, moods).includes('Rule 3'));
  const text = sheetPromptSection(sheet, moods, { shared: true });
  assert.ok(text.includes('Login [creator]: 가입만 하면 바로 사용') && text.includes('no confirmation mail'));
  assert.ok(sheetPromptSection({ ...sheet, login: { method: 'id', source: 'ai' } }, moods, { shared: true }).includes('no password anywhere'));
});

// --- the build prompt section -------------------------------------------------
check('sheetPromptSection: OFF features listed as not to build, tags, look', () => {
  const sheet = ds.validateSheet({ ...GOOD, look: { mood: 'clean', scheme: 'dark', primary: '#123456', source: 'creator' } }, { moods }).sheet;
  const text = sheetPromptSection(sheet, moods);
  assert.ok(text.startsWith('---DESIGN SHEET---') && text.endsWith('---END DESIGN SHEET---'));
  const [onPart, offPart] = text.split('Features switched OFF');
  assert.ok(onPart.includes('[creator] 습관 추가') && onPart.includes('[AI default] 오늘 체크'));
  assert.ok(!onPart.includes('주간 통계'), 'an OFF feature is not among the features to build');
  assert.ok(offPart.includes('- 주간 통계'));
  assert.ok(!/features: [^)]*주간 통계/.test(text), 'an OFF feature is not named on a screen');
  assert.ok(text.includes('mood: clean (깔끔') && text.includes('dark') && text.includes('#123456'));
  assert.ok(!text.includes('sees only their own'), 'no "only their own" claim without a sharing item');
  assert.strictEqual(sheetPromptSection(null), '');
});

// --- sharing (who uses the data) ------------------------------------------------
check('sharing: kept with a true/false, access lines cleaned and capped; absent stays absent', () => {
  const { sheet } = ds.validateSheet({ ...GOOD, sharing: { shared: true, source: 'ai', reason: '손님과 사장님이 같이 써요', access: ['주문은 주문한 손님과 사장님만 봐요', ' ', '주문은 주문한 손님과 사장님만 봐요', ...Array(12).fill(0).map((_, i) => `줄 ${i}`)] } }, { moods });
  assert.strictEqual(sheet.sharing.shared, true);
  assert.strictEqual(sheet.sharing.access[0], '주문은 주문한 손님과 사장님만 봐요');
  assert.ok(sheet.sharing.access.length <= ds.MAX_ITEMS.access && new Set(sheet.sharing.access).size === sheet.sharing.access.length);
  assert.strictEqual(ds.validateSheet({ ...GOOD, sharing: { shared: 'yes' } }, { moods }).sheet.sharing, undefined);
  assert.strictEqual(ds.validateSheet(GOOD, { moods }).sheet.sharing, undefined);
  assert.deepStrictEqual(ds.validateSheet({ ...GOOD, sharing: { shared: false, source: 'creator', reason: 'x' } }, { moods }).sheet.sharing, { shared: false, source: 'creator', access: [] });
});

check('withSharingAndLogin: defaults by sharing, keeps the previous choice, never shared when the platform has it off', () => {
  const a = ds.withSharingAndLogin({ ...GOOD }, { sharedAvailable: true });
  assert.strictEqual(a.sharing.shared, false);
  assert.strictEqual(a.login.method, 'none');
  const b = ds.withSharingAndLogin({ ...GOOD, sharing: { shared: true, source: 'ai', access: [] } }, { sharedAvailable: true });
  assert.strictEqual(b.login.method, 'simple', 'a shared app without a login item signs up without a confirmation mail');
  const c = ds.withSharingAndLogin({ ...GOOD, sharing: { shared: true, source: 'creator', access: [] } }, { sharedAvailable: false });
  assert.strictEqual(c.sharing.shared, false);
  const prev = { login: { method: 'id', source: 'creator' }, sharing: { shared: true, source: 'creator', access: ['x'] } };
  const d = ds.withSharingAndLogin({ ...GOOD }, { sharedAvailable: true, previous: prev });
  assert.deepStrictEqual([d.login, d.sharing], [prev.login, prev.sharing]);
  assert.strictEqual(ds.withSharingAndLogin({ ...GOOD, login: { method: 'email', source: 'creator' } }, { sharedAvailable: true }).login.method, 'email');
});

check('sharing: changedRefs, keepDroppedItems, sheetPromptSection with who-sees-what', () => {
  const a = ds.validateSheet({ ...GOOD, sharing: { shared: false, source: 'ai', access: [] } }, { moods }).sheet;
  const b = ds.validateSheet({ ...GOOD, sharing: { shared: true, source: 'creator', access: ['메뉴는 누구나 보고, 사장님만 고쳐요'] } }, { moods }).sheet;
  assert.ok(ds.changedRefs(a, b).includes('sharing') && !ds.changedRefs(a, a).includes('sharing'));
  assert.deepStrictEqual(ds.keepDroppedItems(b, ds.validateSheet(GOOD, { moods }).sheet).sharing, b.sharing);
  const text = sheetPromptSection(b, moods, { shared: true });
  assert.ok(text.includes("several people's accounts use the SAME data") && text.includes('- 메뉴는 누구나 보고, 사장님만 고쳐요'));
  assert.ok(sheetPromptSection(a, moods).includes("nobody sees anyone else's data"));
});

check('changeNote: says what changed in 해요체, with the right particles', () => {
  const prev = ds.validateSheet({ ...GOOD, login: { method: 'none', source: 'ai' } }, { moods }).sheet;
  const renamed = { ...prev, appName: '쏙쏙단어' };
  assert.strictEqual(ds.changeNote(prev, renamed, ds.changedRefs(prev, renamed)), '앱 이름을 "쏙쏙단어"로 바꿨어요.');
  const named = { ...prev, appName: '쏙쏙가계부' };
  assert.ok(ds.changeNote(prev, named, ['appName']).includes('"쏙쏙가계부"로'));
  assert.ok(ds.changeNote(prev, { ...prev, appName: '오늘습관' }, ['appName']).includes('"오늘습관"으로'));
  const off = { ...prev, features: prev.features.map((f, i) => (i === 0 ? { ...f, on: false } : f)) };
  assert.ok(/기능을 껐어요\.$/.test(ds.changeNote(prev, off, ds.changedRefs(prev, off))));
  const added = { ...prev, data: [...prev.data, '메모'] };
  assert.strictEqual(ds.changeNote(prev, added, ds.changedRefs(prev, added)), '저장하는 것에 "메모"를 넣었어요.');
  const many = { ...renamed, data: [...prev.data, '메모'], login: { method: 'simple', source: 'creator' } };
  const note = ds.changeNote(prev, many, ds.changedRefs(prev, many));
  assert.ok(note.startsWith('앱 이름을') && /그 밖에 2곳도 바꿨고/.test(note), note);
});

// --- parity with the platform's validator -------------------------------------
async function parity() {
  const ts = await import(path.resolve(__dirname, '..', '..', 'platform', 'lib', 'design-sheet.ts'));
  const cases = [
    GOOD,
    { ...GOOD, limits: [{ feature: 'a', whyMissing: 'b', whatYouGetInstead: 'c', productChange: 'different_product', confirmedByUser: true }], changed: ['look', 'look', 'x'] },
    { appName: ' x ', features: [{ id: 'A', title: 't' }, { id: 'a', title: 'u' }], screens: [{ name: 's', features: ['a', 'f2'] }], look: { mood: 'sharp', scheme: 'system', primary: '#ABCDEF', primaryPicked: true, layout: '  탭 ' } },
    { appName: 'x', features: [], screens: [] },
    'nope',
    { ...GOOD, login: { method: 'simple', source: 'ai', reason: '  여러 사람이\n써요 ' } },
    { ...GOOD, login: { method: 'none', source: 'creator', reason: 'x' } },
    { ...GOOD, login: { method: 'id', source: 'god' } },
    { ...GOOD, login: { method: 'phone' } },
    { ...GOOD, login: ['email'] },
    { ...GOOD, sharing: { shared: true, source: 'ai', reason: ' 같이\n써요 ', access: ['a', ' a ', '', 3, 'b'.repeat(200)] } },
    { ...GOOD, sharing: { shared: false, source: 'creator', reason: 'x' } },
    { ...GOOD, sharing: { shared: 'no' } },
    { ...GOOD, sharing: [true] },
    { ...GOOD, look: { mood: '귀여운 파스텔', colors: { primary: '#AABBCC', text: 'black', bg: '#000000' } } },
    { ...GOOD, summary: '나'.repeat(400), features: Array(45).fill(0).map((_, i) => ({ title: `기능 ${i}`, what: '다'.repeat(700) })) },
    { ...GOOD, limits: [{ feature: 'a', whyMissing: 'b', whatYouGetInstead: 'c', productChange: 'bogus' }] },
  ];
  check(`platform validator gives the same result as the generator (${cases.length} inputs)`, () => {
    for (const raw of cases) {
      assert.deepStrictEqual(ts.validateSheet(raw, { moods }), ds.validateSheet(raw, { moods }), JSON.stringify(raw).slice(0, 80));
    }
    const catalog = JSON.parse(require('fs').readFileSync(ds.MOODS_CATALOG, 'utf8'));
    assert.deepStrictEqual(ts.moodsFrom(catalog), ds.moodsFrom(catalog));
    assert.deepStrictEqual(ts.MAX_TEXT, ds.MAX_TEXT);
    assert.deepStrictEqual(ts.MAX_ITEMS, ds.MAX_ITEMS);
    assert.deepStrictEqual(ts.LOGIN_METHODS, ds.LOGIN_METHODS);
    assert.deepStrictEqual(ts.LOGIN_LABEL, ds.LOGIN_LABEL);
    assert.deepStrictEqual(ts.SHARING_LABEL, ds.SHARING_LABEL);
  });
}

parity()
  .catch((err) => {
    failures++;
    console.log(`FAIL platform validator could not be loaded: ${err.message}`);
  })
  .finally(() => {
    console.log(`\n${checks - failures}/${checks} passed`);
    process.exit(failures ? 1 : 0);
  });
