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
  const { sheet, repairs } = ds.validateSheet(raw, { moods });
  assert.ok(sheet);
  assert.ok(sheet.appName.length <= ds.MAX_TEXT.appName && !sheet.appName.includes('\n'));
  assert.deepStrictEqual(sheet.features.map((f) => f.id), ['f1', 'f2', 'f3']);
  assert.strictEqual(sheet.features[0].source, 'ai');
  assert.strictEqual(sheet.features[0].on, true, 'anything but false is on');
  assert.ok(!('extra' in sheet.features[0]));
  assert.ok(!('injected' in sheet));
  assert.strictEqual(sheet.screens.length, 1, 'duplicate screen name dropped');
  assert.strictEqual(sheet.look.mood, moods[0].key);
  assert.strictEqual(sheet.look.scheme, 'light');
  assert.ok(!('primary' in sheet.look));
  assert.ok(repairs.length >= 4);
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

check('offUnaskedExtras: every AI feature is an OFF suggestion, listed after the creator\'s own', () => {
  const raw = {
    features: [
      { id: 'f1', title: '알림', source: 'ai', needed: true, on: true },
      { id: 'f2', title: '습관 추가', source: 'creator', on: true },
      { id: 'f3', title: '테마', source: 'ai', on: false },
      { id: 'f4', title: '오늘 체크', source: 'creator', on: true },
      { id: 'f5', title: '연속 기록', on: true },
    ],
  };
  raw.look = { mood: 'clean', primary: '#2196f3', source: 'ai' };
  assert.strictEqual(ds.offUnaskedExtras(raw), 2);
  assert.ok(!('primary' in raw.look), "the model's own colour is dropped");
  const asked = { features: [], look: { mood: 'cozy', primary: '#aa3300', source: 'creator' } };
  ds.offUnaskedExtras(asked);
  assert.strictEqual(asked.look.primaryPicked, true, 'a colour the creator described is theirs');
  assert.strictEqual(ds.validateSheet({ ...GOOD, look: asked.look }, { moods }).sheet.look.primaryPicked, true);
  assert.ok(!('primaryPicked' in ds.validateSheet({ ...GOOD, look: { mood: 'cozy', primaryPicked: true } }, { moods }).sheet.look), 'no colour, no mark');
  assert.deepStrictEqual(raw.features.map((f) => [f.id, f.on]), [['f2', true], ['f4', true], ['f1', false], ['f3', false], ['f5', false]]);
  const { sheet } = ds.validateSheet({ ...GOOD, features: raw.features }, { moods });
  assert.ok(sheet.features.filter((f) => f.source === 'ai').every((f) => !f.on));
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
  assert.ok(text.includes('sees only their own'));
  assert.strictEqual(sheetPromptSection(null), '');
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
  ];
  check('platform validator gives the same result as the generator (5 inputs)', () => {
    for (const raw of cases) {
      assert.deepStrictEqual(ts.validateSheet(raw, { moods }), ds.validateSheet(raw, { moods }), JSON.stringify(raw).slice(0, 80));
    }
    const catalog = JSON.parse(require('fs').readFileSync(ds.MOODS_CATALOG, 'utf8'));
    assert.deepStrictEqual(ts.moodsFrom(catalog), ds.moodsFrom(catalog));
    assert.deepStrictEqual(ts.MAX_TEXT, ds.MAX_TEXT);
    assert.deepStrictEqual(ts.MAX_ITEMS, ds.MAX_ITEMS);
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
