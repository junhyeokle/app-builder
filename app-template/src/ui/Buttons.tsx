import React from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { FAB } from './paper';
import type { LucideIcon } from 'lucide-react-native';
import { useTokens } from './context';
import { useInteract, useSafeInsets } from './base';
import { Text } from './Text';

export type ButtonProps = {
  /** What the button does, as a verb: "주문하기", "저장". */
  label: string;
  onPress?: () => void;
  /** primary = the one main action; secondary = other actions; ghost = low emphasis; danger = destructive. @default "primary" */
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  /** Heights 44, 48, 52. @default "md" */
  size?: 'sm' | 'md' | 'lg';
  /** Shows a spinner and ignores taps. Keep the label. @default false */
  loading?: boolean;
  disabled?: boolean;
  /** Shown under a disabled button so it is never silently dead: "이름을 입력하면 저장할 수 있어요". */
  disabledReason?: string;
  /** A lucide icon component, e.g. Plus from 'lucide-react-native'. */
  icon?: LucideIcon;
  /** @default "left" */
  iconPosition?: 'left' | 'right';
  /** Stretch to the full width of the parent. @default false */
  fullWidth?: boolean;
};

const HEIGHT = { sm: 44, md: 48, lg: 52 } as const;

/** Shape follows the mood: pill, rounded or square. */
export function Button({ label, onPress, variant = 'primary', size = 'md', loading, disabled, disabledReason, icon: Icon, iconPosition = 'left', fullWidth }: ButtonProps) {
  const t = useTokens();
  const x = useInteract();
  const off = !!disabled || !!loading;
  const fg = variant === 'primary' ? t.c.onPrimary : variant === 'danger' ? t.c.onDanger : variant === 'ghost' ? t.c.primary : t.c.text;
  const bg = variant === 'primary' ? t.c.primary : variant === 'danger' ? t.c.danger : variant === 'secondary' ? t.c.surface : 'transparent';
  const minHeight = Math.max(t.minTouch, HEIGHT[size] - (t.density === 'compact' && size !== 'sm' ? 4 : 0));
  const glyph = Icon ? <Icon size={20} color={fg} strokeWidth={2.25} /> : null;
  return (
    <View style={{ alignSelf: fullWidth ? 'stretch' : 'flex-start', flexShrink: 1, gap: t.s.xs }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={disabled ? disabledReason : undefined}
        accessibilityState={{ disabled: !!disabled, busy: !!loading }}
        disabled={off}
        onPress={onPress}
        {...x.bind}
        style={({ pressed }) => [
          {
            minHeight, paddingHorizontal: size === 'lg' ? t.s.xl : t.s.lg, paddingVertical: t.s.xs, borderRadius: Math.min(t.r.button, minHeight / 2),
            flexDirection: 'row', gap: t.s.sm, alignItems: 'center', justifyContent: 'center',
            backgroundColor: pressed && (variant === 'ghost' || variant === 'secondary') ? t.c.surfaceAlt : bg,
            borderWidth: variant === 'secondary' ? t.bw : 0, borderColor: t.c.border,
            opacity: off && !loading ? 0.45 : pressed ? 0.82 : 1,
          },
          x.ring,
        ]}
      >
        {loading ? <ActivityIndicator size="small" color={fg} /> : iconPosition === 'left' ? glyph : null}
        <Text variant={size === 'sm' ? 'label' : 'body'} weight="semibold" color={variant === 'primary' ? 'onPrimary' : variant === 'danger' ? 'onDanger' : variant === 'ghost' ? 'primary' : 'text'} lines={2} align="center">{label}</Text>
        {!loading && iconPosition === 'right' ? glyph : null}
      </Pressable>
      {disabled && disabledReason ? <Text variant="caption" color="textMuted">{disabledReason}</Text> : null}
    </View>
  );
}

export type IconButtonProps = {
  icon: LucideIcon;
  /** Required: an icon alone says nothing to a screen reader. "닫기", "수량 늘리기". */
  accessibilityLabel: string;
  onPress?: () => void;
  /** ghost = bare icon; tonal = soft background; filled = main colour. @default "ghost" */
  variant?: 'ghost' | 'tonal' | 'filled';
  /** Square size 44 or 52. @default "md" */
  size?: 'md' | 'lg';
  /** Shows the on state for toggles (favourite, filter). */
  selected?: boolean;
  /** Round instead of the mood's button shape. @default false */
  round?: boolean;
  disabled?: boolean;
};

export function IconButton({ icon: Icon, accessibilityLabel, onPress, variant = 'ghost', size = 'md', selected, disabled, round }: IconButtonProps) {
  const t = useTokens();
  const x = useInteract();
  const box = size === 'lg' ? 52 : t.minTouch;
  const on = variant === 'filled' || selected;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled, selected: !!selected }}
      disabled={disabled}
      onPress={onPress}
      {...x.bind}
      style={({ pressed }) => [
        {
          width: box, height: box, borderRadius: round && t.r.pill ? box / 2 : Math.min(t.r.button, box / 2), alignItems: 'center', justifyContent: 'center', flexShrink: 0,
          backgroundColor: on ? t.c.primary : variant === 'tonal' || pressed ? t.c.surfaceAlt : 'transparent',
          opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
        },
        x.ring,
      ]}
    >
      <Icon size={22} color={on ? t.c.onPrimary : t.c.text} strokeWidth={2} />
    </Pressable>
  );
}

export type TextActionProps = {
  label: string;
  onPress: () => void;
};

/** A plain text button: "임시 저장", "전체 보기". 44 high, accent colour. */
export function TextAction({ label, onPress }: TextActionProps) {
  const t = useTokens();
  const x = useInteract();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} {...x.bind} style={({ pressed }) => [{ minHeight: t.minTouch, minWidth: t.minTouch, paddingHorizontal: t.s.md, justifyContent: 'center', opacity: pressed ? 0.6 : 1 }, x.ring]}>
      <Text variant="label" color="primary">{label}</Text>
    </Pressable>
  );
}

export type BottomBarProps = {
  /** The one main action of the screen, as a verb: "주문하기". */
  label: string;
  onPress?: () => void;
  /** What the action will do, so the number is visible before the tap: "3개 · 12,500원". Split at " · " into a small count over the big total. */
  summary?: string;
  loading?: boolean;
  disabled?: boolean;
  disabledReason?: string;
};

/** Pinned action area. Pass it to <Screen footer>; the screen adds the home-indicator space below it. */
export function BottomBar({ label, onPress, summary, loading, disabled, disabledReason }: BottomBarProps) {
  const t = useTokens();
  const [count, total] = summary?.includes(' · ') ? summary.split(' · ') : [undefined, summary];
  return (
    <View style={[{ backgroundColor: t.c.surface, borderTopWidth: t.flat ? t.bw : 1, borderTopColor: t.edge, paddingHorizontal: t.gutter, paddingTop: t.s.md, paddingBottom: t.s.md, gap: t.s.xs }, t.elev[2]]}>
      {disabled && disabledReason ? <Text variant="caption" color="textMuted" align="center">{disabledReason}</Text> : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.s.lg }}>
        {total ? (
          <View style={{ flex: 4, minWidth: 0 }}>
            {count ? <Text variant="caption" color="textMuted">{count}</Text> : null}
            <Text variant="title" weight="bold" numeric>{total}</Text>
          </View>
        ) : null}
        <View style={{ flex: total ? 5 : 1 }}>
          <Button label={label} onPress={onPress} loading={loading} disabled={disabled} fullWidth size="lg" />
        </View>
      </View>
    </View>
  );
}

export type FabProps = {
  icon: LucideIcon;
  /** Read by screen readers; also shown next to the icon when `extended`. */
  label: string;
  onPress: () => void;
  /** Show the label next to the icon. @default false */
  extended?: boolean;
  /** Extra space above the bottom edge, e.g. the height of a tab bar that does not already reserve it. @default 0 */
  bottomOffset?: number;
};

/** Library: react-native-paper FAB. A floating main action in the bottom right ("새 기록"). Pass it to <Screen fab={...}>, which keeps room for it under the last row. One per screen; not with a BottomBar. */
export function Fab({ icon: Icon, label, onPress, extended, bottomOffset = 0 }: FabProps) {
  const t = useTokens();
  const ins = useSafeInsets();
  return (
    <FAB
      icon={({ size, color }) => <Icon size={size} color={color} strokeWidth={2.25} />}
      label={extended ? label : undefined}
      accessibilityLabel={label}
      onPress={onPress}
      color={t.c.onPrimary}
      style={[{ position: 'absolute', right: t.gutter, bottom: t.s.lg + ins.bottom + bottomOffset, backgroundColor: t.c.primary, borderRadius: t.mood.button === 'square' ? t.r.sm : t.mood.button === 'pill' ? 28 : t.r.lg, borderWidth: t.flat ? t.bw : 0, borderColor: t.c.border }, t.elev[2]]}
    />
  );
}
