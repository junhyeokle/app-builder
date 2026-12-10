import React, { useState } from 'react';
import { ActivityIndicator, FlatList, Image, Pressable, RefreshControl, View } from 'react-native';
import { AlertCircle, AlertTriangle, ChevronRight, Image as ImageGlyph, Inbox, Info, WifiOff, X } from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import { useTokens } from './TokenProvider';
import { useInteract } from './base';
import { Text } from './Text';
import { Button, IconButton } from './Buttons';
import { Divider } from './Layout';
import type { SpaceStep } from './tokens';

// ---------- Card ----------
type CardBase = {
  children: React.ReactNode;
  /** raised = shadow (or a 2px outline in flat moods); outlined = thin edge; filled = tinted background. @default "raised" */
  variant?: 'raised' | 'outlined' | 'filled';
  /** @default "lg" */
  padding?: SpaceStep;
};
export type CardProps = CardBase & ({ onPress?: undefined; accessibilityLabel?: undefined } | { onPress: () => void; accessibilityLabel: string });

export function Card({ children, variant = 'raised', padding = 'lg', onPress, accessibilityLabel }: CardProps) {
  const t = useTokens();
  const x = useInteract();
  const flat = t.cardElev === 0;
  const base = [
    {
      backgroundColor: variant === 'filled' ? t.c.surfaceAlt : t.c.surface, borderRadius: t.r.lg, padding: t.s[padding],
      borderWidth: variant === 'outlined' || (variant === 'raised' && flat) ? (flat ? t.bw : 1) : 0, borderColor: flat ? t.c.border : t.c.hairline,
    },
    variant === 'raised' ? t.elev[t.cardElev] : null,
  ];
  if (!onPress) return <View style={base}>{children}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} {...x.bind} style={({ pressed }) => [base, { opacity: x.pressed(pressed) ? 0.85 : 1 }, x.ring]}>
      {children}
    </Pressable>
  );
}

// ---------- ListRow ----------
export type ListRowProps = {
  title: string;
  subtitle?: string;
  /** Left side: an <Avatar>, <ImageSlot> or icon. */
  leading?: React.ReactNode;
  /** Right side: a price, <Badge>, <Stepper> or switch. Stays visible however long the title is. */
  trailing?: React.ReactNode;
  /** Arrow showing that the row opens something. @default false */
  chevron?: boolean;
  /** Makes the whole row a button. */
  onPress?: () => void;
  /** Cut the title after this many lines. Leave empty to wrap fully. */
  titleLines?: number;
  subtitleLines?: number;
  /** Line under the row. @default true */
  divider?: boolean;
};

export function ListRow({ title, subtitle, leading, trailing, chevron, onPress, titleLines, subtitleLines, divider = true }: ListRowProps) {
  const t = useTokens();
  const x = useInteract();
  const body = (pressed: boolean) => (
    <View style={[{ minHeight: t.minTouch, flexDirection: 'row', alignItems: 'center', gap: t.s.md, paddingVertical: t.rowPad, paddingHorizontal: t.s.lg, backgroundColor: onPress && x.pressed(pressed) ? t.c.surfaceAlt : 'transparent' }, onPress ? x.ring : null]}>
      {leading ? <View style={{ flexShrink: 0 }}>{leading}</View> : null}
      <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
        <Text variant="body" weight="semibold" lines={titleLines}>{title}</Text>
        {subtitle ? <Text variant="caption" color="textMuted" lines={subtitleLines}>{subtitle}</Text> : null}
      </View>
      {trailing ? <View style={{ flexShrink: 0, maxWidth: '45%' }}>{trailing}</View> : null}
      {chevron ? <ChevronRight size={20} color={t.c.textMuted} /> : null}
    </View>
  );
  return (
    <View>
      {onPress ? (
        <Pressable accessibilityRole="button" accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title} onPress={onPress} {...x.bind}>
          {({ pressed }) => body(pressed)}
        </Pressable>
      ) : body(false)}
      {divider ? <Divider inset /> : null}
    </View>
  );
}

// ---------- EmptyState ----------
export type EmptyStateProps = {
  /** What this place is for, in a friendly sentence: "아직 기록이 없어요". */
  title: string;
  description?: string;
  /** One natural next step: "첫 기록 남기기". */
  actionLabel?: string;
  onAction?: () => void;
  /** error shows a warning icon; empty shows an inbox. @default "empty" */
  tone?: 'empty' | 'error';
  icon?: LucideIcon;
};

export function EmptyState({ title, description, actionLabel, onAction, tone = 'empty', icon }: EmptyStateProps) {
  const t = useTokens();
  const Icon = icon ?? (tone === 'error' ? WifiOff : Inbox);
  return (
    <View accessibilityRole={tone === 'error' ? 'alert' : undefined} style={{ alignItems: 'center', gap: t.s.md, paddingVertical: t.s.xxl, paddingHorizontal: t.s.lg }}>
      <View style={{ width: 64, height: 64, borderRadius: t.r.pill ? 32 : 0, backgroundColor: t.c.surfaceAlt, alignItems: 'center', justifyContent: 'center' }}>
        <Icon size={30} color={tone === 'error' ? t.c.danger : t.c.primary} />
      </View>
      <Text variant="title" align="center" heading>{title}</Text>
      {description ? <Text variant="body" color="textMuted" align="center">{description}</Text> : null}
      {actionLabel && onAction ? <Button label={actionLabel} onPress={onAction} variant={tone === 'error' ? 'secondary' : 'primary'} /> : null}
    </View>
  );
}

// ---------- List ----------
export type ListProps<T> = {
  /** Items to show. Keep passing the old array while loading again, so old data stays on screen. */
  data: T[];
  /** First load in progress. @default false */
  loading?: boolean;
  /** Plain-Korean sentence of what failed. Shows the error state. */
  error?: string | null;
  /** Required: what "다시 불러오기" does. */
  onRetry: () => void;
  /** Required: what to show when there is nothing yet. */
  empty: { title: string; description?: string; actionLabel?: string; onAction?: () => void };
  renderItem: (item: T, index: number) => React.ReactElement;
  /** Required: a stable id, never the index. */
  keyExtractor: (item: T) => string;
  /** Pull to refresh. */
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Render rows in place instead of in a virtual list. Only for short lists (under about 20 rows) inside a scrolling <Screen>. @default false */
  inline?: boolean;
  /** Placeholder rows while loading. @default 4 */
  skeletonRows?: number;
};

export function List<T>({ data, loading, error, onRetry, empty, renderItem, keyExtractor, onRefresh, refreshing, inline, skeletonRows = 4 }: ListProps<T>) {
  const t = useTokens();
  if (loading && data.length === 0) {
    return (
      <View accessibilityLabel="불러오는 중이에요" accessibilityState={{ busy: true }} style={{ gap: t.s.xs }}>
        {Array.from({ length: skeletonRows }, (_, i) => (
          <View key={i} aria-hidden style={{ flexDirection: 'row', alignItems: 'center', gap: t.s.md, paddingVertical: t.rowPad, paddingHorizontal: t.s.lg }}>
            <View style={{ width: 48, height: 48, borderRadius: t.r.md, backgroundColor: t.c.surfaceAlt }} />
            <View style={{ flex: 1, gap: t.s.sm }}>
              <View style={{ height: 14, width: '60%', borderRadius: t.r.sm, backgroundColor: t.c.surfaceAlt }} />
              <View style={{ height: 12, width: '35%', borderRadius: t.r.sm, backgroundColor: t.c.surfaceAlt }} />
            </View>
          </View>
        ))}
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: t.s.sm, paddingTop: t.s.sm }}>
          <ActivityIndicator size="small" color={t.c.primary} />
          <Text variant="caption" color="textMuted">불러오는 중이에요</Text>
        </View>
      </View>
    );
  }
  if (error && data.length === 0) {
    return <EmptyState tone="error" title="불러오지 못했어요" description={error} actionLabel="다시 불러오기" onAction={onRetry} />;
  }
  if (data.length === 0) return <EmptyState title={empty.title} description={empty.description} actionLabel={empty.actionLabel} onAction={empty.onAction} />;
  const banner = error ? <Banner tone="error" message={error} action={{ label: '다시 불러오기', onPress: onRetry }} /> : null;
  if (inline) {
    return <View>{banner}{data.map((item, i) => <React.Fragment key={keyExtractor(item)}>{renderItem(item, i)}</React.Fragment>)}</View>;
  }
  return (
    <FlatList
      data={data}
      keyExtractor={keyExtractor}
      renderItem={({ item, index }) => renderItem(item, index)}
      ListHeaderComponent={banner}
      refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={t.c.primary} /> : undefined}
      keyboardShouldPersistTaps="handled"
    />
  );
}

// ---------- Badge and Tag ----------
export type BadgeProps = {
  label: string;
  /** Status is always the word plus a colour, never colour alone. @default "neutral" */
  tone?: 'neutral' | 'primary' | 'danger' | 'success' | 'warning';
};

export function Badge({ label, tone = 'neutral' }: BadgeProps) {
  const t = useTokens();
  const bg = tone === 'primary' ? t.c.primary : tone === 'danger' ? t.c.danger : t.c.surfaceAlt;
  const dot = tone === 'success' ? t.c.success : tone === 'warning' ? t.c.warning : null;
  return (
    <View accessibilityLabel={label} style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: t.s.xs, backgroundColor: bg, borderRadius: t.r.pill ? 999 : 0, paddingHorizontal: t.s.sm, paddingVertical: 2 }}>
      {dot ? <View style={{ width: 8, height: 8, borderRadius: t.r.pill ? 4 : 0, backgroundColor: dot }} /> : null}
      <Text variant="caption" weight="semibold" color={tone === 'primary' ? 'onPrimary' : tone === 'danger' ? 'onDanger' : 'text'}>{label}</Text>
    </View>
  );
}

export type TagProps = {
  label: string;
  /** Chosen filter or category. @default false */
  selected?: boolean;
  onPress?: () => void;
};

/** A tappable chip (filter, category). The visible pill is smaller than the 44 pt tap area around it. */
export function Tag({ label, selected, onPress }: TagProps) {
  const t = useTokens();
  const x = useInteract();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: !!selected }} onPress={onPress} {...x.bind} style={{ minHeight: t.minTouch, justifyContent: 'center', flexShrink: 1 }}>
      {({ pressed }) => (
        <View style={[{ backgroundColor: selected ? t.c.primary : x.pressed(pressed) ? t.c.surfaceAlt : t.c.surface, borderWidth: t.bw, borderColor: selected ? t.c.primary : t.c.border, borderRadius: t.r.pill ? 999 : 0, paddingHorizontal: t.s.md, paddingVertical: t.s.xs }, x.ring]}>
          <Text variant="label" color={selected ? 'onPrimary' : 'text'}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

// ---------- Avatar and ImageSlot ----------
export type AvatarProps = {
  /** Used for the initial and the screen reader. */
  name: string;
  /** Picture; if it fails or is missing the initial shows. */
  uri?: string;
  /** 40, 48 or 64. @default "md" */
  size?: 'sm' | 'md' | 'lg';
};
const AVATAR = { sm: 40, md: 48, lg: 64 } as const;

export function Avatar({ name, uri, size = 'md' }: AvatarProps) {
  const t = useTokens();
  const [failed, setFailed] = useState(false);
  const d = AVATAR[size];
  const br = t.r.pill ? d / 2 : 0;
  return (
    <View accessibilityRole="image" accessibilityLabel={name} style={{ width: d, height: d, borderRadius: br, backgroundColor: t.c.surfaceAlt, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      <Text variant={size === 'lg' ? 'title' : 'label'} weight="bold" color="textMuted">{name.trim().slice(0, 1)}</Text>
      {uri && !failed ? <Image source={{ uri }} onError={() => setFailed(true)} accessibilityIgnoresInvertColors style={{ position: 'absolute', width: d, height: d }} /> : null}
    </View>
  );
}

export type ImageSlotProps = {
  /** Describe the picture for screen readers: "아이스 라떼 사진". */
  alt: string;
  uri?: string;
  /** Width:height, fixed so the layout never jumps while loading. @default "4:3" */
  ratio?: '1:1' | '4:3' | '16:9' | '3:4';
  /** Fixed width in points. Leave empty to fill the parent. */
  width?: number;
};
const RATIO = { '1:1': 1, '4:3': 4 / 3, '16:9': 16 / 9, '3:4': 3 / 4 } as const;

/** The placeholder is always there; a picture fades over it when it loads. A missing or broken picture never blocks anything. */
export function ImageSlot({ alt, uri, ratio = '4:3', width }: ImageSlotProps) {
  const t = useTokens();
  const [loaded, setLoaded] = useState(false);
  return (
    <View accessibilityRole="image" accessibilityLabel={alt} style={{ width: width ?? '100%', aspectRatio: RATIO[ratio], borderRadius: t.r.md, backgroundColor: t.c.surfaceAlt, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      <ImageGlyph size={28} color={t.c.textMuted} />
      {uri ? <Image source={{ uri }} onLoad={() => setLoaded(true)} onError={() => setLoaded(false)} accessibilityIgnoresInvertColors style={{ position: 'absolute', width: '100%', height: '100%', opacity: loaded ? 1 : 0 }} resizeMode="cover" /> : null}
    </View>
  );
}

// ---------- Banner ----------
export type BannerProps = {
  /** @default "info" */
  tone?: 'info' | 'warn' | 'error';
  message: string;
  title?: string;
  action?: { label: string; onPress: () => void };
  /** Adds a close button. */
  onDismiss?: () => void;
};

export function Banner({ tone = 'info', message, title, action, onDismiss }: BannerProps) {
  const t = useTokens();
  const colour = tone === 'error' ? t.c.danger : tone === 'warn' ? t.c.warning : t.c.primary;
  const Icon = tone === 'error' ? AlertCircle : tone === 'warn' ? AlertTriangle : Info;
  return (
    <View accessibilityRole={tone === 'error' ? 'alert' : undefined} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: t.s.md, backgroundColor: t.c.surfaceAlt, borderRadius: t.r.md, borderLeftWidth: 4, borderLeftColor: colour, padding: t.s.md }}>
      <Icon size={20} color={colour} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, gap: t.s.xs }}>
        {title ? <Text variant="label" weight="bold">{title}</Text> : null}
        <Text variant="body">{message}</Text>
        {action ? <Button label={action.label} onPress={action.onPress} variant="secondary" size="sm" /> : null}
      </View>
      {onDismiss ? <IconButton icon={X} accessibilityLabel="알림 닫기" onPress={onDismiss} /> : null}
    </View>
  );
}
