// TOKEN API (frozen for batch one). Parts read ONLY this, through useTokens().
//   t.c.<colour>          semantic colours, see Palette in moods.ts
//   t.s.<step>            spacing: xs sm md lg xl xxl (already scaled by mood and density)
//   t.r.<step>            radius: sm md lg pill
//   t.elev[0..3]          shadow style: 0 none, 1 card / selected tab, 2 bottom bar / toast, 3 sheet / dialog. Flat moods: all empty.
//   t.cardElev            the level this mood uses for cards (0 = flat, draw a border instead)
//   t.type.<role>         display title headline body sub label caption -> { fontSize, lineHeight, fontWeight, letterSpacing? }
//   t.gutter              side padding of screens and rows (20; 16 when compact)
//   t.density             'compact' | 'comfortable';  t.rowPad = vertical padding inside rows and fields
//   t.minTouch            44, the smallest tappable size
//   t.bw                  border width for controls (2 in flat moods, 1 otherwise)
import { Platform, TextStyle, ViewStyle } from 'react-native';
import { MOODS, Mood, Palette } from './moods';

export type Scheme = 'light' | 'dark';
export type Density = 'compact' | 'comfortable';
export type SpaceStep = 'none' | 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'xxl';
export type ColorName = keyof Palette;
export type TypeRole = 'display' | 'title' | 'headline' | 'body' | 'sub' | 'label' | 'caption';
export type TypeStyle = { fontSize: number; lineHeight: number; fontWeight: TextStyle['fontWeight']; letterSpacing?: number };

export const MIN_TOUCH = 44;
const BASE_SPACE: Record<SpaceStep, number> = { none: 0, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };
const DENSITY_SCALE: Record<Density, number> = { comfortable: 1, compact: 0.75 };

export type Tokens = {
  moodKey: string;
  mood: Mood;
  scheme: Scheme;
  density: Density;
  c: Palette;
  s: Record<SpaceStep, number>;
  r: Mood['radius'];
  elev: [ViewStyle, ViewStyle, ViewStyle, ViewStyle];
  cardElev: 0 | 1 | 2 | 3;
  type: Record<TypeRole, TypeStyle>;
  rowPad: number;
  gutter: number;
  minTouch: number;
  bw: number;
  /** Max readable content width; screens centre their content at this width. */
  maxContent: number;
};

// Three shadow levels, soft and low. [offset y, blur, opacity]
const LEVELS: Record<1 | 2 | 3, [number, number, number]> = { 1: [1, 3, 0.08], 2: [-4, 16, 0.1], 3: [12, 32, 0.18] };

function elevation(level: 0 | 1 | 2 | 3, color: string, flat: boolean): ViewStyle {
  if (level === 0 || flat) return {};
  const [h, blur, op] = LEVELS[level];
  // web: #rrggbbaa (alpha appended to the mood's shadow colour); native: shadow* and elevation
  if (Platform.OS === 'web') return { boxShadow: `0px ${h}px ${blur}px ${color}${Math.round(op * 255).toString(16).padStart(2, '0')}` } as ViewStyle;
  return { shadowColor: color, shadowOffset: { width: 0, height: h }, shadowOpacity: op, shadowRadius: blur / 2, elevation: level === 1 ? 1 : level === 2 ? 6 : 12 };
}

export function buildTokens(moodKey: string, scheme: Scheme, density: Density): Tokens {
  const mood = MOODS[moodKey] ?? MOODS.clean;
  const c = mood[scheme];
  const k = mood.spaceScale * DENSITY_SCALE[density];
  const s = {} as Record<SpaceStep, number>;
  (Object.keys(BASE_SPACE) as SpaceStep[]).forEach((n) => { s[n] = Math.round(BASE_SPACE[n] * k); });
  const hw = mood.headingWeight;
  const flat = mood.elevation === 0;
  return {
    moodKey, mood, scheme, density, c, s, r: mood.radius,
    elev: [elevation(0, c.shadow, flat), elevation(1, c.shadow, flat), elevation(2, c.shadow, flat), elevation(3, c.shadow, flat)],
    cardElev: mood.elevation,
    // Korean needs about 1.5x line height; body is 16/24 as the generator guidelines require.
    type: {
      display: { fontSize: 30, lineHeight: 36, fontWeight: hw, letterSpacing: -0.4 },
      title: { fontSize: 20, lineHeight: 28, fontWeight: hw, letterSpacing: -0.2 },
      headline: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
      body: { fontSize: 16, lineHeight: 24, fontWeight: '400' },
      sub: { fontSize: 14, lineHeight: 20, fontWeight: '400' },
      label: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
      caption: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
    },
    rowPad: density === 'compact' ? 10 : 14,
    gutter: density === 'compact' ? 16 : 20,
    minTouch: MIN_TOUCH,
    bw: mood.elevation === 0 ? 2 : 1,
    maxContent: 640,
  };
}
