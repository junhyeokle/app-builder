import React, { useState } from 'react';
import { Divider } from './Layout';
import { Platform, Pressable, ScrollView, TextInput, TextStyle, View } from 'react-native';
import { AlertCircle, Check, ChevronDown, Eye, EyeOff, Minus, Plus, Search, X } from 'lucide-react-native';
import { Menu, Searchbar } from './paper';
import { useTokens } from './context';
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
  /** number-pad keeps digits only, decimal-pad digits and one point (also when typed on a computer keyboard). */
  keyboardType?: 'default' | 'number-pad' | 'phone-pad' | 'email-address' | 'decimal-pad';
  /** Most characters accepted. Set it to what the field can really hold (a name 20, an amount 9). @default 12 for number fields, 100 for one line, 2000 for multiline */
  maxLength?: number;
  onSubmitEditing?: () => void;
};

export function TextField({ label, value, onChangeText, placeholder, helper, error, required, multiline, secure, disabled, keyboardType, maxLength, onSubmitEditing }: TextFieldProps) {
  const t = useTokens();
  const x = useInteract();
  const [shown, setShown] = useState(false);
  const numeric = keyboardType === 'number-pad' || keyboardType === 'decimal-pad';
  const limit = maxLength ?? (numeric ? 12 : multiline ? 2000 : 100);
  const change = (v: string) => {
    if (keyboardType === 'number-pad') v = v.replace(/[^0-9]/g, '');
    else if (keyboardType === 'decimal-pad') {
      v = v.replace(/[^0-9.]/g, '');
      const dot = v.indexOf('.');
      if (dot >= 0) v = v.slice(0, dot + 1) + v.slice(dot + 1).replace(/\./g, '');
    }
    onChangeText(v.slice(0, limit));
  };
  const field: TextStyle = {
    flex: 1, minHeight: multiline ? 112 : t.density === 'compact' ? t.minTouch : 48, color: t.c.text, fontSize: t.type.body.fontSize, ...t.font('400'),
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
          onChangeText={change}
          placeholder={placeholder}
          placeholderTextColor={t.c.textMuted}
          editable={!disabled}
          multiline={multiline}
          secureTextEntry={secure && !shown}
          keyboardType={keyboardType}
          maxLength={limit}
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
        <View style={[{ width: 32, height: 32, borderRadius: t.r.pill ? 16 : 0, alignItems: 'center', justifyContent: 'center', backgroundColor: filled ? t.c.primary : x.pressed(pressed) ? t.c.surfaceAlt : t.c.surface, borderWidth: filled ? 0 : t.bw, borderColor: t.c.border }, x.ring]}>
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
      <View style={{ borderBottomWidth: t.flat ? t.bw : 1, borderBottomColor: t.edge }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist" style={{ flexGrow: 0 }} contentContainerStyle={{ flexDirection: 'row', gap: t.s.xl }}>{tabs}</ScrollView>
      </View>
    );
  }
  const items = options.map((o) => <Segment key={o.value} label={o.label} selected={o.value === value} onPress={() => onChange(o.value)} grow={!scrollable} />);
  const box = { backgroundColor: t.c.surfaceAlt, borderRadius: t.mood.button === 'pill' ? t.r.pill : t.r.md, padding: 3, borderWidth: t.flat ? t.bw : 0, borderColor: t.c.border } as const;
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
  const flat = t.flat;
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      {...x.bind}
      style={({ pressed }) => [
        { flex: grow ? 1 : undefined, flexShrink: grow ? 1 : 0, minHeight: t.minTouch, minWidth: t.minTouch, paddingHorizontal: t.s.md, borderRadius: t.mood.button === 'pill' ? t.r.pill : Math.max(t.r.md - 3, 0), alignItems: 'center', justifyContent: 'center',
          backgroundColor: selected ? t.c.surface : 'transparent', borderWidth: flat && selected ? t.bw : 0, borderColor: t.c.border, opacity: !selected && x.pressed(pressed) ? 0.6 : 1 },
        selected ? t.elev[1] : null, x.ring,
      ]}
    >
      <Text variant="label" weight={selected ? 'bold' : 'semibold'} color={selected ? 'text' : 'textMuted'} align="center">{label}</Text>
    </Pressable>
  );
}

export type CheckboxRowProps = {
  title: string;
  /** One muted line under the title. */
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
};

/** A row with a check box (agree to terms, pick several). The whole row is the tap target. */
export function CheckboxRow({ title, description, checked, onChange, disabled }: CheckboxRowProps) {
  const t = useTokens();
  const x = useInteract();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={title}
      accessibilityHint={description}
      accessibilityState={{ checked, disabled: !!disabled }}
      disabled={disabled}
      onPress={() => onChange(!checked)}
      {...x.bind}
      style={({ pressed }) => [{ minHeight: t.minTouch, flexDirection: 'row', alignItems: 'center', gap: t.s.md, paddingVertical: t.s.sm, opacity: disabled ? 0.5 : pressed ? 0.7 : 1 }, x.ring]}
    >
      <View aria-hidden style={{ width: 24, height: 24, borderRadius: Math.min(t.r.sm, 6), borderWidth: checked ? 0 : t.bw + 1, borderColor: t.c.border, backgroundColor: checked ? t.c.primary : t.c.surface, alignItems: 'center', justifyContent: 'center' }}>
        {checked ? <Check size={16} color={t.c.onPrimary} strokeWidth={3} /> : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="body">{title}</Text>
        {description ? <Text variant="caption" color="textMuted">{description}</Text> : null}
      </View>
    </Pressable>
  );
}

export type RadioGroupProps = {
  /** Name of the question, read by screen readers and shown above the options. */
  label: string;
  options: { value: string; label: string; description?: string }[];
  value: string | null;
  onChange: (value: string) => void;
};

/** Choose exactly one of a few options (2 to 6), all visible. For many options use Select. */
export function RadioGroup({ label, options, value, onChange }: RadioGroupProps) {
  const t = useTokens();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ gap: t.s.xs }}>
      <Text variant="label">{label}</Text>
      {options.map((o) => <RadioOption key={o.value} label={o.label} description={o.description} selected={o.value === value} onPress={() => onChange(o.value)} />)}
    </View>
  );
}

function RadioOption({ label, description, selected, onPress }: { label: string; description?: string; selected: boolean; onPress: () => void }) {
  const t = useTokens();
  const x = useInteract();
  return (
    <Pressable accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ selected, checked: selected }} onPress={onPress} {...x.bind}
      style={({ pressed }) => [{ minHeight: t.minTouch, flexDirection: 'row', alignItems: 'center', gap: t.s.md, paddingVertical: t.s.xs, opacity: pressed ? 0.7 : 1 }, x.ring]}>
      <View aria-hidden style={{ width: 24, height: 24, borderRadius: 12, borderWidth: selected ? 7 : t.bw + 1, borderColor: selected ? t.c.primary : t.c.border, backgroundColor: t.c.surface }} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="body">{label}</Text>
        {description ? <Text variant="caption" color="textMuted">{description}</Text> : null}
      </View>
    </Pressable>
  );
}

export type SearchBarProps = {
  value: string;
  onChangeText: (v: string) => void;
  /** What can be searched: "메뉴 이름으로 찾기". */
  placeholder: string;
  onSubmit?: () => void;
};

/** Library: react-native-paper Searchbar. A search field with a clear button, shaped like the mood's buttons. */
export function SearchBar({ value, onChangeText, placeholder, onSubmit }: SearchBarProps) {
  const t = useTokens();
  return (
    <Searchbar
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={t.c.textMuted}
      onSubmitEditing={onSubmit}
      accessibilityLabel={placeholder}
      icon={({ size, color }) => <Search size={size - 2} color={color} />}
      clearIcon={({ size, color }) => <X size={size - 2} color={color} />}
      iconColor={t.c.textMuted}
      elevation={0}
      inputStyle={{ color: t.c.text, fontSize: t.type.body.fontSize, minHeight: t.minTouch, ...t.font('400') }}
      style={{ minHeight: 48, height: 48, backgroundColor: t.flat ? t.c.surface : t.c.surfaceAlt, borderRadius: t.mood.button === 'pill' ? 24 : t.r.md, borderWidth: t.flat ? t.bw : 0, borderColor: t.c.border }}
    />
  );
}

export type SelectProps = {
  /** Always visible above the field. */
  label: string;
  options: { value: string; label: string }[];
  /** Chosen value, or null before a choice. */
  value: string | null;
  onChange: (value: string) => void;
  /** Shown while nothing is chosen. @default "선택해 주세요" */
  placeholder?: string;
  /** Grey hint under the field. */
  helper?: string;
  /** Red fix instruction under the field. */
  error?: string;
};

/** Library: react-native-paper Menu. A field that opens a list of options (category, size, time slot). */
export function Select({ label, options, value, onChange, placeholder = '선택해 주세요', helper, error }: SelectProps) {
  const t = useTokens();
  const x = useInteract();
  const [open, setOpen] = useState(false);
  const chosen = options.find((o) => o.value === value);
  return (
    <View style={{ gap: t.s.xs }}>
      <Text variant="label">{label}</Text>
      <Menu
        visible={open}
        onDismiss={() => setOpen(false)}
        anchorPosition="bottom"
        contentStyle={{ backgroundColor: t.c.surface, borderRadius: t.r.md, borderWidth: t.edgeWidth || 1, borderColor: t.edge }}
        anchor={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${chosen ? chosen.label : placeholder}`}
            onPress={() => setOpen(true)}
            {...x.bind}
            style={[{ minHeight: t.density === 'compact' ? t.minTouch : 48, flexDirection: 'row', alignItems: 'center', gap: t.s.sm, paddingHorizontal: t.s.md, backgroundColor: t.c.surface, borderRadius: t.r.md, borderWidth: error ? t.bw + 1 : t.bw, borderColor: error ? t.c.danger : t.c.border }, x.ring]}
          >
            <View style={{ flex: 1 }}><Text variant="body" color={chosen ? 'text' : 'textMuted'} lines={1}>{chosen ? chosen.label : placeholder}</Text></View>
            <ChevronDown size={20} color={t.c.textMuted} />
          </Pressable>
        }
      >
        {options.map((o, i) => (
          <React.Fragment key={o.value}>
            {i > 0 ? <Divider /> : null}
            <Menu.Item
              title={o.label}
              onPress={() => { onChange(o.value); setOpen(false); }}
              trailingIcon={o.value === value ? ({ size }) => <Check size={size} color={t.c.primary} /> : undefined}
              titleStyle={{ color: t.c.text, ...t.font(o.value === value ? '600' : '400') }}
              style={{ minHeight: t.minTouch, maxWidth: 560 }}
            />
          </React.Fragment>
        ))}
      </Menu>
      {error ? <Text variant="caption" color="danger">{error}</Text> : helper ? <Text variant="caption" color="textMuted">{helper}</Text> : null}
    </View>
  );
}
