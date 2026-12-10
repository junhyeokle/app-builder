import React from 'react';
import { Platform, Text as RNText, TextStyle } from 'react-native';
import { useTokens } from './TokenProvider';
import type { TypeRole } from './tokens';

export type TextColor = 'text' | 'textMuted' | 'primary' | 'danger' | 'onPrimary' | 'onDanger' | 'inverse' | 'onInverse' | 'inverseSurface';

export type TextProps = {
  children: React.ReactNode;
  /** Type scale step. @default "body" */
  variant?: TypeRole;
  /** Only colours that keep 4.5:1 on their usual background. @default "text" */
  color?: TextColor;
  /** Overrides the weight of the variant. */
  weight?: 'regular' | 'semibold' | 'bold';
  /** Number of lines before cutting with an ellipsis. Leave empty to wrap fully (the default for Korean text). */
  lines?: number;
  align?: 'left' | 'center' | 'right';
  /** Marks a heading for screen readers. */
  heading?: boolean;
  /** Digits of equal width, for prices and counts that line up. @default false */
  numeric?: boolean;
};

const WEIGHT = { regular: '400', semibold: '600', bold: '700' } as const;
// Korean: keep syllable groups together on web; fall back to breaking inside a too-long word. Ignored on native.
const webWrap = Platform.OS === 'web' ? ({ wordBreak: 'keep-all', overflowWrap: 'anywhere' } as TextStyle) : null;

export function Text({ children, variant = 'body', color = 'text', weight, lines, align, heading, numeric }: TextProps) {
  const t = useTokens();
  const ty = t.type[variant];
  const col = color === 'inverse' ? t.c.bg : color === 'inverseSurface' ? t.c.inverse : t.c[color];
  return (
    <RNText
      numberOfLines={lines}
      ellipsizeMode={lines ? 'tail' : undefined}
      accessibilityRole={heading ? 'header' : undefined}
      maxFontSizeMultiplier={1.6}
      style={[{ fontSize: ty.fontSize, lineHeight: ty.lineHeight, fontWeight: weight ? WEIGHT[weight] : ty.fontWeight, color: col, textAlign: align, flexShrink: 1, letterSpacing: ty.letterSpacing, fontVariant: numeric ? ['tabular-nums'] : undefined }, webWrap]}
    >
      {children}
    </RNText>
  );
}
