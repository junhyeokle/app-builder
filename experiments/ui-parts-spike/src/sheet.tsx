// (d) @gorhom/bottom-sheet (MIT), themed.
import React, { forwardRef } from 'react';
import { Text, View } from 'react-native';
import BottomSheet, { BottomSheetBackdrop, BottomSheetView } from '@gorhom/bottom-sheet';
import { useTokens } from './tokens';
import { Button } from './kit';

export const CartSheet = forwardRef<BottomSheet, { count: number; total: string; onClose: () => void }>(function CartSheet({ count, total, onClose }, ref) {
  const t = useTokens();
  return (
    <BottomSheet ref={ref} index={-1} enablePanDownToClose enableDynamicSizing
      backdropComponent={(p) => <BottomSheetBackdrop {...p} appearsOnIndex={0} disappearsOnIndex={-1} opacity={0.4} />}
      backgroundStyle={[{ backgroundColor: t.c.surface, borderTopLeftRadius: t.r.lg, borderTopRightRadius: t.r.lg, borderWidth: t.borderWidth, borderColor: t.c.border }, t.shadow]}
      handleIndicatorStyle={{ backgroundColor: t.c.textMuted }}>
      <BottomSheetView style={{ padding: t.sp(4), gap: t.sp(3), paddingBottom: t.sp(10) }}>
        <Text style={{ color: t.c.text, fontSize: 20, fontWeight: t.headingWeight }}>Your order</Text>
        <Text style={{ color: t.c.textMuted }}>{count} items, {total}</Text>
        <Button label="Place order" onPress={onClose} />
      </BottomSheetView>
    </BottomSheet>
  );
});
