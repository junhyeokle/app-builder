import React, { useState } from 'react';
import { Platform, Pressable, ScrollView, TextInput, TextStyle, View } from 'react-native';
import { AlertCircle, Eye, EyeOff, Minus, Plus } from 'lucide-react-native';
import { useTokens } from './TokenProvider';
import { useInteract } from './base';
import { Text } from './Text';
import { IconButton } from './Buttons';
import type { LucideIcon } from 'lucide-react-native';

export type TextFieldProps = {
  /** Always visible above the field. A placeholder is not a label. */
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  /** Grey hint under the field. */
  helper?: string;
  /** Plain-Korean fix instruction. Replaces the helper and turns the field red, with an icon (never colour alone). */
  error?: string;
  /** Adds a red * to the label. @default false */
  required?: boolean;
  /** Several lines. @default false */
  multiline?: boolean;
  /** Password field with a show/hide button. @default false */
  secure?: boolean;
  disabled?: boolean;
  keyboardType?: 'default' | 'number-pad' | 'phone-pad' | 'email-address' | 'decimal-pad';
  maxLength?: number;
  onSubmitEditing?: () => void;
};

export function TextField({ label, value, onChangeText, placeholder, helper, error, required, multiline, secure, disabled, keyboardType, maxLength, onSubmitEditing }: TextFieldProps) {
  const t = useTokens();
  const x = useInteract();
  const [shown, setShown] = useState(false);
  const field: TextStyle = {
    flex: 1, minHeight: multiline ? 112 : t.density === 'compact' ? t.minTouch : 48, color: t.c.text, fontSize: t.type.body.fontSize,
    paddingHorizontal: t.s.md, paddingVertical: multiline ? t.s.md : t.s.sm, textAlignVertical: multiline ? 'top' : 'center',
    ...(Platform.OS === 'web' ? ({ outlineWidth: 0 } as TextStyle) : null),
  };
  return (
    <View style={{ gap: t.s.xs }}>
      <View style={{ flexDirection: 'row', gap: t.s.xs }}>
        <Text variant="label">{label}</Text>
        {required ? <Text variant="label" color="danger">*</Text> : null}
      </View>
      <View
        style={[{
          flexDirection: 'row', alignItems: multiline ? 'flex-start' : 'center', backgroundColor: t.c.surface, borderRadius: t.r.md,
          borderWidth: error || x.focused ? t.bw + 1 : t.bw, borderColor: error ? t.c.danger : x.focused ? t.c.focus : t.c.border, opacity: disabled ? 0.5 : 1,
        }]}
      >
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={t.c.textMuted}
          editable={!disabled}
          multiline={multiline}
          secureTextEntry={secure && !shown}
          keyboardType={keyboardType}
          maxLength={maxLength}
          onSubmitEditing={onSubmitEditing}
          accessibilityLabel={label}
          accessibilityHint={error ?? helper}
          aria-invalid={!!error}
          aria-required={!!required}
          maxFontSizeMultiplier={1.6}
          {...x.bind}
          style={field}
        />
        {secure ? <IconButton icon={shown ? EyeOff : Eye} accessibilityLabel={shown ? '비밀번호 숨기기' : '비밀번호 보기'} onPress={() => setShown(!shown)} /> : null}
      </View>
      {error ? (
        <View style={{ flexDirection: 'row', gap: t.s.xs, alignItems: 'flex-start' }} accessibilityLiveRegion="polite">
          <AlertCircle size={16} color={t.c.danger} style={{ marginTop: 2 }} />
          <Text variant="caption" color="danger">{error}</Text>
        </View>
      ) : helper ? <Text variant="caption" color="textMuted">{helper}</Text> : null}
    </View>
  );
}

export type SwitchRowProps = {
  title: string;
  /** One line saying what changes when it is on. */
  description?: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
  disabled?: boolean;
};

/** A whole row is the tap target; the track is only the picture of the state. */
export function SwitchRow({ title, description, value, onValueChange, disabled }: SwitchRowProps) {
  const t = useTokens();
  const x = useInteract();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={title}
      accessibilityHint={description}
      accessibilityState={{ checked: value, disabled: !!disabled }}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      {...x.bind}
      style={({ pressed }) => [{ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: t.s.md, paddingVertical: t.rowPad, backgroundColor: x.pressed(pressed) ? t.c.surfaceAlt : 'transparent', borderRadius: t.r.sm, opacity: disabled ? 0.5 : 1 }, x.ring]}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="body" weight="semibold">{title}</Text>
        {description ? <Text variant="caption" color="textMuted">{description}</Text> : null}
      </View>
      <View aria-hidden style={{ width: 52, height: 32, borderRadius: t.r.pill ? 16 : 0, backgroundColor: value ? t.c.primary : t.c.surfaceAlt, borderWidth: t.bw, borderColor: value ? t.c.primary : t.c.border, justifyContent: 'center', paddingHorizontal: 3 }}>
        <View style={{ width: 22, height: 22, borderRadius: t.r.pill ? 11 : 0, backgroundColor: value ? t.c.onPrimary : t.c.border, alignSelf: value ? 'flex-end' : 'flex-start' }} />
      </View>
    </Pressable>
  );
}

export type StepperProps = {
  value: number;
  onChange: (n: number) => void;
  /** What is being counted; read out by screen readers: "아이스 라떼 수량". */
  label: string;
  /** @default 0 */
  min?: number;
  /** @default 99 */
  max?: number;
  /** @default 1 */
  step?: number;
  /** At the minimum, show only a round "+" (add to cart) instead of "− 0 +". @default false */
  collapseAtMin?: boolean;
};

function Round({ icon: Icon, label, onPress, disabled, filled }: { icon: LucideIcon; label: string; onPress: () => void; disabled?: boolean; filled?: boolean }) {
  const t = useTokens();
  const x = useInteract();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress} {...x.bind} style={{ width: t.minTouch, height: t.minTouch, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.4 : 1 }}>
      {({ pressed }) => (
        <View style={[{ width: 32, height: 32, borderRadius: t.r.pill ? 16 : 0, alignItems: 'center', justifyContent: 'center', backgroundColor: filled ? t.c.primary : x.pressed(pressed) ? t.c.surfaceAlt : t.c.surface, borderWidth: filled ? 0 : t.cardElev === 0 ? t.bw : 1, borderColor: t.cardElev === 0 ? t.c.border : t.c.border }, x.ring]}>
          <Icon size={18} color={filled ? t.c.onPrimary : t.c.text} strokeWidth={2.25} />
        </View>
      )}
    </Pressable>
  );
}

/** Quantity control. Round 32 pt buttons inside 44 pt tap areas. */
export function Stepper({ value, onChange, label, min = 0, max = 99, step = 1, collapseAtMin }: StepperProps) {
  const t = useTokens();
  const dec = () => onChange(Math.max(min, value - step));
  const inc = () => onChange(Math.min(max, value + step));
  const collapsed = collapseAtMin && value <= min;
  return (
    <View
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min, max, now: value, text: `${value}개` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => (e.nativeEvent.actionName === 'increment' ? inc() : dec())}
      style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 0, marginRight: -6 }}
    >
      {collapsed ? null : <Round icon={Minus} label={`${label} 줄이기`} onPress={dec} disabled={value <= min} />}
      {collapsed ? null : <View style={{ minWidth: 24, alignItems: 'center' }}><Text variant="headline" weight="bold" align="center" numeric>{value}</Text></View>}
      <Round icon={Plus} label={`${label} 늘리기`} onPress={inc} disabled={value >= max} filled={!!collapsed} />
    </View>
  );
}

export type SegmentedTabsProps = {
  options: { value: string; label: string }[];
  value: string;
  onChange: (v: string) => void;
  /** Few options share the width; many options scroll sideways. @default false */
  scrollable?: boolean;
  /** segmented = a grey track with a white raised piece (switch a view); underline = text tabs with an accent line (categories of content). @default "segmented" */
  variant?: 'segmented' | 'underline';
};

export function SegmentedTabs({ options, value, onChange, scrollable, variant = 'segmented' }: SegmentedTabsProps) {
  const t = useTokens();
  if (variant === 'underline') {
    const tabs = options.map((o) => <UnderlineTab key={o.value} label={o.label} selected={o.value === value} onPress={() => onChange(o.value)} />);
    return (
      <View style={{ borderBottomWidth: 1, borderBottomColor: t.cardElev === 0 ? t.c.border : t.c.hairline }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist" style={{ flexGrow: 0 }} contentContainerStyle={{ flexDirection: 'row', gap: t.s.xl }}>{tabs}</ScrollView>
      </View>
    );
  }
  const items = options.map((o) => <Segment key={o.value} label={o.label} selected={o.value === value} onPress={() => onChange(o.value)} grow={!scrollable} />);
  const box = { backgroundColor: t.c.surfaceAlt, borderRadius: t.r.md, padding: 3, borderWidth: t.cardElev === 0 ? t.bw : 0, borderColor: t.c.border } as const;
  return scrollable ? (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist" style={{ flexGrow: 0 }} contentContainerStyle={[box, { flexDirection: 'row', gap: 2 }]}>{items}</ScrollView>
  ) : (
    <View accessibilityRole="tablist" style={[box, { flexDirection: 'row', gap: 2 }]}>{items}</View>
  );
}

function UnderlineTab({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const t = useTokens();
  const x = useInteract();
  return (
    <Pressable accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected }} onPress={onPress} {...x.bind} style={[{ minHeight: t.minTouch, minWidth: t.minTouch, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 2 }, x.ring]}>
      <Text variant="label" weight={selected ? 'bold' : 'semibold'} color={selected ? 'text' : 'textMuted'}>{label}</Text>
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: -1, height: 3, borderRadius: 2, backgroundColor: selected ? t.c.primary : 'transparent' }} />
    </Pressable>
  );
}

function Segment({ label, selected, onPress, grow }: { label: string; selected: boolean; onPress: () => void; grow: boolean }) {
  const t = useTokens();
  const x = useInteract();
  const flat = t.cardElev === 0;
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      {...x.bind}
      style={({ pressed }) => [
        { flex: grow ? 1 : undefined, flexShrink: grow ? 1 : 0, minHeight: t.minTouch, minWidth: t.minTouch, paddingHorizontal: t.s.md, borderRadius: Math.max(t.r.md - 3, 0), alignItems: 'center', justifyContent: 'center',
          backgroundColor: selected ? t.c.surface : 'transparent', borderWidth: flat && selected ? t.bw : 0, borderColor: t.c.border, opacity: !selected && x.pressed(pressed) ? 0.6 : 1 },
        selected ? t.elev[1] : null, x.ring,
      ]}
    >
      <Text variant="label" weight={selected ? 'bold' : 'semibold'} color={selected ? 'text' : 'textMuted'} align="center">{label}</Text>
    </Pressable>
  );
}
