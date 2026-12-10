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
export type SheetLook = { mood: string; scheme: SheetScheme; primary?: string; primaryPicked?: boolean; layout?: string; source: SheetSource; reason?: string };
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
  limits: SheetLimit[];
  answered: { question: string; answer: string }[];
  changed: string[];
};
export type Mood = { key: string; name: string; character: string; primary: { light: string | null; dark: string | null } };

export const SHEET_VERSION = 1;
export const MAX_TEXT = {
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
} as const;
export const MAX_ITEMS = { features: 20, screens: 12, data: 15, answered: 8, limits: 8, changed: 60 } as const;
export const SCHEMES: SheetScheme[] = ['light', 'dark', 'system'];
export const ID_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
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

/** { sheet, errors, repairs }: a fresh sheet from known, checked fields only, or null with the reasons. */
export function validateSheet(raw: unknown, { moods }: { moods: Mood[] }): {
  sheet: DesignSheet | null;
  errors: string[];
  repairs: string[];
} {
  const errors: string[] = [];
  const repairs: string[] = [];
  if (!isObj(raw)) return { sheet: null, errors: ['not an object'], repairs };

  const appName = cleanText(raw.appName, MAX_TEXT.appName);
  if (!appName) errors.push('appName is missing');
  const summary = cleanText(raw.summary, MAX_TEXT.summary);

  const features: SheetFeature[] = [];
  const ids = new Set<string>();
  const rawFeatures = list(raw.features);
  if (rawFeatures.length > MAX_ITEMS.features) repairs.push(`features cut to ${MAX_ITEMS.features}`);
  for (const f of rawFeatures.slice(0, MAX_ITEMS.features)) {
    if (!isObj(f)) continue;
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
    features.push({ id, title, what: cleanText(f.what, MAX_TEXT.what), source, ...(reason ? { reason } : {}), on: f.on !== false });
  }
  if (features.length === 0) errors.push('no usable feature');

  const screens: SheetScreen[] = [];
  const names = new Set<string>();
  for (const s of list(raw.screens).slice(0, MAX_ITEMS.screens)) {
    if (!isObj(s)) continue;
    const name = cleanText(s.name, MAX_TEXT.screenName);
    if (!name || names.has(name)) {
      repairs.push('screen without a (unique) name dropped');
      continue;
    }
    names.add(name);
    const refs = list(s.features).filter((r): r is string => typeof r === 'string' && ids.has(r));
    screens.push({ name, shows: cleanText(s.shows, MAX_TEXT.shows), features: [...new Set(refs)], source: sourceOf(s.source) });
  }
  if (screens.length === 0) errors.push('no usable screen');

  const data: string[] = [];
  for (const d of list(raw.data).slice(0, MAX_ITEMS.data)) {
    const t = cleanText(d, MAX_TEXT.data);
    if (t && !data.includes(t)) data.push(t);
  }

  const lookRaw = isObj(raw.look) ? raw.look : {};
  let mood = typeof lookRaw.mood === 'string' ? lookRaw.mood.trim() : '';
  if (!moods.some((m) => m.key === mood)) {
    if (mood) repairs.push(`unknown mood "${mood.slice(0, 20)}" -> ${moods[0].key}`);
    mood = moods[0].key;
  }
  const scheme: SheetScheme = SCHEMES.includes(lookRaw.scheme as SheetScheme) ? (lookRaw.scheme as SheetScheme) : 'light';
  const primary = typeof lookRaw.primary === 'string' && COLOR_RE.test(lookRaw.primary.trim()) ? lookRaw.primary.trim().toLowerCase() : '';
  const layout = cleanText(lookRaw.layout, MAX_TEXT.layout);
  const lookSource = sourceOf(lookRaw.source);
  const lookReason = lookSource === 'ai' ? cleanText(lookRaw.reason, MAX_TEXT.reason) : '';
  const look: SheetLook = {
    mood,
    scheme,
    ...(primary ? { primary } : {}),
    ...(primary && lookRaw.primaryPicked === true ? { primaryPicked: true } : {}),
    ...(layout ? { layout } : {}),
    source: lookSource,
    ...(lookReason ? { reason: lookReason } : {}),
  };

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
      productChange: g.productChange === 'reduced' ? 'reduced' : 'different_product',
      confirmedByUser: g.confirmedByUser === true,
    });
  }

  const answered: { question: string; answer: string }[] = [];
  for (const a of list(raw.answered).slice(0, MAX_ITEMS.answered)) {
    if (!isObj(a)) continue;
    const question = cleanText(a.question, MAX_TEXT.question);
    const answer = cleanText(a.answer, MAX_TEXT.answer);
    if (question && answer) answered.push({ question, answer });
  }

  const changed: string[] = [];
  for (const c of list(raw.changed).slice(0, MAX_ITEMS.changed)) {
    const t = cleanText(c, MAX_TEXT.changed);
    if (t && !changed.includes(t)) changed.push(t);
  }

  if (errors.length > 0) return { sheet: null, errors, repairs };
  return { sheet: { version: SHEET_VERSION, appName, summary, features, screens, data, look, limits, answered, changed }, errors, repairs };
}
