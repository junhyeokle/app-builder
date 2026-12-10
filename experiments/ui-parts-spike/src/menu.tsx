// (b) Menu card + quantity stepper + floating cart bar, composed from primitives. Uses Lucide icons (e).
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Minus, Plus, ShoppingBag, Coffee } from 'lucide-react-native';
import { useTokens } from './tokens';

export function Stepper({ qty, onChange }: { qty: number; onChange: (n: number) => void }) {
  const t = useTokens();
  const btn = { width: t.sp(7), height: t.sp(7), borderRadius: t.r.pill === 999 ? 999 : 0, alignItems: 'center', justifyContent: 'center', borderWidth: t.borderWidth, borderColor: t.c.border, backgroundColor: t.c.surface } as const;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.sp(2) }}>
      <Pressable accessibilityLabel="minus" onPress={() => onChange(Math.max(0, qty - 1))} style={btn}><Minus size={16} color={t.c.text} /></Pressable>
      <Text style={{ color: t.c.text, minWidth: 18, textAlign: 'center', fontWeight: t.headingWeight }}>{qty}</Text>
      <Pressable accessibilityLabel="plus" onPress={() => onChange(qty + 1)} style={{ ...btn, backgroundColor: t.c.primary, borderColor: t.c.primary }}><Plus size={16} color={t.c.onPrimary} /></Pressable>
    </View>
  );
}

export function MenuCard({ title, price, qty, onChange }: { title: string; price: string; qty: number; onChange: (n: number) => void }) {
  const t = useTokens();
  return (
    <View style={[{ backgroundColor: t.c.surface, borderRadius: t.r.lg, overflow: 'hidden', borderWidth: t.borderWidth, borderColor: t.c.border }, t.shadow]}>
      <View style={{ height: t.sp(22), backgroundColor: t.c.accent, alignItems: 'center', justifyContent: 'center' }}>
        <Coffee size={40} color={t.c.text} strokeWidth={1.75} />
      </View>
      <View style={{ padding: t.sp(3), gap: t.sp(2) }}>
        <Text style={{ color: t.c.text, fontSize: 18, fontWeight: t.headingWeight }}>{title}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={{ color: t.c.textMuted, fontSize: 15 }}>{price}</Text>
          <Stepper qty={qty} onChange={onChange} />
        </View>
      </View>
    </View>
  );
}

export function CartBar({ count, total, onPress }: { count: number; total: string; onPress: () => void }) {
  const t = useTokens();
  if (count === 0) return null;
  return (
    <Pressable onPress={onPress} style={[{ position: 'absolute', left: t.sp(4), right: t.sp(4), bottom: t.sp(4), backgroundColor: t.c.primary, borderRadius: t.r.pill === 999 ? 999 : t.r.lg, paddingVertical: t.sp(3), paddingHorizontal: t.sp(4), flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, t.shadow]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.sp(2) }}>
        <ShoppingBag size={20} color={t.c.onPrimary} />
        <Text style={{ color: t.c.onPrimary, fontWeight: t.headingWeight }}>{count} items</Text>
      </View>
      <Text style={{ color: t.c.onPrimary, fontWeight: t.headingWeight }}>{total}</Text>
    </Pressable>
  );
}
