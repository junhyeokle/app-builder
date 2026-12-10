// TOKEN API. Parts read ONLY this, through useTokens().
//   t.c.<colour>          semantic colours, see Palette in moods.ts; t.c.secondary = a second accent (the creator's, else chart colour 2)
//   t.s.<step>            spacing: none xs sm md lg xl xxl (already scaled by mood and density)
//   t.r.<step>            radius: sm md lg pill;  t.r.button = the radius buttons use in this mood
//   t.elev[0..3]          shadow style: 0 none, 1 card / selected tab, 2 bottom bar / toast, 3 sheet / dialog. Flat and hairline moods: all empty.
//   t.cardElev            the level cards use (0 = no shadow)
//   t.edge / t.edgeWidth  colour and width of card edges (0 width in lifted moods)
//   t.flat                true when the mood draws with bold outlines instead of shadows
//   t.type.<role>         display title headline body sub label caption -> { fontSize, lineHeight, fontWeight, letterSpacing?, fontFamily? }
//   t.font(weight)        { fontFamily, fontWeight } for a weight, with the kit font when it is loaded
//   t.gutter              side padding of screens and rows (20; 16 when compact)
//   t.density             'compact' | 'comfortable';  t.rowPad = vertical padding inside rows and fields
//   t.minTouch            44, the smallest tappable size
//   t.bw                  border width for controls (2 in flat moods, 1 otherwise)
//   t.list                'rows' | 'cards' | 'inset';  t.layout = the mood's layout hint
//   t.chart               8 category colours (accent first), each 3:1 on bg and surface: charts, legends, category dots
import { Platform, TextStyle, ViewStyle } from 'react-native';
import { MOODS, Mood, MoodKey, MoodLayout, Palette, isMoodKey } from './moods';
import { chartPalette, contrast, mixHex, readableOn } from './contrast';

export type Scheme = 'light' | 'dark';
export type Density = 'compact' | 'comfortable';
export type SpaceStep = 'none' | 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'xxl';
export type ColorName = keyof Palette;
export type TypeRole = 'display' | 'title' | 'headline' | 'body' | 'sub' | 'label' | 'caption';
export type Weight = '400' | '600' | '700' | '800';
export type TypeStyle = { fontSize: number; lineHeight: number; fontWeight: TextStyle['fontWeight']; letterSpacing?: number; fontFamily?: string };

export const MIN_TOUCH = 44;
const BASE_SPACE: Record<SpaceStep, number> = { none: 0, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };
const DENSITY_SCALE: Record<Density, number> = { comfortable: 1, compact: 0.8 };

/** Font family names registered by the kit (see fonts.ts), one per weight. */
export const FONT_FAMILY: Record<Weight, string> = { '400': 'Pretendard-Regular', '600': 'Pretendard-SemiBold', '700': 'Pretendard-Bold', '800': 'Pretendard-ExtraBold' };

export type Tokens = {
  moodKey: MoodKey;
  mood: Mood;
  scheme: Scheme;
  density: Density;
  c: Palette & { secondary: string };
  s: Record<SpaceStep, number>;
  r: Mood['radius'] & { button: number };
  elev: [ViewStyle, ViewStyle, ViewStyle, ViewStyle];
  cardElev: 0 | 1 | 2;
  edge: string;
  edgeWidth: number;
  flat: boolean;
  type: Record<TypeRole, TypeStyle>;
  font: (w: Weight) => { fontFamily?: string; fontWeight: TextStyle['fontWeight'] };
  fontsLoaded: boolean;
  rowPad: number;
  gutter: number;
  minTouch: number;
  bw: number;
  list: Mood['list'];
  layout: MoodLayout;
  /** Max readable content width; screens centre their content at this width. */
  maxContent: number;
  /** Category colours for charts and legends, in order; each reads (3:1) on bg and surface. */
  chart: string[];
};

// Three shadow levels. [offset y, blur, opacity]; lifted moods use a softer, wider level 1-2.
const LEVELS: Record<1 | 2 | 3, [number, number, number]> = { 1: [1, 3, 0.08], 2: [-4, 16, 0.1], 3: [12, 32, 0.18] };
const LIFTED: Record<1 | 2 | 3, [number, number, number]> = { 1: [4, 14, 0.1], 2: [6, 20, 0.14], 3: [12, 32, 0.2] };

function elevation(level: 0 | 1 | 2 | 3, color: string, none: boolean, lifted: boolean, dark: boolean): ViewStyle {
  if (level === 0 || none) return {};
  const [h, blur, op0] = (lifted ? LIFTED : LEVELS)[level];
  const op = dark ? Math.min(0.5, op0 * 2.5) : op0;
  if (Platform.OS === 'web') return { boxShadow: `0px ${h}px ${blur}px ${color}${Math.round(op * 255).toString(16).padStart(2, '0')}` } as ViewStyle;
  return { shadowColor: color, shadowOffset: { width: 0, height: h }, shadowOpacity: op, shadowRadius: blur / 2, elevation: level === 1 ? (lifted ? 4 : 1) : level === 2 ? 8 : 14 };
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** The colours an app may set on top of its mood (the creator's own palette). */
export type CustomColors = Partial<Record<'primary' | 'secondary' | 'bg' | 'surface' | 'surfaceAlt' | 'text' | 'textMuted' | 'border' | 'inverse' | 'onInverse' | 'danger' | 'success' | 'warning', string>>;

/**
 * The mood's palette with the creator's colours (#rrggbb) on top. Surfaces are taken as given; text, accent and
 * outline colours are moved toward black or white until they read on them (text 4.5:1, outlines 3:1), so a custom
 * palette keeps the kit's contrast in light and dark.
 */
function withColors(base: Palette, colors?: CustomColors): Palette {
  if (!colors) return base;
  const pick = (k: keyof CustomColors) => (typeof colors[k] === 'string' && HEX.test(colors[k] as string) ? (colors[k] as string) : undefined);
  const c: Palette = { ...base };
  const bg = pick('bg');
  const surface = pick('surface');
  if (bg) c.bg = bg;
  if (surface) c.surface = surface;
  else if (bg) c.surface = mixHex(bg, c.text, 0.05);
  c.surfaceAlt = pick('surfaceAlt') ?? (bg || surface ? mixHex(c.surface, c.text, 0.08) : c.surfaceAlt);
  if (bg || surface) c.hairline = mixHex(c.surface, c.text, 0.14);
  const backs = [c.bg, c.surface, c.surfaceAlt];
  // Body text aims higher than the 4.5 minimum, so text moved onto a new background is not left a mid grey.
  if (bg || surface || pick('text')) c.text = readableOn(pick('text') ?? c.text, backs, 7);
  c.textMuted = readableOn(pick('textMuted') ?? c.textMuted, backs, 4.5);
  c.border = readableOn(pick('border') ?? c.border, [c.bg, c.surface], 3);
  c.focus = readableOn(c.focus, [c.bg, c.surface], 3);
  for (const k of ['danger', 'success', 'warning'] as const) c[k] = readableOn(pick(k) ?? c[k], k === 'warning' ? [c.surfaceAlt] : [c.bg, c.surface], k === 'warning' ? 3 : 4.5);
  c.inverse = pick('inverse') ?? c.inverse;
  c.onInverse = readableOn(pick('onInverse') ?? c.onInverse, [c.inverse], 4.5);
  c.onDanger = [c.onDanger, c.bg, c.text].reduce((best, x) => (contrast(x, c.danger) > contrast(best, c.danger) ? x : best));
  const primary = pick('primary');
  if (primary) {
    c.primary = readableOn(primary, [c.bg, c.surface], 4.5);
    c.onPrimary = [c.onPrimary, c.bg, c.text].reduce((best, x) => (contrast(x, c.primary) > contrast(best, c.primary) ? x : best));
  } else if (bg || surface) c.primary = readableOn(c.primary, [c.bg, c.surface], 4.5);
  if (bg || surface) c.media = c.media.map((m) => ({ bg: m.bg, fg: readableOn(m.fg, [m.bg], 3) })) as Palette['media'];
  return c;
}

export type TokenOptions = {
  density?: Density;
  fontsLoaded: boolean;
  /** #rrggbb replacing the mood's primary (a design the user chose). */
  accent?: string;
  /** The creator's own colours on top of the mood. */
  colors?: CustomColors;
  /** Overrides of the mood's layout hint. */
  layout?: Partial<MoodLayout>;
};

export function buildTokens(moodKey: string, scheme: Scheme, { density, fontsLoaded, accent, colors, layout }: TokenOptions): Tokens {
  const key: MoodKey = isMoodKey(moodKey) ? moodKey : 'clean';
  const mood: Mood = MOODS[key];
  const custom = accent && HEX.test(accent) ? { ...colors, primary: accent } : colors;
  const base = withColors(mood[scheme], custom);
  // A second accent the creator named (a two-colour neon look, a brand pair) leads the chart colours after the first.
  const chart = chartPalette(base.primary, base.bg, base.surface, scheme === 'dark');
  const second = custom?.secondary && HEX.test(custom.secondary) ? readableOn(custom.secondary, [base.bg, base.surface], 3) : null;
  if (second) chart.splice(1, 1, second);
  const c = { ...base, secondary: second ?? chart[1] };
  const dens = density ?? mood.density;
  const k = mood.spaceScale * DENSITY_SCALE[dens];
  const s = {} as Record<SpaceStep, number>;
  (Object.keys(BASE_SPACE) as SpaceStep[]).forEach((n) => { s[n] = Math.round(BASE_SPACE[n] * k); });
  const noShadow = mood.surface === 'flat' || mood.surface === 'hairline';
  const lifted = mood.surface === 'lifted';
  const dark = scheme === 'dark';
  // One registered family per weight, drawn at its own weight ('normal'), so no platform fakes a bolder copy.
  const font = (w: Weight) => (fontsLoaded ? { fontFamily: FONT_FAMILY[w], fontWeight: 'normal' as const } : { fontWeight: w });
  const hw = mood.headingWeight;
  const role = (fontSize: number, lineHeight: number, w: Weight, letterSpacing?: number): TypeStyle => ({ fontSize, lineHeight, letterSpacing, ...font(w) });
  const ds = mood.displaySize;
  const ts = mood.titleSize;
  return {
    moodKey: key, mood, scheme, density: dens, c, s,
    r: { ...mood.radius, button: mood.button === 'pill' ? mood.radius.pill : mood.button === 'square' ? mood.radius.sm : mood.radius.md },
    elev: [{}, elevation(1, c.shadow, noShadow, lifted, dark), elevation(2, c.shadow, noShadow, lifted, dark), elevation(3, c.shadow, mood.surface === 'flat', lifted, dark)],
    cardElev: noShadow ? 0 : lifted ? 1 : 1,
    edge: mood.surface === 'flat' ? c.border : c.hairline,
    edgeWidth: mood.surface === 'flat' ? 2 : lifted ? 0 : 1,
    flat: mood.surface === 'flat',
    // Korean needs about 1.4-1.5x line height; body is 16/24.
    type: {
      display: role(ds, Math.round(ds * 1.25), hw, mood.tracking),
      title: role(ts, Math.round(ts * 1.4), hw, mood.tracking / 2),
      headline: role(16, 22, '600'),
      body: role(16, 24, '400'),
      sub: role(14, 20, '400'),
      label: role(14, 20, '600'),
      caption: role(12, 16, '400'),
    },
    font,
    fontsLoaded,
    rowPad: dens === 'compact' ? 10 : 14,
    gutter: dens === 'compact' ? 16 : 20,
    minTouch: MIN_TOUCH,
    bw: mood.surface === 'flat' ? 2 : 1,
    list: mood.list,
    layout: { ...mood.layout, ...layout },
    maxContent: 640,
    chart,
  };
}
