// MOOD DATA: the only file under src/kit that may contain colour literals.
// A mood is one object. To add a mood, add one entry to MOODS (both schemes) and run `node scripts/kit-check.mjs`.
export type Palette = {
  bg: string; surface: string; surfaceAlt: string;
  text: string; textMuted: string;
  primary: string; onPrimary: string;
  danger: string; onDanger: string;
  success: string; warning: string;
  /** Outline of controls (inputs, switches, tags). Must reach 3:1 on bg and surface. */
  border: string;
  /** Decorative separators and card edges. No contrast requirement. */
  hairline: string;
  focus: string;
  /** Scrim behind dialogs and sheets. */
  overlay: string;
  /** Shadow colour. */
  shadow: string;
};

export type Mood = {
  name: string;
  light: Palette;
  dark: Palette;
  radius: { sm: number; md: number; lg: number; pill: number };
  /** Multiplier on the spacing scale (before density). */
  spaceScale: number;
  /** 0 = flat: cards get a 2px border instead of a shadow. */
  elevation: 0 | 1 | 2 | 3;
  headingWeight: '400' | '600' | '700' | '800' | '900';
};

export const MOODS: Record<string, Mood> = {
  cozy: {
    name: '포근',
    light: {
      bg: '#FFF7ED', surface: '#FFFFFF', surfaceAlt: '#FCEBD6',
      text: '#3B2412', textMuted: '#74543C',
      primary: '#C2410C', onPrimary: '#FFFFFF',
      danger: '#B91C1C', onDanger: '#FFFFFF', success: '#15803D', warning: '#B45309',
      border: '#A47B5E', hairline: '#F0D9BF', focus: '#1D4ED8',
      overlay: 'rgba(30,15,5,0.5)', shadow: '#3B2412',
    },
    dark: {
      bg: '#1F1510', surface: '#2D2018', surfaceAlt: '#3A2A20',
      text: '#FDEBD8', textMuted: '#CDAE92',
      primary: '#FB923C', onPrimary: '#2A1405',
      danger: '#F87171', onDanger: '#2A0606', success: '#4ADE80', warning: '#FBBF24',
      border: '#8F705A', hairline: '#4A3426', focus: '#93C5FD',
      overlay: 'rgba(0,0,0,0.6)', shadow: '#000000',
    },
    radius: { sm: 12, md: 20, lg: 28, pill: 999 }, spaceScale: 1.25, elevation: 3, headingWeight: '800',
  },
  clean: {
    name: '깔끔',
    light: {
      bg: '#F5F7FA', surface: '#FFFFFF', surfaceAlt: '#E8EDF5',
      text: '#111827', textMuted: '#5B6472',
      primary: '#2563EB', onPrimary: '#FFFFFF',
      danger: '#B91C1C', onDanger: '#FFFFFF', success: '#15803D', warning: '#B45309',
      border: '#858EA0', hairline: '#E1E5EC', focus: '#7C3AED',
      overlay: 'rgba(10,15,30,0.5)', shadow: '#0B1220',
    },
    dark: {
      bg: '#0B1220', surface: '#141C2E', surfaceAlt: '#1E2840',
      text: '#F3F4F6', textMuted: '#A3ACBD',
      primary: '#60A5FA', onPrimary: '#06122B',
      danger: '#F87171', onDanger: '#2A0606', success: '#4ADE80', warning: '#FBBF24',
      border: '#68738A', hairline: '#26324A', focus: '#C4B5FD',
      overlay: 'rgba(0,0,0,0.6)', shadow: '#000000',
    },
    radius: { sm: 6, md: 8, lg: 12, pill: 999 }, spaceScale: 1, elevation: 1, headingWeight: '700',
  },
  sharp: {
    name: '또렷',
    light: {
      bg: '#F2F2EC', surface: '#FFFFFF', surfaceAlt: '#E4E4DA',
      text: '#0A0A0A', textMuted: '#52525B',
      primary: '#137A38', onPrimary: '#FFFFFF',
      danger: '#B91C1C', onDanger: '#FFFFFF', success: '#137A38', warning: '#B45309',
      border: '#0A0A0A', hairline: '#0A0A0A', focus: '#1D4ED8',
      overlay: 'rgba(0,0,0,0.55)', shadow: '#000000',
    },
    dark: {
      bg: '#0A0A0A', surface: '#111111', surfaceAlt: '#1D1D1D',
      text: '#F4F4F5', textMuted: '#A1A1AA',
      primary: '#4ADE80', onPrimary: '#032B10',
      danger: '#F87171', onDanger: '#2A0606', success: '#4ADE80', warning: '#FBBF24',
      border: '#F4F4F5', hairline: '#F4F4F5', focus: '#93C5FD',
      overlay: 'rgba(0,0,0,0.7)', shadow: '#000000',
    },
    radius: { sm: 0, md: 0, lg: 0, pill: 0 }, spaceScale: 0.875, elevation: 0, headingWeight: '900',
  },
};
