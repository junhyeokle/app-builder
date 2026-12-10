// The design sheet (설계서) as the platform keeps and checks it. Moods come
// from the UI kit's catalogue (lib/sheet-moods.ts reads it). The same rules
// as generator/lib/design-sheet.js, which writes the sheet and checks it again
// before every build - keep the two in step (generator/scripts/
// design-sheet-test.js runs both on the same inputs). No imports: the client
// component uses the types and the test loads this file directly.

export type SheetSource = 'creator' | 'ai';
export type SheetFeature = { id: string; title: string; what: string; source: SheetSource; reason?: string; on: boolean };
export type SheetScreen = { name: string; shows: string; features: string[]; source: SheetSource };
export type SheetScheme = 'light' | 'dark' | 'system';
export type SheetColorKey = 'primary' | 'secondary' | 'bg' | 'surface' | 'text';
/** A palette the creator described (the kit applies it with contrast correction). */
export type SheetColors = Partial<Record<SheetColorKey, string>>;
export type SheetLook = {
  mood: string;
  scheme: SheetScheme;
  primary?: string;
  primaryPicked?: boolean;
  colors?: SheetColors;
  layout?: string;
  source: SheetSource;
  reason?: string;
};
export type SheetLoginMethod = 'none' | 'simple' | 'email' | 'id';
export type SheetLogin = { method: SheetLoginMethod; source: SheetSource; reason?: string };
/** Whether several people use the same data, and who sees and changes what (plain sentences). */
export type SheetSharing = { shared: boolean; source: SheetSource; reason?: string; access: string[] };
export type SheetLimit = {
  feature: string;
  whyMissing: string;
  whatYouGetInstead: string;
  productChange: 'different_product' | 'reduced';
  confirmedByUser: boolean;
};
export type DesignSheet = {
  version: number;
  appName: string;
  summary: string;
  features: SheetFeature[];
  screens: SheetScreen[];
  data: string[];
  look: SheetLook;
  /** How people get into the app; absent on sheets made before it existed. */
  login?: SheetLogin;
  /** Several people's data or each on their own; absent on sheets made before it existed (the build then decides). */
  sharing?: SheetSharing;
  limits: SheetLimit[];
  answered: { question: string; answer: string }[];
  changed: string[];
};
export type Mood = { key: string; name: string; character: string; primary: { light: string | null; dark: string | null } };

export const SHEET_VERSION = 1;
export const MAX_TEXT = {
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
} as const;
export const MAX_ITEMS = { features: 40, screens: 30, data: 30, answered: 12, limits: 8, changed: 120, access: 12 } as const;
export const COLOR_KEYS: SheetColorKey[] = ['primary', 'secondary', 'bg', 'surface', 'text'];
export const SCHEMES: SheetScheme[] = ['light', 'dark', 'system'];
export const ID_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
export const LOGIN_METHODS: SheetLoginMethod[] = ['none', 'simple', 'email', 'id'];
export const LOGIN_LABEL: Record<SheetLoginMethod, string> = {
  none: '로그인 없음',
  simple: '가입만 하면 바로 사용',
  email: '이메일 확인 후 사용',
  id: '아이디만 입력 (비밀번호 없음)',
};
export const SHARING_LABEL = { shared: '여러 사람이 같은 데이터를 함께 써요', alone: '각자 자기 폰에서 혼자 써요' } as const;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A catalogue's moods, from an array of entries or an object keyed by mood; null when unusable. */
export function moodsFrom(raw: unknown): Mood[] | null {
  const list = Array.isArray(raw) ? raw : isObj(raw) && Array.isArray(raw.moods) ? raw.moods : null;
  const entries: unknown[] = list ?? (isObj(raw) ? Object.entries(raw).map(([key, v]) => ({ key, ...(isObj(v) ? v : {}) })) : []);
  const moods: Mood[] = [];
  for (const m of entries) {
    if (!isObj(m) || typeof m.key !== 'string' || !ID_RE.test(m.key) || typeof m.name !== 'string' || !m.name.trim()) continue;
    const primary = isObj(m.primary) ? m.primary : {};
    const light = typeof primary.light === 'string' && COLOR_RE.test(primary.light) ? primary.light : null;
    const dark = typeof primary.dark === 'string' && COLOR_RE.test(primary.dark) ? primary.dark : null;
    moods.push({
      key: m.key,
      name: m.name.trim().slice(0, 20),
      character: typeof m.character === 'string' ? m.character.trim().slice(0, 120) : '',
      primary: { light, dark },
    });
  }
  return moods.length > 0 ? moods : null;
}

/** One line of plain text, at most `max` characters, or ''. */
export function cleanText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

const sourceOf = (v: unknown): SheetSource => (v === 'creator' ? 'creator' : 'ai');

// Words a look request may use for a mood, beyond the moods' own names and descriptions.
const MOOD_HINTS: Record<string, string[]> = {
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
export function closestMood(text: string, moods: Mood[]): Mood {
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

/** 으로/로 after `word` (로 after a vowel or a final ㄹ). */
function euroOf(word: string): string {
  const last = String(word).trim().slice(-1);
  if (!(last >= '가' && last <= '힣')) return '으로';
  const jong = (last.charCodeAt(0) - 0xac00) % 28;
  return jong === 0 ? '로' : '으로';
}

/**
 * { sheet, errors, repairs, notices }: a fresh sheet from known, checked
 * fields only, or null with the reasons. `notices`: what the creator should
 * be told (text cut, items left out, a mood replaced by the closest one).
 */
export function validateSheet(raw: unknown, { moods }: { moods: Mood[] }): {
  sheet: DesignSheet | null;
  errors: string[];
  repairs: string[];
  notices: string[];
} {
  const errors: string[] = [];
  const repairs: string[] = [];
  const notices: string[] = [];
  if (!isObj(raw)) return { sheet: null, errors: ['not an object'], repairs, notices };
  let cutTexts = 0;
  const text = (v: unknown, max: number) => {
    const t = cleanText(v, max);
    if (t.endsWith('…') && typeof v === 'string' && v.replace(/\s+/g, ' ').trim().length > max) cutTexts++;
    return t;
  };
  const items = (v: unknown, max: number, label: string) => {
    const l = list(v);
    if (l.length > max) {
      repairs.push(`${label} cut to ${max}`);
      notices.push(`${label === 'features' ? '기능' : label === 'screens' ? '화면' : label === 'data' ? '저장하는 것' : 'AI가 대신 정한 것'}이 너무 많아서 ${max}개까지만 설계서에 담았어요.`);
    }
    return l.slice(0, max);
  };

  const appName = text(raw.appName, MAX_TEXT.appName);
  if (!appName) errors.push('appName is missing');
  const summary = text(raw.summary, MAX_TEXT.summary);

  const features: SheetFeature[] = [];
  const ids = new Set<string>();
  for (const f of items(raw.features, MAX_ITEMS.features, 'features')) {
    if (!isObj(f)) continue;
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
    features.push({ id, title, what: text(f.what, MAX_TEXT.what), source, ...(reason ? { reason } : {}), on: f.on !== false });
  }
  if (features.length === 0) errors.push('no usable feature');

  const screens: SheetScreen[] = [];
  const names = new Set<string>();
  for (const s of items(raw.screens, MAX_ITEMS.screens, 'screens')) {
    if (!isObj(s)) continue;
    const name = text(s.name, MAX_TEXT.screenName);
    if (!name || names.has(name)) {
      repairs.push('screen without a (unique) name dropped');
      continue;
    }
    names.add(name);
    const refs = list(s.features).filter((r): r is string => typeof r === 'string' && ids.has(r));
    screens.push({ name, shows: text(s.shows, MAX_TEXT.shows), features: [...new Set(refs)], source: sourceOf(s.source) });
  }
  if (screens.length === 0) errors.push('no usable screen');

  const data: string[] = [];
  for (const d of items(raw.data, MAX_ITEMS.data, 'data')) {
    const t = text(d, MAX_TEXT.data);
    if (t && !data.includes(t)) data.push(t);
  }

  const lookRaw = isObj(raw.look) ? raw.look : {};
  let mood = typeof lookRaw.mood === 'string' ? lookRaw.mood.trim() : '';
  if (!moods.some((m) => m.key === mood)) {
    const near = closestMood(mood, moods);
    if (mood) {
      repairs.push(`unknown mood "${mood.slice(0, 20)}" -> ${near.key}`);
      notices.push(`말씀하신 분위기 "${mood.slice(0, 20)}"는 고를 수 있는 분위기에 없어서 가장 비슷한 "${near.name}"${euroOf(near.name)} 정했어요.`);
    }
    mood = near.key;
  }
  const scheme: SheetScheme = SCHEMES.includes(lookRaw.scheme as SheetScheme) ? (lookRaw.scheme as SheetScheme) : 'light';
  const primary = typeof lookRaw.primary === 'string' && COLOR_RE.test(lookRaw.primary.trim()) ? lookRaw.primary.trim().toLowerCase() : '';
  const layout = text(lookRaw.layout, MAX_TEXT.layout);
  const lookSource = sourceOf(lookRaw.source);
  const lookReason = lookSource === 'ai' ? text(lookRaw.reason, MAX_TEXT.reason) : '';
  const colors: SheetColors = {};
  const colorsRaw = isObj(lookRaw.colors) ? lookRaw.colors : {};
  for (const k of COLOR_KEYS) {
    const v = colorsRaw[k];
    if (typeof v === 'string' && COLOR_RE.test(v.trim())) colors[k] = v.trim().toLowerCase();
  }
  const look: SheetLook = {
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
  let login: SheetLogin | null = null;
  if (isObj(raw.login)) {
    const method = raw.login.method;
    if (LOGIN_METHODS.includes(method as SheetLoginMethod)) {
      const loginSource = sourceOf(raw.login.source);
      const loginReason = loginSource === 'ai' ? text(raw.login.reason, MAX_TEXT.reason) : '';
      login = { method: method as SheetLoginMethod, source: loginSource, ...(loginReason ? { reason: loginReason } : {}) };
    } else repairs.push(`unknown login method "${String(method).slice(0, 20)}" dropped`);
  }

  // sharing: kept only with a real true/false (no sharing item otherwise).
  let sharing: SheetSharing | null = null;
  if (isObj(raw.sharing)) {
    if (typeof raw.sharing.shared === 'boolean') {
      const sharingSource = sourceOf(raw.sharing.source);
      const sharingReason = sharingSource === 'ai' ? text(raw.sharing.reason, MAX_TEXT.reason) : '';
      const access: string[] = [];
      for (const a of list(raw.sharing.access).slice(0, MAX_ITEMS.access)) {
        const t = text(a, MAX_TEXT.access);
        if (t && !access.includes(t)) access.push(t);
      }
      sharing = { shared: raw.sharing.shared, source: sharingSource, ...(sharingReason ? { reason: sharingReason } : {}), access };
    } else repairs.push('sharing without a true/false "shared" dropped');
  }

  const limits: SheetLimit[] = [];
  for (const g of list(raw.limits).slice(0, MAX_ITEMS.limits)) {
    if (!isObj(g)) continue;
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

  const answered: { question: string; answer: string }[] = [];
  for (const a of items(raw.answered, MAX_ITEMS.answered, 'answered')) {
    if (!isObj(a)) continue;
    const question = text(a.question, MAX_TEXT.question);
    const answer = text(a.answer, MAX_TEXT.answer);
    if (question && answer) answered.push({ question, answer });
  }

  const changed: string[] = [];
  for (const c of list(raw.changed).slice(0, MAX_ITEMS.changed)) {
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
