import React, { createContext, useContext, useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View, ViewStyle } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import { useTokens } from './context';
import { useSafeInsets } from './base';
import { Text } from './Text';
import { IconButton, TextAction } from './Buttons';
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

// Lets a hero ScreenHeader colour the status-bar strip that Screen draws above the content.
const TopTintCtx = createContext<((color: string | null) => void) | null>(null);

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

export type GridProps = {
  children: React.ReactNode;
  /** Items per row. @default 2 */
  columns?: 2 | 3;
  /** Space between items. @default "md" */
  gap?: SpaceStep;
};

/** Equal-width columns that wrap: picture cards (MediaCard), stat tiles. Every child gets the same width. */
export function Grid({ children, columns = 2, gap = 'md' }: GridProps) {
  const t = useTokens();
  const items = React.Children.toArray(children);
  const rows: React.ReactNode[][] = [];
  for (let i = 0; i < items.length; i += columns) rows.push(items.slice(i, i + columns));
  return (
    <View style={{ gap: t.s[gap] }}>
      {rows.map((row, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: t.s[gap] }}>
          {Array.from({ length: columns }, (_, j) => <View key={j} style={{ flex: 1, minWidth: 0 }}>{row[j] ?? null}</View>)}
        </View>
      ))}
    </View>
  );
}

export type SpacerProps = {
  /** Fixed size from the spacing scale. Leave empty to fill the remaining space. */
  size?: SpaceStep;
};
export function Spacer({ size }: SpacerProps) {
  const t = useTokens();
  return <View style={size ? { width: t.s[size], height: t.s[size] } : { flexGrow: 1 }} />;
}

export type DividerProps = {
  /** Start the line after the side padding. @default false */
  inset?: boolean;
};
export function Divider({ inset }: DividerProps) {
  const t = useTokens();
  return <View aria-hidden style={{ height: t.flat ? t.bw : 1, backgroundColor: t.edge, marginLeft: inset ? t.s.lg : 0 }} />;
}

export type ScreenHeaderProps = {
  /** Small line above the title: the place or section. */
  overline?: string;
  /** The one big title of the screen. */
  title: string;
  /** Line under the title, muted. */
  subtitle?: string;
  /** One round icon button on the right: search, cart, settings. */
  action?: { icon: LucideIcon; label: string; onPress: () => void };
  /** Leave empty to follow the mood (t.layout.header): large = big title; compact = small title bar; hero = tinted block with a big title. */
  look?: 'large' | 'compact' | 'hero';
};

/** Top of a main (tab) screen. Its look follows the mood unless `look` is given. */
export function ScreenHeader({ overline, title, subtitle, action, look }: ScreenHeaderProps) {
  const t = useTokens();
  const kind = look ?? t.layout.header;
  const button = action ? <IconButton icon={action.icon} accessibilityLabel={action.label} onPress={action.onPress} variant="tonal" round /> : null;
  const body = (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: t.s.md }}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        {overline ? <Text variant="sub" color="textMuted">{overline}</Text> : null}
        <Text variant="display" heading>{title}</Text>
        {subtitle ? <Text variant="sub" color="textMuted">{subtitle}</Text> : null}
      </View>
      {button}
    </View>
  );
  const setTint = useContext(TopTintCtx);
  const tint = kind === 'hero' ? t.c.media[0].bg : null;
  useEffect(() => {
    if (!setTint) return;
    setTint(tint);
    return () => setTint(null);
  }, [setTint, tint]);
  if (kind === 'compact') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.s.md, minHeight: t.minTouch }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          {overline ? <Text variant="caption" color="textMuted">{overline}</Text> : null}
          <Text variant="title" heading lines={1}>{title}</Text>
        </View>
        {button}
      </View>
    );
  }
  if (kind === 'hero') {
    // A tinted block reaching the screen edges, with the title at its bottom.
    return (
      <View style={{ marginHorizontal: -t.gutter, marginTop: -t.s.md, paddingHorizontal: t.gutter, paddingTop: t.s.xl, paddingBottom: t.s.xl, backgroundColor: t.c.media[0].bg, borderBottomLeftRadius: t.r.lg, borderBottomRightRadius: t.r.lg }}>
        {body}
      </View>
    );
  }
  return body;
}

export type SectionHeaderProps = {
  /** Section name: "오늘의 추천". */
  title: string;
  /** One line under it, muted. */
  subtitle?: string;
  /** A text action on the right: "전체 보기". */
  action?: { label: string; onPress: () => void };
};

/** Title of a group on a screen, with an optional "전체 보기" action. */
export function SectionHeader({ title, subtitle, action }: SectionHeaderProps) {
  const t = useTokens();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: t.s.md }}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text variant="title" heading>{title}</Text>
        {subtitle ? <Text variant="sub" color="textMuted">{subtitle}</Text> : null}
      </View>
      {action ? <View style={{ marginRight: -t.s.md }}><TextAction label={action.label} onPress={action.onPress} /></View> : null}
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
  /** Scroll the content. Turn off when the screen's main content is a <List> that scrolls itself. @default true */
  scroll?: boolean;
  /** Pinned below the content, above the keyboard and home indicator: a <BottomBar>. */
  footer?: React.ReactNode;
  /** Space between direct children. @default "xl" */
  gap?: SpaceStep;
  /** Side padding of the content. @default true */
  padded?: boolean;
  /** Leave out the top safe-area space (the screen sits under a navigator header). @default false */
  noTopInset?: boolean;
};

/** The outermost element of every route screen. It owns the safe areas: the status-bar / notch strip on top (also in the web preview's phone frame) and the home indicator below. */
export function Screen({ children, scroll = true, footer, gap = 'xl', padded = true, noTopInset }: ScreenProps) {
  const t = useTokens();
  const ins = useSafeInsets();
  const [topTint, setTopTint] = useState<string | null>(null);
  const inner: ViewStyle = { width: '100%', maxWidth: t.maxContent, alignSelf: 'center', gap: t.s[gap], paddingHorizontal: padded ? t.gutter : 0, paddingTop: t.s.md, paddingBottom: t.s.xl + (footer ? 0 : ins.bottom) };
  return (
    <KeyboardAvoidingView
      enabled={Platform.OS !== 'web'}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={{ flex: 1, backgroundColor: t.c.bg, paddingLeft: ins.left, paddingRight: ins.right }}
    >
      {/* The status-bar / notch strip: always kept clear of content, in the hero header's colour when there is one. */}
      {noTopInset ? null : <View style={{ height: ins.top, backgroundColor: topTint ?? t.c.bg }} />}
      <TopTintCtx.Provider value={setTopTint}>
      {scroll ? (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={inner} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">{children}</ScrollView>
      ) : (
        <View style={[{ flex: 1 }, inner, { paddingBottom: 0 }]}>{children}</View>
      )}
      </TopTintCtx.Provider>
      {footer ? <View style={{ paddingBottom: ins.bottom }}>{footer}</View> : null}
    </KeyboardAvoidingView>
  );
}
