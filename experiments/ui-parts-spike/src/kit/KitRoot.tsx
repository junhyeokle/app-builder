// Entry for the kit's web views. Reached with URL hash:  #kit=gallery|cafe|board|board-form &mood=cozy|clean|sharp &scheme=light|dark &density=comfortable|compact
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, Text as RNText, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { MOODS, ToastProvider, TokenProvider } from './index';
import type { Density, Scheme } from './tokens';
import { Gallery } from './Gallery';
import { BoardScreen, CafeScreen } from './examples';

function readHash() {
  const web = Platform.OS === 'web' && typeof window !== 'undefined';
  // On a phone there is no URL: start on the gallery and switch with the row at the top.
  const p = new URLSearchParams(web ? window.location.hash.slice(1) : 'kit=gallery');
  const mood = p.get('mood') ?? 'clean';
  return {
    kit: p.get('kit'),
    mood: MOODS[mood] ? mood : 'clean',
    scheme: (p.get('scheme') === 'dark' ? 'dark' : 'light') as Scheme,
    density: (p.get('density') === 'compact' ? 'compact' : 'comfortable') as Density,
  };
}

export const kitRequested = () => Platform.OS !== 'web' || readHash().kit !== null;

export function KitRoot() {
  const [h, setH] = useState(readHash);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const on = () => setH(readHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const view = h.kit === 'cafe' ? <CafeScreen key="cafe" /> : h.kit === 'board' ? <BoardScreen key="board" /> : h.kit === 'board-form' ? <BoardScreen key="form" startOnForm /> : null;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        {Platform.OS !== 'web' && (
          <View style={{ flexDirection: 'row', paddingTop: 56, backgroundColor: MOODS[h.mood][h.scheme].inverse }}>
            {['gallery', 'cafe', 'board', 'board-form'].map((k) => (
              <Pressable key={k} accessibilityRole="button" accessibilityLabel={k} onPress={() => setH({ ...h, kit: k })} style={{ flex: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center' }}>
                <RNText style={{ color: MOODS[h.mood][h.scheme].onInverse, opacity: h.kit === k ? 1 : 0.55, fontWeight: h.kit === k ? '700' : '400', fontSize: 13 }}>{k}</RNText>
              </Pressable>
            ))}
          </View>
        )}
        <TokenProvider mood={h.mood} scheme={h.scheme} density={h.density}>
          <ToastProvider bottomOffset={h.kit === 'gallery' ? 0 : 96}>
            {view ?? <Gallery mood={h.mood} scheme={h.scheme} density={h.density} onChange={(n) => setH({ ...h, ...n })} />}
          </ToastProvider>
        </TokenProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
