import React from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTokens } from './TokenProvider';
import { Text } from './Text';
import { IconButton, TextAction } from './Buttons';
import { ChevronLeft } from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import type { SpaceStep } from './tokens';

export type StackProps = {
  children?: React.ReactNode;
  /** Space between children. @default "md" */
  gap?: SpaceStep;
  /** Inner padding on all sides. @default "none" */
  padding?: SpaceStep;
  align?: 'start' | 'center' | 'end' | 'stretch';
  justify?: 'start' | 'center' | 'end' | 'between';
  /** Let children continue on the next line. @default false */
  wrap?: boolean;
  /** Take the remaining space of the parent. @default false */
  grow?: boolean;
};

const ALIGN = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch' } as const;
const JUSTIFY = { start: 'flex-start', center: 'center', end: 'flex-end', between: 'space-between' } as const;

function Flow({ direction, children, gap = 'md', padding = 'none', align, justify, wrap, grow }: StackProps & { direction: 'row' | 'column' }) {
  const t = useTokens();
  const style: ViewStyle = {
    flexDirection: direction, gap: t.s[gap], padding: t.s[padding],
    alignItems: ALIGN[align ?? (direction === 'row' ? 'center' : 'stretch')],
    justifyContent: justify ? JUSTIFY[justify] : undefined,
    flexWrap: wrap ? 'wrap' : 'nowrap', flexGrow: grow ? 1 : 0, flexShrink: 1, minWidth: 0,
  };
  return <View style={style}>{children}</View>;
}

/** Vertical stack. */
export function Stack(p: StackProps) { return <Flow direction="column" {...p} />; }
/** Horizontal row, children centred vertically. Text inside shrinks and wraps instead of pushing siblings off screen. */
export function Row(p: StackProps) { return <Flow direction="row" {...p} />; }

export type SpacerProps = {
  /** Fixed size from the spacing scale. Leave empty to fill the remaining space. */
  size?: SpaceStep;
};
export function Spacer({ size }: SpacerProps) {
  const t = useTokens();
  return <View style={size ? { width: t.s[size], height: t.s[size] } : { flexGrow: 1 }} />;
}

export type DividerProps = {
  /** Start the line after the side padding (true), or at the edge (false). Leave empty for the default of the place it is used. @default false */
  inset?: boolean;
};
export function Divider({ inset }: DividerProps) {
  const t = useTokens();
  return <View aria-hidden style={{ height: 1, backgroundColor: t.c.hairline, marginLeft: inset ? t.s.lg : 0 }} />;
}

export type ScreenHeaderProps = {
  /** Small line above the title: the place or section. */
  overline?: string;
  /** The one big title of the screen. */
  title: string;
  /** One round icon button on the right: search, cart, settings. */
  action?: { icon: LucideIcon; label: string; onPress: () => void };
  /** Line under the title, muted. */
  subtitle?: string;
};

/** Top of a main screen: overline, big title, one round action. */
export function ScreenHeader({ overline, title, subtitle, action }: ScreenHeaderProps) {
  const t = useTokens();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: t.s.md }}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        {overline ? <Text variant="sub" color="textMuted">{overline}</Text> : null}
        <Text variant="display" heading>{title}</Text>
        {subtitle ? <Text variant="sub" color="textMuted">{subtitle}</Text> : null}
      </View>
      {action ? <IconButton icon={action.icon} accessibilityLabel={action.label} onPress={action.onPress} variant="tonal" round /> : null}
    </View>
  );
}

export type TopBarProps = {
  title: string;
  /** Back arrow on the left. */
  onBack?: () => void;
  /** One text action on the right: "임시 저장". */
  action?: { label: string; onPress: () => void };
};

/** Top bar of a detail or form screen: back, centred title, one text action. 44 high. */
export function TopBar({ title, onBack, action }: TopBarProps) {
  const t = useTokens();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: t.minTouch, marginHorizontal: -t.s.sm }}>
      <View style={{ width: 88, alignItems: 'flex-start' }}>
        {onBack ? <IconButton icon={ChevronLeft} accessibilityLabel="뒤로 가기" onPress={onBack} /> : null}
      </View>
      <View style={{ flex: 1, alignItems: 'center' }}><Text variant="headline" align="center" heading lines={1}>{title}</Text></View>
      <View style={{ width: 88, alignItems: 'flex-end' }}>
        {action ? <TextAction label={action.label} onPress={action.onPress} /> : null}
      </View>
    </View>
  );
}

export type ScreenProps = {
  children: React.ReactNode;
  /** Scroll the content. Turn off when the screen's main content is a <List>, which scrolls itself. @default true */
  scroll?: boolean;
  /** Pinned below the content, above the keyboard and home indicator: a <BottomBar>. */
  footer?: React.ReactNode;
  /** Space between direct children. @default "xl" */
  gap?: SpaceStep;
  /** Side padding of the content. @default true */
  padded?: boolean;
};

/** One per screen: safe area, scrolling, keyboard avoidance, centred readable width. */
export function Screen({ children, scroll = true, footer, gap = 'xl', padded = true }: ScreenProps) {
  const t = useTokens();
  const ins = useSafeAreaInsets();
  const inner: ViewStyle = { width: '100%', maxWidth: t.maxContent, alignSelf: 'center', gap: t.s[gap], paddingHorizontal: padded ? t.gutter : 0, paddingTop: t.s.md, paddingBottom: t.s.xl };
  return (
    <KeyboardAvoidingView
      enabled={Platform.OS !== 'web'}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={{ flex: 1, backgroundColor: t.c.bg, paddingTop: ins.top, paddingLeft: ins.left, paddingRight: ins.right }}
    >
      {scroll ? (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={inner} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">{children}</ScrollView>
      ) : (
        <View style={[{ flex: 1 }, inner, { paddingBottom: 0 }]}>{children}</View>
      )}
      {footer ? <View style={{ paddingBottom: ins.bottom }}>{footer}</View> : <View style={{ height: ins.bottom }} />}
    </KeyboardAvoidingView>
  );
}
