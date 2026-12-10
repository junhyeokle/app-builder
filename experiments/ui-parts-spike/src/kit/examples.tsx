// Two example screens built ONLY from kit parts (no raw View/Text/Pressable, no colours), to show the parts are enough.
import React, { useState } from 'react';
import { ChevronLeft, Pencil } from 'lucide-react-native';
import { Avatar, Badge, Banner, BottomBar, Button, Card, ConfirmDialog, Divider, IconButton, ImageSlot, List, ListRow, Row, Screen, SegmentedTabs, Sheet, Spacer, Stack, Stepper, SwitchRow, Tag, Text, TextField, useToast } from './index';

const won = (n: number) => `${n.toLocaleString('ko-KR')}원`;

// ---------- Cafe: menu and order ----------
type Item = { id: string; name: string; desc: string; price: number; cat: string };
const MENU: Item[] = [
  { id: 'l1', name: '아이스 바닐라빈 라떼 (샷 추가, 시럽 적게)', desc: '부드러운 우유와 바닐라빈, 에스프레소 2샷', price: 5800, cat: 'coffee' },
  { id: 'l2', name: '아메리카노', desc: '고소한 원두를 진하게 내렸어요', price: 4000, cat: 'coffee' },
  { id: 'l3', name: '플랫화이트', desc: '우유 거품이 얇은 진한 커피', price: 4800, cat: 'coffee' },
  { id: 'd1', name: '유자차', desc: '직접 담근 유자청', price: 4500, cat: 'drink' },
  { id: 'd2', name: '딸기 요거트 스무디', desc: '생딸기를 갈아 만들어요', price: 6200, cat: 'drink' },
  { id: 's1', name: '바스크 치즈케이크', desc: '하루 12조각 한정', price: 6800, cat: 'dessert' },
  { id: 's2', name: '소금빵', desc: '오전에 구워 나와요', price: 3200, cat: 'dessert' },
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
  const clear = () => {
    const before = qty;
    setQty({}); setConfirm(false); setSheet(false);
    toast.show({ message: `메뉴 ${count}개를 비웠어요`, undo: { onUndo: () => setQty(before) } });
  };
  return (
    <>
      <Screen
        footer={<BottomBar label="주문하기" summary={count ? `${count}개 · ${won(total)}` : undefined} disabled={count === 0} disabledReason="메뉴를 담으면 주문할 수 있어요" onPress={() => setSheet(true)} />}
      >
        <Row justify="between">
          <Stack gap="xs"><Text variant="display" heading>모모 카페</Text><Text color="textMuted">오늘 오전 8시부터 저녁 9시까지</Text></Stack>
        </Row>
        {notice ? <Banner tone="info" title="오늘의 안내" message="바스크 치즈케이크는 하루 12조각만 구워요." onDismiss={() => setNotice(false)} /> : null}
        <SegmentedTabs options={CATS} value={cat} onChange={setCat} />
        <Card padding="none">
          <List
            inline
            data={MENU.filter((m) => m.cat === cat)}
            keyExtractor={(m) => m.id}
            onRetry={() => {}}
            empty={{ title: '아직 메뉴가 없어요', description: '곧 새 메뉴를 올릴게요' }}
            renderItem={(m) => (
              <ListRow
                title={m.name}
                subtitle={`${m.desc} · ${won(m.price)}`}
                leading={<ImageSlot alt={`${m.name} 사진`} ratio="1:1" width={56} />}
                trailing={<Stepper label={`${m.name} 수량`} value={qty[m.id] ?? 0} onChange={(n) => set(m.id, n)} />}
              />
            )}
          />
        </Card>
      </Screen>
      <Sheet visible={sheet} onClose={() => setSheet(false)} title="내 주문">
        {chosen.map((m) => (
          <Row key={m.id} justify="between" gap="md">
            <Text weight="semibold">{m.name}</Text>
            <Text>{qty[m.id]}개 · {won(qty[m.id] * m.price)}</Text>
          </Row>
        ))}
        <Divider />
        <Row justify="between"><Text weight="bold">합계</Text><Text weight="bold">{won(total)}</Text></Row>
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
type Post = { id: string; title: string; author: string; date: string; kind: string };
const POSTS: Post[] = [
  { id: 'p1', title: '12월 송년 모임 장소와 시간 투표 안내', author: '운영진', date: '12월 9일', kind: '공지' },
  { id: 'p2', title: '지난 주 등산 후기와 사진 모음 (김민준서현 님 제공, 정상에서 찍은 단체 사진 포함)', author: '김민준서현', date: '12월 8일', kind: '후기' },
  { id: 'p3', title: '회비는 어디로 보내면 되나요?', author: '이서연', date: '12월 7일', kind: '질문' },
  { id: 'p4', title: '새 회원 환영 인사', author: '박지후', date: '12월 5일', kind: '후기' },
];
const FILTERS = ['전체', '공지', '후기', '질문'];

export function BoardScreen({ startOnForm }: { startOnForm?: boolean }) {
  const [view, setView] = useState<'list' | 'form'>(startOnForm ? 'form' : 'list');
  const [filter, setFilter] = useState('전체');
  const toast = useToast();
  if (view === 'form') return <PostForm onBack={() => setView('list')} onSubmit={() => { setView('list'); toast.show({ message: '글을 올렸어요. 게시판 맨 위에서 볼 수 있어요' }); }} />;
  const shown = POSTS.filter((p) => filter === '전체' || p.kind === filter);
  return (
    <Screen scroll={false} footer={<BottomBar label="글쓰기" onPress={() => setView('form')} />}>
      <Stack gap="xs"><Text variant="display" heading>동아리 게시판</Text><Text color="textMuted">회원 32명</Text></Stack>
      <Row wrap gap="sm">{FILTERS.map((f) => <Tag key={f} label={f} selected={f === filter} onPress={() => setFilter(f)} />)}</Row>
      <Card padding="none">
        <List
          data={shown}
          keyExtractor={(p) => p.id}
          onRetry={() => {}}
          empty={{ title: '아직 올라온 글이 없어요', description: '첫 글을 남겨 보세요', actionLabel: '글쓰기', onAction: () => setView('form') }}
          renderItem={(p) => (
            <ListRow
              title={p.title}
              titleLines={2}
              subtitle={`${p.author} · ${p.date}`}
              leading={<Avatar name={p.author} />}
              trailing={p.kind === '공지' ? <Badge label="공지" tone="primary" /> : <Badge label={p.kind} />}
              chevron
              onPress={() => {}}
            />
          )}
        />
      </Card>
    </Screen>
  );
}

function PostForm({ onBack, onSubmit }: { onBack: () => void; onSubmit: () => void }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [kind, setKind] = useState('후기');
  const [pinned, setPinned] = useState(false);
  const [touched, setTouched] = useState(true);
  const missing = title.trim().length === 0;
  return (
    <Screen
      footer={<BottomBar label="올리기" disabled={missing} disabledReason="제목을 입력하면 올릴 수 있어요" onPress={onSubmit} />}
    >
      <Row gap="sm">
        <IconButton icon={ChevronLeft} accessibilityLabel="뒤로 가기" onPress={onBack} />
        <Text variant="title" heading>글쓰기</Text>
        <Spacer />
        <IconButton icon={Pencil} accessibilityLabel="임시 저장 보기" onPress={() => {}} />
      </Row>
      <TextField label="제목" required value={title} onChangeText={(v) => { setTitle(v); setTouched(true); }} placeholder="제목을 입력해 주세요" error={touched && missing ? '제목을 한 글자 이상 입력해 주세요' : undefined} />
      <Stack gap="xs">
        <Text variant="label">종류</Text>
        <Row wrap gap="sm">{['후기', '질문', '공지'].map((k) => <Tag key={k} label={k} selected={k === kind} onPress={() => setKind(k)} />)}</Row>
      </Stack>
      <TextField label="내용" multiline value={body} onChangeText={setBody} placeholder="함께한 이야기를 남겨 주세요" helper="사진은 글을 올린 뒤에 더할 수 있어요" />
      <SwitchRow title="맨 위에 고정" description="공지처럼 게시판 맨 위에 보여요" value={pinned} onValueChange={setPinned} />
      <Button label="임시로 저장" variant="secondary" onPress={() => {}} />
    </Screen>
  );
}
