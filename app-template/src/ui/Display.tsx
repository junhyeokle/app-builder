import React, { createContext, useContext, useState } from 'react';
import { ActivityIndicator, FlatList, Image, ImageSourcePropType, Pressable, RefreshControl, View, ViewStyle } from 'react-native';
import { AlertCircle, AlertTriangle, BedDouble, ChevronRight, CakeSlice, Camera, Coffee, Croissant, CupSoda, Inbox, Info, Leaf, MapPin, Package, Soup, User, WifiOff, X } from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import { useTokens } from './context';
import { useInteract } from './base';
import { Text } from './Text';
import { Button, IconButton } from './Buttons';
import { BottomReserveCtx, Divider } from './Layout';
import type { SpaceStep } from './tokens';

// ---------- Card ----------
type CardBase = {
  children: React.ReactNode;
  /** raised = the mood's card look (shadow, hairline edge or bold outline); outlined = thin edge only; filled = tinted background; inverse = the one emphasis surface of a screen. @default "raised" */
  variant?: 'raised' | 'outlined' | 'filled' | 'inverse';
  /** @default "lg" */
  padding?: SpaceStep;
  /** Fixed least height (sm 160, md 240, lg 320): a card that switches between states (flashcard front/back, question/answer) keeps one size, so the screen does not jump. */
  minHeight?: 'sm' | 'md' | 'lg';
};
export type CardProps = CardBase & ({ onPress?: undefined; accessibilityLabel?: undefined } | { onPress: () => void; accessibilityLabel: string });

const CARD_MIN = { sm: 160, md: 240, lg: 320 } as const;

export function Card({ children, variant = 'raised', padding = 'lg', minHeight, onPress, accessibilityLabel }: CardProps) {
  const t = useTokens();
  const x = useInteract();
  const bg = variant === 'filled' ? t.c.surfaceAlt : variant === 'inverse' ? t.c.inverse : t.c.surface;
  const base = [
    {
      backgroundColor: bg, borderRadius: t.r.lg, padding: t.s[padding], minHeight: minHeight ? CARD_MIN[minHeight] : undefined, justifyContent: minHeight ? ('center' as const) : undefined,
      borderWidth: variant === 'inverse' || variant === 'filled' ? 0 : variant === 'outlined' ? Math.max(1, t.edgeWidth) : t.edgeWidth, borderColor: t.edge,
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
  /** Second line, muted. */
  subtitle?: string;
  /** Tiny line above the title: a category or status. Use `overlineTone="primary"` for the one that matters. */
  overline?: string;
  overlineTone?: 'muted' | 'primary';
  /** Small facts line under the title: "김민준 · 12월 8일". */
  meta?: string;
  /** Right end of the meta line: a count with its icon, e.g. replies. */
  metaEnd?: { icon: LucideIcon; text: string; label: string };
  /** Left side: an <Avatar>, <ImageSlot> or icon. */
  leading?: React.ReactNode;
  /** Right side: a price, <Badge>, <Stepper> or switch. Stays visible however long the title is. */
  trailing?: React.ReactNode;
  /** Arrow showing that the row opens something. @default false */
  chevron?: boolean;
  /** Makes the whole row a button. */
  onPress?: () => void;
  /** Cut the title after this many lines (ellipsis), so a long or unbroken title never makes a tall row. @default 2 */
  titleLines?: number;
  /** @default 2 */
  subtitleLines?: number;
  /** Line under the row. @default true */
  divider?: boolean;
  /** Side padding inside the row. Leave empty: rows a List draws as cards or an inset group get it, rows directly on a screen (which has its own side padding) do not. Set true for rows inside a <Card padding="none">. */
  padded?: boolean;
};

export function ListRow({ title, subtitle, overline, overlineTone = 'muted', meta, metaEnd, leading, trailing, chevron, onPress, titleLines = 2, subtitleLines = 2, divider = true, padded }: ListRowProps) {
  const t = useTokens();
  const x = useInteract();
  const group = useContext(GroupCtx);
  const pad = (padded ?? !!group) ? t.s.lg : 0;
  const body = (pressed: boolean) => (
    <View style={[{ minHeight: t.minTouch, flexDirection: 'row', alignItems: 'center', gap: t.s.md, paddingVertical: t.rowPad, paddingHorizontal: pad, backgroundColor: onPress && x.pressed(pressed) ? t.c.surfaceAlt : 'transparent' }, onPress ? x.ring : null]}>
      {leading ? <View style={{ flexShrink: 0 }}>{leading}</View> : null}
      <View style={{ flex: 1, gap: 4, minWidth: 0 }}>
        {overline ? <Text variant="caption" weight="semibold" color={overlineTone === 'primary' ? 'primary' : 'textMuted'} lines={1}>{overline}</Text> : null}
        <Text variant="headline" lines={titleLines}>{title}</Text>
        {subtitle ? <Text variant="sub" color="textMuted" lines={subtitleLines}>{subtitle}</Text> : null}
        {meta || metaEnd ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.s.md }}>
            <View style={{ flex: 1, minWidth: 0 }}>{meta ? <Text variant="sub" color="textMuted" lines={1}>{meta}</Text> : null}</View>
            {metaEnd ? (
              <View accessibilityLabel={metaEnd.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <metaEnd.icon size={14} color={t.c.textMuted} />
                <Text variant="caption" color="textMuted" numeric>{metaEnd.text}</Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
      {trailing ? <View style={{ flexShrink: 0, maxWidth: '45%' }}>{trailing}</View> : null}
      {chevron ? <ChevronRight size={18} color={t.c.textMuted} /> : null}
    </View>
  );
  return (
    <View>
      {onPress ? (
        <Pressable accessibilityRole="button" accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title} onPress={onPress} {...x.bind}>
          {({ pressed }) => body(pressed)}
        </Pressable>
      ) : body(false)}
      {group ? (group.last || group.style === 'cards' ? null : <Divider inset />) : divider ? <Divider inset={!!padded} /> : null}
    </View>
  );
}

// ---------- ProductRow ----------
export type ProductRowProps = {
  /** Name of the thing. Takes the full width next to the picture, two lines at most. */
  title: string;
  /** One or two lines about it. */
  description?: string;
  /** Price or other key figure, already formatted: "5,800원". Shown bold, bottom left. */
  price?: string;
  /** Small word above the name: "인기", "하루 12개 한정". Coloured with the accent. */
  badge?: string;
  /** Left picture: an <ImageSlot width={72}>. */
  media?: React.ReactNode;
  /** Bottom right: a <Stepper> or a <Button>. It sits under the text, so a long title never loses width to it. */
  action?: React.ReactNode;
  /** Makes the picture and text one button (open details). */
  onPress?: () => void;
  /** Line under the row. @default true */
  divider?: boolean;
};

export function ProductRow({ title, description, price, badge, media, action, onPress, divider = true }: ProductRowProps) {
  const t = useTokens();
  const x = useInteract();
  const group = useContext(GroupCtx);
  const info = (
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      {badge ? <Text variant="caption" weight="semibold" color="primary">{badge}</Text> : null}
      <Text variant="headline" lines={2}>{title}</Text>
      {description ? <Text variant="sub" color="textMuted" lines={2}>{description}</Text> : null}
    </View>
  );
  const top = (
    <View style={[{ flexDirection: 'row', gap: t.s.md, alignItems: 'flex-start' }, onPress ? x.ring : null]}>
      {media ? <View style={{ flexShrink: 0 }}>{media}</View> : null}
      {info}
    </View>
  );
  return (
    <View>
      <View style={{ paddingTop: t.rowPad + 2, paddingBottom: t.rowPad - 2, paddingHorizontal: group ? t.s.lg : 0 }}>
        {onPress ? <Pressable accessibilityRole="button" accessibilityLabel={description ? `${title}, ${description}` : title} onPress={onPress} {...x.bind}>{top}</Pressable> : top}
        {price || action ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.s.md, marginLeft: media ? 72 + t.s.md : 0, minHeight: t.minTouch, marginTop: -t.s.xs }}>
            {price ? <Text variant="headline" weight="bold" numeric>{price}</Text> : <View />}
            {action}
          </View>
        ) : null}
      </View>
      {group ? (group.last || group.style === 'cards' ? null : <Divider inset />) : divider ? <Divider inset={false} /> : null}
    </View>
  );
}

// ---------- FeatureCard ----------
export type FeatureCardProps = {
  /** Small word on top: "오늘의 추천". */
  eyebrow?: string;
  title: string;
  description?: string;
  /** Formatted price, shown next to the button. */
  price?: string;
  /** Which drawing to show beside the text when there is no photo. @default "coffee" */
  kind?: MediaKind;
  uri?: string;
  /** A bundled picture, e.g. samplePhotos.coffee. */
  source?: number;
  action?: { label: string; onPress: () => void };
};

/** The one emphasis card of a screen: dark surface, big name, one action. Use once per screen. */
export function FeatureCard({ eyebrow, title, description, price, kind = 'coffee', uri, source, action }: FeatureCardProps) {
  const t = useTokens();
  const x = useInteract();
  const Glyph = GLYPH[kind];
  return (
    <Card variant="inverse" padding="lg">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.s.md }}>
        <View style={{ flex: 1, minWidth: 0, gap: t.s.xs }}>
          {eyebrow ? <Text variant="caption" weight="semibold" color="onInverse">{eyebrow}</Text> : null}
          <Text variant="title" heading color="onInverse">{title}</Text>
          {description ? <Text variant="sub" color="onInverse">{description}</Text> : null}
          {action || price ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.s.md, marginTop: t.s.xs }}>
              {price ? <Text variant="headline" weight="bold" color="onInverse" numeric>{price}</Text> : null}
              {action ? (
                <Pressable accessibilityRole="button" accessibilityLabel={action.label} onPress={action.onPress} {...x.bind} style={{ minHeight: t.minTouch, justifyContent: 'center' }}>
                  <View style={[{ height: 36, paddingHorizontal: t.s.lg, borderRadius: Math.min(t.r.button, 18), backgroundColor: t.c.onInverse, justifyContent: 'center' }, x.ring]}>
                    <Text variant="label" color="inverseSurface">{action.label}</Text>
                  </View>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
        <View accessibilityRole="image" accessibilityLabel={`${title} 사진`} style={{ width: 96, height: 96, borderRadius: t.r.pill ? 48 : 0, borderWidth: source || uri ? 0 : 1, borderColor: t.c.onInverse, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', flexShrink: 0 }}>
          <View style={{ position: 'absolute', width: 96, height: 96, backgroundColor: t.c.onInverse, opacity: 0.1 }} />
          <View style={{ position: 'absolute', top: -30, right: -30, width: 72, height: 72, borderRadius: 36, backgroundColor: t.c.onInverse, opacity: 0.12 }} />
          <Glyph size={42} color={t.c.onInverse} strokeWidth={1.5} />
          {uri || source ? <Image source={source ?? { uri }} accessibilityIgnoresInvertColors style={{ position: 'absolute', width: 96, height: 96 }} resizeMode="cover" /> : null}
        </View>
      </View>
    </Card>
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
      <View style={{ width: 56, height: 56, borderRadius: t.r.pill ? 28 : 0, backgroundColor: tone === 'error' ? t.c.surfaceAlt : t.c.media[0].bg, alignItems: 'center', justifyContent: 'center' }}>
        <Icon size={26} strokeWidth={1.75} color={tone === 'error' ? t.c.danger : t.c.media[0].fg} />
      </View>
      <View style={{ gap: t.s.xs, alignItems: 'center' }}>
        <Text variant="headline" align="center" heading>{title}</Text>
        {description ? <Text variant="sub" color="textMuted" align="center">{description}</Text> : null}
      </View>
      {actionLabel && onAction ? <View style={{ alignSelf: 'center' }}><Button label={actionLabel} onPress={onAction} variant="secondary" /></View> : null}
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
  /** Leave empty to follow the mood (t.list): rows, cards or inset. */
  style?: 'rows' | 'cards' | 'inset';
};

// Set by List around each row when the mood draws rows as cards or as an inset group.
const GroupCtx = createContext<{ style: 'cards' | 'inset'; last: boolean } | null>(null);

export function List<T>({ data, loading, error, onRetry, empty, renderItem, keyExtractor, onRefresh, refreshing, inline, skeletonRows = 4, style }: ListProps<T>) {
  const t = useTokens();
  const reserve = useContext(BottomReserveCtx);
  if (loading && data.length === 0) {
    return (
      <View accessibilityLabel="불러오는 중이에요" accessibilityState={{ busy: true }} style={{ gap: 0 }}>
        {Array.from({ length: skeletonRows }, (_, i) => (
          <View key={i} aria-hidden style={{ flexDirection: 'row', gap: t.s.md, paddingVertical: t.rowPad + 2 }}>
            <View style={{ width: 72, height: 72, borderRadius: t.r.md, backgroundColor: t.c.surfaceAlt }} />
            <View style={{ flex: 1, gap: t.s.sm, paddingTop: 4 }}>
              <View style={{ height: 14, width: '55%', borderRadius: t.r.sm, backgroundColor: t.c.surfaceAlt }} />
              <View style={{ height: 12, width: '85%', borderRadius: t.r.sm, backgroundColor: t.c.surfaceAlt }} />
              <View style={{ height: 12, width: '30%', borderRadius: t.r.sm, backgroundColor: t.c.surfaceAlt }} />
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
  const look = style ?? t.list;
  const n = data.length;
  // rows: on the background with hairlines; cards: each item its own card; inset: one rounded block with hairlines inside.
  const wrap = (item: T, i: number) => {
    const el = renderItem(item, i);
    if (look === 'rows') return el;
    const ctx = { style: look, last: i === n - 1 };
    if (look === 'cards') {
      // Shadow on the outer view, clipping on the inner one (iOS drops the shadow of a clipped view).
      return (
        <GroupCtx.Provider value={ctx}>
          <View style={[{ backgroundColor: t.c.surface, borderRadius: t.r.lg, marginBottom: i === n - 1 ? 0 : t.s.md }, t.elev[t.cardElev]]}>
            <View style={{ borderRadius: t.r.lg, borderWidth: t.edgeWidth, borderColor: t.edge, overflow: 'hidden' }}>{el}</View>
          </View>
        </GroupCtx.Provider>
      );
    }
    const box: ViewStyle[] = [{ backgroundColor: t.c.surface, borderLeftWidth: t.edgeWidth, borderRightWidth: t.edgeWidth, borderColor: t.edge, borderTopWidth: i === 0 ? t.edgeWidth : 0, borderBottomWidth: i === n - 1 ? t.edgeWidth : 0,
          borderTopLeftRadius: i === 0 ? t.r.lg : 0, borderTopRightRadius: i === 0 ? t.r.lg : 0, borderBottomLeftRadius: i === n - 1 ? t.r.lg : 0, borderBottomRightRadius: i === n - 1 ? t.r.lg : 0, overflow: 'hidden' }];
    return <GroupCtx.Provider value={ctx}><View style={box}>{el}</View></GroupCtx.Provider>;
  };
  if (inline) {
    return <View style={{ gap: banner ? t.s.md : 0 }}>{banner}<View>{data.map((item, i) => <React.Fragment key={keyExtractor(item)}>{wrap(item, i)}</React.Fragment>)}</View></View>;
  }
  return (
    <FlatList
      data={data}
      keyExtractor={keyExtractor}
      renderItem={({ item, index }) => wrap(item, index)}
      contentContainerStyle={{ paddingBottom: Math.max(t.s.xl, reserve) }}
      ListHeaderComponent={banner}
      refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={t.c.primary} /> : undefined}
      keyboardShouldPersistTaps="handled"
    />
  );
}

// ---------- Badge and Tag ----------
export type BadgeProps = {
  label: string;
  /** Status is always the word plus a colour, never colour alone. primary = outlined in the accent, danger = filled. @default "neutral" */
  tone?: 'neutral' | 'primary' | 'danger' | 'success' | 'warning';
};

/** Always one line: a long label is cut with an ellipsis, never wrapped (it sits in rows and on cards). */
export function Badge({ label, tone = 'neutral' }: BadgeProps) {
  const t = useTokens();
  const bg = tone === 'danger' ? t.c.danger : tone === 'primary' ? 'transparent' : t.c.surfaceAlt;
  const dot = tone === 'success' ? t.c.success : tone === 'warning' ? t.c.warning : null;
  return (
    <View accessibilityLabel={label} style={{ alignSelf: 'flex-start', maxWidth: '100%', flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: t.s.xs, backgroundColor: bg, borderWidth: tone === 'primary' ? 1 : 0, borderColor: t.c.primary, borderRadius: t.r.pill ? 999 : 0, paddingHorizontal: t.s.sm, paddingVertical: 2 }}>
      {dot ? <View style={{ width: 6, height: 6, borderRadius: t.r.pill ? 3 : 0, backgroundColor: dot }} /> : null}
      <Text variant="caption" weight="semibold" color={tone === 'primary' ? 'primary' : tone === 'danger' ? 'onDanger' : 'text'} lines={1}>{label}</Text>
    </View>
  );
}

export type TagProps = {
  label: string;
  /** Chosen filter or category. @default false */
  selected?: boolean;
  onPress?: () => void;
};

/** A tappable chip (filter, category). The visible pill is 36 high, the tap area around it 44. Selected is the dark ink colour, not the accent. */
export function Tag({ label, selected, onPress }: TagProps) {
  const t = useTokens();
  const x = useInteract();
  const flat = t.flat;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: !!selected }} onPress={onPress} {...x.bind} style={{ minHeight: t.minTouch, justifyContent: 'center', flexShrink: 1 }}>
      {({ pressed }) => (
        <View style={[{ height: 36, justifyContent: 'center', backgroundColor: selected ? t.c.text : x.pressed(pressed) ? t.c.surfaceAlt : t.c.surface, borderWidth: flat ? t.bw : 1, borderColor: selected ? t.c.text : flat ? t.c.border : t.c.hairline, borderRadius: Math.min(t.r.button, 18), paddingHorizontal: t.s.lg }, x.ring]}>
          <Text variant="label" color={selected ? 'inverse' : 'text'} lines={1}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

// ---------- Avatar and ImageSlot ----------
export type MediaKind = 'coffee' | 'drink' | 'dessert' | 'bread' | 'meal' | 'person' | 'photo' | 'place' | 'room' | 'product' | 'nature';
const GLYPH = { coffee: Coffee, drink: CupSoda, dessert: CakeSlice, bread: Croissant, meal: Soup, person: User, photo: Camera, place: MapPin, room: BedDouble, product: Package, nature: Leaf } as const;
const KIND_TINT = { coffee: 0, drink: 3, dessert: 2, bread: 1, meal: 0, person: 1, photo: 0, place: 3, room: 1, product: 2, nature: 2 } as const;
const tintOf = (key: string) => { let h = 0; for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 997; return h % 4; };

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
  const tint = t.c.media[tintOf(name)];
  return (
    <View accessibilityRole="image" accessibilityLabel={name} style={{ width: d, height: d, borderRadius: br, backgroundColor: tint.bg, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      <Text variant={size === 'lg' ? 'title' : 'label'} weight="bold" color="text">{name.trim().slice(0, 1)}</Text>
      {uri && !failed ? <Image source={{ uri }} onError={() => setFailed(true)} accessibilityIgnoresInvertColors style={{ position: 'absolute', width: d, height: d }} /> : null}
    </View>
  );
}

export type ImageSlotProps = {
  /** Describe the picture for screen readers: "아이스 라떼 사진". */
  alt: string;
  uri?: string;
  /** Which line drawing shows while there is no photo. @default "photo" */
  kind?: MediaKind;
  /** Which of the four soft tints (0-3). Leave empty: the same alt always gets the same tint. */
  tint?: 0 | 1 | 2 | 3;
  /** Width:height, fixed so the layout never jumps while loading. @default "4:3" */
  ratio?: '1:1' | '4:3' | '16:9' | '3:4';
  /** Fixed width in points. Leave empty to fill the parent. */
  width?: number;
  /** A bundled picture instead of a uri, e.g. samplePhotos.coffee. */
  source?: number;
  /** Corner rounding. none for a picture that sits flush at the top of a card. @default "md" */
  rounded?: 'none' | 'md' | 'lg';
};
const RATIO = { '1:1': 1, '4:3': 4 / 3, '16:9': 16 / 9, '3:4': 3 / 4 } as const;

/** Empty it is a soft tinted block with a line drawing; with `uri` the photo fades in over it. A missing or broken photo never blocks anything. */
export function ImageSlot({ alt, uri, source, kind = 'photo', tint, ratio = '4:3', width, rounded = 'md' }: ImageSlotProps) {
  const t = useTokens();
  const [loaded, setLoaded] = useState(false);
  const [w, setW] = useState(width ?? 0);
  const c = t.c.media[tint ?? (kind === 'photo' ? tintOf(alt) : KIND_TINT[kind])];
  const Glyph = GLYPH[kind];
  const ring = Math.round(w * 0.95);
  return (
    <View
      accessibilityRole="image" accessibilityLabel={alt}
      onLayout={width ? undefined : (e) => setW(e.nativeEvent.layout.width)}
      style={{ width: width ?? '100%', aspectRatio: RATIO[ratio], borderRadius: rounded === 'none' ? 0 : t.r[rounded], backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}
    >
      {w > 0 ? (
        <>
          <View style={{ position: 'absolute', top: -ring * 0.3, right: -ring * 0.3, width: ring, height: ring, borderRadius: ring / 2, backgroundColor: c.fg, opacity: 0.1 }} />
          <View style={{ position: 'absolute', bottom: -ring * 0.45, left: -ring * 0.2, width: ring * 0.8, height: ring * 0.8, borderRadius: ring * 0.4, backgroundColor: c.fg, opacity: 0.06 }} />
          <Glyph size={Math.max(18, Math.min(64, Math.round(w * 0.44)))} color={c.fg} strokeWidth={1.6} />
        </>
      ) : null}
      {uri || source ? <Image source={(source ?? { uri }) as ImageSourcePropType} onLoad={() => setLoaded(true)} onError={() => setLoaded(false)} accessibilityIgnoresInvertColors style={{ position: 'absolute', width: '100%', height: '100%', opacity: loaded ? 1 : 0 }} resizeMode="cover" /> : null}
    </View>
  );
}

// ---------- Banner ----------
export type BannerProps = {
  /** info is quiet (grey); warn and error colour only the icon. @default "info" */
  tone?: 'info' | 'warn' | 'error';
  message: string;
  title?: string;
  action?: { label: string; onPress: () => void };
  /** Adds a close button. */
  onDismiss?: () => void;
};

export function Banner({ tone = 'info', message, title, action, onDismiss }: BannerProps) {
  const t = useTokens();
  const colour = tone === 'error' ? t.c.danger : tone === 'warn' ? t.c.warning : t.c.textMuted;
  const Icon = tone === 'error' ? AlertCircle : tone === 'warn' ? AlertTriangle : Info;
  return (
    <View accessibilityRole={tone === 'error' ? 'alert' : undefined} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: t.s.md, backgroundColor: t.c.surfaceAlt, borderRadius: t.r.md, paddingVertical: t.s.md, paddingLeft: t.s.md, paddingRight: onDismiss ? t.s.xs : t.s.md, borderWidth: t.flat ? t.bw : 0, borderColor: t.c.border }}>
      <Icon size={18} color={colour} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, gap: 2, paddingTop: 1 }}>
        {title ? <Text variant="label">{title}</Text> : null}
        <Text variant="sub">{message}</Text>
        {action ? <View style={{ marginTop: t.s.xs }}><Button label={action.label} onPress={action.onPress} variant="secondary" size="sm" /></View> : null}
      </View>
      {onDismiss ? <IconButton icon={X} accessibilityLabel="알림 닫기" onPress={onDismiss} /> : null}
    </View>
  );
}
