// @app-builder-platform-file - written by the platform; do not edit or rewrite.
// Sounds generated in code (the project has no audio files): tones, melodies
// and noise, built once as a WAV and cached. Use the returned uri with
// expo-audio: createAudioPlayer({ uri }) or useAudioPlayer({ uri }).
// Works in the preview (a blob: URL) and on the phone (a cache file).
import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

export type Note = { frequency: number; seconds: number }; // frequency 0 = rest
export type SoundSpec =
  | { kind: 'tone'; frequency: number; seconds: number; volume?: number; wave?: 'sine' | 'square' | 'triangle' }
  | { kind: 'melody'; notes: Note[]; volume?: number; wave?: 'sine' | 'square' | 'triangle' }
  | { kind: 'noise'; seconds: number; volume?: number; color?: 'white' | 'soft' };

const RATE = 22050;
const MAX_SECONDS = 5;
const FADE = Math.floor(RATE * 0.01);
const cache = new Map<string, string>();

function wave(shape: 'sine' | 'square' | 'triangle', phase: number): number {
  const x = phase - Math.floor(phase);
  if (shape === 'square') return x < 0.5 ? 1 : -1;
  if (shape === 'triangle') return 1 - 4 * Math.abs(x - 0.5);
  return Math.sin(2 * Math.PI * x);
}

function fadeEdges(samples: Float32Array, from: number, to: number) {
  for (let i = 0; i < FADE && from + i < to; i++) {
    const g = i / FADE;
    samples[from + i] *= g;
    samples[to - 1 - i] *= g;
  }
}

function render(spec: SoundSpec): Float32Array {
  const volume = Math.max(0, Math.min(1, spec.volume ?? 0.5));
  if (spec.kind === 'noise') {
    const out = new Float32Array(Math.round(Math.min(spec.seconds, MAX_SECONDS) * RATE));
    let last = 0;
    for (let i = 0; i < out.length; i++) {
      const white = Math.random() * 2 - 1;
      last = spec.color === 'soft' ? last + 0.05 * (white - last) : white;
      out[i] = (spec.color === 'soft' ? last * 3 : last) * volume;
    }
    fadeEdges(out, 0, out.length);
    return out;
  }
  const notes = spec.kind === 'tone' ? [{ frequency: spec.frequency, seconds: spec.seconds }] : spec.notes;
  // A single tone is a whole number of periods long, so it loops cleanly.
  const lengths = notes.map((n) =>
    spec.kind === 'tone' && n.frequency > 0 ? Math.round((Math.max(1, Math.round(n.seconds * n.frequency)) / n.frequency) * RATE) : Math.round(n.seconds * RATE)
  );
  const total = Math.min(lengths.reduce((a, b) => a + b, 0), MAX_SECONDS * RATE);
  const out = new Float32Array(total);
  let at = 0;
  notes.forEach((note, index) => {
    const end = Math.min(at + lengths[index], total);
    if (note.frequency > 0) {
      for (let i = at; i < end; i++) out[i] = wave(spec.wave ?? 'sine', ((i - at) * note.frequency) / RATE) * volume;
      fadeEdges(out, at, end);
    }
    at = end;
  });
  return out;
}

function toWav(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  return bytes;
}

/** A playable uri for the sound, built on first use and cached for the app's lifetime. Clips are at most 5 seconds; loop them with player.loop = true. */
export function soundUri(spec: SoundSpec): string {
  const key = JSON.stringify(spec);
  const hit = cache.get(key);
  if (hit) return hit;
  const wav = toWav(render(spec));
  let uri: string;
  if (Platform.OS === 'web') {
    uri = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
  } else {
    const file = new File(Paths.cache, `sound-${cache.size}-${Date.now()}.wav`);
    file.create();
    file.write(wav);
    uri = file.uri;
  }
  cache.set(key, uri);
  return uri;
}
