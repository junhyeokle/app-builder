import React, { useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import Svg, { Circle, G } from 'react-native-svg';
import { Chip as PaperChip, DataTable, ProgressBar as PaperProgressBar } from './paper';
import { Star, TrendingDown, TrendingUp } from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import { useTokens } from './context';
import { useInteract } from './base';
import { Text } from './Text';
import { ImageSlot } from './Display';
import type { MediaKind } from './Display';

// ---------- MediaCard ----------
export type MediaCardProps = {
  /** Name of the thing. Two lines at most. */
  title: string;
  /** One muted line: place, size, author. */
  subtitle?: string;
  /** Key figure under the text, already formatted: "1박 128,000원". */
  price?: string;
  /** Small accent word above the title: "인기", "새로 나옴". */
  badge?: string;
  /** Rating 0-5 shown as a star and the number. */
  rating?: number;
  /** Describe the picture for screen readers. */
  alt: string;
  uri?: string;
  /** A bundled picture, e.g. samplePhotos.room. */
  source?: number;
  /** Drawing while there is no photo. @default "photo" */
  kind?: MediaKind;
  /** @default "4:3" */
  ratio?: '1:1' | '4:3' | '16:9' | '3:4';
  onPress?: () => void;
  /** Top-right corner over the picture: an <IconButton> (favourite). */
  corner?: React.ReactNode;
};

/** A picture on top and a few lines under it. For grids (<Grid columns={2}>) and sideways carousels. Follows the mood's card look. */
export function MediaCard({ title, subtitle, price, badge, rating, alt, uri, source, kind, ratio = '4:3', onPress, corner }: MediaCardProps) {
  const t = useTokens();
  const x = useInteract();
  // Lifted and soft moods frame the card; flat and hairline moods leave the picture bare on the page.
  const framed = t.cardElev > 0;
  const body = (
    <View style={{ gap: t.s.sm }}>
      <View>
        <ImageSlot alt={alt} uri={uri} source={source} kind={kind} ratio={ratio} rounded={framed ? 'none' : 'md'} />
        {corner ? <View style={{ position: 'absolute', top: t.s.xs, right: t.s.xs }}>{corner}</View> : null}
      </View>
      <View style={{ gap: 2, paddingHorizontal: framed ? t.s.md : 0, paddingBottom: framed ? t.s.md : 0 }}>
        {badge ? <Text variant="caption" weight="semibold" color="primary">{badge}</Text> : null}
        <View style={{ flexDirection: 'row', gap: t.s.sm, alignItems: 'flex-start' }}>
          <View style={{ flex: 1, minWidth: 0 }}><Text variant="headline" lines={2}>{title}</Text></View>
          {rating !== undefined ? <RatingStars value={rating} compact /> : null}
        </View>
        {subtitle ? <Text variant="sub" color="textMuted" lines={1}>{subtitle}</Text> : null}
        {price ? <Text variant="headline" weight="bold" numeric>{price}</Text> : null}
      </View>
    </View>
  );
  const frame = framed
    ? [{ backgroundColor: t.c.surface, borderRadius: t.r.lg }, t.elev[t.cardElev]]
    : [];
  const clip = framed ? { borderRadius: t.r.lg, overflow: 'hidden' as const, borderWidth: t.edgeWidth, borderColor: t.edge } : {};
  if (!onPress) return <View style={frame}><View style={clip}>{body}</View></View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title} onPress={onPress} {...x.bind} style={({ pressed }) => [frame, { opacity: pressed ? 0.85 : 1 }, x.ring]}>
      <View style={clip}>{body}</View>
    </Pressable>
  );
}

// ---------- Carousel ----------
export type CarouselProps<T> = {
  data: T[];
  /** Required: a stable id. */
  keyExtractor: (item: T) => string;
  renderItem: (item: T, index: number) => React.ReactElement;
  /** Width of one item in points. @default 240 */
  itemWidth?: number;
  /** Dots under the row that show the position. @default false */
  dots?: boolean;
};

/** A sideways-scrolling row of cards (MediaCard) that reaches the screen edges. Put it directly in a <Screen>. */
export function Carousel<T>({ data, keyExtractor, renderItem, itemWidth = 240, dots }: CarouselProps<T>) {
  const t = useTokens();
  const [index, setIndex] = useState(0);
  const step = itemWidth + t.s.md;
  return (
    <View style={{ gap: t.s.sm }}>
      <FlatList
        horizontal
        data={data}
        keyExtractor={keyExtractor}
        showsHorizontalScrollIndicator={false}
        snapToInterval={step}
        decelerationRate="fast"
        style={{ marginHorizontal: -t.gutter }}
        contentContainerStyle={{ paddingHorizontal: t.gutter, paddingVertical: t.s.sm, gap: t.s.md }}
        onScroll={dots ? (e) => setIndex(Math.max(0, Math.min(data.length - 1, Math.round(e.nativeEvent.contentOffset.x / step)))) : undefined}
        scrollEventThrottle={32}
        renderItem={({ item, index: i }) => <View style={{ width: itemWidth }}>{renderItem(item, i)}</View>}
      />
      {dots && data.length > 1 ? (
        <View aria-hidden style={{ flexDirection: 'row', justifyContent: 'center', gap: 6 }}>
          {data.map((d, i) => <View key={keyExtractor(d)} style={{ width: i === index ? 16 : 6, height: 6, borderRadius: 3, backgroundColor: i === index ? t.c.primary : t.c.border }} />)}
        </View>
      ) : null}
    </View>
  );
}

// ---------- StatTile ----------
export type StatTileProps = {
  /** What is measured: "이번 달 지출". */
  label: string;
  /** The number, already formatted: "482,000원", "7일". */
  value: string;
  /** Change against before, already formatted: "+12%". */
  delta?: string;
  /** Whether the change is good, bad or neither; never colour alone (an arrow is drawn). @default "neutral" */
  trend?: 'up' | 'down' | 'neutral';
  /** Small icon above the label. */
  icon?: LucideIcon;
  /** tinted = a pale coloured tile (playful, summary rows); plain = the mood's card. @default "plain" */
  tone?: 'plain' | 'tinted';
  /** Which of the four tints (tinted tone). @default 0 */
  tint?: 0 | 1 | 2 | 3;
};

/** One figure with its label: totals, streaks, counts. Put 2-3 in a <Grid>. */
export function StatTile({ label, value, delta, trend = 'neutral', icon: Icon, tone = 'plain', tint = 0 }: StatTileProps) {
  const t = useTokens();
  const tinted = tone === 'tinted';
  const m = t.c.media[tint];
  const Arrow = trend === 'up' ? TrendingUp : trend === 'down' ? TrendingDown : null;
  return (
    <View accessibilityLabel={`${label} ${value}${delta ? `, ${delta}` : ''}`} style={[{ backgroundColor: tinted ? m.bg : t.c.surface, borderRadius: t.r.lg, padding: t.s.lg, gap: t.s.xs, borderWidth: tinted ? 0 : t.edgeWidth, borderColor: t.edge }, tinted ? null : t.elev[t.cardElev]]}>
      {Icon ? <Icon size={20} color={tinted ? m.fg : t.c.textMuted} strokeWidth={2} /> : null}
      <Text variant="sub" color={tinted ? 'text' : 'textMuted'} lines={1}>{label}</Text>
      <Text variant="title" weight="bold" numeric lines={1}>{value}</Text>
      {delta ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          {Arrow ? <Arrow size={14} color={t.c.text} /> : null}
          <Text variant="caption" weight="semibold" numeric>{delta}</Text>
        </View>
      ) : null}
    </View>
  );
}

// ---------- PriceRow ----------
export type PriceRowProps = {
  /** What the amount is: "상품 금액", "배송비", "합계". */
  label: string;
  /** Already formatted: "12,500원". */
  value: string;
  /** The total line: bigger and bold. @default false */
  total?: boolean;
  /** Muted line under the label: "3개". */
  note?: string;
  /** Show the value as a discount (muted, with a minus already in the text). @default false */
  discount?: boolean;
};

/** One line of a receipt or summary: label left, amount right, digits aligned. Stack several; the last one total. */
export function PriceRow({ label, value, total, note, discount }: PriceRowProps) {
  const t = useTokens();
  return (
    <View style={{ flexDirection: 'row', alignItems: total ? 'center' : 'flex-start', gap: t.s.md, paddingVertical: total ? t.s.sm : 2 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text variant={total ? 'headline' : 'body'} color={total ? 'text' : 'textMuted'}>{label}</Text>
        {note ? <Text variant="caption" color="textMuted">{note}</Text> : null}
      </View>
      <Text variant={total ? 'title' : 'body'} weight={total ? 'bold' : 'semibold'} color={discount ? 'primary' : 'text'} numeric>{value}</Text>
    </View>
  );
}

// ---------- RatingStars ----------
export type RatingStarsProps = {
  /** 0 to 5; halves are rounded to the nearest half star. */
  value: number;
  /** Lets the user choose a rating by tapping a star. */
  onChange?: (value: number) => void;
  /** Number of reviews shown after the stars: 128 -> "(128)". */
  count?: number;
  /** One star and the number ("4.8"), for tight places. @default false */
  compact?: boolean;
};

/** Star rating, read-only or tappable. Stars use the text colour, never the accent. */
export function RatingStars({ value, onChange, count, compact }: RatingStarsProps) {
  const t = useTokens();
  const v = Math.max(0, Math.min(5, Math.round(value * 2) / 2));
  if (compact) {
    return (
      <View accessibilityLabel={`별점 ${value.toFixed(1)}점`} style={{ flexDirection: 'row', alignItems: 'center', gap: 3, flexShrink: 0 }}>
        <Star size={14} color={t.c.text} fill={t.c.text} />
        <Text variant="sub" weight="semibold" numeric>{value.toFixed(1)}</Text>
      </View>
    );
  }
  const stars = [1, 2, 3, 4, 5].map((n) => {
    const full = v >= n;
    const half = !full && v >= n - 0.5;
    const glyph = (
      <View style={{ width: 22, height: 22 }}>
        <Star size={22} color={t.c.text} strokeWidth={1.75} />
        {full || half ? (
          <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: full ? 22 : 11, overflow: 'hidden' }}>
            <Star size={22} color={t.c.text} fill={t.c.text} strokeWidth={1.75} />
          </View>
        ) : null}
      </View>
    );
    if (!onChange) return <React.Fragment key={n}>{glyph}</React.Fragment>;
    return (
      <Pressable key={n} accessibilityRole="button" accessibilityLabel={`별 ${n}개`} accessibilityState={{ selected: v >= n }} onPress={() => onChange(n)} style={{ width: t.minTouch, height: t.minTouch, alignItems: 'center', justifyContent: 'center' }}>
        {glyph}
      </Pressable>
    );
  });
  return (
    <View accessibilityLabel={onChange ? undefined : `별점 5점 중 ${v}점${count !== undefined ? `, 리뷰 ${count}개` : ''}`} style={{ flexDirection: 'row', alignItems: 'center', gap: onChange ? 0 : 2 }}>
      {stars}
      {count !== undefined ? <View style={{ marginLeft: t.s.xs }}><Text variant="sub" color="textMuted" numeric>({count.toLocaleString('ko-KR')})</Text></View> : null}
    </View>
  );
}

// ---------- ChatBubble ----------
export type ChatBubbleProps = {
  text: string;
  /** mine = right, accent colour; theirs = left, neutral. */
  from: 'mine' | 'theirs';
  /** Small line under the bubble: "오후 3:12", "읽음". */
  meta?: string;
  /** Sender name above a "theirs" bubble (group chats, AI assistant name). */
  author?: string;
};

/** One message in a conversation (AI chat, notes to self, a support thread). Put them in a <Stack gap="sm">. */
export function ChatBubble({ text, from, meta, author }: ChatBubbleProps) {
  const t = useTokens();
  const mine = from === 'mine';
  const r = Math.max(t.r.lg, 8);
  return (
    <View style={{ alignItems: mine ? 'flex-end' : 'flex-start', gap: 2 }}>
      {author && !mine ? <Text variant="caption" color="textMuted">{author}</Text> : null}
      <View style={{
        maxWidth: '82%', paddingHorizontal: t.s.md, paddingVertical: t.s.sm + 2, backgroundColor: mine ? t.c.primary : t.c.surfaceAlt,
        borderRadius: r, borderBottomRightRadius: mine ? Math.min(r, 4) : r, borderBottomLeftRadius: mine ? r : Math.min(r, 4),
        borderWidth: t.flat && !mine ? t.bw : 0, borderColor: t.c.border,
      }}>
        <Text variant="body" color={mine ? 'onPrimary' : 'text'}>{text}</Text>
      </View>
      {meta ? <Text variant="caption" color="textMuted">{meta}</Text> : null}
    </View>
  );
}

// ---------- Chip ----------
export type ChipProps = {
  label: string;
  /** Chosen state for filters. */
  selected?: boolean;
  onPress?: () => void;
  /** Adds a remove (x) button: entered keywords, chosen people. */
  onClose?: () => void;
  icon?: LucideIcon;
};

/** Library: react-native-paper Chip. A compact chip with an optional icon and remove button. For plain filters <Tag> is enough. */
export function Chip({ label, selected, onPress, onClose, icon: Icon }: ChipProps) {
  const t = useTokens();
  return (
    <PaperChip
      selected={selected}
      showSelectedCheck={false}
      onPress={onPress}
      onClose={onClose}
      closeIconAccessibilityLabel={`${label} 지우기`}
      accessibilityLabel={label}
      icon={Icon ? ({ size, color }) => <Icon size={size} color={color} /> : undefined}
      mode="outlined"
      selectedColor={selected ? t.c.bg : t.c.text}
      textStyle={{ ...t.font('600'), fontSize: 14 }}
      style={{ minHeight: 36, backgroundColor: selected ? t.c.text : t.c.surface, borderColor: selected ? t.c.text : t.flat ? t.c.border : t.c.hairline, borderWidth: t.flat ? t.bw : 1, borderRadius: Math.min(t.r.button, 18) }}
    >
      {label}
    </PaperChip>
  );
}

// ---------- ProgressBar ----------
export type ProgressBarProps = {
  /** 0 to 1. Leave empty for an unknown amount (moving bar). */
  value?: number;
  /** What is progressing, shown above with the percentage: "목표까지". */
  label?: string;
};

/** Library: react-native-paper ProgressBar. Progress toward a goal or of a task. */
export function ProgressBar({ value, label }: ProgressBarProps) {
  const t = useTokens();
  const pct = value === undefined ? null : Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <View style={{ gap: t.s.xs }}>
      {label ? (
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: t.s.md }}>
          <Text variant="sub" color="textMuted">{label}</Text>
          {pct !== null ? <Text variant="sub" weight="semibold" numeric>{pct}%</Text> : null}
        </View>
      ) : null}
      <PaperProgressBar
        progress={value ?? 0}
        indeterminate={value === undefined}
        color={t.c.primary}
        accessibilityLabel={label ?? '진행률'}
        style={{ height: 8, borderRadius: t.r.pill ? 4 : 0, backgroundColor: t.c.surfaceAlt }}
        fillStyle={{ borderRadius: t.r.pill ? 4 : 0 }}
      />
    </View>
  );
}

// ---------- CategoryChart ----------
export type CategoryChartProps = {
  /** One entry per category, already counted: [{ label: "동물", value: 12 }]. Colours are t.chart in this order. */
  data: { label: string; value: number }[];
  /** bars = compare categories (any number); donut = share of one whole (2-6 categories). @default "bars" */
  kind?: 'bars' | 'donut';
  /** How a value is shown, e.g. (n) => `${n}개`. */
  format?: (n: number) => string;
  /** What the chart shows, read by screen readers: "분야별 정답 수". */
  label: string;
  /** Shown when every value is 0. @default "아직 기록이 없어요" */
  emptyText?: string;
};

/** Library: react-native-svg. Category totals as labelled bars or a donut with a legend; every category has its own contrast-checked colour (t.chart), and the numbers are always written out. */
export function CategoryChart({ data, kind = 'bars', format = (n) => n.toLocaleString('ko-KR'), label, emptyText = '아직 기록이 없어요' }: CategoryChartProps) {
  const t = useTokens();
  const rows = data.filter((d) => Number.isFinite(d.value) && d.value > 0);
  const total = rows.reduce((sum, d) => sum + d.value, 0);
  const max = Math.max(0, ...rows.map((d) => d.value));
  const color = (i: number) => t.chart[i % t.chart.length];
  const pct = (v: number) => `${Math.round((v / total) * 100)}%`;
  if (total === 0) return <View accessibilityLabel={`${label}: ${emptyText}`} style={{ paddingVertical: t.s.lg, alignItems: 'center' }}><Text variant="sub" color="textMuted">{emptyText}</Text></View>;
  const summary = `${label}: ${rows.map((d) => `${d.label} ${format(d.value)}`).join(', ')}`;
  const legend = (
    <View style={{ gap: t.s.sm, flex: 1, minWidth: 0 }}>
      {rows.map((d, i) => (
        <View key={d.label} style={{ flexDirection: 'row', alignItems: 'center', gap: t.s.sm }}>
          <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: color(i), flexShrink: 0 }} />
          <View style={{ flex: 1, minWidth: 0 }}><Text variant="sub" lines={1}>{d.label}</Text></View>
          <Text variant="sub" weight="semibold" numeric>{format(d.value)}</Text>
          <Text variant="caption" color="textMuted" numeric>{pct(d.value)}</Text>
        </View>
      ))}
    </View>
  );
  if (kind === 'donut') {
    const size = 132;
    const stroke = 22;
    const r = (size - stroke) / 2;
    const len = 2 * Math.PI * r;
    // A lone category is a full ring with its share written in the middle, never a plain disc.
    const gap = rows.length > 1 ? 2 : 0;
    let start = 0;
    return (
      <View accessibilityLabel={summary} style={{ flexDirection: 'row', alignItems: 'center', gap: t.s.lg, flexWrap: 'wrap' }}>
        <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
          <Svg width={size} height={size} style={{ position: 'absolute' }}>
            <G transform={`rotate(-90 ${size / 2} ${size / 2})`}>
            <Circle cx={size / 2} cy={size / 2} r={r} stroke={t.c.surfaceAlt} strokeWidth={stroke} fill="none" />
            {rows.map((d, i) => {
              const part = (d.value / total) * len;
              const el = <Circle key={d.label} cx={size / 2} cy={size / 2} r={r} stroke={color(i)} strokeWidth={stroke} fill="none" strokeDasharray={`${Math.max(0, part - gap)} ${len}`} strokeDashoffset={-start} />;
              start += part;
              return el;
            })}
            </G>
          </Svg>
          <Text variant="headline" weight="bold" numeric>{rows.length === 1 ? '100%' : format(total)}</Text>
          <Text variant="caption" color="textMuted" lines={1}>{rows.length === 1 ? rows[0].label : '합계'}</Text>
        </View>
        {legend}
      </View>
    );
  }
  return (
    <View accessibilityLabel={summary} style={{ gap: t.s.md }}>
      {rows.map((d, i) => (
        <View key={d.label} style={{ gap: t.s.xs }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.s.sm }}>
            <View style={{ flex: 1, minWidth: 0 }}><Text variant="sub" lines={1}>{d.label}</Text></View>
            <Text variant="sub" weight="semibold" numeric>{format(d.value)}</Text>
          </View>
          <View style={{ height: 10, borderRadius: t.r.pill ? 5 : 0, backgroundColor: t.c.surfaceAlt, overflow: 'hidden' }}>
            <View style={{ width: `${Math.max(2, (d.value / max) * 100)}%`, height: '100%', borderRadius: t.r.pill ? 5 : 0, backgroundColor: color(i) }} />
          </View>
        </View>
      ))}
    </View>
  );
}

// ---------- Table ----------
export type TableProps = {
  /** Column titles. Set numeric on columns of numbers: they align right. */
  columns: { title: string; numeric?: boolean }[];
  /** Cells as text, in column order. Each row needs a stable key. */
  rows: { key: string; cells: string[]; onPress?: () => void }[];
  /** Shown when rows is empty. @default "아직 항목이 없어요" */
  emptyText?: string;
};

/** Library: react-native-paper DataTable. A small table of figures (records, scores, a schedule). Few columns: phones are narrow. */
export function Table({ columns, rows, emptyText = '아직 항목이 없어요' }: TableProps) {
  const t = useTokens();
  const cellText = { color: t.c.text, fontSize: 14, ...t.font('400') };
  return (
    <View style={{ backgroundColor: t.c.surface, borderRadius: t.r.lg, borderWidth: Math.max(1, t.edgeWidth), borderColor: t.edge, overflow: 'hidden' }}>
      <DataTable>
        <DataTable.Header style={{ borderBottomColor: t.edge, backgroundColor: t.c.surfaceAlt }}>
          {columns.map((c) => <DataTable.Title key={c.title} numeric={c.numeric} textStyle={{ color: t.c.textMuted, ...t.font('600') }}>{c.title}</DataTable.Title>)}
        </DataTable.Header>
        {rows.length === 0 ? (
          <View style={{ padding: t.s.lg }}><Text variant="sub" color="textMuted" align="center">{emptyText}</Text></View>
        ) : rows.map((r) => (
          <DataTable.Row key={r.key} onPress={r.onPress} style={{ borderBottomColor: t.c.hairline, minHeight: t.minTouch }}>
            {r.cells.map((cell, i) => <DataTable.Cell key={i} numeric={columns[i]?.numeric} textStyle={[cellText, columns[i]?.numeric ? { fontVariant: ['tabular-nums'] } : null]}>{cell}</DataTable.Cell>)}
          </DataTable.Row>
        ))}
      </DataTable>
    </View>
  );
}
