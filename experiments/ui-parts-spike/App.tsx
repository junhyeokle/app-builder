import './global.css';
import { Compare } from './src/compare';
import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type BottomSheet from '@gorhom/bottom-sheet';
import { Heart, Settings, Home } from 'lucide-react-native';
import { MOODS, TokenProvider, useTokens } from './src/tokens';
import { Button, PaperBridge, TextField } from './src/kit';
import { CartBar, MenuCard } from './src/menu';
import { MonthCalendar } from './src/calendar';
import { CartSheet } from './src/sheet';
import { KitRoot, kitRequested } from './src/kit/KitRoot';

type Screen = { title: string; items: { title: string; price: string }[] };
const DEFAULT_SCREEN: Screen = { title: 'Coffee Corner', items: [{ title: 'Latte', price: '$4.50' }, { title: 'Mocha', price: '$5.00' }] };

function Gallery({ moodKey, setMood, scheme, setScheme, screen }: { moodKey: string; setMood: (k: string) => void; scheme: "light" | "dark"; setScheme: (s: "light" | "dark") => void; screen: Screen }) {
  const t = useTokens();
  const [name, setName] = useState('');
  const [qty, setQty] = useState<number[]>([1, 0, 0, 0, 0, 0]);
  useEffect(() => { if (Platform.OS === 'web' && new URLSearchParams(window.location.hash.slice(1)).get('sheet')) setTimeout(() => sheet.current?.expand(), 600); }, []);
  const sheet = useRef<BottomSheet>(null);
  const items: Screen['items'] = screen.items;
  const count = items.reduce<number>((a, _, i) => a + (qty[i] || 0), 0);
  const total = `$${items.reduce<number>((a, it, i) => a + (qty[i] || 0) * parseFloat(it.price.replace('$', '')), 0).toFixed(2)}`;
  const chip = (active: boolean) => ({ paddingHorizontal: t.sp(3), paddingVertical: t.sp(1.5), borderRadius: t.r.pill === 999 ? 999 : 0, borderWidth: t.borderWidth, borderColor: t.c.border, backgroundColor: active ? t.c.primary : t.c.surface });
  return (
    <View style={{ flex: 1, backgroundColor: t.c.bg }}>
      <ScrollView contentContainerStyle={{ padding: t.sp(4), gap: t.sp(4), paddingBottom: 140 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.sp(2), alignItems: 'center' }}>
          {Object.keys(MOODS).map((k) => (
            <Pressable key={k} testID={`mood-${k}`} onPress={() => setMood(k)} style={chip(k === moodKey)}><Text style={{ color: k === moodKey ? t.c.onPrimary : t.c.text }}>{MOODS[k].name}</Text></Pressable>
          ))}
          <Pressable testID="scheme" onPress={() => setScheme(scheme === 'light' ? 'dark' : 'light')} style={chip(false)}><Text style={{ color: t.c.text }}>{scheme}</Text></Pressable>
        </View>
        <Text style={{ color: t.c.text, fontSize: 26, fontWeight: t.headingWeight }}>{screen.title}</Text>
        <View style={{ flexDirection: 'row', gap: t.sp(4) }}>
          <Home size={22} color={t.c.primary} /><Heart size={22} color={t.c.text} /><Settings size={22} color={t.c.textMuted} />
        </View>
        <TextField label="Your name" value={name} onChangeText={setName} />
        <View style={{ flexDirection: 'row', gap: t.sp(3) }}>
          <Button label="Order" onPress={() => sheet.current?.expand()} />
          <Button label="Later" mode="outlined" />
        </View>
        {items.map((it, i) => <MenuCard key={it.title + i} title={it.title} price={it.price} qty={qty[i] || 0} onChange={(n) => setQty(qty.map((q, j) => (j === i ? n : q)))} />)}
        <MonthCalendar />
      </ScrollView>
      <CartBar count={count} total={total} onPress={() => sheet.current?.expand()} />
      <CartSheet ref={sheet} count={count} total={total} onClose={() => sheet.current?.close()} />
    </View>
  );
}

function viewParam(): 'a' | 'b' | 'c' | null {
  if (Platform.OS !== 'web') return null;
  const v = new URLSearchParams(window.location.hash.slice(1)).get('view');
  return v === 'a' || v === 'b' || v === 'c' ? v : null;
}

function LegacyApp() {
  const view = viewParam();
  const [moodKey, setMood] = useState('cozy');
  const [scheme, setScheme] = useState<'light' | 'dark'>('light');
  const [screen, setScreen] = useState<Screen>(DEFAULT_SCREEN);
  // preview contract: parent page can postMessage {mood, scheme, screen} or set URL hash
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const apply = (m: any) => { if (m?.mood && MOODS[m.mood]) setMood(m.mood); if (m?.scheme) setScheme(m.scheme); if (m?.screen?.items) setScreen(m.screen); };
    const fromHash = () => { const p = new URLSearchParams(window.location.hash.slice(1)); apply({ mood: p.get('mood'), scheme: p.get('scheme') }); };
    fromHash();
    const onMsg = (e: MessageEvent) => apply(e.data);
    window.parent?.postMessage({ type: 'preview-ready', t: performance.now() }, '*');
    window.addEventListener('message', onMsg); window.addEventListener('hashchange', fromHash);
    return () => { window.removeEventListener('message', onMsg); window.removeEventListener('hashchange', fromHash); };
  }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <TokenProvider moodKey={moodKey} scheme={scheme}>
          <PaperBridge>{view ? <Compare variant={view} /> : <Gallery moodKey={moodKey} setMood={setMood} scheme={scheme} setScheme={setScheme} screen={screen} />}</PaperBridge>
        </TokenProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

export default function App() {
  return kitRequested() ? <KitRoot /> : <LegacyApp />;
}
