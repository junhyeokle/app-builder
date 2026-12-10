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
  /** Emphasis surface (one per screen, e.g. a featured card) and the text on it. Text on it reaches 4.5:1. */
  inverse: string; onInverse: string;
  /** Four soft tints for picture slots with no photo: bg is a pale block, fg the line drawing on it. Decorative. */
  media: [MediaTint, MediaTint, MediaTint, MediaTint];
};
export type MediaTint = { bg: string; fg: string };

export type Mood = {
  name: string;
  light: Palette;
  dark: Palette;
  radius: { sm: number; md: number; lg: number; pill: number };
  /** Multiplier on the spacing scale (before density). */
  spaceScale: number;
  /** Level of the card shadow (see tokens.ts). 0 = flat: no shadows anywhere, edges are drawn as lines. */
  elevation: 0 | 1 | 2 | 3;
  headingWeight: '400' | '600' | '700' | '800' | '900';
};

export const MOODS: Record<string, Mood> = {
  // cozy: warm neutrals, one terracotta accent
  cozy: {
    name: '포근',
    light: {
      bg: '#FAF6F0', surface: '#FFFFFF', surfaceAlt: '#F1EAE0',
      text: '#2B2118', textMuted: '#6B5E52',
      primary: '#B4532A', onPrimary: '#FFFFFF',
      danger: '#B91C1C', onDanger: '#FFFFFF', success: '#15803D', warning: '#B45309',
      border: '#8F7F70', hairline: '#E9E0D3', focus: '#1D4ED8',
      overlay: 'rgba(30,20,10,0.5)', shadow: '#3B2412',
      inverse: '#2B1B12', onInverse: '#FBEFE0',
      media: [{ bg: '#F4E2D2', fg: '#A8603C' }, { bg: '#F5E8C8', fg: '#94701A' }, { bg: '#E5EBD6', fg: '#5F7A3C' }, { bg: '#EDDFE1', fg: '#9A5668' }],
    },
    dark: {
      bg: '#17120E', surface: '#211A15', surfaceAlt: '#2C241D',
      text: '#F5EADD', textMuted: '#BBA999',
      primary: '#E8895A', onPrimary: '#2A1405',
      danger: '#F87171', onDanger: '#2A0606', success: '#4ADE80', warning: '#FBBF24',
      border: '#8A7767', hairline: '#352B23', focus: '#93C5FD',
      overlay: 'rgba(0,0,0,0.6)', shadow: '#000000',
      inverse: '#3A2A20', onInverse: '#FBEFE0',
      media: [{ bg: '#3B2B20', fg: '#D79A74' }, { bg: '#3A3220', fg: '#D1AE5A' }, { bg: '#2B3324', fg: '#9DB87A' }, { bg: '#3A2A2E', fg: '#CF8D9E' }],
    },
    radius: { sm: 8, md: 14, lg: 20, pill: 999 }, spaceScale: 1, elevation: 1, headingWeight: '700',
  },
  // clean: cool neutrals, one blue accent
  clean: {
    name: '깔끔',
    light: {
      bg: '#F6F7F9', surface: '#FFFFFF', surfaceAlt: '#EBEEF3',
      text: '#0F172A', textMuted: '#586175',
      primary: '#2D5BE3', onPrimary: '#FFFFFF',
      danger: '#B91C1C', onDanger: '#FFFFFF', success: '#15803D', warning: '#B45309',
      border: '#7C8599', hairline: '#E3E7ED', focus: '#7C3AED',
      overlay: 'rgba(10,15,30,0.5)', shadow: '#0B1220',
      inverse: '#0F172A', onInverse: '#F1F5F9',
      media: [{ bg: '#E3EBFB', fg: '#4768C9' }, { bg: '#DFF1EC', fg: '#2F8470' }, { bg: '#FBEBD9', fg: '#B26A1F' }, { bg: '#EBE4F6', fg: '#7A5BB8' }],
    },
    dark: {
      bg: '#0C111B', surface: '#141B28', surfaceAlt: '#1E2736',
      text: '#F1F5F9', textMuted: '#9AA5B8',
      primary: '#7AA2FF', onPrimary: '#0A1530',
      danger: '#F87171', onDanger: '#2A0606', success: '#4ADE80', warning: '#FBBF24',
      border: '#66728A', hairline: '#232D3F', focus: '#C4B5FD',
      overlay: 'rgba(0,0,0,0.6)', shadow: '#000000',
      inverse: '#22304D', onInverse: '#F1F5F9',
      media: [{ bg: '#1F2C48', fg: '#8FB0FF' }, { bg: '#1B3430', fg: '#6CC6AE' }, { bg: '#3A2D1D', fg: '#E1A15B' }, { bg: '#2C2642', fg: '#B49BEA' }],
    },
    radius: { sm: 6, md: 10, lg: 14, pill: 999 }, spaceScale: 1, elevation: 1, headingWeight: '700',
  },
  // sharp: paper and ink, outlines instead of shadows, one green accent
  sharp: {
    name: '또렷',
    light: {
      bg: '#F4F4EF', surface: '#FFFFFF', surfaceAlt: '#E7E7DF',
      text: '#0A0A0A', textMuted: '#52525B',
      primary: '#137A38', onPrimary: '#FFFFFF',
      danger: '#B91C1C', onDanger: '#FFFFFF', success: '#137A38', warning: '#B45309',
      border: '#0A0A0A', hairline: '#0A0A0A', focus: '#1D4ED8',
      overlay: 'rgba(0,0,0,0.55)', shadow: '#000000',
      inverse: '#0A0A0A', onInverse: '#F4F4EF',
      media: [{ bg: '#E1EBD9', fg: '#137A38' }, { bg: '#F5E6A8', fg: '#7A5A00' }, { bg: '#DDE6F2', fg: '#1F4E8C' }, { bg: '#F2D9D3', fg: '#A12B1B' }],
    },
    dark: {
      bg: '#0A0A0A', surface: '#111111', surfaceAlt: '#1D1D1D',
      text: '#F4F4F5', textMuted: '#A1A1AA',
      primary: '#4ADE80', onPrimary: '#032B10',
      danger: '#F87171', onDanger: '#2A0606', success: '#4ADE80', warning: '#FBBF24',
      border: '#F4F4F5', hairline: '#F4F4F5', focus: '#93C5FD',
      overlay: 'rgba(0,0,0,0.7)', shadow: '#000000',
      inverse: '#F4F4F5', onInverse: '#0A0A0A',
      media: [{ bg: '#17301F', fg: '#4ADE80' }, { bg: '#332B0E', fg: '#E8C547' }, { bg: '#142640', fg: '#7FB0F0' }, { bg: '#3B1B16', fg: '#F08C7C' }],
    },
    radius: { sm: 0, md: 0, lg: 0, pill: 0 }, spaceScale: 1, elevation: 0, headingWeight: '800',
  },
};
