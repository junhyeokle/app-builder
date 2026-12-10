// WCAG 2.x contrast math. Pure functions, no React Native, so a Node script can import it.
function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const n = h.length === 3 ? h.split('').map((x) => x + x).join('') : h;
  return [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16)];
}

function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio between two #rrggbb colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** a mixed toward b by k (0..1). */
export function mixHex(a: string, b: string, k: number): string {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  return '#' + x.map((v, i) => Math.round(v * (1 - k) + y[i] * k).toString(16).padStart(2, '0')).join('');
}

/** #rrggbb from hue (degrees), saturation and lightness (0..100). */
export function hslHex(h: number, s: number, l: number): string {
  const S = s / 100;
  const L = l / 100;
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const v = L - S * Math.min(L, 1 - L) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255).toString(16).padStart(2, '0');
  };
  return '#' + f(0) + f(8) + f(4);
}

function hueOf(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

/** fg moved toward black or white (whichever contrasts more with the first background) until it reaches `min` on every background. */
export function readableOn(fg: string, backs: string[], min: number): string {
  const ok = (c: string) => backs.every((b) => contrast(c, b) >= min);
  if (ok(fg)) return fg;
  const black = hslHex(0, 0, 0);
  const white = hslHex(0, 0, 100);
  const to = contrast(black, backs[0]) > contrast(white, backs[0]) ? black : white;
  for (let k = 0.08; k < 1; k += 0.08) if (ok(mixHex(fg, to, k))) return mixHex(fg, to, k);
  return to;
}

// Hue steps away from the accent: far apart first, so the first 3-4 categories are clearly different.
const HUE_STEPS = [0, 180, 90, 270, 45, 225, 135, 315];

/**
 * Eight category colours for charts, legends and category markers: the accent first, then hues far from it,
 * each with at least 3:1 contrast on bg and surface (so slices and bars stay visible and distinct in dark schemes).
 */
export function chartPalette(primary: string, bg: string, surface: string, dark: boolean): string[] {
  const h0 = hueOf(primary);
  return HUE_STEPS.map((step, i) => (i === 0 ? readableOn(primary, [bg, surface], 3) : readableOn(hslHex((h0 + step) % 360, dark ? 75 : 65, dark ? 65 : 42), [bg, surface], 3)));
}
