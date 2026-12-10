// The design sheet (설계서): what the AI understood, shown to the creator
// before anything is built, edited by them, and then handed to the build as
// the final word on scope (lib/sheet-prompt.js). freeform-analyze.js --plan
// makes it with one chat-model call after discovery finalizes.
//
// The model's JSON is never passed on as it came: validateSheet() rebuilds
// the sheet from known fields only, drops items that are not usable and
// renumbers bad or duplicate ids, and fails when what is left is not a sheet
// (no name, no feature, no screen). The caps are far above what a real sheet
// needs; when one is hit anyway (text cut, items left out) or an unknown mood
// is replaced by the closest one, `notices` says so in plain Korean, and the
// chat reply passes it on - nothing is cut silently. The platform checks the
// creator's edits with the same rules (platform/lib/design-sheet.ts - keep
// the two in step; scripts/design-sheet-test.js compares them).
//
// What the app cannot do yet (`limits`, "아직 안 되는 것") is never the
// model's: it comes from the core-gap state (lib/core-gaps.js) and the
// payment decision, in code. It is informational and never blocks a build.
const fs = require('fs');
const path = require('path');

const SHEET_VERSION = 1;

const MAX_TEXT = {
  appName: 60,
  summary: 300,
  title: 80,
  what: 600,
  reason: 400,
  screenName: 40,
  shows: 600,
  data: 300,
  layout: 200,
  question: 300,
  answer: 600,
  gap: 400,
  changed: 120,
  access: 300,
};
const MAX_ITEMS = { features: 40, screens: 30, data: 30, answered: 12, limits: 8, changed: 120, access: 12 };
const SCHEMES = ['light', 'dark', 'system'];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
// A palette the creator described (look.colors): the kit applies it through
// <TokenProvider colors> with contrast correction (lib/ui-kit.js normalizeDesign).
const COLOR_KEYS = ['primary', 'secondary', 'bg', 'surface', 'text'];
// How people get into the app (owner decision 2026-12-11: the creator's choice).
// The build follows it for every app (lib/sheet-prompt.js, freeform.js). A
// sheet made before this item existed has no `login`: a shared app is then
// built with 'simple', a private one as the build decides.
const LOGIN_METHODS = ['none', 'simple', 'email', 'id'];
const LOGIN_LABEL = { none: '로그인 없음', simple: '가입만 하면 바로 사용', email: '이메일 확인 후 사용', id: '아이디만 입력 (비밀번호 없음)' };
// Phone verification needs a paid SMS service: not offered. A request for it
// becomes 'simple' and this line in what the app will not do.
const PHONE_LOGIN_LIMIT = {
  feature: '전화번호 인증으로 가입하기',
  whyMissing: '전화번호 인증은 문자를 보내는 유료 서비스가 필요해서 아직 지원하지 않아요',
  whatYouGetInstead: '대신 가입만 하면 바로 쓰는 방식으로 만들어요. 설계서의 로그인 방식에서 다른 방식으로 바꿀 수도 있어요',
  productChange: 'reduced',
  confirmedByUser: false,
};
// Whether several people use the same data (the build's shared-data path,
// lib/shared-data) - decided on the sheet, changeable by the creator. A sheet
// made before this item existed has no `sharing`: the build then asks a
// classifier (lib/shared-data decide).
const SHARING_LABEL = { shared: '여러 사람이 같은 데이터를 함께 써요', alone: '각자 자기 폰에서 혼자 써요' };
/** Shared data is switched on for this platform (APP_BUILDER_SHARED_DATA=on). */
const sharedDataAvailable = () => process.env.APP_BUILDER_SHARED_DATA === 'on';

// --- moods: one source, the UI kit's catalogue ------------------------------
// app-template/src/ui/moods.catalog.json ({ moods: [{ key, name, character,
// primary: { light, dark }, ... }] }), the file the kit and the generation
// prompt (lib/ui-kit.js) use; platform/lib/sheet-moods.ts reads the same file.
const MOODS_CATALOG = path.resolve(__dirname, '..', '..', 'app-template', 'src', 'ui', 'moods.catalog.json');

/** A catalogue's moods, from an array of entries or an object keyed by mood; null when unusable. */
function moodsFrom(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.moods) ? raw.moods : null;
  const entries = list ?? (raw && typeof raw === 'object' ? Object.entries(raw).map(([key, v]) => ({ key, ...(v || {}) })) : []);
  const moods = [];
  for (const m of entries) {
    if (!m || typeof m.key !== 'string' || !ID_RE.test(m.key) || typeof m.name !== 'string' || !m.name.trim()) continue;
    const light = m.primary?.light;
    const dark = m.primary?.dark;
    moods.push({
      key: m.key,
      name: m.name.trim().slice(0, 20),
      character: typeof m.character === 'string' ? m.character.trim().slice(0, 120) : '',
      primary: { light: COLOR_RE.test(light) ? light : null, dark: COLOR_RE.test(dark) ? dark : null },
    });
  }
  return moods.length > 0 ? moods : null;
}

/** The catalogue's moods. Throws when the catalogue is missing or unusable: there is no second list. */
function loadMoods() {
  const moods = moodsFrom(JSON.parse(fs.readFileSync(MOODS_CATALOG, 'utf8')));
  if (!moods) throw new Error(`No usable mood in ${MOODS_CATALOG}`);
  return moods;
}

// --- validation ---------------------------------------------------------------

/** One line of plain text, at most `max` characters, or '' (control characters and line breaks become spaces). */
function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

const sourceOf = (v) => (v === 'creator' ? 'creator' : 'ai');

// Words a look request may use for a mood, beyond the moods' own names and descriptions.
const MOOD_HINTS = {
  clean: ['기본', '심플', '단정', 'simple', 'minimal', 'basic', 'blue'],
  cozy: ['카페', '따뜻', '베이지', 'warm', 'cafe', 'bakery'],
  sharp: ['흑백', '모던', 'mono', 'bold', 'modern'],
  travel: ['여행', '숙소', 'travel'],
  finance: ['금융', '은행', 'bank', 'finance'],
  tool: ['어두운', '다크', '개발', 'dark', 'tool'],
  editorial: ['잡지', '신문', 'magazine', 'news'],
  playful: ['귀여', '발랄', '알록', '게임', 'cute', 'fun', 'colorful', 'colourful', 'kids'],
  fresh: ['건강', '초록', '자연', 'green', 'health'],
  luxe: ['고급', '럭셔리', 'luxury', 'premium', 'elegant'],
  pastel: ['파스텔', '몽글', '부드러운', 'pastel', 'soft'],
  night: ['네온', '밤', '야간', '사이버', 'neon', 'night', 'cyber', 'retro'],
  market: ['시장', '쇼핑', '마켓', 'shop', 'market'],
  calm: ['명상', '고요', '차분', 'calm', 'zen'],
};

/** The mood a free description is closest to (by shared words), or the first one. */
function closestMood(text, moods) {
  const q = String(text).toLowerCase();
  const words = q.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
  let best = moods[0];
  let bestScore = 0;
  for (const m of moods) {
    const hay = `${m.key} ${m.name} ${m.character} ${(MOOD_HINTS[m.key] || []).join(' ')}`.toLowerCase();
    let score = 0;
    for (const w of words) if (hay.includes(w)) score += 2;
    for (const h of MOOD_HINTS[m.key] || []) if (q.includes(h)) score += 1;
    if (score > bestScore) {
      best = m;
      bestScore = score;
    }
  }
  return best;
}

/**
 * { sheet, errors, repairs, notices }. `sheet` is a fresh object built only
 * from known, checked fields, or null when `errors` is not empty. `repairs`
 * lists what was changed on the way (for logs); `notices` the changes the
 * creator should be told (text cut, items left out, a mood replaced), in
 * plain Korean.
 *   moods   the mood list (loadMoods()); an unknown mood becomes the closest one
 */
function validateSheet(raw, { moods = loadMoods() } = {}) {
  const errors = [];
  const repairs = [];
  const notices = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { sheet: null, errors: ['not an object'], repairs, notices };
  let cutTexts = 0;
  const text = (v, max) => {
    const t = cleanText(v, max);
    if (t.endsWith('…') && typeof v === 'string' && v.replace(/\s+/g, ' ').trim().length > max) cutTexts++;
    return t;
  };
  const items = (v, max, label) => {
    const list = Array.isArray(v) ? v : [];
    if (list.length > max) {
      repairs.push(`${label} cut to ${max}`);
      notices.push(`${label === 'features' ? '기능' : label === 'screens' ? '화면' : label === 'data' ? '저장하는 것' : 'AI가 대신 정한 것'}이 너무 많아서 ${max}개까지만 설계서에 담았어요.`);
    }
    return list.slice(0, max);
  };

  const appName = text(raw.appName, MAX_TEXT.appName);
  if (!appName) errors.push('appName is missing');
  const summary = text(raw.summary, MAX_TEXT.summary);

  const features = [];
  const ids = new Set();
  for (const f of items(raw.features, MAX_ITEMS.features, 'features')) {
    if (!f || typeof f !== 'object') continue;
    const title = text(f.title, MAX_TEXT.title);
    if (!title) {
      repairs.push('feature without a title dropped');
      continue;
    }
    let id = typeof f.id === 'string' ? f.id.trim().toLowerCase() : '';
    if (!ID_RE.test(id) || ids.has(id)) {
      let n = features.length + 1;
      while (ids.has(`f${n}`)) n++;
      repairs.push(`feature id "${String(f.id).slice(0, 30)}" -> f${n}`);
      id = `f${n}`;
    }
    ids.add(id);
    const source = sourceOf(f.source);
    const reason = source === 'ai' ? text(f.reason, MAX_TEXT.reason) : '';
    features.push({
      id,
      title,
      what: text(f.what, MAX_TEXT.what),
      source,
      ...(reason ? { reason } : {}),
      on: f.on !== false,
    });
  }
  if (features.length === 0) errors.push('no usable feature');

  const screens = [];
  const names = new Set();
  for (const s of items(raw.screens, MAX_ITEMS.screens, 'screens')) {
    if (!s || typeof s !== 'object') continue;
    const name = text(s.name, MAX_TEXT.screenName);
    if (!name || names.has(name)) {
      repairs.push('screen without a (unique) name dropped');
      continue;
    }
    names.add(name);
    const refs = Array.isArray(s.features) ? s.features.filter((r) => typeof r === 'string' && ids.has(r)) : [];
    screens.push({ name, shows: text(s.shows, MAX_TEXT.shows), features: [...new Set(refs)], source: sourceOf(s.source) });
  }
  if (screens.length === 0) errors.push('no usable screen');

  const data = [];
  for (const d of items(raw.data, MAX_ITEMS.data, 'data')) {
    const t = text(d, MAX_TEXT.data);
    if (t && !data.includes(t)) data.push(t);
  }

  const lookRaw = raw.look && typeof raw.look === 'object' ? raw.look : {};
  let mood = typeof lookRaw.mood === 'string' ? lookRaw.mood.trim() : '';
  if (!moods.some((m) => m.key === mood)) {
    const near = closestMood(mood, moods);
    if (mood) {
      repairs.push(`unknown mood "${mood.slice(0, 20)}" -> ${near.key}`);
      notices.push(`말씀하신 분위기 "${mood.slice(0, 20)}"는 고를 수 있는 분위기에 없어서 가장 비슷한 "${near.name}"${josa(near.name, '으로', '로')} 정했어요.`);
    }
    mood = near.key;
  }
  const scheme = SCHEMES.includes(lookRaw.scheme) ? lookRaw.scheme : 'light';
  const primary = typeof lookRaw.primary === 'string' && COLOR_RE.test(lookRaw.primary.trim()) ? lookRaw.primary.trim().toLowerCase() : '';
  const layout = text(lookRaw.layout, MAX_TEXT.layout);
  const lookSource = sourceOf(lookRaw.source);
  const lookReason = lookSource === 'ai' ? text(lookRaw.reason, MAX_TEXT.reason) : '';
  const colors = {};
  const colorsRaw = lookRaw.colors && typeof lookRaw.colors === 'object' && !Array.isArray(lookRaw.colors) ? lookRaw.colors : {};
  for (const k of COLOR_KEYS) {
    const v = colorsRaw[k];
    if (typeof v === 'string' && COLOR_RE.test(v.trim())) colors[k] = v.trim().toLowerCase();
  }
  // primaryPicked: the creator chose this colour themselves (a new mood then
  // keeps it); otherwise the colour follows the mood.
  const look = {
    mood,
    scheme,
    ...(primary ? { primary } : {}),
    ...(primary && lookRaw.primaryPicked === true ? { primaryPicked: true } : {}),
    ...(Object.keys(colors).length > 0 ? { colors } : {}),
    ...(layout ? { layout } : {}),
    source: lookSource,
    ...(lookReason ? { reason: lookReason } : {}),
  };

  // login: kept only with a known method (no login item otherwise).
  let login = null;
  if (raw.login && typeof raw.login === 'object' && !Array.isArray(raw.login)) {
    if (LOGIN_METHODS.includes(raw.login.method)) {
      const loginSource = sourceOf(raw.login.source);
      const loginReason = loginSource === 'ai' ? text(raw.login.reason, MAX_TEXT.reason) : '';
      login = { method: raw.login.method, source: loginSource, ...(loginReason ? { reason: loginReason } : {}) };
    } else repairs.push(`unknown login method "${String(raw.login.method).slice(0, 20)}" dropped`);
  }

  // sharing: kept only with a real true/false (no sharing item otherwise).
  let sharing = null;
  if (raw.sharing && typeof raw.sharing === 'object' && !Array.isArray(raw.sharing)) {
    if (typeof raw.sharing.shared === 'boolean') {
      const sharingSource = sourceOf(raw.sharing.source);
      const sharingReason = sharingSource === 'ai' ? text(raw.sharing.reason, MAX_TEXT.reason) : '';
      const access = [];
      for (const a of (Array.isArray(raw.sharing.access) ? raw.sharing.access : []).slice(0, MAX_ITEMS.access)) {
        const t = text(a, MAX_TEXT.access);
        if (t && !access.includes(t)) access.push(t);
      }
      sharing = { shared: raw.sharing.shared, source: sharingSource, ...(sharingReason ? { reason: sharingReason } : {}), access };
    } else repairs.push('sharing without a true/false "shared" dropped');
  }

  const limits = [];
  for (const g of (Array.isArray(raw.limits) ? raw.limits : []).slice(0, MAX_ITEMS.limits)) {
    if (!g || typeof g !== 'object') continue;
    const feature = cleanText(g.feature, MAX_TEXT.gap);
    const whyMissing = cleanText(g.whyMissing, MAX_TEXT.gap);
    const whatYouGetInstead = cleanText(g.whatYouGetInstead, MAX_TEXT.gap);
    if (!feature || !whyMissing || !whatYouGetInstead) continue;
    limits.push({
      feature,
      whyMissing,
      whatYouGetInstead,
      productChange: g.productChange === 'different_product' ? 'different_product' : 'reduced',
      confirmedByUser: g.confirmedByUser === true,
    });
  }

  const answered = [];
  for (const a of items(raw.answered, MAX_ITEMS.answered, 'answered')) {
    if (!a || typeof a !== 'object') continue;
    const question = text(a.question, MAX_TEXT.question);
    const answer = text(a.answer, MAX_TEXT.answer);
    if (question && answer) answered.push({ question, answer });
  }

  const changed = [];
  for (const c of (Array.isArray(raw.changed) ? raw.changed : []).slice(0, MAX_ITEMS.changed)) {
    const t = cleanText(c, MAX_TEXT.changed);
    if (t && !changed.includes(t)) changed.push(t);
  }

  if (cutTexts > 0) notices.push(`설계서에 담기에 너무 긴 글 ${cutTexts}곳은 뒷부분을 줄였어요. 줄인 곳은 "…"로 끝나요.`);
  if (errors.length > 0) return { sheet: null, errors, repairs, notices };
  return {
    sheet: { version: SHEET_VERSION, appName, summary, features, screens, data, look, ...(login ? { login } : {}), ...(sharing ? { sharing } : {}), limits, answered, changed },
    errors,
    repairs,
    notices,
  };
}

// --- what changed between two sheets ------------------------------------------

/** The refs the UI marks as "바뀜": appName, summary, look, feature:<id>, screen:<name>, data:<text>. */
function changedRefs(prev, next) {
  if (!prev) return [];
  const out = [];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (prev.appName !== next.appName) out.push('appName');
  if (prev.summary !== next.summary) out.push('summary');
  if (!same(prev.look, next.look)) out.push('look');
  if (!same(prev.login ?? null, next.login ?? null)) out.push('login');
  if (!same(prev.sharing ?? null, next.sharing ?? null)) out.push('sharing');
  for (const f of next.features) {
    const p = prev.features.find((x) => x.id === f.id);
    if (!p || !same({ ...p, reason: undefined }, { ...f, reason: undefined })) out.push(`feature:${f.id}`);
  }
  for (const s of next.screens) {
    const p = prev.screens.find((x) => x.name === s.name);
    if (!p || !same(p, s)) out.push(`screen:${s.name}`);
  }
  for (const d of next.data) if (!prev.data.includes(d)) out.push(`data:${d}`);
  return out.slice(0, MAX_ITEMS.changed);
}

/**
 * Nothing on the previous sheet is silently lost in an update: the model is
 * told to switch a feature off instead of deleting it and to keep every
 * screen, and a feature (by id) or screen (by name) it dropped anyway comes
 * back as it was - a creator's choice cannot vanish because the model
 * rewrote the sheet. (A screen whose features are all off stays listed; the
 * build is told not to build off features.)
 */
function keepDroppedItems(prev, next) {
  if (!prev) return next;
  const lostFeatures = prev.features.filter((f) => !next.features.some((n) => n.id === f.id));
  const ids = new Set([...next.features, ...lostFeatures].map((f) => f.id));
  const lostScreens = prev.screens
    .filter((s) => !next.screens.some((n) => n.name === s.name))
    .map((s) => ({ ...s, features: s.features.filter((id) => ids.has(id)) }));
  // The login and sharing items likewise: a model answer without one keeps the previous choice.
  const login = next.login ?? prev.login;
  const sharing = next.sharing ?? prev.sharing;
  const kept = { ...(login ? { login } : {}), ...(sharing ? { sharing } : {}) };
  if (lostFeatures.length === 0 && lostScreens.length === 0) return { ...next, ...kept };
  return {
    ...next,
    ...kept,
    features: [...next.features, ...lostFeatures].slice(0, MAX_ITEMS.features),
    screens: [...next.screens, ...lostScreens].slice(0, MAX_ITEMS.screens),
  };
}

// --- the model call's instructions --------------------------------------------

function sheetSystemPrompt(moods, { sharedAvailable = sharedDataAvailable() } = {}) {
  const moodLines = moods.map((m) => `- "${m.key}": ${m.name}${m.character ? ` - ${m.character}` : ''}`).join('\n');
  const sharingRule = sharedAvailable
    ? `- sharing: who uses the app's data. "shared": true when different people's accounts must see or act on the SAME data - customers order and an owner sees and handles the orders, sellers list and buyers see, members see each other's posts, a leaderboard of everyone, bookings handled by an owner. "shared": false when each person only keeps and sees their own things. "source": "creator" when the creator said so; otherwise "ai" with a reason. There are exactly two kinds of people: the owner (the creator) and everyone else who uses the app; no staff or admin roles. "access": for a shared app, one plain 해요체 sentence per kind of thing the app keeps, saying who sees it and who can change it, naming the people as the creator would (e.g. "메뉴는 누구나 보고, 사장님만 고쳐요", "주문은 주문한 손님과 사장님만 봐요", "주문 상태는 사장님만 바꿔요"); for a private app [] or one line (e.g. "기록은 쓴 사람만 봐요").`
    : '- sharing: always {"shared": false, "source": "ai", "reason": "여러 사람이 같은 데이터를 함께 쓰는 기능은 아직 쓸 수 없어요.", "access": []} - every person who uses the app sees only their own data on this platform for now.';
  return `You write the DESIGN SHEET (설계서) of a mobile app for a non-developer creator, from a finished requirements conversation. The creator reads it before anything is built, edits it, and the app is then built from it - so it must say exactly what the app will do, in plain Korean (해요체), short, concrete, no developer words (no DB, 서버, API, 테이블, 컴포넌트, 로그인 토큰, 권한표...).

Answer with ONE JSON object and nothing else:
{
  "appName": "<the app's name: the creator's own name for it if they gave one, otherwise a short name you choose>",
  "summary": "<one line: what the app is for, about 60 characters>",
  "features": [{"id": "f1", "title": "<2-6 words>", "what": "<one or two sentences: what it does for the person using the app>", "source": "creator" | "ai", "reason": "<only for source ai: one short sentence why you added it>", "on": true}],
  "screens": [{"name": "<screen name as it would appear in the app>", "shows": "<one sentence: what is on it>", "features": ["f1"]}],
  "data": ["<one plain line per kind of thing the app keeps, e.g. \\"할 일 (제목, 마감일, 끝냈는지)\\">"],
  "look": {"mood": "<one key from the list below>", "scheme": "light" | "dark" | "system", "primary": "<optional #rrggbb: the creator's colour, or one you pick to suit the app>", "colors": {<optional, only when the creator described a whole palette: any of "primary", "secondary", "bg", "surface", "text" as #rrggbb>}, "layout": "<optional short layout hint, e.g. \\"아래쪽 탭 2개\\">", "source": "creator" | "ai", "reason": "<for source ai: why this look>"},
  "login": {"method": "none" | "simple" | "email" | "id" | "phone", "source": "creator" | "ai", "reason": "<for source ai: one short sentence why>"},
  "sharing": {"shared": true | false, "source": "creator" | "ai", "reason": "<for source ai: one short sentence why>", "access": ["<who sees and changes what, one 해요체 sentence each>"]},
  "answered": [{"question": "<something left open that you decided yourself>", "answer": "<what you decided, one sentence>"}]
}

Rules:
- features: the things the app does as the creator would name them - as many as a good version of this app needs, no filler. "source": "creator" when the creator's own messages asked for it, confirmed it, or it is plainly part of what they described (a habit-check app's "check today's habit"); everything you added is "ai" with a reason. Every feature is "on": true - what you add is built unless the creator switches it off on the sheet (when updating, keep the on/off the previous sheet has unless the newest message changes it).
- Scope: add what makes the app genuinely good to use (e.g. statistics, streaks, reminders when they fit) - not everything imaginable. Saving what the person enters is NEVER a feature of its own (no "기록 저장", "데이터 저장", "자동 저장"): the features that need it keep their records, say so in their "what", and "data" lists what is kept. Logging in and who can see or change what are not features: they go in "login" and "sharing". Never list anything under NOT POSSIBLE below (or anything else the platform cannot build) as a feature or on a screen - the creator was told about those in the chat; an alternative they agreed to IS a feature.
- screens: as many as the app needs, each naming the feature ids shown on it.
- data: what the app remembers, in plain words; [] if it remembers nothing.
- look.mood must be one of:
${moodLines}
  Pick what fits the app unless the creator described a look; then use their words (source "creator"). If what they described is not one of these, pick the closest key and say in "reason" that it is the closest available.
- login: how people get into the app. "none" = no sign-up or login screen at all (${LOGIN_LABEL.none}); "simple" = sign up with an e-mail or id and a password and use the app right away, no confirmation mail (${LOGIN_LABEL.simple}); "email" = sign up, then open a confirmation mail before using the app (${LOGIN_LABEL.email}); "id" = type an id (or nickname) only, no password - anyone who knows an id enters as that person (${LOGIN_LABEL.id}); "phone" only when the creator asked for phone/SMS verification (the platform turns it into "simple" and tells them). "source": "creator" when the creator said how people should get in (e.g. "로그인 없이", "그냥 가입만", "이메일 인증", "휴대폰 인증"; "아이디만", "비밀번호 없이", "닉네임만 입력", "테스트용이라 간단하게" -> "id"). Otherwise choose yourself ("source": "ai", with a reason): "none" when each person only keeps their own things on their phone, "simple" when several people's accounts use the same data (orders, posts, bookings, a shared board). The reason must describe the chosen method correctly (e.g. never mention a password for "id").
${sharingRule}
- answered: what was decided for the creator that they did not say themselves - the "(AI default)" choices in the DECISIONS a creator might care about, and each answer they gave in the conversation - at most 8, one plain sentence each. Never about logging in or who sees what (they have their own items), never about a feature that is off, and never contradicting the features, the login or what the assistant already told the creator in the conversation.
- appName: when the creator's newest message names the app ("이름은 ○○로 하자", "앱 이름 ○○"), use exactly that name.
- If a PREVIOUS SHEET is given, this is an update: keep every id and every item exactly as it was unless the creator's newest message changes it. Items with "source": "creator" are the creator's decisions - change them only when the newest message explicitly does. Never delete a feature: to remove one, set "on": false. Never delete or rename a screen unless the newest message asks for exactly that. A new feature gets a new id.
- Stay with the app the creator described; what you add is tagged as yours and is easy for them to switch off.
- Language: every sentence ("summary", "what", "reason", "shows", "access", "answer", "question") is Korean 해요체 - "...해요", "...돼요", "...있어요", "...예요/이에요", "...할까요?". Never 합니다체 ("...합니다", "...됩니다", "...습니다", "...입니다") and never 해라체 ("...한다", "...이다"). Titles and names are short noun phrases.`;
}

function sheetUserPrompt({ texts, description, state, previousSheet, latestMessage, limits = [] }) {
  const parts = [
    `THE CREATOR'S MESSAGES (verbatim, oldest first):\n${texts.map((t, i) => `${i + 1}. ${t}`).join('\n')}`,
    `DECISIONS FROM THE CONVERSATION (written for the build, technical):\n${description}`,
    `REQUIREMENT STATE:\n${JSON.stringify(state)}`,
  ];
  if (limits.length > 0) parts.push(`NOT POSSIBLE (told to the creator in the chat - never a feature):\n${limits.map((g) => `- ${g.feature} -> ${g.whatYouGetInstead}`).join('\n')}`);
  if (previousSheet) {
    // What the model must not touch (limits are code's) or need not see.
    const rest = { ...previousSheet };
    delete rest.limits;
    delete rest.changed;
    delete rest.version;
    parts.push(`PREVIOUS SHEET (the creator may have edited it):\n${JSON.stringify(rest)}`);
    parts.push(`THE CREATOR'S NEWEST MESSAGE: ${latestMessage}`);
  }
  parts.push('Write the design sheet JSON now.');
  return parts.join('\n\n');
}

// --- what the model wrote, made to keep the sheet's promises ------------------

// 해요체 is not left to the model: 합니다체 / 해라체 sentence endings in the
// model's sentences are rewritten here, and whatever this cannot rewrite is
// reported (writeSheet asks once more, then keeps the rewritten sheet).
const HANGUL_BASE = 0xac00;
const isHangul = (ch) => ch >= '가' && ch <= '힣';
const jong = (ch) => (ch.charCodeAt(0) - HANGUL_BASE) % 28;
const jung = (ch) => Math.floor(((ch.charCodeAt(0) - HANGUL_BASE) % 588) / 28);
const withoutJong = (ch) => String.fromCharCode(ch.charCodeAt(0) - jong(ch));
// Stem syllable (its final ㅂ of ㅂ니다 removed) -> its 해요체 form.
const HAEYO_OF_STEM = {
  하: '해요', 되: '돼요', 주: '줘요', 보: '봐요', 오: '와요', 가: '가요', 나: '나요', 내: '내요', 해: '해요', 서: '서요',
  시: '세요', 지: '져요', 리: '려요', 기: '겨요', 드: '드려요', 우: '워요', 추: '춰요', 두: '둬요', 수: '수예요', 이: '이에요',
  세: '세요', 키: '켜요', 치: '쳐요', 비: '벼요', 미: '며요', 피: '펴요', 쓰: '써요', 크: '커요', 끄: '꺼요', 르: '러요',
};
const PASSIVE_I = new Set(['보', '쌓', '놓', '모', '붙', '직']);
const FORMAL_END = /(니다|니까|십시오|는다|[간난단란만반산안잔찬칸탄판한]다|있다|없다|이다|않다)[.!?]?$/;
const PLAIN_END = { 한다: '해요', 된다: '돼요', 있다: '있어요', 없다: '없어요', 준다: '줘요', 본다: '봐요', 않다: '않아요' };

function haeyoSentence(sentence) {
  const m = sentence.match(/^(.*?)([.!?]?)$/s);
  let body = m[1];
  const mark = m[2];
  let q = mark === '?';
  if (/(습|ㅂ)?니까$/.test(body) || /[가-힣]니까$/.test(body)) {
    // 합니까 / 있습니까 -> question forms below, as statements first.
    body = body.replace(/니까$/, '니다');
    q = true;
  }
  let out = null;
  if (/입니다$/.test(body)) {
    const prev = body.slice(0, -3).slice(-1);
    // 보입니다 / 쌓입니다 are the verbs 보이다 / 쌓이다 (-> 보여요), not "is".
    if (PASSIVE_I.has(prev)) out = `${body.slice(0, -3)}여요`;
    else out = `${body.slice(0, -3)}${isHangul(prev) && jong(prev) === 0 ? '예요' : '이에요'}`;
  } else if (/습니다$/.test(body)) {
    const stem = body.slice(0, -3);
    const last = stem.slice(-1);
    out = `${stem}${isHangul(last) && (jung(last) === 0 || jung(last) === 8) ? '아요' : '어요'}`;
  } else if (/니다$/.test(body)) {
    const head = body.slice(0, -2);
    const last = head.slice(-1);
    if (isHangul(last) && jong(last) === 17) {
      const form = HAEYO_OF_STEM[withoutJong(last)];
      if (form) out = `${head.slice(0, -1)}${form}`;
    }
  } else if (/십시오$/.test(body)) {
    out = `${body.slice(0, -3)}세요`;
  } else if (/이다$/.test(body)) {
    const prev = body.slice(0, -2).slice(-1);
    out = `${body.slice(0, -2)}${isHangul(prev) && jong(prev) === 0 ? '예요' : '이에요'}`;
  } else {
    const end = Object.keys(PLAIN_END).find((k) => body.endsWith(k));
    if (end) out = `${body.slice(0, -end.length)}${PLAIN_END[end]}`;
    else if (/는다$/.test(body)) {
      const stem = body.slice(0, -2);
      const last = stem.slice(-1);
      out = `${stem}${isHangul(last) && (jung(last) === 0 || jung(last) === 8) ? '아요' : '어요'}`;
    } else if (/다$/.test(body) && isHangul(body.slice(-2, -1)) && jong(body.slice(-2, -1)) === 4) {
      // 간다 / 보인다: the stem without its final ㄴ.
      const bare = withoutJong(body.slice(-2, -1));
      const form = bare === '이' ? '여요' : HAEYO_OF_STEM[bare];
      if (form) out = `${body.slice(0, -2)}${form}`;
      else return { text: sentence, ok: false };
    }
  }
  if (out === null) return { text: sentence, ok: !FORMAL_END.test(sentence) };
  return { text: `${out}${q ? '?' : mark}`, ok: true };
}

/** { text, ok }: `text` with its sentences in 해요체; ok false when an ending could not be rewritten. */
function toHaeyo(text) {
  if (!text) return { text, ok: true };
  let ok = true;
  const sentences = text.split(/(?<=[.!?])\s+/).map((sentence) => {
    const r = haeyoSentence(sentence.trim());
    if (!r.ok) ok = false;
    return r.text;
  });
  return { text: sentences.join(' '), ok };
}

/**
 * The model's sheet with every sentence in 해요체. { sheet, rewritten, left }:
 * how many texts were rewritten, and the texts still not in 해요체.
 */
function haeyoSheet(sheet) {
  let rewritten = 0;
  const left = [];
  const fix = (v) => {
    if (!v) return v;
    const r = toHaeyo(v);
    if (r.text !== v) rewritten++;
    if (!r.ok) left.push(v);
    return r.text;
  };
  const out = {
    ...sheet,
    summary: fix(sheet.summary),
    features: sheet.features.map((f) => ({ ...f, what: fix(f.what), ...(f.reason ? { reason: fix(f.reason) } : {}) })),
    screens: sheet.screens.map((x) => ({ ...x, shows: fix(x.shows) })),
    look: { ...sheet.look, ...(sheet.look.reason ? { reason: fix(sheet.look.reason) } : {}) },
    ...(sheet.login ? { login: { ...sheet.login, ...(sheet.login.reason ? { reason: fix(sheet.login.reason) } : {}) } } : {}),
    ...(sheet.sharing ? { sharing: { ...sheet.sharing, ...(sheet.sharing.reason ? { reason: fix(sheet.sharing.reason) } : {}), access: sheet.sharing.access.map(fix) } } : {}),
    answered: sheet.answered.map((a) => ({ question: fix(a.question), answer: fix(a.answer) })),
  };
  return { sheet: out, rewritten, left };
}

// "Saving what the user enters" is not a feature of its own: it is implied by
// the features that need it, and a switch for it once showed OFF and made the
// creator think nothing would be saved. Exports, photos to the gallery and
// bookmarks ARE features.
const STORAGE_FEATURE = /^(?:(?:[가-힣a-z]+\s*)?(?:기록|데이터|내용|정보|단어|목록|진행\s*상황|학습|자동|로컬|기기))?\s*(?:을|를)?\s*(?:저장|보관)(?:하기|\s*기능)?$|^(?:data\s+)?(?:auto[-\s]?)?sav(?:e|ing)(?:\s+data)?$/i;
const NOT_STORAGE = /내보내|공유|사진|이미지|갤러리|파일|pdf|csv|즐겨찾기|북마크|찜|export|share|photo|bookmark/i;
const isStorageFeature = (title) => typeof title === 'string' && STORAGE_FEATURE.test(title.trim()) && !NOT_STORAGE.test(title);

/**
 * The model's raw answer, before validateSheet (owner decision 2026-12-11):
 * - a feature the AI added is ON (tagged "AI가 추가" on the sheet; the
 *   creator switches it off). A feature already on the previous sheet keeps
 *   the on/off the model gave it (the creator's switch, or a change they
 *   asked for in the chat);
 * - a storage pseudo-feature ("단어 기록 저장") is dropped;
 * - the AI's colour is kept (shown as the AI's choice); a colour the creator
 *   described is marked as theirs (primaryPicked);
 * - the creator's features are listed first.
 * Returns { dropped }: titles left out (for logs).
 */
function prepareModelSheet(raw, { previous = null } = {}) {
  if (raw?.look && typeof raw.look === 'object') {
    if (raw.look.source === 'creator' && raw.look.primary) raw.look.primaryPicked = true;
    else delete raw.look.primaryPicked;
  }
  if (!raw || !Array.isArray(raw.features)) return { dropped: [] };
  const dropped = [];
  raw.features = raw.features.filter((f) => {
    if (f && typeof f === 'object' && isStorageFeature(f.title) && !previous?.features?.some((p) => p.id === f.id && p.source === 'creator')) {
      dropped.push(String(f.title));
      return false;
    }
    return true;
  });
  for (const f of raw.features) {
    if (!f || typeof f !== 'object') continue;
    const known = previous?.features?.some((p) => p.id === f.id);
    if (!known) f.on = !(f.on === false && f.source === 'creator');
  }
  const mine = raw.features.filter((f) => f && f.source === 'creator');
  raw.features = [...mine, ...raw.features.filter((f) => !mine.includes(f))];
  return { dropped };
}

const squashText = (t) => String(t).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * A finished sheet made consistent (code, after keepDroppedItems):
 * - nothing listed under "아직 안 되는 것" (limits) is also a feature;
 * - an "answered" line never talks about logging in or who sees what (those
 *   have their own items, and a line there contradicted the chosen login),
 *   and never describes a feature that is switched off.
 */
function consistentSheet(sheet, limits = []) {
  const limited = limits.map((g) => squashText(g.feature)).filter((t) => t.length >= 2);
  const features = sheet.features.filter((f) => {
    const t = squashText(f.title);
    return !(t.length >= 2 && limited.some((l) => l === t || l.includes(t) || t.includes(l)));
  });
  const ids = new Set(features.map((f) => f.id));
  const offTitles = features.filter((f) => !f.on).map((f) => squashText(f.title)).filter((t) => t.length >= 2);
  const answered = sheet.answered.filter((a) => {
    const t = squashText(`${a.question} ${a.answer}`);
    if (/로그인|가입|계정|비밀번호|아이디|이메일인증|login|signup|account|password/.test(t)) return false;
    if (/함께쓰|같이쓰|공유|다른사람|누가보|누구나|혼자쓰/.test(t)) return false;
    return !offTitles.some((o) => t.includes(o));
  });
  const screens = sheet.screens.map((x) => ({ ...x, features: x.features.filter((id) => ids.has(id)) }));
  return features.length > 0 ? { ...sheet, features, screens, answered } : { ...sheet, answered };
}

/**
 * A requested phone login is not offered: the raw answer's login becomes
 * "simple" (with a plain reason) before validateSheet. True when it did; the
 * caller then lists PHONE_LOGIN_LIMIT in what the app will not do.
 */
function phoneLoginToSimple(raw) {
  if (!raw || !raw.login || typeof raw.login !== 'object' || raw.login.method !== 'phone') return false;
  raw.login = { method: 'simple', source: 'ai', reason: '전화번호 인증은 아직 지원하지 않아서 가입만 하면 바로 쓰는 방식으로 정했어요.' };
  return true;
}

/**
 * Every sheet the model writes carries `sharing` and `login` (the build follows
 * both). On the raw answer, before validateSheet: an item the model left out
 * or got wrong keeps the previous sheet's, else gets the AI default (private
 * apps: no login; shared apps: 'simple'). Without shared data on the platform
 * `shared` is always false.
 */
function withSharingAndLogin(raw, { sharedAvailable = sharedDataAvailable(), previous = null } = {}) {
  if (!raw || typeof raw !== 'object') return raw;
  const usable = raw.sharing && typeof raw.sharing === 'object' && typeof raw.sharing.shared === 'boolean';
  if (!usable) {
    raw.sharing = previous?.sharing
      ? { ...previous.sharing }
      : { shared: false, source: 'ai', reason: '각자 자기 것만 쓰는 앱으로 정했어요.', access: [] };
  }
  if (!sharedAvailable && raw.sharing.shared) {
    raw.sharing = { shared: false, source: 'ai', reason: '여러 사람이 같은 데이터를 함께 쓰는 기능은 아직 쓸 수 없어요.', access: [] };
  }
  if (!raw.login || typeof raw.login !== 'object' || !LOGIN_METHODS.includes(raw.login.method)) {
    raw.login = previous?.login
      ? { ...previous.login }
      : raw.sharing.shared
        ? { method: 'simple', source: 'ai', reason: '여러 사람이 함께 쓰는 앱이라 가입만 하면 바로 쓰도록 정했어요.' }
        : { method: 'none', source: 'ai', reason: '각자 자기 폰에서 쓰는 앱이라 로그인 없이 쓰도록 정했어요.' };
  }
  return raw;
}

// --- what the creator is told after a change in the chat -------------------------

/** 을/를, 이/가 ... after `word`: by its last Hangul syllable, both forms when it ends otherwise. */
function josa(word, withFinal, withoutFinal) {
  const last = String(word).trim().slice(-1);
  if (!isHangul(last)) return `${withFinal}(${withoutFinal})`;
  return jong(last) === 0 ? withoutFinal : withFinal;
}
/** 으로/로: 로 also after a final ㄹ. */
function euro(word) {
  const last = String(word).trim().slice(-1);
  if (!isHangul(last)) return '(으)로';
  return jong(last) === 0 || jong(last) === 8 ? '로' : '으로';
}

/**
 * One or two plain 해요체 sentences saying what a chat-asked change did to the
 * sheet, from changedRefs(prev, next) (`changed`, not empty).
 */
function changeNote(prev, next, changed) {
  const said = [];
  for (const ref of changed) {
    if (ref === 'appName') said.push(`앱 이름을 "${next.appName}"${euro(next.appName)} 바꿨어요.`);
    else if (ref === 'summary') said.push('한 줄 소개를 고쳤어요.');
    else if (ref === 'look') said.push('디자인을 바꿨어요.');
    else if (ref === 'login') said.push(next.login ? `로그인 방식을 "${LOGIN_LABEL[next.login.method]}"${euro(LOGIN_LABEL[next.login.method])} 바꿨어요.` : '로그인 방식을 고쳤어요.');
    else if (ref === 'sharing') {
      said.push(prev.sharing?.shared !== next.sharing?.shared && next.sharing
        ? `${next.sharing.shared ? '여러 사람이 같은 데이터를 함께 쓰는' : '각자 혼자 쓰는'} 앱으로 바꿨어요.`
        : '누가 무엇을 보고 바꿀 수 있는지 고쳤어요.');
    } else if (ref.startsWith('feature:')) {
      const f = next.features.find((x) => x.id === ref.slice('feature:'.length));
      if (!f) continue;
      const p = prev.features.find((x) => x.id === f.id);
      const t = `"${f.title}"`;
      if (!p) said.push(f.on ? `${t} 기능을 넣었어요.` : `${t} 기능을 꺼 둔 채로 더했어요.`);
      else if (p.on && !f.on) said.push(`${t} 기능을 껐어요.`);
      else if (!p.on && f.on) said.push(`${t} 기능을 다시 켰어요.`);
      else said.push(`${t} 기능을 고쳤어요.`);
    } else if (ref.startsWith('screen:')) {
      const name = ref.slice('screen:'.length);
      said.push(prev.screens.some((s) => s.name === name) ? `"${name}" 화면을 고쳤어요.` : `"${name}" 화면을 넣었어요.`);
    } else if (ref.startsWith('data:')) {
      const d = ref.slice('data:'.length);
      said.push(`저장하는 것에 "${d}"${josa(d, '을', '를')} 넣었어요.`);
    }
  }
  if (said.length === 0) return '설계서를 고쳤어요. 바뀐 곳에 "바뀜" 표시를 해 뒀어요.';
  if (said.length === 1) return said[0];
  if (said.length === 2) return `${said[0]} ${said[1]}`;
  return `${said[0]} 그 밖에 ${said.length - 1}곳도 바꿨고, 바뀐 곳마다 "바뀜" 표시를 해 뒀어요.`;
}

module.exports = {
  SHEET_VERSION,
  LOGIN_METHODS,
  LOGIN_LABEL,
  SHARING_LABEL,
  PHONE_LOGIN_LIMIT,
  phoneLoginToSimple,
  withSharingAndLogin,
  sharedDataAvailable,
  changeNote,
  MAX_TEXT,
  MAX_ITEMS,
  SCHEMES,
  MOODS_CATALOG,
  moodsFrom,
  loadMoods,
  cleanText,
  validateSheet,
  changedRefs,
  keepDroppedItems,
  sheetSystemPrompt,
  toHaeyo,
  haeyoSheet,
  prepareModelSheet,
  consistentSheet,
  isStorageFeature,
  closestMood,
  COLOR_KEYS,
  sheetUserPrompt,
};
