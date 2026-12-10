// (a) Button + TextInput adapted from react-native-paper (MIT). Paper has its own MD3 theme; we map tokens INTO it.
import React, { useMemo } from 'react';
import { MD3LightTheme, MD3DarkTheme, PaperProvider, Button as PButton, TextInput as PInput } from 'react-native-paper';
import { useTokens } from './tokens';

export function PaperBridge({ children }: { children: React.ReactNode }) {
  const t = useTokens();
  const theme = useMemo(() => {
    const base = t.scheme === 'dark' ? MD3DarkTheme : MD3LightTheme;
    return { ...base, roundness: t.r.md / 5, // MD3 Button radius = roundness*5 ; other parts use other multipliers
      colors: { ...base.colors, primary: t.c.primary, onPrimary: t.c.onPrimary, background: t.c.bg, surface: t.c.surface,
        onSurface: t.c.text, onSurfaceVariant: t.c.textMuted, outline: t.c.border, secondaryContainer: t.c.accent, onSecondaryContainer: t.c.text } };
  }, [t]);
  return <PaperProvider theme={theme}>{children}</PaperProvider>;
}

export function Button({ label, onPress, mode = 'contained' }: { label: string; onPress?: () => void; mode?: 'contained' | 'outlined' }) {
  const t = useTokens();
  return (
    <PButton mode={mode} onPress={onPress} style={[{ borderRadius: t.r.md, borderColor: t.c.border, borderWidth: mode === 'outlined' ? t.borderWidth : 0 }, mode === 'contained' ? t.shadow : null]}
      contentStyle={{ paddingVertical: t.sp(1) }} labelStyle={{ fontWeight: t.headingWeight, letterSpacing: 0 }}>{label}</PButton>
  );
}

export function TextField({ label, value, onChangeText }: { label: string; value: string; onChangeText: (s: string) => void }) {
  const t = useTokens();
  return (
    <PInput mode="outlined" label={label} value={value} onChangeText={onChangeText}
      outlineStyle={{ borderRadius: t.r.md, borderWidth: t.borderWidth }} outlineColor={t.c.border} activeOutlineColor={t.c.primary}
      style={{ backgroundColor: t.c.surface }} contentStyle={{ paddingVertical: t.sp(0.5) }} />
  );
}

// A (extra parts): Paper Card and List.Item
import { Card as PCard, List as PList, Text as PText } from 'react-native-paper';
export function Card({ title, body }: { title: string; body?: string }) {
  const t = useTokens();
  return (
    <PCard mode="outlined" style={[{ borderRadius: t.r.lg, borderColor: t.c.border, borderWidth: t.borderWidth, backgroundColor: t.c.surface }, t.shadow]}>
      <PCard.Content style={{ gap: t.sp(2) }}>
        <PText variant="titleMedium" style={{ fontWeight: t.headingWeight }}>{title}</PText>
        {body ? <PText variant="bodyMedium">{body}</PText> : null}
      </PCard.Content>
    </PCard>
  );
}
export function ListRow({ title, subtitle, right, onPress }: { title: string; subtitle?: string; right?: string; onPress?: () => void }) {
  const t = useTokens();
  return <PList.Item title={title} description={subtitle} onPress={onPress} right={right ? () => <PText style={{ alignSelf: 'center' }}>{right}</PText> : undefined}
    titleStyle={{ fontWeight: t.headingWeight }} style={{ backgroundColor: t.c.surface, borderBottomWidth: 1, borderColor: t.c.border, paddingHorizontal: t.sp(2) }} />;
}
