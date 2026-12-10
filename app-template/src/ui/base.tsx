// Shared bits for interactive parts: the keyboard focus ring.
import { useState } from 'react';
import { Platform, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTokens } from './context';

export function useInteract() {
  const t = useTokens();
  const [focused, setFocused] = useState(false);
  // Web draws a 3px ring in the mood's focus colour. Touch screens have no keyboard focus, so it matters for web and hardware keyboards only.
  const ring: ViewStyle = focused ? ({ outlineWidth: 3, outlineColor: t.c.focus, outlineOffset: 2, outlineStyle: 'solid' } as ViewStyle) : {};
  return {
    ring,
    focused,
    bind: { onFocus: () => setFocused(true), onBlur: () => setFocused(false) },
    pressed: (p: boolean) => p,
  };
}

/**
 * Safe-area insets for kit parts. A browser reports no insets, but the web preview shows the app inside a drawn
 * phone (status bar area and rounded corners), so on the web the top and bottom keep a phone-like minimum.
 */
export function useSafeInsets() {
  const ins = useSafeAreaInsets();
  if (Platform.OS !== 'web') return ins;
  return { ...ins, top: Math.max(ins.top, WEB_MIN_TOP), bottom: Math.max(ins.bottom, WEB_MIN_BOTTOM) };
}
const WEB_MIN_TOP = 36;
const WEB_MIN_BOTTOM = 16;
