import React from 'react';
import { Platform, Text as RNText, TextStyle } from 'react-native';
import { useTokens } from './context';
import type { TypeRole } from './tokens';

export type TextColor = 'text' | 'textMuted' | 'primary' | 'danger' | 'success' | 'onPrimary' | 'onDanger' | 'inverse' | 'onInverse' | 'inverseSurface';

export type TextProps = {
  children: React.ReactNode;
  /** Type scale step. @default "body" */
  variant?: TypeRole;
  /** Only colours that keep 4.5:1 on their usual background. inverse = page colour (on a dark chip); onInverse = text on an inverse surface. @default "text" */
  color?: TextColor;
  /** Overrides the weight of the variant. */
  weight?: 'regular' | 'semibold' | 'bold' | 'heavy';
  /** Number of lines before cutting with an ellipsis. Leave empty to wrap fully (the default for Korean text). */
  lines?: number;
  align?: 'left' | 'center' | 'right';
  /** Marks a heading for screen readers. */
  heading?: boolean;
  /** Digits of equal width, for prices and counts that line up. @default false */
  numeric?: boolean;
  /** Draw a line through (a done task, an old price). @default false */
  strike?: boolean;
};

const WEIGHT = { regular: '400', semibold: '600', bold: '700', heavy: '800' } as const;
// Korean: keep syllable groups together on web; a word is broken only when it is wider than the whole line
// ('break-word', not 'anywhere': 'anywhere' let rows squeeze text until words split mid-word). Ignored on native.
const webWrap = Platform.OS === 'web' ? ({ wordBreak: 'keep-all', overflowWrap: 'break-word' } as TextStyle) : null;

export function Text({ children, variant = 'body', color = 'text', weight, lines, align, heading, numeric, strike }: TextProps) {
  const t = useTokens();
  const ty = t.type[variant];
  const col = color === 'inverse' ? t.c.bg : color === 'inverseSurface' ? t.c.inverse : t.c[color];
  const f = weight ? t.font(WEIGHT[weight]) : { fontFamily: ty.fontFamily, fontWeight: ty.fontWeight };
  return (
    <RNText
      numberOfLines={lines}
      ellipsizeMode={lines ? 'tail' : undefined}
      accessibilityRole={heading ? 'header' : undefined}
      maxFontSizeMultiplier={1.6}
      style={[{ fontSize: ty.fontSize, lineHeight: ty.lineHeight, ...f, color: col, textAlign: align, flexShrink: 1, letterSpacing: ty.letterSpacing, fontVariant: numeric ? ['tabular-nums'] : undefined, textDecorationLine: strike ? 'line-through' : undefined }, webWrap]}
    >
      {children}
    </RNText>
  );
}
