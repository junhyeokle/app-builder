// Checks of the UI kit (app-template/src/ui). Exit code 1 on any failure.
//   1. no colour literals outside moods.ts
//   2. every <Pressable>/<Touchable*> has accessibilityRole (or role)
//   3. contrast of every colour pair the parts draw, for every mood x scheme (text 4.5:1, controls and icons 3:1)
//   4. the chart palette (t.chart) of every mood x scheme: each colour 3:1 on bg and surface, the first four clearly apart
// Run: node --no-warnings scripts/ui-kit-check.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const UI = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'app-template', 'src', 'ui');
const { MOODS } = await import(pathToFileURL(join(UI, 'moods.ts')).href);
const { contrast, chartPalette } = await import(pathToFileURL(join(UI, 'contrast.ts')).href);

let failures = 0;
const fail = (m) => { failures++; console.log('FAIL', m); };

const files = readdirSync(UI).filter((f) => /\.(tsx?|mjs)$/.test(f) && f !== 'moods.ts');
const colour = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;
for (const f of files) {
  const src = readFileSync(join(UI, f), 'utf8');
  src.split('\n').forEach((line, i) => {
    if (colour.test(line.replace(/\/\/.*$/, ''))) fail(`${f}:${i + 1} colour literal: ${line.trim().slice(0, 80)}`);
  });
  if (!/\.tsx$/.test(f)) continue;
  const tag = /<(Pressable|Touchable\w+)\b/g;
  let m;
  while ((m = tag.exec(src))) {
    const body = src.slice(m.index + m[0].length);
    let depth = 0; let end = body.length;
    for (let k = 0; k < body.length; k++) {
      const ch = body[k];
      if (ch === '{') depth++; else if (ch === '}') depth--;
      else if (ch === '>' && depth === 0 && body[k - 1] !== '=') { end = k; break; }
    }
    if (!/\b(accessibilityRole|role)\s*=/.test(body.slice(0, end))) fail(`${f}: <${m[1]}> without accessibilityRole near char ${m.index}`);
  }
}
console.log(`source scan: ${files.length} files (colour literals, Pressable roles)`);

const TEXT = 4.5, UIC = 3;
const rows = [];
for (const [key, mood] of Object.entries(MOODS)) {
  for (const scheme of ['light', 'dark']) {
    const p = mood[scheme];
    const pairs = [
      ['text/bg', p.text, p.bg, TEXT], ['text/surface', p.text, p.surface, TEXT], ['text/surfaceAlt', p.text, p.surfaceAlt, TEXT],
      ['textMuted/bg', p.textMuted, p.bg, TEXT], ['textMuted/surface', p.textMuted, p.surface, TEXT], ['textMuted/surfaceAlt', p.textMuted, p.surfaceAlt, TEXT],
      ['onPrimary/primary', p.onPrimary, p.primary, TEXT], ['onDanger/danger', p.onDanger, p.danger, TEXT],
      ['primary/bg (text)', p.primary, p.bg, TEXT], ['primary/surface (text)', p.primary, p.surface, TEXT],
      ['danger/bg (text)', p.danger, p.bg, TEXT], ['danger/surface (text)', p.danger, p.surface, TEXT],
      ['success/bg (text)', p.success, p.bg, TEXT], ['success/surface (text)', p.success, p.surface, TEXT],
      ['onInverse/inverse', p.onInverse, p.inverse, TEXT], ['bg/text (selected tag, toast)', p.bg, p.text, TEXT],
      ['textMuted/media0 (hero overline)', p.textMuted, p.media[0].bg, TEXT],
      ...p.media.map((m, i) => [`text/media${i} (tinted tile)`, p.text, m.bg, TEXT]),
      ...p.media.map((m, i) => [`media${i} fg/bg (icon)`, m.fg, m.bg, UIC]),
      ['border/bg', p.border, p.bg, UIC], ['border/surface', p.border, p.surface, UIC],
      ['focus/bg', p.focus, p.bg, UIC], ['focus/surface', p.focus, p.surface, UIC],
      ['success/surfaceAlt (icon)', p.success, p.surfaceAlt, UIC], ['warning/surfaceAlt (icon)', p.warning, p.surfaceAlt, UIC],
      ['danger/surfaceAlt (icon)', p.danger, p.surfaceAlt, UIC], ['primary/surfaceAlt (icon)', p.primary, p.surfaceAlt, UIC],
    ];
    let worst = Infinity; let bad = 0;
    for (const [name, fg, bg, need] of pairs) {
      const r = contrast(fg, bg);
      worst = Math.min(worst, r / need);
      if (r < need) { bad++; fail(`${key}.${scheme} ${name} = ${r.toFixed(2)} (need ${need})`); }
    }
    rows.push(`${key}/${scheme}: ${pairs.length} pairs, ${bad} failing, lowest margin x${worst.toFixed(2)}`);
  }
}
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const apart = (a, b) => Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i]));
for (const [key, mood] of Object.entries(MOODS)) {
  for (const scheme of ['light', 'dark']) {
    const p = mood[scheme];
    const pal = chartPalette(p.primary, p.bg, p.surface, scheme === 'dark');
    pal.forEach((c, i) => { for (const b of [p.bg, p.surface]) if (contrast(c, b) < UIC) fail(`${key}.${scheme} chart[${i}] ${c} on ${b} = ${contrast(c, b).toFixed(2)}`); });
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) if (apart(pal[i], pal[j]) < 60) fail(`${key}.${scheme} chart[${i}] ${pal[i]} and chart[${j}] ${pal[j]} too alike`);
  }
}
console.log('chart palettes: 3:1 on bg and surface, first four apart');
console.log(rows.join('\n'));
console.log(failures ? `\n${failures} failure(s)` : `\nall checks passed (${Object.keys(MOODS).length} moods x 2 schemes)`);
process.exit(failures ? 1 : 0);
