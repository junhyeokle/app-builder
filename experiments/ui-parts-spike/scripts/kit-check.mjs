// Kit checks: (1) no colour literals outside moods.ts, (2) every Pressable/Touchable in kit parts has accessibilityRole (or role),
// (3) contrast report for every mood x scheme. Exit code 1 on any failure.
// Run: node scripts/kit-check.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MOODS } from '../src/kit/moods.ts';
import { contrast } from '../src/kit/contrast.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'kit');
let failures = 0;
const fail = (m) => { failures++; console.log('FAIL', m); };

// 1 + 2: source scans
const files = readdirSync(root).filter((f) => /\.(tsx?|mjs|json)$/.test(f) && f !== 'moods.ts' && f !== 'catalog.json');
const colour = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;
let scanned = 0;
for (const f of files) {
  const src = readFileSync(join(root, f), 'utf8');
  scanned++;
  src.split('\n').forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, '');
    if (colour.test(code)) fail(`${f}:${i + 1} colour literal: ${line.trim().slice(0, 80)}`);
  });
  if (!/\.tsx$/.test(f)) continue;
  // every <Pressable ...> / <TouchableX ...> opening tag needs accessibilityRole= or role=
  const tag = /<(Pressable|Touchable\w+)\b([\s\S]*?)(\/?>)/g;
  let m;
  while ((m = tag.exec(src))) {
    // attribute text up to the first '>' that is not part of '=>' or a generic
    let attrs = m[2]; let rest = src.slice(m.index + m[0].length - m[3].length);
    let depth = 0; let end = 0;
    const body = src.slice(m.index + m[1].length + 1);
    for (let k = 0; k < body.length; k++) {
      const ch = body[k];
      if (ch === '{') depth++; else if (ch === '}') depth--;
      else if (ch === '>' && depth === 0 && body[k - 1] !== '=') { end = k; break; }
    }
    attrs = body.slice(0, end);
    if (!/\b(accessibilityRole|role)\s*=/.test(attrs)) fail(`${f}: <${m[1]}> without accessibilityRole near char ${m.index}`);
  }
}
console.log(`source scan: ${scanned} files, colour literals + Pressable roles`);

// 3: contrast
const TEXT = 4.5, UI = 3;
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
      ['onInverse/inverse', p.onInverse, p.inverse, TEXT],
      ['border/bg', p.border, p.bg, UI], ['border/surface', p.border, p.surface, UI],
      ['focus/bg', p.focus, p.bg, UI], ['focus/surface', p.focus, p.surface, UI],
      ['success/surfaceAlt (icon)', p.success, p.surfaceAlt, UI], ['warning/surfaceAlt (icon)', p.warning, p.surfaceAlt, UI],
      ['danger/surfaceAlt (icon)', p.danger, p.surfaceAlt, UI], ['primary/surfaceAlt (icon)', p.primary, p.surfaceAlt, UI],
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
console.log(rows.join('\n'));
console.log(failures ? `\n${failures} failure(s)` : '\nall checks passed');
process.exit(failures ? 1 : 0);
