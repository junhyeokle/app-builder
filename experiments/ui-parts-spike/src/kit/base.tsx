// Shared bits for interactive parts: focus ring and the "show this state in the gallery" switch.
import { useState } from 'react';
import { ViewStyle } from 'react-native';
import { useForceState, useTokens } from './TokenProvider';

export function useInteract() {
  const t = useTokens();
  const force = useForceState();
  const [focused, setFocused] = useState(false);
  const on = focused || !!force.focused;
  // Web draws a 3px ring in the mood's focus colour. Native has no keyboard focus on touch screens, so the ring only matters for web / hardware keyboards.
  const ring: ViewStyle = on ? ({ outlineWidth: 3, outlineColor: t.c.focus, outlineOffset: 2, outlineStyle: 'solid' } as ViewStyle) : {};
  return {
    ring,
    focused: on,
    bind: { onFocus: () => setFocused(true), onBlur: () => setFocused(false) },
    pressed: (p: boolean) => p || !!force.pressed,
  };
}
