// One token backbone: a "mood" = colours (light+dark), radius, spacing density, elevation, heading weight.
import React, { createContext, useContext, useEffect, useMemo } from 'react';
import { Uniwind } from 'uniwind';
import { Platform, ViewStyle } from 'react-native';

export type Palette = {
  bg: string; surface: string; text: string; textMuted: string;
  primary: string; onPrimary: string; border: string; accent: string;
};
export type Mood = {
  name: string;
  light: Palette; dark: Palette;
  radius: { sm: number; md: number; lg: number; pill: number };
  space: number; // density unit in px; spacing = space * n
  elevation: 0 | 1 | 2 | 3; // 0 = flat with border
  headingWeight: '400' | '600' | '800' | '900';
};

export const MOODS: Record<string, Mood> = {
  cozy: {
    name: 'Cozy',
    light: { bg: '#FFF7ED', surface: '#FFFFFF', text: '#3B2412', textMuted: '#8A6A50', primary: '#F97316', onPrimary: '#FFFFFF', border: '#F3DCC4', accent: '#FDBA74' },
    dark: { bg: '#1F1510', surface: '#2D2018', text: '#FDEBD8', textMuted: '#C9A98C', primary: '#FB923C', onPrimary: '#2A1405', border: '#4A3426', accent: '#9A5A24' },
    radius: { sm: 12, md: 20, lg: 28, pill: 999 }, space: 6, elevation: 3, headingWeight: '800',
  },
  clean: {
    name: 'Clean',
    light: { bg: '#F5F7FA', surface: '#FFFFFF', text: '#111827', textMuted: '#6B7280', primary: '#2563EB', onPrimary: '#FFFFFF', border: '#E5E7EB', accent: '#BFDBFE' },
    dark: { bg: '#0B1220', surface: '#141C2E', text: '#F3F4F6', textMuted: '#9CA3AF', primary: '#60A5FA', onPrimary: '#06122B', border: '#26324A', accent: '#1E3A8A' },
    radius: { sm: 6, md: 8, lg: 12, pill: 999 }, space: 4, elevation: 1, headingWeight: '600',
  },
  sharp: {
    name: 'Sharp',
    light: { bg: '#F2F2EC', surface: '#FFFFFF', text: '#0A0A0A', textMuted: '#52525B', primary: '#15803D', onPrimary: '#FFFFFF', border: '#0A0A0A', accent: '#BBF7D0' },
    dark: { bg: '#0A0A0A', surface: '#111111', text: '#F4F4F5', textMuted: '#A1A1AA', primary: '#4ADE80', onPrimary: '#032B10', border: '#F4F4F5', accent: '#14532D' },
    radius: { sm: 0, md: 0, lg: 0, pill: 0 }, space: 3, elevation: 0, headingWeight: '900',
  },
};

export type Tokens = {
  mood: Mood; scheme: 'light' | 'dark'; c: Palette;
  r: Mood['radius']; sp: (n: number) => number; headingWeight: Mood['headingWeight'];
  shadow: ViewStyle; borderWidth: number;
};

const Ctx = createContext<Tokens | null>(null);

export function shadowFor(level: number, color: string): ViewStyle {
  if (level === 0) return {};
  const h = level * 3, blur = level * 6, op = 0.06 + level * 0.04;
  return Platform.select<ViewStyle>({
    web: { boxShadow: `0px ${h}px ${blur}px rgba(0,0,0,${op})` } as ViewStyle,
    default: { shadowColor: color, shadowOffset: { width: 0, height: h }, shadowOpacity: op, shadowRadius: blur, elevation: level * 2 },
  })!;
}

export function TokenProvider({ moodKey, scheme, children }: { moodKey: string; scheme: 'light' | 'dark'; children: React.ReactNode }) {
  const value = useMemo<Tokens>(() => {
    const mood = MOODS[moodKey] ?? MOODS.clean;
    const c = mood[scheme];
    return { mood, scheme, c, r: mood.radius, sp: (n) => mood.space * n, headingWeight: mood.headingWeight,
      shadow: shadowFor(mood.elevation, '#000'), borderWidth: mood.elevation === 0 ? 2 : 1 };
  }, [moodKey, scheme]);
  // B: push the same tokens into Tailwind CSS variables so class-string parts (reusables) follow the mood.
  useEffect(() => {
    for (const sch of ['light', 'dark'] as const) {
      const c = value.mood[sch]; const r = value.mood.radius;
      Uniwind.updateCSSVariables(sch, {
        '--color-background': c.bg, '--color-foreground': c.text, '--color-card': c.surface, '--color-card-foreground': c.text,
        '--color-primary': c.primary, '--color-primary-foreground': c.onPrimary, '--color-secondary': c.accent, '--color-secondary-foreground': c.text,
        '--color-muted': c.accent, '--color-muted-foreground': c.textMuted, '--color-accent': c.accent, '--color-accent-foreground': c.text,
        '--color-border': c.border, '--color-input': c.border, '--color-ring': c.primary,
        '--radius-md': r.md, '--radius-xl': r.lg, '--spacing': value.mood.space,
      });
    }
    Uniwind.setTheme(scheme);
  }, [value, scheme]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const useTokens = () => { const t = useContext(Ctx); if (!t) throw new Error('no TokenProvider'); return t; };
