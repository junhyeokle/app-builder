// C: our own parts on plain React Native primitives, reading useTokens(). Behaviour/a11y modelled on
// WAI-ARIA button/textbox patterns and the rn-primitives / reusables sources (read, not copied).
import React, { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, TextInput, View, ViewStyle } from 'react-native';
import { useTokens } from '../tokens';

const MIN_TOUCH = 44;

function useFocusRing() {
  const t = useTokens();
  const [focused, setFocused] = useState(false);
  const ring: ViewStyle = focused ? { outlineWidth: 3, outlineColor: t.c.primary, outlineOffset: 2, outlineStyle: 'solid' } as ViewStyle : {};
  return { focused, ring, bind: { onFocus: () => setFocused(true), onBlur: () => setFocused(false) } };
}

export function Button({ label, onPress, variant = 'solid', disabled, loading, accessibilityLabel }: {
  label: string; onPress?: () => void; variant?: 'solid' | 'outline'; disabled?: boolean; loading?: boolean; accessibilityLabel?: string;
}) {
  const t = useTokens();
  const f = useFocusRing();
  const off = disabled || loading;
  const solid = variant === 'solid';
  return (
    <Pressable role="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled: !!off, busy: !!loading }}
      disabled={off} onPress={onPress} {...f.bind} hitSlop={8}
      style={({ pressed }) => [{
        minHeight: MIN_TOUCH, paddingHorizontal: t.sp(5), borderRadius: t.r.md, flexDirection: 'row', gap: t.sp(2), alignItems: 'center', justifyContent: 'center',
        backgroundColor: solid ? t.c.primary : 'transparent', borderWidth: solid ? 0 : t.borderWidth, borderColor: t.c.border,
        opacity: off ? 0.5 : pressed ? 0.8 : 1, transform: [{ scale: pressed ? 0.98 : 1 }],
      }, solid ? t.shadow : null, f.ring]}>
      {loading ? <ActivityIndicator size="small" color={solid ? t.c.onPrimary : t.c.primary} /> : null}
      <Text style={{ color: solid ? t.c.onPrimary : t.c.primary, fontWeight: t.headingWeight, fontSize: 15 }}>{label}</Text>
    </Pressable>
  );
}

export function TextField({ label, value, onChangeText, error, disabled, placeholder }: {
  label: string; value: string; onChangeText: (s: string) => void; error?: string; disabled?: boolean; placeholder?: string;
}) {
  const t = useTokens();
  const f = useFocusRing();
  const border = error ? '#DC2626' : f.focused ? t.c.primary : t.c.border;
  return (
    <View style={{ gap: t.sp(1), opacity: disabled ? 0.5 : 1 }}>
      <Text style={{ color: t.c.text, fontWeight: t.headingWeight, fontSize: 13 }}>{label}</Text>
      <TextInput value={value} onChangeText={onChangeText} editable={!disabled} placeholder={placeholder} placeholderTextColor={t.c.textMuted}
        accessibilityLabel={label} aria-invalid={!!error} {...f.bind}
        style={[{ minHeight: MIN_TOUCH, paddingHorizontal: t.sp(3), borderRadius: t.r.md, borderWidth: t.borderWidth, borderColor: border, backgroundColor: t.c.surface, color: t.c.text, fontSize: 16 }, f.ring]} />
      {error ? <Text accessibilityRole="alert" style={{ color: '#DC2626', fontSize: 12 }}>{error}</Text> : null}
    </View>
  );
}

export function Card({ title, body, children }: { title: string; body?: string; children?: React.ReactNode }) {
  const t = useTokens();
  return (
    <View style={[{ backgroundColor: t.c.surface, borderRadius: t.r.lg, borderWidth: t.borderWidth, borderColor: t.c.border, padding: t.sp(4), gap: t.sp(2) }, t.shadow]}>
      <Text accessibilityRole="header" style={{ color: t.c.text, fontSize: 18, fontWeight: t.headingWeight }}>{title}</Text>
      {body ? <Text style={{ color: t.c.textMuted }}>{body}</Text> : null}
      {children}
    </View>
  );
}

export function ListRow({ title, subtitle, right, onPress }: { title: string; subtitle?: string; right?: string; onPress?: () => void }) {
  const t = useTokens();
  const f = useFocusRing();
  return (
    <Pressable role="button" onPress={onPress} {...f.bind}
      style={({ pressed }) => [{ minHeight: 56, paddingHorizontal: t.sp(4), paddingVertical: t.sp(2), flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: pressed ? t.c.accent : t.c.surface, borderBottomWidth: 1, borderColor: t.c.border }, f.ring]}>
      <View style={{ gap: 2, flexShrink: 1 }}>
        <Text style={{ color: t.c.text, fontWeight: t.headingWeight }}>{title}</Text>
        {subtitle ? <Text style={{ color: t.c.textMuted, fontSize: 13 }}>{subtitle}</Text> : null}
      </View>
      {right ? <Text style={{ color: t.c.textMuted }}>{right}</Text> : null}
    </Pressable>
  );
}
