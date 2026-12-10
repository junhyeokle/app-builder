// Entry for the kit's web views. Reached with URL hash:  #kit=gallery|cafe|board|board-form &mood=cozy|clean|sharp &scheme=light|dark &density=comfortable|compact
import React, { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { MOODS, ToastProvider, TokenProvider } from './index';
import type { Density, Scheme } from './tokens';
import { Gallery } from './Gallery';
import { BoardScreen, CafeScreen } from './examples';

function readHash() {
  const p = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.hash.slice(1));
  const mood = p.get('mood') ?? 'clean';
  return {
    kit: p.get('kit'),
    mood: MOODS[mood] ? mood : 'clean',
    scheme: (p.get('scheme') === 'dark' ? 'dark' : 'light') as Scheme,
    density: (p.get('density') === 'compact' ? 'compact' : 'comfortable') as Density,
  };
}

export const kitRequested = () => Platform.OS === 'web' && readHash().kit !== null;

export function KitRoot() {
  const [h, setH] = useState(readHash);
  useEffect(() => {
    const on = () => setH(readHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const view = h.kit === 'cafe' ? <CafeScreen key="cafe" /> : h.kit === 'board' ? <BoardScreen key="board" /> : h.kit === 'board-form' ? <BoardScreen key="form" startOnForm /> : null;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <TokenProvider mood={h.mood} scheme={h.scheme} density={h.density}>
          <ToastProvider bottomOffset={h.kit === 'gallery' ? 0 : 96}>
            {view ?? <Gallery mood={h.mood} scheme={h.scheme} density={h.density} onChange={(n) => setH({ ...h, ...n })} />}
          </ToastProvider>
        </TokenProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
