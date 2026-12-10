// The design sheet (설계서): what the AI understood, shown to the creator
// before anything is built, edited by them, and then handed to the build as
// the final word on scope (lib/sheet-prompt.js). freeform-analyze.js --plan
// makes it with one chat-model call after discovery finalizes.
//
// The model's JSON is never passed on as it came: validateSheet() rebuilds
// the sheet from known fields only, cuts over-long text, drops items that are
// not usable and renumbers bad or duplicate ids, and fails when what is left
// is not a sheet (no name, no feature, no screen). The platform checks the
// creator's edits with the same rules (platform/lib/design-sheet.ts - keep
// the two in step; scripts/design-sheet-test.js compares them).
//
// What the app will not do (`limits`) is never the model's: it comes from the
// core-gap state (lib/core-gaps.js) and the payment decision, in code.
const fs = require('fs');
const path = require('path');

const SHEET_VERSION = 1;

const MAX_TEXT = {
  appName: 40,
  summary: 120,
  title: 40,
  what: 160,
  reason: 160,
  screenName: 30,
  shows: 200,
  data: 120,
  layout: 80,
  question: 160,
  answer: 160,
  gap: 400,
  changed: 80,
};
const MAX_ITEMS = { features: 20, screens: 12, data: 15, answered: 8, limits: 8, changed: 60 };
const SCHEMES = ['light', 'dark', 'system'];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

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

/**
 * { sheet, errors, repairs }. `sheet` is a fresh object built only from known,
 * checked fields, or null when `errors` is not empty. `repairs` lists what was
 * changed on the way (for logs).
 *   moods   the mood list (loadMoods()); an unknown mood becomes the first one
 */
function validateSheet(raw, { moods = loadMoods() } = {}) {
  const errors = [];
  const repairs = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { sheet: null, errors: ['not an object'], repairs };

  const appName = cleanText(raw.appName, MAX_TEXT.appName);
  if (!appName) errors.push('appName is missing');
  const summary = cleanText(raw.summary, MAX_TEXT.summary);

  const features = [];
  const ids = new Set();
  const rawFeatures = Array.isArray(raw.features) ? raw.features : [];
  if (rawFeatures.length > MAX_ITEMS.features) repairs.push(`features cut to ${MAX_ITEMS.features}`);
  for (const f of rawFeatures.slice(0, MAX_ITEMS.features)) {
    if (!f || typeof f !== 'object') continue;
    const title = cleanText(f.title, MAX_TEXT.title);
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
    const reason = source === 'ai' ? cleanText(f.reason, MAX_TEXT.reason) : '';
    features.push({
      id,
      title,
      what: cleanText(f.what, MAX_TEXT.what),
      source,
      ...(reason ? { reason } : {}),
      on: f.on !== false,
    });
  }
  if (features.length === 0) errors.push('no usable feature');

  const screens = [];
  const names = new Set();
  for (const s of (Array.isArray(raw.screens) ? raw.screens : []).slice(0, MAX_ITEMS.screens)) {
    if (!s || typeof s !== 'object') continue;
    const name = cleanText(s.name, MAX_TEXT.screenName);
    if (!name || names.has(name)) {
      repairs.push('screen without a (unique) name dropped');
      continue;
    }
    names.add(name);
    const refs = Array.isArray(s.features) ? s.features.filter((r) => typeof r === 'string' && ids.has(r)) : [];
    screens.push({ name, shows: cleanText(s.shows, MAX_TEXT.shows), features: [...new Set(refs)], source: sourceOf(s.source) });
  }
  if (screens.length === 0) errors.push('no usable screen');

  const data = [];
  for (const d of (Array.isArray(raw.data) ? raw.data : []).slice(0, MAX_ITEMS.data)) {
    const t = cleanText(d, MAX_TEXT.data);
    if (t && !data.includes(t)) data.push(t);
  }

  const lookRaw = raw.look && typeof raw.look === 'object' ? raw.look : {};
  let mood = typeof lookRaw.mood === 'string' ? lookRaw.mood.trim() : '';
  if (!moods.some((m) => m.key === mood)) {
    if (mood) repairs.push(`unknown mood "${mood.slice(0, 20)}" -> ${moods[0].key}`);
    mood = moods[0].key;
  }
  const scheme = SCHEMES.includes(lookRaw.scheme) ? lookRaw.scheme : 'light';
  const primary = typeof lookRaw.primary === 'string' && COLOR_RE.test(lookRaw.primary.trim()) ? lookRaw.primary.trim().toLowerCase() : '';
  const layout = cleanText(lookRaw.layout, MAX_TEXT.layout);
  const lookSource = sourceOf(lookRaw.source);
  const lookReason = lookSource === 'ai' ? cleanText(lookRaw.reason, MAX_TEXT.reason) : '';
  // primaryPicked: the creator chose this colour themselves (a new mood then
  // keeps it); otherwise the colour follows the mood.
  const look = {
    mood,
    scheme,
    ...(primary ? { primary } : {}),
    ...(primary && lookRaw.primaryPicked === true ? { primaryPicked: true } : {}),
    ...(layout ? { layout } : {}),
    source: lookSource,
    ...(lookReason ? { reason: lookReason } : {}),
  };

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
      productChange: g.productChange === 'reduced' ? 'reduced' : 'different_product',
      confirmedByUser: g.confirmedByUser === true,
    });
  }

  const answered = [];
  for (const a of (Array.isArray(raw.answered) ? raw.answered : []).slice(0, MAX_ITEMS.answered)) {
    if (!a || typeof a !== 'object') continue;
    const question = cleanText(a.question, MAX_TEXT.question);
    const answer = cleanText(a.answer, MAX_TEXT.answer);
    if (question && answer) answered.push({ question, answer });
  }

  const changed = [];
  for (const c of (Array.isArray(raw.changed) ? raw.changed : []).slice(0, MAX_ITEMS.changed)) {
    const t = cleanText(c, MAX_TEXT.changed);
    if (t && !changed.includes(t)) changed.push(t);
  }

  if (errors.length > 0) return { sheet: null, errors, repairs };
  return {
    sheet: { version: SHEET_VERSION, appName, summary, features, screens, data, look, limits, answered, changed },
    errors,
    repairs,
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
  if (lostFeatures.length === 0 && lostScreens.length === 0) return next;
  return {
    ...next,
    features: [...next.features, ...lostFeatures].slice(0, MAX_ITEMS.features),
    screens: [...next.screens, ...lostScreens].slice(0, MAX_ITEMS.screens),
  };
}

// --- the model call's instructions --------------------------------------------

function sheetSystemPrompt(moods) {
  const moodLines = moods.map((m) => `- "${m.key}": ${m.name}${m.character ? ` - ${m.character}` : ''}`).join('\n');
  return `You write the DESIGN SHEET (설계서) of a mobile app for a non-developer creator, from a finished requirements conversation. The creator reads it before anything is built, edits it, and the app is then built from it - so it must say exactly what the app will do, in plain Korean (해요체), short, concrete, no developer words (no DB, 서버, API, 테이블, 컴포넌트, 로그인 토큰, 권한표...).

Answer with ONE JSON object and nothing else:
{
  "appName": "<the app's name: the creator's own name for it if they gave one, otherwise a short name you choose>",
  "summary": "<one line: what the app is for, at most 60 characters>",
  "features": [{"id": "f1", "title": "<2-6 words>", "what": "<one sentence: what it does for the person using the app>", "source": "creator" | "ai", "reason": "<only for source ai: one short sentence why you added or decided it>", "on": <true for source creator, false for source ai>}],
  "screens": [{"name": "<screen name as it would appear in the app>", "shows": "<one sentence: what is on it>", "features": ["f1"]}],
  "data": ["<one plain line per kind of thing the app keeps, e.g. \\"할 일 (제목, 마감일, 끝냈는지)\\">"],
  "look": {"mood": "<one key from the list below>", "scheme": "light" | "dark" | "system", "primary": "<#rrggbb ONLY when the creator asked for a colour; otherwise leave it out>", "layout": "<optional short layout hint, e.g. \\"아래쪽 탭 2개\\">", "source": "creator" | "ai", "reason": "<for source ai: why this look>"},
  "answered": [{"question": "<something left open that you decided yourself>", "answer": "<what you decided, one sentence>"}]
}

Rules:
- features: 3 to 12, the things the app does as the creator would name them. "source": "creator" when the creator's own messages asked for it, confirmed it, or it is plainly part of what they described (a habit-check app's "check today's habit"); everything you added is "ai" with a reason.
- Scope: a feature the creator did not ask for is a suggestion: "source": "ai", "on": false - always, however useful (notifications, statistics, streaks, sharing, themes, reminders, ...). Something a stated feature cannot work without at all (e.g. keeping the records of "오늘 체크") is NOT a feature of its own: say it in that feature's "what". At most 3 suggestions; never add one just to fill the list. Do not list things that will not be built (they are shown separately), and never list accounts, roles or who-can-see-what: in this platform every person who uses the app sees only their own data - do not propose sharing data between people.
- screens: 1 to 8, each naming the feature ids shown on it.
- data: what the app remembers, in plain words; [] if it remembers nothing.
- look.mood must be one of:
${moodLines}
  Pick what fits the app unless the creator described a look; then use their words (source "creator").
- answered: at most 5 - only real decisions a creator might care about.
- If a PREVIOUS SHEET is given, this is an update: keep every id and every item exactly as it was unless the creator's newest message changes it. Items with "source": "creator" are the creator's decisions - change them only when the newest message explicitly does. Never delete a feature: to remove one, set "on": false. Never delete or rename a screen unless the newest message asks for exactly that. A new feature gets a new id.
- Use only what the conversation and the decisions support. Do not invent scope.
- Language: every sentence ("summary", "what", "reason", "shows", "answer", "question") is Korean 해요체 - "...해요", "...돼요", "...있어요", "...예요/이에요", "...할까요?". Never 합니다체 ("...합니다", "...됩니다", "...습니다", "...입니다") and never 해라체 ("...한다", "...이다"). Titles and names are short noun phrases.`;
}

function sheetUserPrompt({ texts, description, state, previousSheet, latestMessage }) {
  const parts = [
    `THE CREATOR'S MESSAGES (verbatim, oldest first):\n${texts.map((t, i) => `${i + 1}. ${t}`).join('\n')}`,
    `DECISIONS FROM THE CONVERSATION (written for the build, technical):\n${description}`,
    `REQUIREMENT STATE:\n${JSON.stringify(state)}`,
  ];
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
    answered: sheet.answered.map((a) => ({ question: fix(a.question), answer: fix(a.answer) })),
  };
  return { sheet: out, rewritten, left };
}

/**
 * Scope, in code: a feature the creator did not ask for ("source" not
 * creator) is a suggestion - always OFF, whatever the model set - and listed
 * after the creator's own features. What a stated feature needs to work
 * belongs in that feature's description (the prompt says so), never in a
 * feature of its own. A suggestion the creator switches on becomes theirs
 * (the sheet panel marks it "creator"), so it stays on. Works on the raw
 * answer, before validateSheet. Returns how many were switched off.
 */
function offUnaskedExtras(raw) {
  // The colour likewise: the model's own pick is dropped (the mood's colour
  // applies); a colour the creator described (look source creator) is theirs.
  if (raw?.look && typeof raw.look === 'object') {
    if (raw.look.source === 'creator' && raw.look.primary) raw.look.primaryPicked = true;
    else {
      delete raw.look.primary;
      delete raw.look.primaryPicked;
    }
  }
  if (!raw || !Array.isArray(raw.features)) return 0;
  let off = 0;
  for (const f of raw.features) {
    if (!f || typeof f !== 'object' || f.source === 'creator') continue;
    if (f.on !== false) off++;
    f.on = false;
  }
  const mine = raw.features.filter((f) => f && f.source === 'creator');
  raw.features = [...mine, ...raw.features.filter((f) => !mine.includes(f))];
  return off;
}

module.exports = {
  SHEET_VERSION,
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
  offUnaskedExtras,
  sheetUserPrompt,
};
