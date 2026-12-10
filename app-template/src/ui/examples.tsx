// Example screens built ONLY from kit parts (no raw View/Text/Pressable, no colour or size literals).
// They follow the mood's layout hint (t.layout), so one screen looks different in every mood.
// Shown by the kit preview (KitPreview below); generated apps do not import this file.
import React, { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { Bell, BookOpen, Coffee, Flame, Heart, House, MessageCircle, MoreVertical, Palette, PenLine, Search, Share2, Trash2, Wallet } from 'lucide-react-native';
import {
  Banner, BottomBar, BottomNav, Button, IconButton, Carousel, CheckboxRow, ChatBubble, ConfirmDialog, Divider, Fab, FeatureCard, Grid, ImageSlot, List, ListRow,
  MediaCard, Menu, MOOD_KEYS, MOODS, PriceRow, ProductRow, ProgressBar, RadioGroup, RatingStars, Row, Screen, ScreenHeader, SearchBar, SectionHeader,
  SegmentedTabs, Select, Sheet, Stack, StatTile, Stepper, SwitchRow, Tag, Text, TextField, TokenProvider, TopBar, useTokens, useToast, samplePhotos,
} from './index';
import type { MediaKind, Scheme } from './index';

const won = (n: number) => `${n.toLocaleString('ko-KR')}원`;

// ---------- Home: emphasis + collection (grid, carousel or list by mood) ----------
type Stay = { id: string; name: string; place: string; price: number; rating: number; photo: keyof typeof samplePhotos; kind: MediaKind };
const STAYS: Stay[] = [
  { id: 's1', name: '숲속 통나무 오두막', place: '강원 평창', price: 128000, rating: 4.9, photo: 'room', kind: 'room' },
  { id: 's2', name: '호숫가 산장', place: '충북 제천', price: 96000, rating: 4.7, photo: 'place', kind: 'place' },
  { id: 's3', name: '골목 끝 작은 집', place: '서울 종로', price: 84000, rating: 4.8, photo: 'city', kind: 'place' },
  { id: 's4', name: '정원이 있는 별채', place: '제주 애월', price: 152000, rating: 4.6, photo: 'nature', kind: 'nature' },
];

export function HomeScreen({ onOpen }: { onOpen: () => void }) {
  const t = useTokens();
  const [q, setQ] = useState('');
  const [liked, setLiked] = useState<Record<string, boolean>>({ s1: true });
  const heart = (s: Stay) => (
    <IconButton icon={Heart} accessibilityLabel={liked[s.id] ? `${s.name} 저장 취소` : `${s.name} 저장`} selected={!!liked[s.id]} variant="tonal" round onPress={() => setLiked({ ...liked, [s.id]: !liked[s.id] })} />
  );
  const card = (s: Stay) => (
    <MediaCard title={s.name} subtitle={s.place} price={`1박 ${won(s.price)}`} rating={s.rating} alt={`${s.name} 사진`} source={samplePhotos[s.photo]} kind={s.kind} onPress={onOpen} />
  );
  const emphasis = t.layout.emphasis === 'inverse'
    ? <FeatureCard eyebrow="이번 주 추천" title="숲속 통나무 오두막" description="벽난로와 별이 보이는 다락방" price={`1박 ${won(128000)}`} kind="room" source={samplePhotos.room} action={{ label: '보러 가기', onPress: onOpen }} />
    : t.layout.emphasis === 'tinted'
      ? <Grid columns={2}><StatTile tone="tinted" tint={0} icon={Flame} label="연속 여행 기록" value="3주째" /><StatTile tone="tinted" tint={2} icon={Wallet} label="모은 포인트" value="12,400P" delta="+1,200P" trend="up" /></Grid>
      : <MediaCard title="숲속 통나무 오두막" subtitle="이번 주 가장 많이 저장한 숙소" price={`1박 ${won(128000)}`} rating={4.9} alt="숲속 통나무 오두막 사진" source={samplePhotos.room} ratio="16:9" onPress={onOpen} />;
  return (
    <Screen gap="xl">
      <ScreenHeader overline="12월 둘째 주" title="어디로 떠날까요" action={{ icon: Bell, label: '알림', onPress: () => {} }} />
      <SearchBar value={q} onChangeText={setQ} placeholder="지역이나 숙소 이름으로 찾기" />
      {emphasis}
      <Stack gap="md">
        <SectionHeader title="요즘 인기 있는 곳" action={{ label: '전체 보기', onPress: () => {} }} />
        {t.layout.collection === 'grid' ? (
          <Grid columns={2}>{STAYS.map((s) => <React.Fragment key={s.id}>{card(s)}</React.Fragment>)}</Grid>
        ) : t.layout.collection === 'carousel' ? (
          <Carousel data={STAYS} keyExtractor={(s) => s.id} itemWidth={232} dots renderItem={(s) => card(s)} />
        ) : (
          <List inline data={STAYS} keyExtractor={(s) => s.id} onRetry={() => {}} empty={{ title: '아직 숙소가 없어요' }}
            renderItem={(s) => <ListRow title={s.name} subtitle={`${s.place} · 1박 ${won(s.price)}`} leading={<ImageSlot alt={`${s.name} 사진`} source={samplePhotos[s.photo]} ratio="1:1" width={56} />} trailing={heart(s)} onPress={onOpen} />} />
        )}
      </Stack>
    </Screen>
  );
}

// ---------- Detail ----------
export function StayDetailScreen({ onBack }: { onBack: () => void }) {
  const toast = useToast();
  const [nights, setNights] = useState(2);
  const [breakfast, setBreakfast] = useState(true);
  const price = 128000;
  return (
    <Screen gap="lg" footer={<BottomBar label="예약하기" summary={`${nights}박 · ${won(price * nights + (breakfast ? 15000 * nights : 0))}`} onPress={() => toast.show({ message: '예약 요청을 보냈어요. 확정되면 알려 드릴게요' })} />}>
      <TopBar title="숙소 정보" onBack={onBack} />
      <ImageSlot alt="숲속 통나무 오두막 사진" source={samplePhotos.room} ratio="4:3" rounded="lg" />
      <Stack gap="sm">
        <Row justify="between" align="start">
          <Stack gap="xs" grow>
            <Text variant="caption" color="textMuted">강원 평창 · 최대 4명</Text>
            <Text variant="title" heading>숲속 통나무 오두막</Text>
          </Stack>
          <Menu icon={MoreVertical} label="더 보기" items={[{ label: '공유하기', icon: Share2, onPress: () => toast.show({ message: '링크를 복사했어요' }) }, { label: '저장 목록에서 빼기', icon: Trash2, destructive: true, onPress: () => {} }]} />
        </Row>
        <RatingStars value={4.9} count={128} />
      </Stack>
      <Text variant="body">벽난로가 있는 거실과 별이 보이는 다락방. 체크인은 오후 3시, 체크아웃은 오전 11시예요.</Text>
      <Row wrap gap="sm">{['벽난로', '바비큐', '무료 주차', '반려동물'].map((x) => <Tag key={x} label={x} />)}</Row>
      <Divider />
      <Row justify="between">
        <Text variant="headline">숙박 일수</Text>
        <Stepper label="숙박 일수" value={nights} min={1} max={14} onChange={setNights} />
      </Row>
      <SwitchRow title="조식 추가" description="1박에 15,000원, 오전 8시에 방으로 가져다 드려요" value={breakfast} onValueChange={setBreakfast} />
      <Stack gap="none">
        <PriceRow label="숙박" note={`${nights}박`} value={won(price * nights)} />
        <PriceRow label="조식" value={breakfast ? won(15000 * nights) : '0원'} />
        <PriceRow label="첫 예약 할인" value="-10,000원" discount />
        <Divider />
        <PriceRow total label="합계" value={won(price * nights + (breakfast ? 15000 * nights : 0) - 10000)} />
      </Stack>
    </Screen>
  );
}

// ---------- List with media: cafe menu and order ----------
type Item = { id: string; name: string; desc: string; price: number; cat: string; kind: MediaKind; photo?: keyof typeof samplePhotos; badge?: string };
const MENU: Item[] = [
  { id: 'l1', name: '아이스 바닐라빈 라떼', desc: '부드러운 우유와 바닐라빈, 에스프레소 2샷', price: 5800, cat: 'coffee', kind: 'coffee', photo: 'coffee', badge: '인기' },
  { id: 'l2', name: '아메리카노', desc: '고소한 원두를 진하게 내렸어요', price: 4000, cat: 'coffee', kind: 'coffee' },
  { id: 'l3', name: '플랫화이트', desc: '우유 거품이 얇은 진한 커피', price: 4800, cat: 'coffee', kind: 'coffee' },
  { id: 'd1', name: '딸기 요거트 스무디', desc: '생딸기를 갈아 만들어요', price: 6200, cat: 'drink', kind: 'drink', photo: 'drink' },
  { id: 'd2', name: '유자차', desc: '직접 담근 유자청', price: 4500, cat: 'drink', kind: 'drink' },
  { id: 's1', name: '바스크 치즈케이크', desc: '하루 12조각 한정', price: 6800, cat: 'dessert', kind: 'dessert', photo: 'dessert', badge: '한정' },
  { id: 's2', name: '소금빵', desc: '오전에 구워 나와요', price: 3200, cat: 'dessert', kind: 'bread', photo: 'bread' },
];
const CATS = [{ value: 'coffee', label: '커피' }, { value: 'drink', label: '음료' }, { value: 'dessert', label: '디저트' }];

export function CafeScreen() {
  const toast = useToast();
  const [cat, setCat] = useState('coffee');
  const [qty, setQty] = useState<Record<string, number>>({ l1: 1 });
  const [sheet, setSheet] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState(true);
  const set = (id: string, n: number) => setQty({ ...qty, [id]: n });
  const chosen = MENU.filter((m) => (qty[m.id] ?? 0) > 0);
  const count = chosen.reduce((a, m) => a + qty[m.id], 0);
  const total = chosen.reduce((a, m) => a + qty[m.id] * m.price, 0);
  const clear = () => {
    const before = qty;
    setQty({}); setConfirm(false); setSheet(false);
    toast.show({ message: `메뉴 ${count}개를 비웠어요`, undo: { onUndo: () => setQty(before) } });
  };
  return (
    <>
      <Screen gap="lg" footer={<BottomBar label="주문하기" summary={count ? `${count}개 · ${won(total)}` : undefined} disabled={count === 0} disabledReason="메뉴를 담으면 주문할 수 있어요" onPress={() => setSheet(true)} />}>
        <ScreenHeader overline="모모 카페 · 오전 8시 - 저녁 9시" title="오늘의 메뉴" action={{ icon: Search, label: '메뉴 검색', onPress: () => {} }} />
        {notice ? <Banner title="오늘의 안내" message="바스크 치즈케이크는 하루 12조각만 구워요." onDismiss={() => setNotice(false)} /> : null}
        <Stack gap="sm">
          <SegmentedTabs variant="underline" options={CATS} value={cat} onChange={setCat} />
          <List
            inline
            data={MENU.filter((m) => m.cat === cat)}
            keyExtractor={(m) => m.id}
            onRetry={() => {}}
            empty={{ title: '아직 메뉴가 없어요', description: '곧 새 메뉴를 올릴게요' }}
            renderItem={(m) => (
              <ProductRow
                title={m.name}
                description={m.desc}
                badge={m.badge}
                price={won(m.price)}
                media={<ImageSlot alt={`${m.name} 사진`} kind={m.kind} source={m.photo ? samplePhotos[m.photo] : undefined} ratio="1:1" width={72} />}
                action={<Stepper collapseAtMin label={`${m.name} 수량`} value={qty[m.id] ?? 0} onChange={(n) => set(m.id, n)} />}
              />
            )}
          />
        </Stack>
      </Screen>
      <Sheet visible={sheet} onClose={() => setSheet(false)} title="내 주문">
        {chosen.map((m) => <PriceRow key={m.id} label={m.name} note={`${qty[m.id]}개`} value={won(qty[m.id] * m.price)} />)}
        <Divider />
        <PriceRow total label="합계" value={won(total)} />
        <Button label={`${won(total)} 주문 접수하기`} fullWidth size="lg" onPress={() => { setSheet(false); toast.show({ message: '주문이 접수됐어요. 번호는 12번이에요' }); }} />
        <Button label="장바구니 비우기" variant="ghost" fullWidth onPress={() => setConfirm(true)} />
      </Sheet>
      <ConfirmDialog visible={confirm} title="장바구니를 비울까요?" consequences={[`담아 둔 메뉴 ${count}개가 모두 빠져요`, '비운 직후에는 되돌릴 수 있어요']} confirmLabel="비우기" onConfirm={clear} onCancel={() => setConfirm(false)} />
    </>
  );
}

// ---------- Board list and form ----------
type Post = { id: string; title: string; author: string; date: string; kind: string; replies: number };
const POSTS: Post[] = [
  { id: 'p1', title: '12월 송년 모임 장소와 시간 투표 안내', author: '운영진', date: '12월 9일', kind: '공지', replies: 12 },
  { id: 'p2', title: '지난 주 등산 후기와 정상에서 찍은 사진 모음', author: '김민준', date: '12월 8일', kind: '후기', replies: 8 },
  { id: 'p3', title: '회비는 어디로 보내면 되나요?', author: '이서연', date: '12월 7일', kind: '질문', replies: 3 },
  { id: 'p4', title: '새 회원 환영 인사', author: '박지후', date: '12월 5일', kind: '후기', replies: 5 },
];
const FILTERS = ['전체', '공지', '후기', '질문'];

export function BoardScreen({ onWrite }: { onWrite: () => void }) {
  const [filter, setFilter] = useState('전체');
  const shown = POSTS.filter((p) => filter === '전체' || p.kind === filter);
  return (
    <>
      <Screen gap="lg">
        <ScreenHeader overline="회원 32명" title="동아리 게시판" action={{ icon: Search, label: '글 검색', onPress: () => {} }} />
        <Row wrap gap="sm">{FILTERS.map((f) => <Tag key={f} label={f} selected={f === filter} onPress={() => setFilter(f)} />)}</Row>
        <List
          inline
          data={shown}
          keyExtractor={(p) => p.id}
          onRetry={() => {}}
          empty={{ title: '아직 올라온 글이 없어요', description: '첫 글을 남겨 보세요', actionLabel: '글쓰기', onAction: onWrite }}
          renderItem={(p) => (
            <ListRow overline={p.kind} overlineTone={p.kind === '공지' ? 'primary' : 'muted'} title={p.title} titleLines={2} meta={`${p.author} · ${p.date}`}
              metaEnd={{ icon: MessageCircle, text: String(p.replies), label: `댓글 ${p.replies}개` }} onPress={() => {}} />
          )}
        />
      </Screen>
      <Fab icon={PenLine} label="글쓰기" extended onPress={onWrite} />
    </>
  );
}

export function PostFormScreen({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [kind, setKind] = useState<string | null>('후기');
  const [board, setBoard] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false);
  const [agree, setAgree] = useState(false);
  const [touched, setTouched] = useState(false);
  const missing = title.trim().length === 0;
  return (
    <Screen gap="xl" footer={<BottomBar label="올리기" disabled={missing || !agree} disabledReason={missing ? '제목을 입력하면 올릴 수 있어요' : '안내를 확인해 주세요'} onPress={onDone} />}>
      <TopBar title="글쓰기" onBack={onBack} action={{ label: '임시 저장', onPress: () => {} }} />
      <Stack gap="lg">
        <TextField label="제목" required value={title} onChangeText={(v) => { setTitle(v); setTouched(true); }} placeholder="제목을 입력해 주세요" error={touched && missing ? '제목을 한 글자 이상 입력해 주세요' : undefined} />
        <Select label="게시판" value={board} onChange={setBoard} options={[{ value: 'free', label: '자유 게시판' }, { value: 'trip', label: '산행 기록' }, { value: 'qna', label: '묻고 답하기' }]} />
        <RadioGroup label="종류" value={kind} onChange={setKind} options={[{ value: '후기', label: '후기' }, { value: '질문', label: '질문', description: '답이 달리면 알려 드려요' }, { value: '공지', label: '공지' }]} />
        <TextField label="내용" multiline value={body} onChangeText={setBody} placeholder="함께한 이야기를 남겨 주세요" helper="사진은 글을 올린 뒤에 더할 수 있어요" />
      </Stack>
      <Stack gap="none">
        <Divider />
        <SwitchRow title="맨 위에 고정" description="공지처럼 게시판 맨 위에 보여요" value={pinned} onValueChange={setPinned} />
        <Divider />
        <CheckboxRow title="다른 회원을 존중하는 글이에요" description="욕설이나 광고는 지워질 수 있어요" checked={agree} onChange={setAgree} />
      </Stack>
    </Screen>
  );
}

// ---------- Stats and chat ----------
export function ActivityScreen() {
  const [msg, setMsg] = useState('');
  return (
    <Screen gap="xl">
      <ScreenHeader overline="이번 주" title="나의 기록" />
      <Grid columns={2}>
        <StatTile label="이번 달 지출" value="482,000원" delta="-12%" trend="down" icon={Wallet} />
        <StatTile label="읽은 책" value="3권" delta="+1권" trend="up" icon={BookOpen} />
      </Grid>
      <ProgressBar value={0.68} label="이번 달 목표" />
      <Stack gap="md">
        <SectionHeader title="도우미와 대화" subtitle="기록을 바탕으로 답해요" />
        <ChatBubble from="theirs" author="기록 도우미" text="이번 주에는 커피에 지난주보다 8,000원 덜 썼어요." meta="오전 9:12" />
        <ChatBubble from="mine" text="좋아요! 다음 주 목표도 잡아 줄래요?" meta="읽음" />
        <ChatBubble from="theirs" author="기록 도우미" text="하루 한 잔, 주 25,000원 안으로 해 볼까요?" />
        <Row gap="sm">
          <Stack grow><TextField label="메시지" value={msg} onChangeText={setMsg} placeholder="물어보고 싶은 것을 적어 주세요" /></Stack>
        </Row>
      </Stack>
    </Screen>
  );
}

// ---------- Preview shell ----------
type View = 'home' | 'detail' | 'cafe' | 'board' | 'form' | 'activity';
const VIEWS: View[] = ['home', 'detail', 'cafe', 'board', 'form', 'activity'];

function readHash(): { view: View; mood: string; scheme: Scheme } {
  const web = Platform.OS === 'web' && typeof window !== 'undefined';
  const p = new URLSearchParams(web ? window.location.hash.slice(1) : '');
  const v = p.get('screen') as View | null;
  const m = p.get('mood') ?? 'clean';
  return { view: v && VIEWS.includes(v) ? v : 'home', mood: m in MOODS ? m : 'clean', scheme: p.get('scheme') === 'dark' ? 'dark' : 'light' };
}

function Shell({ view, setView, onMoodPicker }: { view: View; setView: (v: View) => void; onMoodPicker: () => void }) {
  const tab = view === 'detail' ? 'home' : view === 'form' ? 'board' : view;
  const screen =
    view === 'home' ? <HomeScreen onOpen={() => setView('detail')} />
      : view === 'detail' ? <StayDetailScreen onBack={() => setView('home')} />
        : view === 'cafe' ? <CafeScreen />
          : view === 'board' ? <BoardScreen onWrite={() => setView('form')} />
            : view === 'form' ? <PostFormScreen onBack={() => setView('board')} onDone={() => setView('board')} />
              : <ActivityScreen />;
  const showNav = view !== 'detail' && view !== 'form' && view !== 'cafe';
  return (
    <Stack grow gap="none">
      <Stack grow gap="none">{screen}</Stack>
      {showNav ? (
        <BottomNav value={tab} onChange={(k) => setView(k as View)} items={[
          { key: 'home', label: '둘러보기', icon: House }, { key: 'cafe', label: '주문', icon: Coffee }, { key: 'board', label: '게시판', icon: MessageCircle, badge: 2 }, { key: 'activity', label: '기록', icon: Flame },
        ]} />
      ) : null}
      {Platform.OS !== 'web' && showNav ? <Fab icon={Palette} label="분위기 바꾸기" onPress={onMoodPicker} bottomOffset={64} /> : null}
    </Stack>
  );
}

function MoodPicker({ visible, mood, scheme, onClose, onPick }: { visible: boolean; mood: string; scheme: Scheme; onClose: () => void; onPick: (mood: string, scheme: Scheme) => void }) {
  return (
    <Sheet visible={visible} onClose={onClose} title="분위기" size="half" scroll>
      <SegmentedTabs options={[{ value: 'light', label: '밝게' }, { value: 'dark', label: '어둡게' }]} value={scheme} onChange={(s) => onPick(mood, s as Scheme)} />
      {MOOD_KEYS.map((k) => <ListRow key={k} title={MOODS[k].name} subtitle={MOODS[k].character} chevron={k !== mood} trailing={k === mood ? <Text variant="label" color="primary">사용 중</Text> : undefined} onPress={() => onPick(k, scheme)} />)}
    </Sheet>
  );
}

/** The kit preview app: web reads #screen=home|detail|cafe|board|form|activity&mood=<key>&scheme=light|dark; phones switch moods from the palette button. */
export function KitPreview() {
  const [h, setH] = useState(readHash);
  const [picker, setPicker] = useState(false);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const on = () => setH(readHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return (
    <TokenProvider mood={h.mood} scheme={h.scheme}>
      <Shell view={h.view} setView={(view) => setH({ ...h, view })} onMoodPicker={() => setPicker(true)} />
      <MoodPicker visible={picker} mood={h.mood} scheme={h.scheme} onClose={() => setPicker(false)} onPick={(mood, scheme) => setH({ ...h, mood, scheme })} />
    </TokenProvider>
  );
}
