// Two example screens built ONLY from kit parts (no raw View/Text/Pressable, no colours), to show the parts are enough.
// Two example screens built ONLY from kit parts (no raw View/Text/Pressable, no colours), to show the parts are enough.
import React, { useState } from 'react';
import { MessageCircle, Search } from 'lucide-react-native';
import { Banner, BottomBar, Button, Divider, FeatureCard, ImageSlot, List, ListRow, ProductRow, Row, Screen, ScreenHeader, SegmentedTabs, Sheet, Spacer, Stack, Stepper, SwitchRow, Tag, Text, TextField, TopBar, ConfirmDialog, useToast } from './index';
import type { MediaKind } from './index';

const won = (n: number) => `${n.toLocaleString('ko-KR')}원`;

// ---------- Cafe: menu and order ----------
type Item = { id: string; name: string; desc: string; price: number; cat: string; kind: MediaKind; badge?: string };
const MENU: Item[] = [
  { id: 'l1', name: '아이스 바닐라빈 라떼 (샷 추가, 시럽 적게)', desc: '부드러운 우유와 바닐라빈, 에스프레소 2샷', price: 5800, cat: 'coffee', kind: 'coffee', badge: '인기' },
  { id: 'l2', name: '아메리카노', desc: '고소한 원두를 진하게 내렸어요', price: 4000, cat: 'coffee', kind: 'coffee' },
  { id: 'l3', name: '플랫화이트', desc: '우유 거품이 얇은 진한 커피', price: 4800, cat: 'coffee', kind: 'coffee' },
  { id: 'd1', name: '유자차', desc: '직접 담근 유자청', price: 4500, cat: 'drink', kind: 'drink' },
  { id: 'd2', name: '딸기 요거트 스무디', desc: '생딸기를 갈아 만들어요', price: 6200, cat: 'drink', kind: 'drink' },
  { id: 's1', name: '바스크 치즈케이크', desc: '하루 12조각 한정', price: 6800, cat: 'dessert', kind: 'dessert', badge: '한정' },
  { id: 's2', name: '소금빵', desc: '오전에 구워 나와요', price: 3200, cat: 'dessert', kind: 'bread' },
];
const CATS = [{ value: 'coffee', label: '커피' }, { value: 'drink', label: '음료' }, { value: 'dessert', label: '디저트' }];

export function CafeScreen() {
  const toast = useToast();
  const [cat, setCat] = useState('coffee');
  const [qty, setQty] = useState<Record<string, number>>({ l1: 1, l2: 2 });
  const [sheet, setSheet] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState(true);
  const set = (id: string, n: number) => setQty({ ...qty, [id]: n });
  const chosen = MENU.filter((m) => (qty[m.id] ?? 0) > 0);
  const count = chosen.reduce((a, m) => a + qty[m.id], 0);
  const total = chosen.reduce((a, m) => a + qty[m.id] * m.price, 0);
  const pick = MENU[0];
  const clear = () => {
    const before = qty;
    setQty({}); setConfirm(false); setSheet(false);
    toast.show({ message: `메뉴 ${count}개를 비웠어요`, undo: { onUndo: () => setQty(before) } });
  };
  return (
    <>
      <Screen
        gap="lg"
        footer={<BottomBar label="주문하기" summary={count ? `${count}개 · ${won(total)}` : undefined} disabled={count === 0} disabledReason="메뉴를 담으면 주문할 수 있어요" onPress={() => setSheet(true)} />}
      >
        <ScreenHeader overline="모모 카페 · 오전 8시 - 저녁 9시" title="오늘의 메뉴" action={{ icon: Search, label: '메뉴 검색', onPress: () => {} }} />
        <FeatureCard eyebrow="이번 주 인기" title="바닐라빈 라떼" description="바닐라빈을 넣은 부드러운 우유와 에스프레소 2샷" price={won(pick.price)} kind="coffee" action={{ label: '담기', onPress: () => set(pick.id, (qty[pick.id] ?? 0) + 1) }} />
        {notice ? <Banner title="오늘의 안내" message="바스크 치즈케이크는 하루 12조각만 구워요." onDismiss={() => setNotice(false)} /> : null}
        <Stack gap="xs">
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
                media={<ImageSlot alt={`${m.name} 사진`} kind={m.kind} ratio="1:1" width={72} />}
                action={<Stepper collapseAtMin label={`${m.name} 수량`} value={qty[m.id] ?? 0} onChange={(n) => set(m.id, n)} />}
              />
            )}
          />
        </Stack>
      </Screen>
      <Sheet visible={sheet} onClose={() => setSheet(false)} title="내 주문">
        {chosen.map((m) => (
          <Row key={m.id} justify="between" gap="md">
            <Text variant="headline">{m.name}</Text>
            <Text variant="sub" color="textMuted" numeric>{qty[m.id]}개 · {won(qty[m.id] * m.price)}</Text>
          </Row>
        ))}
        <Divider />
        <Row justify="between"><Text variant="headline">합계</Text><Text variant="title" weight="bold" numeric>{won(total)}</Text></Row>
        <Button label={`${won(total)} 주문 접수하기`} fullWidth size="lg" onPress={() => { setSheet(false); toast.show({ message: '주문이 접수됐어요. 번호는 12번이에요' }); }} />
        <Button label="장바구니 비우기" variant="ghost" fullWidth onPress={() => setConfirm(true)} />
      </Sheet>
      <ConfirmDialog
        visible={confirm}
        title="장바구니를 비울까요?"
        consequences={[`담아 둔 메뉴 ${count}개가 모두 빠져요`, '비운 직후에는 되돌릴 수 있어요']}
        confirmLabel="비우기"
        onConfirm={clear}
        onCancel={() => setConfirm(false)}
      />
    </>
  );
}

// ---------- Board: list and post form ----------
type Post = { id: string; title: string; author: string; date: string; kind: string; replies: number };
const POSTS: Post[] = [
  { id: 'p1', title: '12월 송년 모임 장소와 시간 투표 안내', author: '운영진', date: '12월 9일', kind: '공지', replies: 12 },
  { id: 'p2', title: '지난 주 등산 후기와 사진 모음 (김민준서현 님 제공, 정상에서 찍은 단체 사진 포함)', author: '김민준서현', date: '12월 8일', kind: '후기', replies: 8 },
  { id: 'p3', title: '회비는 어디로 보내면 되나요?', author: '이서연', date: '12월 7일', kind: '질문', replies: 3 },
  { id: 'p4', title: '새 회원 환영 인사', author: '박지후', date: '12월 5일', kind: '후기', replies: 5 },
];
const FILTERS = ['전체', '공지', '후기', '질문'];

export function BoardScreen({ startOnForm }: { startOnForm?: boolean }) {
  const [view, setView] = useState<'list' | 'form'>(startOnForm ? 'form' : 'list');
  const [filter, setFilter] = useState('전체');
  const toast = useToast();
  if (view === 'form') return <PostForm onBack={() => setView('list')} onSubmit={() => { setView('list'); toast.show({ message: '글을 올렸어요. 게시판 맨 위에서 볼 수 있어요' }); }} />;
  const shown = POSTS.filter((p) => filter === '전체' || p.kind === filter);
  return (
    <Screen scroll={false} gap="lg" footer={<BottomBar label="글쓰기" onPress={() => setView('form')} />}>
      <ScreenHeader overline="회원 32명" title="동아리 게시판" action={{ icon: Search, label: '글 검색', onPress: () => {} }} />
      <Row wrap gap="sm">{FILTERS.map((f) => <Tag key={f} label={f} selected={f === filter} onPress={() => setFilter(f)} />)}</Row>
      <List
        data={shown}
        keyExtractor={(p) => p.id}
        onRetry={() => {}}
        empty={{ title: '아직 올라온 글이 없어요', description: '첫 글을 남겨 보세요', actionLabel: '글쓰기', onAction: () => setView('form') }}
        renderItem={(p) => (
          <ListRow
            padded={false}
            overline={p.kind}
            overlineTone={p.kind === '공지' ? 'primary' : 'muted'}
            title={p.title}
            titleLines={2}
            meta={`${p.author} · ${p.date}`}
            metaEnd={{ icon: MessageCircle, text: String(p.replies), label: `댓글 ${p.replies}개` }}
            onPress={() => {}}
          />
        )}
      />
    </Screen>
  );
}

function PostForm({ onBack, onSubmit }: { onBack: () => void; onSubmit: () => void }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [kind, setKind] = useState('후기');
  const [pinned, setPinned] = useState(false);
  const [touched, setTouched] = useState(false);
  const missing = title.trim().length === 0;
  return (
    <Screen
      gap="xl"
      footer={<BottomBar label="올리기" disabled={missing} disabledReason="제목을 입력하면 올릴 수 있어요" onPress={onSubmit} />}
    >
      <TopBar title="글쓰기" onBack={onBack} action={{ label: '임시 저장', onPress: () => {} }} />
      <Stack gap="lg">
        <TextField label="제목" required value={title} onChangeText={(v) => { setTitle(v); setTouched(true); }} placeholder="제목을 입력해 주세요" error={touched && missing ? '제목을 한 글자 이상 입력해 주세요' : undefined} />
        <Stack gap="sm">
          <Text variant="label">종류</Text>
          <SegmentedTabs options={['후기', '질문', '공지'].map((k) => ({ value: k, label: k }))} value={kind} onChange={setKind} />
        </Stack>
        <TextField label="내용" multiline value={body} onChangeText={setBody} placeholder="함께한 이야기를 남겨 주세요" helper="사진은 글을 올린 뒤에 더할 수 있어요" />
      </Stack>
      <Stack gap="none"><Divider /><SwitchRow title="맨 위에 고정" description="공지처럼 게시판 맨 위에 보여요" value={pinned} onValueChange={setPinned} /><Divider /></Stack>
    </Screen>
  );
}
