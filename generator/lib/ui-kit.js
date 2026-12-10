// The platform UI kit (app-template/src/ui, imported as '@/ui') as prompt text.
//
// Generated apps used to invent their whole look from nothing on every build
// (freeform.js gave "full creative freedom ... what UI"), and the results
// looked amateur. The kit is now copied into every project by
// lib/scaffold.js (syncPlatformSetup) and kept out of the model's reach
// (filterPlatformFiles); this file tells the model what is in it.
//
// Single source: everything below is read from src/ui/catalog.json, which
// generator/scripts/ui-kit-catalog.mjs builds from the kit's own source, so
// the prompt cannot describe a part or prop that does not exist.
const fs = require('fs');
const path = require('path');

const UI_DIR = path.resolve(__dirname, '..', '..', 'app-template', 'src', 'ui');
const readCatalog = () => JSON.parse(fs.readFileSync(path.join(UI_DIR, 'catalog.json'), 'utf8'));

// Types as the model needs to read them: functions become "fn", long node types shorter.
const shortType = (type) =>
  type
    .replace(/\(\s*[^()]*\)\s*=>\s*[A-Za-z.<>[\]|' ]+/g, 'fn')
    .replace(/React\.ReactNode/g, 'node')
    .replace(/React\.ReactElement/g, 'element')
    .replace(/LucideIcon/g, 'Icon')
    .replace(/\s+/g, ' ');

function partLine(p) {
  if (p.signature) return `- ${p.name}: ${p.signature} - ${p.purpose}${p.example ? ` e.g. ${p.example}` : ''}`;
  const props = (p.props || [])
    .filter((x) => x.name !== 'children')
    .map((x) => {
      const def = x.default && x.default !== 'false' ? ` = ${x.default.replace(/^"(.*)"$/, '$1')}` : '';
      return `${x.name}${x.required ? '' : '?'}: ${shortType(x.type)}${def}`;
    });
  return `- <${p.name}${props.length ? ` ${props.join(', ')}` : ''}> - ${p.purpose}${p.example ? ` e.g. ${p.example}` : ''}`;
}

const EXAMPLES = `Example compositions (follow the pattern; adapt names and data):
// src/app/_layout.tsx
import { Stack } from 'expo-router';
import { TokenProvider } from '@/ui';
export default function RootLayout() {
  return <TokenProvider mood="cozy" scheme="auto"><Stack screenOptions={{ headerShown: false }} /></TokenProvider>;
}
// a list screen with pictures (src/app/(tabs)/index.tsx)
const t = useTokens();
<Screen gap="lg" footer={<BottomBar label="주문하기" summary={count ? \`\${count}개 · \${won(total)}\` : undefined} disabled={count === 0} disabledReason="메뉴를 담으면 주문할 수 있어요" onPress={order} />}>
  <ScreenHeader overline="모모 카페" title="오늘의 메뉴" action={{ icon: Search, label: '메뉴 검색', onPress: openSearch }} />
  {t.layout.emphasis === 'inverse' ? <FeatureCard eyebrow="이번 주 인기" title={pick.name} price={won(pick.price)} kind="coffee" action={{ label: '담기', onPress: () => add(pick.id) }} /> : null}
  <SegmentedTabs variant="underline" options={CATS} value={cat} onChange={setCat} />
  <List inline data={items} loading={loading} error={error} onRetry={load} keyExtractor={(m) => m.id} empty={{ title: '아직 메뉴가 없어요' }}
    renderItem={(m) => <ProductRow title={m.name} description={m.desc} price={won(m.price)} media={<ImageSlot alt={\`\${m.name} 사진\`} kind="coffee" ratio="1:1" width={72} />} action={<Stepper collapseAtMin label={\`\${m.name} 수량\`} value={qty[m.id] ?? 0} onChange={(n) => setQty(m.id, n)} />} />} />
</Screen>
// a collection that follows the mood's layout hint
{t.layout.collection === 'grid' ? <Grid columns={2}>{stays.map((s) => <MediaCard key={s.id} title={s.name} subtitle={s.area} price={won(s.price)} alt={\`\${s.name} 사진\`} kind="room" onPress={() => router.push(\`/stay/\${s.id}\`)} />)}</Grid>
 : t.layout.collection === 'carousel' ? <Carousel data={stays} keyExtractor={(s) => s.id} dots renderItem={(s) => <MediaCard title={s.name} alt={\`\${s.name} 사진\`} kind="room" />} />
 : <List inline data={stays} keyExtractor={(s) => s.id} onRetry={load} empty={{ title: '아직 숙소가 없어요' }} renderItem={(s) => <ListRow title={s.name} subtitle={s.area} leading={<ImageSlot alt={\`\${s.name} 사진\`} kind="room" ratio="1:1" width={56} />} chevron onPress={() => router.push(\`/stay/\${s.id}\`)} />} />}
// a detail screen
<Screen gap="lg" footer={<BottomBar label="예약하기" summary={\`\${nights}박 · \${won(total)}\`} onPress={book} />}>
  <TopBar title="숙소 정보" onBack={() => router.back()} />
  <ImageSlot alt="숙소 사진" kind="room" ratio="4:3" rounded="lg" />
  <Stack gap="xs"><Text variant="caption" color="textMuted">강원 평창</Text><Text variant="title" heading>{stay.name}</Text><RatingStars value={stay.rating} count={stay.reviews} /></Stack>
  <Row justify="between"><Text variant="headline">숙박 일수</Text><Stepper label="숙박 일수" value={nights} min={1} onChange={setNights} /></Row>
  <Stack gap="none"><PriceRow label="숙박" value={won(price)} /><Divider /><PriceRow total label="합계" value={won(total)} /></Stack>
</Screen>
// a form screen
<Screen footer={<BottomBar label="저장" disabled={!title.trim()} disabledReason="제목을 입력하면 저장할 수 있어요" loading={saving} onPress={save} />}>
  <TopBar title="새 기록" onBack={() => router.back()} />
  <Stack gap="lg">
    <TextField label="제목" required value={title} onChangeText={setTitle} error={titleError} />
    <Select label="분류" value={kind} onChange={setKind} options={KINDS} />
    <TextField label="메모" multiline value={memo} onChangeText={setMemo} />
    <SwitchRow title="알림 받기" description="매일 저녁 9시에 알려 드려요" value={remind} onValueChange={setRemind} />
  </Stack>
</Screen>`;

/** The kit section of the generation prompt (static, so it belongs in the cached system text). */
function uiKitPromptSection() {
  const c = readCatalog();
  const moods = c.moods
    .map((m) => `- ${m.key} (${m.name} / ${m.en}): ${m.character}. layout: header ${m.layout.header}, collection ${m.layout.collection}, emphasis ${m.layout.emphasis}${m.preferredScheme ? `; best ${m.preferredScheme}` : ''}`)
    .join('\n');
  return `UI KIT - screens are built from the platform's UI kit in src/ui (import from '${c.importPath}'). You decide the app's structure, screens, navigation and data; the kit and one mood give the default look, and the creator's own wishes for look, colour, shape or components go on top of it (rules 1-2). Files under src/ui/ belong to the platform: never write, copy or replace them.
Rules:
${c.rules.map((r) => `- ${r}`).join('\n')}
Moods - the base look (colours, shapes, shadows, type, density, list style) comes from ONE mood set once on <TokenProvider mood="<key>" scheme="auto"> in src/app/_layout.tsx. Pick the mood closest to the request; colours the creator described that the mood lacks go in its colors prop (rule 2), and a dark look gets scheme="dark". Every screen follows the mood's layout hint, readable as useTokens().layout: header (ScreenHeader does it), collection (grid = <Grid columns={2}> of MediaCard; carousel = <Carousel> of MediaCard; list = <List> of ListRow/ProductRow) and emphasis for the home screen's one highlight (inverse = one FeatureCard; tinted = StatTile tone="tinted" tiles or a Card variant="filled"; photo = one large MediaCard ratio="16:9").
${moods}
Sample photos: samplePhotos.coffee | dessert | bread | meal | drink | room | place | city | object | nature (from '${c.importPath}') may be used as seed pictures in demo content only when the request clearly fits (e.g. a cafe menu, stays); pass as source={samplePhotos.coffee} to ImageSlot, MediaCard or FeatureCard. Otherwise leave pictures to the user (pickPhoto) or the drawn placeholder (kind="coffee" | "drink" | "dessert" | "bread" | "meal" | "person" | "photo" | "place" | "room" | "product" | "nature").
Parts (prop?: optional, = default; Icon = a lucide-react-native icon component, fn = function, node = JSX; SpaceStep = none | xs | sm | md | lg | xl | xxl; TypeRole = display | title | headline | body | sub | label | caption; TextColor = text | textMuted | primary | danger | success | onPrimary | onInverse; MediaKind = the drawing kinds above):
${c.parts.map(partLine).join('\n')}
${EXAMPLES}`;
}

// ---- the design a user chose (e.g. on the design sheet) -------------------
// THE place to pin a chosen look: pass `design` to freeform.js buildPrompts
// (CLI: --ui-design=<json>). Shape: { mood: '<mood key>', scheme?: 'light' |
// 'dark' | 'auto', accent?: '#rrggbb', colors?: { bg?, surface?, ... }
// (the kit's CustomColors, '#rrggbb'), layout?: { header?, collection?,
// emphasis? } }. Unknown keys and invalid values are dropped, so a sheet can
// pass its whole choice object.
// The keys of the kit's CustomColors (src/ui/tokens.ts).
const COLOR_KEYS = ['primary', 'secondary', 'bg', 'surface', 'surfaceAlt', 'text', 'textMuted', 'border', 'inverse', 'onInverse', 'danger', 'success', 'warning'];
const LAYOUT_VALUES = { header: ['large', 'compact', 'hero'], collection: ['list', 'grid', 'carousel'], emphasis: ['inverse', 'tinted', 'photo'] };

function normalizeDesign(design) {
  if (!design || typeof design !== 'object') return null;
  const moods = new Set(readCatalog().moods.map((m) => m.key));
  if (!moods.has(design.mood)) return null;
  const out = { mood: design.mood };
  if (['light', 'dark', 'auto'].includes(design.scheme)) out.scheme = design.scheme;
  if (typeof design.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(design.accent)) out.accent = design.accent;
  const colors = {};
  for (const k of COLOR_KEYS) if (typeof design.colors?.[k] === 'string' && /^#[0-9a-fA-F]{6}$/.test(design.colors[k])) colors[k] = design.colors[k];
  if (Object.keys(colors).length) out.colors = colors;
  const layout = {};
  for (const [k, values] of Object.entries(LAYOUT_VALUES)) if (design.layout && values.includes(design.layout[k])) layout[k] = design.layout[k];
  if (Object.keys(layout).length) out.layout = layout;
  return out;
}

/** Prompt text pinning a chosen design, or '' when there is none (or it is invalid). */
function uiDesignSection(design) {
  const d = normalizeDesign(design);
  if (!d) return '';
  const attrs = [`mood="${d.mood}"`, `scheme="${d.scheme || 'auto'}"`];
  if (d.accent) attrs.push(`accent="${d.accent}"`);
  if (d.colors) attrs.push(`colors={${JSON.stringify(d.colors)}}`);
  if (d.layout) attrs.push(`layout={${JSON.stringify(d.layout)}}`);
  return `CHOSEN DESIGN - the user picked this base look; it replaces your own mood choice. The root layout's TokenProvider must carry exactly: ${attrs.join(' ')}. Build every screen to its layout hint. Further colours or components the creator described still go on top as the UI KIT rules say (colors prop${d.accent ? ' without primary' : ''}, custom parts from tokens).`;
}

/**
 * The chosen design, made true in the written app: the root layout's
 * <TokenProvider> gets the chosen mood, scheme and accent attributes (added,
 * or a different string value replaced), so a colour the creator picked on the
 * sheet is never lost to a model that left it out. Returns what was changed.
 */
function applyChosenDesign(destDir, design) {
  const d = normalizeDesign(design);
  if (!d) return [];
  const file = path.join(destDir, 'src', 'app', '_layout.tsx');
  let src;
  try {
    src = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const open = /<TokenProvider\b[^>]*>/.exec(src);
  if (!open) return [];
  let tag = open[0];
  const changed = [];
  const want = { mood: d.mood, scheme: d.scheme || 'auto', ...(d.accent ? { accent: d.accent } : {}) };
  for (const [name, value] of Object.entries(want)) {
    const attr = new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)'|\\{\\s*["'\`]([^"'\`]*)["'\`]\\s*\\})`);
    const m = attr.exec(tag);
    if (m && (m[1] ?? m[2] ?? m[3]).toLowerCase() === value.toLowerCase()) continue;
    if (m) tag = tag.replace(m[0], ` ${name}="${value}"`);
    else if (new RegExp(`\\s${name}=\\{`).test(tag)) continue; // set from an expression (e.g. a scheme toggle): left as written
    else tag = tag.replace(/^<TokenProvider\b/, `<TokenProvider ${name}="${value}"`);
    changed.push(`${name}="${value}"`);
  }
  if (changed.length === 0) return [];
  fs.writeFileSync(file, src.slice(0, open.index) + tag + src.slice(open.index + open[0].length));
  return changed;
}

module.exports = { uiKitPromptSection, uiDesignSection, normalizeDesign, applyChosenDesign };
