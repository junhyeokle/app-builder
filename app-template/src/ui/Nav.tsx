import React from 'react';
import { Pressable, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { useTokens } from './context';
import { useInteract, useSafeInsets } from './base';
import { Text } from './Text';

export type BottomNavProps = {
  /** 2 to 5 destinations. */
  items: { key: string; label: string; icon: LucideIcon; badge?: number }[];
  /** Key of the current destination. */
  value: string;
  onChange: (key: string) => void;
};

/** A bottom tab bar driven by state (for an app that switches views itself). With expo-router tabs use <TabBar> instead. */
export function BottomNav({ items, value, onChange }: BottomNavProps) {
  const t = useTokens();
  const ins = useSafeInsets();
  return (
    <View accessibilityRole="tablist" style={[{ flexDirection: 'row', backgroundColor: t.c.surface, borderTopWidth: t.flat ? t.bw : 1, borderTopColor: t.edge, paddingBottom: ins.bottom, paddingHorizontal: t.s.xs }, t.elev[2]]}>
      {items.map((it) => <NavItem key={it.key} label={it.label} badge={it.badge} selected={it.key === value} onPress={() => onChange(it.key)} renderIcon={(color, selected) => <it.icon size={22} color={color} strokeWidth={selected ? 2.4 : 2} />} />)}
    </View>
  );
}

// The shape expo-router's <Tabs tabBar={...}> passes. Only what TabBar reads.
type TabBarRoute = { key: string; name: string };
export type TabBarProps = {
  state: { index: number; routes: TabBarRoute[] };
  descriptors: Record<string, { options: { title?: string; tabBarLabel?: unknown; tabBarIcon?: unknown; tabBarBadge?: unknown } }>;
  navigation: { emit(event: { type: 'tabPress'; target: string; canPreventDefault: true }): { defaultPrevented: boolean }; navigate(name: string): void };
};

type IconFn = (p: { focused: boolean; color: string; size: number }) => React.ReactNode;

/**
 * The tab bar for expo-router tabs, drawn by the kit:
 *   <Tabs screenOptions={{ headerShown: false }} tabBar={(props) => <TabBar {...props} />}>
 *     <Tabs.Screen name="index" options={{ title: '홈', tabBarIcon: ({ color, size }) => <Home color={color} size={size} /> }} />
 */
export function TabBar({ state, descriptors, navigation }: TabBarProps) {
  const t = useTokens();
  const ins = useSafeInsets();
  return (
    <View accessibilityRole="tablist" style={[{ flexDirection: 'row', backgroundColor: t.c.surface, borderTopWidth: t.flat ? t.bw : 1, borderTopColor: t.edge, paddingBottom: ins.bottom, paddingHorizontal: t.s.xs }, t.elev[2]]}>
      {state.routes.map((route, i) => {
        const o = descriptors[route.key]?.options ?? {};
        const label = typeof o.tabBarLabel === 'string' ? o.tabBarLabel : o.title ?? route.name;
        const selected = state.index === i;
        const iconFn = typeof o.tabBarIcon === 'function' ? (o.tabBarIcon as IconFn) : null;
        const badge = typeof o.tabBarBadge === 'number' ? o.tabBarBadge : undefined;
        const onPress = () => {
          const e = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
          if (!selected && !e.defaultPrevented) navigation.navigate(route.name);
        };
        return <NavItem key={route.key} label={label} selected={selected} badge={badge} onPress={onPress} renderIcon={(color) => (iconFn ? iconFn({ focused: selected, color, size: 22 }) : null)} />;
      })}
    </View>
  );
}

/** One destination of BottomNav / TabBar. */
function NavItem({ label, selected, badge, onPress, renderIcon }: { label: string; selected: boolean; badge?: number; onPress: () => void; renderIcon: (color: string, selected: boolean) => React.ReactNode }) {
  const t = useTokens();
  const x = useInteract();
  const pillShape = t.mood.button === 'pill';
  const color = selected ? (pillShape ? t.c.text : t.c.primary) : t.c.textMuted;
  return (
    <Pressable accessibilityRole="tab" accessibilityLabel={badge ? `${label}, 새 항목 ${badge}개` : label} accessibilityState={{ selected }} onPress={onPress} {...x.bind}
      style={({ pressed }) => [{ flex: 1, minHeight: 56, alignItems: 'center', justifyContent: 'center', gap: 2, paddingVertical: t.s.xs, opacity: pressed ? 0.7 : 1 }, x.ring]}>
      <View style={{ paddingHorizontal: pillShape ? 16 : 0, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: selected && pillShape ? t.c.media[0].bg : 'transparent' }}>
        {renderIcon(color, selected)}
        {badge ? (
          <View style={{ position: 'absolute', top: -2, right: pillShape ? 8 : -8, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, backgroundColor: t.c.danger, alignItems: 'center', justifyContent: 'center' }}>
            <Text variant="caption" weight="bold" color="onDanger" numeric>{badge > 99 ? '99+' : String(badge)}</Text>
          </View>
        ) : null}
      </View>
      <Text variant="caption" weight={selected ? 'bold' : 'regular'} color={selected ? 'text' : 'textMuted'} lines={1}>{label}</Text>
      {selected && !pillShape ? <View aria-hidden style={{ position: 'absolute', top: 0, width: 24, height: 3, borderRadius: 2, backgroundColor: t.c.primary }} /> : null}
    </Pressable>
  );
}
