// Every part in every variant and state. Pressed and focused looks are forced with ForceStateContext so they show without a pointer.
import React, { useState } from 'react';
import { Heart, ShoppingBag, Trash2 } from 'lucide-react-native';
import {
  Avatar, Badge, Banner, BottomBar, Button, Calendar, Card, ConfirmDialog, Divider, EmptyState, ForceStateContext, IconButton, ImageSlot, List, ListRow,
  MOODS, Row, Screen, SegmentedTabs, Sheet, Spacer, Stack, Stepper, SwitchRow, Tag, Text, TextField, useToast,
} from './index';
import type { Density, Scheme } from './tokens';

const LONG = '아이스 바닐라빈 라떼 (샷 추가, 시럽 적게, 얼음 많이, 휘핑 크림 올려서 따로 포장해 주세요)';

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <Stack gap="md">
      <Divider />
      <Text variant="title" heading>{title}</Text>
      {note ? <Text variant="caption" color="textMuted">{note}</Text> : null}
      {children}
    </Stack>
  );
}
const Cap = ({ children }: { children: string }) => <Text variant="caption" color="textMuted">{children}</Text>;
const Forced = ({ pressed, focused, children }: { pressed?: boolean; focused?: boolean; children: React.ReactNode }) => (
  <ForceStateContext.Provider value={{ pressed, focused }}>{children}</ForceStateContext.Provider>
);

type GalleryProps = { mood: string; scheme: Scheme; density: Density; onChange: (n: { mood?: string; scheme?: Scheme; density?: Density }) => void };

export function Gallery({ mood, scheme, density, onChange }: GalleryProps) {
  const toast = useToast();
  const [sheet, setSheet] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [text, setText] = useState('김민준서현');
  const [empty, setEmpty] = useState('');
  const [on, setOn] = useState(true);
  const [qty, setQty] = useState(2);
  const [tab, setTab] = useState('a');
  const [tab2, setTab2] = useState('3');
  const [day, setDay] = useState('2026-12-14');
  const [tag, setTag] = useState('전체');
  const [fav, setFav] = useState(false);
  return (
    <>
      <Screen gap="xl">
        <Stack gap="md">
          <Text variant="display" heading>부품 갤러리</Text>
          <Cap>분위기</Cap>
          <SegmentedTabs options={Object.entries(MOODS).map(([value, m]) => ({ value, label: m.name }))} value={mood} onChange={(v) => onChange({ mood: v })} />
          <Cap>화면 모드</Cap>
          <SegmentedTabs options={[{ value: 'light', label: '라이트' }, { value: 'dark', label: '다크' }]} value={scheme} onChange={(v) => onChange({ scheme: v as Scheme })} />
          <Cap>밀도</Cap>
          <SegmentedTabs options={[{ value: 'comfortable', label: '여유롭게' }, { value: 'compact', label: '촘촘하게' }]} value={density} onChange={(v) => onChange({ density: v as Density })} />
        </Stack>

        <Section title="Text" note="variant 5단계, 색 7가지, 줄임표는 lines를 줄 때만">
          <Text variant="display">디스플레이 28</Text>
          <Text variant="title">제목 20</Text>
          <Text variant="body">본문 16. 긴 한글 문장은 기본으로 줄바꿈해요. 글자가 잘리지 않아야 해요.</Text>
          <Text variant="label">라벨 14</Text>
          <Text variant="caption" color="textMuted">설명 13 (textMuted)</Text>
          <Text color="primary">primary 글자</Text>
          <Text color="danger">danger 글자</Text>
          <Text lines={1}>{LONG}</Text>
          <Text lines={2}>{LONG}</Text>
          <Text>{LONG}</Text>
        </Section>

        <Section title="Button" note="변형 4 × 크기 3, 눌림, 포커스, 비활성(이유 표시), 로딩, 아이콘">
          <Row wrap gap="md">
            <Button label="주문하기" />
            <Button label="나중에" variant="secondary" />
            <Button label="건너뛰기" variant="ghost" />
            <Button label="삭제" variant="danger" />
          </Row>
          <Row wrap gap="md">
            <Button label="작게" size="sm" />
            <Button label="보통" size="md" />
            <Button label="크게" size="lg" />
          </Row>
          <Row wrap gap="md">
            <Forced pressed><Button label="눌림" /></Forced>
            <Forced focused><Button label="포커스" variant="secondary" /></Forced>
            <Forced pressed><Button label="눌림" variant="ghost" /></Forced>
            <Forced focused><Button label="포커스" variant="danger" /></Forced>
          </Row>
          <Row wrap gap="md" align="start">
            <Button label="저장" disabled disabledReason="이름을 입력하면 저장할 수 있어요" />
            <Button label="저장 중" loading />
            <Button label="장바구니" icon={ShoppingBag} />
            <Button label="다음" icon={Heart} iconPosition="right" variant="secondary" />
          </Row>
          <Button label={LONG} fullWidth variant="secondary" />
        </Section>

        <Section title="IconButton" note="44pt, accessibilityLabel 필수">
          <Row gap="md" wrap>
            <IconButton icon={Heart} accessibilityLabel="좋아요" />
            <IconButton icon={Heart} accessibilityLabel="좋아요" variant="tonal" />
            <IconButton icon={Heart} accessibilityLabel="좋아요" variant="filled" />
            <IconButton icon={Heart} accessibilityLabel="좋아요 표시" selected={fav} onPress={() => setFav(!fav)} />
            <IconButton icon={Trash2} accessibilityLabel="삭제" disabled />
            <IconButton icon={Heart} accessibilityLabel="큰 좋아요" size="lg" variant="tonal" />
            <Forced pressed><IconButton icon={Heart} accessibilityLabel="눌림" /></Forced>
            <Forced focused><IconButton icon={Heart} accessibilityLabel="포커스" /></Forced>
          </Row>
        </Section>

        <Section title="TextField" note="라벨, 도움말, 오류, 필수, 여러 줄, 비밀번호, 비활성, 포커스">
          <TextField label="이름" required value={text} onChangeText={setText} helper="모임에서 쓰는 이름이에요" />
          <TextField label="전화번호" value={empty} onChangeText={setEmpty} placeholder="01012345678" keyboardType="phone-pad" error="전화번호는 숫자 10~11자리로 입력해 주세요" />
          <TextField label="메모" multiline value={LONG} onChangeText={() => {}} />
          <TextField label="비밀번호" secure value="abcd1234" onChangeText={() => {}} />
          <TextField label="비활성" disabled value="수정할 수 없어요" onChangeText={() => {}} />
          <Forced focused><TextField label="포커스" value="입력 중" onChangeText={() => {}} /></Forced>
        </Section>

        <Section title="Card" note="raised(분위기에 따라 그림자 또는 선), outlined, filled, 눌러서 열기">
          <Card><Text weight="semibold">기본 카드</Text><Text color="textMuted" variant="caption">분위기별로 그림자나 선이 달라져요</Text></Card>
          <Card variant="outlined"><Text>선만 있는 카드</Text></Card>
          <Card variant="filled"><Text>배경색이 있는 카드</Text></Card>
          <Card onPress={() => {}} accessibilityLabel="눌러서 열리는 카드"><Text>눌러서 열리는 카드</Text></Card>
        </Section>

        <Section title="ListRow" note="제목 줄바꿈과 줄임표, 오른쪽 값이 밀려나지 않음">
          <Card padding="none">
            <ListRow title="기본 줄" />
            <ListRow title="부제목이 있는 줄" subtitle="12월 9일 · 3개" />
            <ListRow title="김민준서현" subtitle="회원" leading={<Avatar name="김민준서현" />} trailing={<Badge label="운영진" tone="primary" />} />
            <ListRow title={LONG} trailing={<Text weight="bold">5,800원</Text>} />
            <ListRow title={LONG} titleLines={1} trailing={<Text weight="bold">5,800원</Text>} />
            <ListRow title="눌러서 열리는 줄" chevron onPress={() => {}} />
            <Forced pressed><ListRow title="눌림 상태" chevron onPress={() => {}} divider={false} /></Forced>
          </Card>
        </Section>

        <Section title="List" note="로딩, 비어 있음, 오류, 내용 네 가지를 빠뜨릴 수 없는 구조">
          <Card padding="none"><List data={[]} loading onRetry={() => {}} empty={{ title: '' }} renderItem={() => <></>} keyExtractor={() => ''} skeletonRows={2} /></Card>
          <Card><List data={[]} onRetry={() => {}} empty={{ title: '아직 기록이 없어요', description: '첫 기록을 남겨 보세요', actionLabel: '기록하기', onAction: () => {} }} renderItem={() => <></>} keyExtractor={() => ''} /></Card>
          <Card><List data={[]} error="인터넷 연결을 확인하고 다시 시도해 주세요" onRetry={() => {}} empty={{ title: '' }} renderItem={() => <></>} keyExtractor={() => ''} /></Card>
          <Card padding="none"><List inline data={['첫째', '둘째']} onRetry={() => {}} empty={{ title: '' }} renderItem={(s) => <ListRow title={`${s} 항목`} />} keyExtractor={(s) => s} /></Card>
        </Section>

        <Section title="Badge, Tag" note="상태는 글자와 함께. Tag는 누르는 칩">
          <Row wrap gap="sm">
            <Badge label="기본" /><Badge label="공지" tone="primary" /><Badge label="취소됨" tone="danger" /><Badge label="준비 완료" tone="success" /><Badge label="재료 부족" tone="warning" />
          </Row>
          <Row wrap gap="sm">{['전체', '공지', '후기'].map((x) => <Tag key={x} label={x} selected={tag === x} onPress={() => setTag(x)} />)}<Forced pressed><Tag label="눌림" /></Forced><Forced focused><Tag label="포커스" /></Forced></Row>
        </Section>

        <Section title="SwitchRow, Stepper">
          <SwitchRow title="알림 받기" description="새 공지가 올라오면 알려 달라는 설정이에요" value={on} onValueChange={setOn} />
          <SwitchRow title="꺼진 상태" value={false} onValueChange={() => {}} />
          <SwitchRow title="비활성" value disabled onValueChange={() => {}} />
          <Forced focused><SwitchRow title="포커스" value={false} onValueChange={() => {}} /></Forced>
          <Row gap="lg" wrap>
            <Stepper label="라떼 수량" value={qty} onChange={setQty} />
            <Stepper label="최소값" value={0} onChange={() => {}} />
            <Stepper label="최대값" value={3} max={3} onChange={() => {}} />
          </Row>
        </Section>

        <Section title="Avatar, ImageSlot" note="사진이 없거나 실패해도 자리표시가 남음. 비율 고정">
          <Row gap="md"><Avatar name="이서연" size="sm" /><Avatar name="박지후" /><Avatar name="최" size="lg" /><Avatar name="사진 실패" uri="https://invalid.example/none.png" /></Row>
          <Row gap="md" align="start" wrap>
            <ImageSlot alt="1:1 사진" ratio="1:1" width={80} />
            <ImageSlot alt="4:3 사진" ratio="4:3" width={100} />
            <ImageSlot alt="16:9 사진" ratio="16:9" width={120} uri="https://invalid.example/none.png" />
            <ImageSlot alt="3:4 사진" ratio="3:4" width={60} />
          </Row>
        </Section>

        <Section title="EmptyState, Banner">
          <Card><EmptyState title="아직 주문이 없어요" description="첫 주문이 들어오면 여기에 보여요" actionLabel="메뉴 보기" onAction={() => {}} /></Card>
          <Card><EmptyState tone="error" title="불러오지 못했어요" description="잠시 후 다시 시도해 주세요" actionLabel="다시 불러오기" onAction={() => {}} /></Card>
          <Banner message="오늘은 저녁 8시에 문을 닫아요" />
          <Banner tone="warn" title="재고가 얼마 없어요" message="바스크 치즈케이크가 3조각 남았어요" action={{ label: '메뉴 보기', onPress: () => {} }} />
          <Banner tone="error" message="저장하지 못했어요. 입력한 내용은 그대로 있어요" onDismiss={() => {}} />
        </Section>

        <Section title="SegmentedTabs">
          <SegmentedTabs options={[{ value: 'a', label: '커피' }, { value: 'b', label: '음료' }, { value: 'c', label: '디저트' }]} value={tab} onChange={setTab} />
          <SegmentedTabs scrollable options={['1월', '2월', '3월', '4월', '5월', '6월', '7월'].map((l, i) => ({ value: String(i + 1), label: l }))} value={tab2} onChange={setTab2} />
        </Section>

        <Section title="BottomBar" note="Screen의 footer에 넣어서 씀. 여기서는 틀 안에 보여줘요">
          <Card padding="none"><BottomBar label="주문하기" summary="3개 · 12,500원" /></Card>
          <Card padding="none"><BottomBar label="주문하기" disabled disabledReason="메뉴를 담으면 주문할 수 있어요" /></Card>
        </Section>

        <Section title="Calendar" note="react-native-calendars를 토큰으로 입힘">
          <Calendar selected={day} onSelect={setDay} marked={['2026-12-18', '2026-12-24']} minDate="2026-12-01" />
        </Section>

        <Section title="ConfirmDialog, Toast, Sheet" note="눌러서 열어 보세요">
          <Row wrap gap="md">
            <Button label="삭제 확인창" variant="secondary" onPress={() => setDialog(true)} />
            <Button label="토스트" variant="secondary" onPress={() => toast.show({ message: '주문이 접수됐어요. 번호는 12번이에요' })} />
            <Button label="되돌리기 토스트" variant="secondary" onPress={() => toast.show({ message: '메뉴 1개를 삭제했어요', undo: { onUndo: () => {} } })} />
            <Button label="시트 열기" variant="secondary" onPress={() => setSheet(true)} />
          </Row>
        </Section>
        <Spacer size="xxl" />
      </Screen>
      <Sheet visible={sheet} onClose={() => setSheet(false)} title="내 주문">
        <Text>아이스 라떼 2개</Text>
        <Text color="textMuted">합계 11,600원</Text>
        <Button label="주문하기" fullWidth onPress={() => setSheet(false)} />
      </Sheet>
      <ConfirmDialog visible={dialog} title="'아이스 라떼' 메뉴를 삭제할까요?" consequences={['메뉴판에서 바로 사라져요', '이미 들어온 주문은 그대로 남아요']} confirmLabel="삭제" onConfirm={() => setDialog(false)} onCancel={() => setDialog(false)} />
    </>
  );
}
