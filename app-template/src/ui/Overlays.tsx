import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Pressable, View } from 'react-native';
import BottomSheet, { BottomSheetBackdrop, BottomSheetScrollView, BottomSheetView } from '@gorhom/bottom-sheet';
import { X } from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import { Dialog as PaperDialog, Menu as PaperMenu, Portal } from './paper';
import { useTokens } from './context';
import { useInteract, useSafeInsets } from './base';
import { Text } from './Text';
import { Button, IconButton } from './Buttons';

// ---------- ConfirmDialog ----------
export type ConfirmDialogProps = {
  visible: boolean;
  /** Name the thing: "'아이스 라떼' 메뉴를 삭제할까요?". */
  title: string;
  /** What will really happen, one line each. At least one is required, so a delete cannot be confirmed blind. */
  consequences: [string, ...string[]];
  /** The outcome as a verb: "삭제", "주문 취소". Never "확인". */
  confirmLabel: string;
  /** @default "취소" */
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** Red confirm button. @default true */
  destructive?: boolean;
};

export function ConfirmDialog({ visible, title, consequences, confirmLabel, cancelLabel = '취소', onConfirm, onCancel, destructive = true }: ConfirmDialogProps) {
  const t = useTokens();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel} statusBarTranslucent>
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: t.s.lg, backgroundColor: t.c.overlay }}>
        <Pressable accessibilityRole="button" accessibilityLabel="닫기" onPress={onCancel} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />
        <View
          accessibilityViewIsModal
          role="alertdialog"
          style={[{ width: '100%', maxWidth: 420, backgroundColor: t.c.surface, borderRadius: t.r.lg, padding: t.s.xl, gap: t.s.lg, borderWidth: t.flat ? t.bw : 0, borderColor: t.c.border }, t.elev[3]]}
        >
          <Text variant="title" heading>{title}</Text>
          <View style={{ gap: t.s.sm }}>
            {consequences.map((line, i) => (
              <View key={i} style={{ flexDirection: 'row', gap: t.s.sm }}>
                <Text variant="body" color="textMuted">•</Text>
                <Text variant="body">{line}</Text>
              </View>
            ))}
          </View>
          <View style={{ gap: t.s.md }}>
            <Button label={confirmLabel} onPress={onConfirm} variant={destructive ? 'danger' : 'primary'} fullWidth />
            <Button label={cancelLabel} onPress={onCancel} variant="secondary" fullWidth />
          </View>
        </View>
      </View>
    </Modal>
  );
}

// ---------- Toast ----------
export type ToastOptions = {
  /** What happened and to what: "메뉴 1개를 삭제했어요". */
  message: string;
  /** One action only, and it must restore exactly the one thing the message names. */
  undo?: { onUndo: () => void; /** @default "되돌리기" */ label?: string };
  /** Milliseconds on screen. @default 6000 with undo, 4000 without */
  duration?: number;
};

type ToastApi = { show: (o: ToastOptions) => void; hide: () => void };
const ToastCtx = createContext<ToastApi | null>(null);

/** Shows one toast (snackbar) at a time at the bottom. TokenProvider already includes it. */
export function ToastProvider({ children, bottomOffset = 0 }: { children: React.ReactNode; /** Height of a pinned <BottomBar> so the toast never covers it. @default 0 */ bottomOffset?: number }) {
  const t = useTokens();
  const ins = useSafeInsets();
  const [cur, setCur] = useState<(ToastOptions & { id: number }) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hide = useCallback(() => { if (timer.current) clearTimeout(timer.current); setCur(null); }, []);
  const show = useCallback((o: ToastOptions) => {
    if (timer.current) clearTimeout(timer.current);
    setCur({ ...o, id: Date.now() });
    timer.current = setTimeout(() => setCur(null), o.duration ?? (o.undo ? 6000 : 4000));
  }, []);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const api = useMemo(() => ({ show, hide }), [show, hide]);
  return (
    <ToastCtx.Provider value={api}>
      {children}
      {cur ? (
        <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: bottomOffset + ins.bottom + t.s.lg, paddingHorizontal: t.s.lg, alignItems: 'center' }}>
          <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={[{ width: '100%', maxWidth: t.maxContent, flexDirection: 'row', alignItems: 'center', gap: t.s.md, backgroundColor: t.c.text, borderRadius: t.r.md, paddingLeft: t.s.lg, paddingRight: cur.undo ? t.s.sm : t.s.lg, paddingVertical: t.s.sm, minHeight: t.minTouch }, t.elev[2]]}>
            <View style={{ flex: 1 }}><Text variant="body" color="inverse">{cur.message}</Text></View>
            {cur.undo ? <ToastAction label={cur.undo.label ?? '되돌리기'} onPress={() => { cur.undo?.onUndo(); hide(); }} /> : null}
          </View>
        </View>
      ) : null}
    </ToastCtx.Provider>
  );
}

function ToastAction({ label, onPress }: { label: string; onPress: () => void }) {
  const t = useTokens();
  const x = useInteract();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} {...x.bind} style={({ pressed }) => [{ minHeight: t.minTouch, minWidth: t.minTouch, paddingHorizontal: t.s.md, justifyContent: 'center', borderRadius: t.r.sm, opacity: x.pressed(pressed) ? 0.7 : 1 }, x.ring]}>
      <Text variant="label" weight="bold" color="inverse">{label}</Text>
    </Pressable>
  );
}

export function useToast(): ToastApi {
  const api = useContext(ToastCtx);
  if (!api) throw new Error('useToast: wrap the app in <ToastProvider>');
  return api;
}

// ---------- Sheet ----------
export type SheetProps = {
  visible: boolean;
  /** Called when the user drags it down or taps outside. Set `visible` to false here. */
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  /** content = as tall as its content; half = 50% of the screen; full = 92%. @default "content" */
  size?: 'content' | 'half' | 'full';
  /** Make the content scroll (use with half or full). @default false */
  scroll?: boolean;
};

/** Library: @gorhom/bottom-sheet. Render it at the root of a screen, not inside a scroll view. */
export function Sheet({ visible, onClose, title, children, size = 'content', scroll }: SheetProps) {
  const t = useTokens();
  const ins = useSafeInsets();
  const ref = useRef<BottomSheet>(null);
  const live = useRef(visible);
  live.current = visible;
  // Mounted only while open or closing: a closed sheet leaves nothing focusable behind and never mis-measures after a resize.
  const [mounted, setMounted] = useState(visible);
  useEffect(() => { if (visible) setMounted(true); else ref.current?.close(); }, [visible]);
  const snap = useMemo(() => (size === 'half' ? ['50%'] : size === 'full' ? ['92%'] : undefined), [size]);
  const Body = scroll ? BottomSheetScrollView : BottomSheetView;
  if (!mounted) return null;
  return (
    <BottomSheet
      ref={ref}
      index={0}
      snapPoints={snap}
      enableDynamicSizing={!snap}
      enablePanDownToClose
      onClose={() => { setMounted(false); if (live.current) onClose(); }}
      handleStyle={{ paddingVertical: (t.minTouch - 4) / 2 }}
      backdropComponent={(p) => <BottomSheetBackdrop {...p} appearsOnIndex={0} disappearsOnIndex={-1} pressBehavior="close" style={[p.style, { backgroundColor: t.c.overlay }]} opacity={1} />}
      backgroundStyle={[{ backgroundColor: t.c.surface, borderTopLeftRadius: t.r.lg, borderTopRightRadius: t.r.lg, borderWidth: t.flat ? t.bw : 0, borderColor: t.c.border }, t.elev[3]]}
      handleIndicatorStyle={{ backgroundColor: t.c.textMuted }}
    >
      <Body style={{ paddingHorizontal: t.s.lg, paddingBottom: ins.bottom + t.s.xl, gap: t.s.md }}>
        {title ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.s.md }}>
            <View style={{ flex: 1 }}><Text variant="title" heading>{title}</Text></View>
            <IconButton icon={X} accessibilityLabel="닫기" onPress={onClose} />
          </View>
        ) : null}
        {children}
      </Body>
    </BottomSheet>
  );
}

// ---------- Dialog ----------
export type DialogProps = {
  visible: boolean;
  /** Called on the back button or a tap outside: set `visible` to false here. */
  onDismiss: () => void;
  title: string;
  /** Body: a sentence (<Text>) or a short form. */
  children: React.ReactNode;
  /** Buttons at the bottom, main action first: [{ label: '저장', onPress: save }, { label: '취소', onPress: close, variant: 'secondary' }]. */
  actions: { label: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'ghost' | 'danger' }[];
};

/** Library: react-native-paper Dialog. A general dialog (rename, short form, notice). For a destructive confirmation use ConfirmDialog. */
export function Dialog({ visible, onDismiss, title, children, actions }: DialogProps) {
  const t = useTokens();
  return (
    <Portal>
      <PaperDialog visible={visible} onDismiss={onDismiss} style={[{ backgroundColor: t.c.surface, borderRadius: t.r.lg, maxWidth: 420, width: '90%', alignSelf: 'center', borderWidth: t.flat ? t.bw : 0, borderColor: t.c.border }, t.elev[3]]}>
        <View style={{ padding: t.s.xl, gap: t.s.lg }}>
          <Text variant="title" heading>{title}</Text>
          <View style={{ gap: t.s.md }}>{children}</View>
          <View style={{ gap: t.s.md }}>
            {actions.map((a, i) => <Button key={a.label} label={a.label} onPress={a.onPress} variant={a.variant ?? (i === 0 ? 'primary' : 'secondary')} fullWidth />)}
          </View>
        </View>
      </PaperDialog>
    </Portal>
  );
}

// ---------- Menu ----------
export type MenuProps = {
  /** The icon of the button that opens the menu, e.g. MoreVertical. */
  icon: LucideIcon;
  /** Read by screen readers: "더 보기". */
  label: string;
  items: { label: string; onPress: () => void; icon?: LucideIcon; destructive?: boolean }[];
};

/** Library: react-native-paper Menu. An icon button that opens a short list of actions (edit, share, delete). */
export function Menu({ icon, label, items }: MenuProps) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  return (
    <PaperMenu
      visible={open}
      onDismiss={() => setOpen(false)}
      anchor={<IconButton icon={icon} accessibilityLabel={label} onPress={() => setOpen(true)} />}
      anchorPosition="bottom"
      contentStyle={{ backgroundColor: t.c.surface, borderRadius: t.r.md, borderWidth: t.edgeWidth || 1, borderColor: t.edge }}
    >
      {items.map((it) => (
        <PaperMenu.Item
          key={it.label}
          title={it.label}
          leadingIcon={it.icon ? ({ size }) => { const I = it.icon as LucideIcon; return <I size={size} color={it.destructive ? t.c.danger : t.c.text} />; } : undefined}
          onPress={() => { setOpen(false); it.onPress(); }}
          titleStyle={{ color: it.destructive ? t.c.danger : t.c.text, ...t.font('400') }}
          style={{ minHeight: t.minTouch }}
        />
      ))}
    </PaperMenu>
  );
}
