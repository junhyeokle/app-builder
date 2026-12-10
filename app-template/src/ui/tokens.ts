// TOKEN API. Parts read ONLY this, through useTokens().
//   t.c.<colour>          semantic colours, see Palette in moods.ts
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
import { Platform, TextStyle, ViewStyle } from 'react-native';
import { MOODS, Mood, MoodKey, MoodLayout, Palette, isMoodKey } from './moods';
import { contrast } from './contrast';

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
  c: Palette;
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
const mixHex = (a: string, b: string, k: number) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - k) + parseInt(b.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');

/** The mood's palette with a chosen accent colour (#rrggbb) as primary, moved toward the text colour until it reads (4.5:1) on bg and surface. */
function withAccent(c: Palette, accent?: string): Palette {
  if (!accent || !HEX.test(accent)) return c;
  let primary = accent;
  for (let k = 0.08; k <= 1 && Math.min(contrast(primary, c.bg), contrast(primary, c.surface)) < 4.5; k += 0.08) primary = mixHex(accent, c.text, k);
  const onPrimary = [c.onPrimary, c.bg, c.text].reduce((best, x) => (contrast(x, primary) > contrast(best, primary) ? x : best));
  return { ...c, primary, onPrimary };
}

export type TokenOptions = {
  density?: Density;
  fontsLoaded: boolean;
  /** #rrggbb replacing the mood's primary (a design the user chose). */
  accent?: string;
  /** Overrides of the mood's layout hint. */
  layout?: Partial<MoodLayout>;
};

export function buildTokens(moodKey: string, scheme: Scheme, { density, fontsLoaded, accent, layout }: TokenOptions): Tokens {
  const key: MoodKey = isMoodKey(moodKey) ? moodKey : 'clean';
  const mood: Mood = MOODS[key];
  const c = withAccent(mood[scheme], accent);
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
  };
}
