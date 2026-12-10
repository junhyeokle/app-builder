import React, { useEffect, useMemo, useState } from 'react';
import { TokensContext as Ctx } from './context';
import { useColorScheme, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { MD3DarkTheme, MD3LightTheme, PaperProvider } from './paper';
import { useFonts } from 'expo-font';
import { buildTokens, CustomColors, Density, Scheme, Tokens, Weight } from './tokens';
import type { MoodLayout } from './moods';
import { MOODS, isMoodKey } from './moods';
import { FONT_FILES } from './fonts';
import { ToastProvider } from './Overlays';

export { useTokens } from './context';

export type TokenProviderProps = {
  /** Mood key from MOODS, e.g. "cozy". */
  mood: string;
  /** "auto" follows the phone's setting; the mood's preferredScheme wins in auto when it has one. @default "auto" */
  scheme?: Scheme | 'auto';
  /** Leave empty for the mood's own density. */
  density?: Density;
  /** Height of a pinned bottom bar, so toasts appear above it. @default 0 */
  toastOffset?: number;
  /** #rrggbb that replaces the mood's accent colour; only when the user chose one. Darkened automatically until it is readable. */
  accent?: string;
  /** The creator's own palette on top of the mood, only when they described colours the mood does not have (brand colours, neon, pastel): any of primary, secondary (a second accent), bg, surface, surfaceAlt, text, textMuted, border, inverse, onInverse, danger, success, warning as #rrggbb. Text and accent are corrected until they read. */
  colors?: CustomColors;
  /** Overrides of the mood's layout hint, only when the user chose them: { header?, collection?, emphasis? }. */
  layout?: Partial<MoodLayout>;
  children: React.ReactNode;
};

// The font loads in the background; if it fails or takes longer than this, the system font is used.
const FONT_WAIT_MS = 1500;

/**
 * Wrap the whole app once (in src/app/_layout.tsx). Gives every kit part its tokens, loads the kit font,
 * themes the react-native-paper parts from the same tokens, and hosts toasts, dialogs and menus.
 */
export function TokenProvider({ mood, scheme = 'auto', density, toastOffset = 0, accent, colors, layout, children }: TokenProviderProps) {
  const device = useColorScheme();
  const [loaded, error] = useFonts(FONT_FILES);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setWaited(true), FONT_WAIT_MS);
    return () => clearTimeout(id);
  }, []);
  const preferred = isMoodKey(mood) ? (MOODS[mood] as { preferredScheme?: Scheme }).preferredScheme : undefined;
  const resolved: Scheme = scheme === 'auto' ? preferred ?? (device === 'dark' ? 'dark' : 'light') : scheme;
  const fontsOk = loaded && !error;
  const layoutKey = JSON.stringify(layout ?? {});
  const colorsKey = JSON.stringify(colors ?? null);
  const t = useMemo(() => buildTokens(mood, resolved, { density, fontsLoaded: fontsOk, accent, colors: JSON.parse(colorsKey) ?? undefined, layout: JSON.parse(layoutKey) }), [mood, resolved, density, fontsOk, accent, colorsKey, layoutKey]);
  const paper = useMemo(() => paperTheme(t), [t]);
  const ready = loaded || !!error || waited;
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: t.c.bg }}>
      <Ctx.Provider value={t}>
        <PaperProvider theme={paper}>
          <ToastProvider bottomOffset={toastOffset}>
            {ready ? children : <View style={{ flex: 1, backgroundColor: t.c.bg }} />}
          </ToastProvider>
        </PaperProvider>
      </Ctx.Provider>
    </GestureHandlerRootView>
  );
}


/** react-native-paper theme from the tokens, so Paper-based parts follow the mood. */
function paperTheme(t: Tokens) {
  const base = t.scheme === 'dark' ? MD3DarkTheme : MD3LightTheme;
  const hw = t.mood.headingWeight;
  const weightOf: Record<string, Weight> = {
    displayLarge: hw, displayMedium: hw, displaySmall: hw, headlineLarge: hw, headlineMedium: hw, headlineSmall: hw, titleLarge: hw,
    titleMedium: '600', titleSmall: '600', labelLarge: '600', labelMedium: '600', labelSmall: '600',
  };
  // Paper's own type scale, with the kit font and the mood's heading weight.
  const fonts = Object.fromEntries(
    Object.entries(base.fonts).map(([k, v]) => [k, typeof v === 'object' && v && 'fontSize' in v ? { ...v, ...t.font(weightOf[k] ?? '400') } : v]),
  ) as typeof base.fonts;
  return {
    ...base,
    dark: t.scheme === 'dark',
    // MD3 multiplies roundness per component (buttons x5, cards x3); kit wrappers set radii directly where it matters.
    roundness: Math.max(0, t.r.md / 4),
    fonts,
    colors: {
      ...base.colors,
      primary: t.c.primary, onPrimary: t.c.onPrimary,
      primaryContainer: t.c.media[0].bg, onPrimaryContainer: t.c.text,
      secondary: t.c.text, onSecondary: t.c.bg,
      secondaryContainer: t.c.surfaceAlt, onSecondaryContainer: t.c.text,
      tertiary: t.c.primary, onTertiary: t.c.onPrimary,
      tertiaryContainer: t.c.surfaceAlt, onTertiaryContainer: t.c.text,
      background: t.c.bg, onBackground: t.c.text,
      surface: t.c.surface, onSurface: t.c.text,
      surfaceVariant: t.c.surfaceAlt, onSurfaceVariant: t.c.textMuted,
      surfaceDisabled: t.c.surfaceAlt, onSurfaceDisabled: t.c.textMuted,
      outline: t.c.border, outlineVariant: t.c.hairline,
      error: t.c.danger, onError: t.c.onDanger, errorContainer: t.c.surfaceAlt, onErrorContainer: t.c.danger,
      inverseSurface: t.c.inverse, inverseOnSurface: t.c.onInverse, inversePrimary: t.c.primary,
      backdrop: t.c.overlay, shadow: t.c.shadow, scrim: t.c.overlay,
      elevation: { level0: 'transparent', level1: t.c.surface, level2: t.c.surface, level3: t.c.surface, level4: t.c.surface, level5: t.c.surface },
    },
  };
}
