// Inlines the shared CSS, scene engine and common snippets into each page so
// every delivered .html is self-contained. Run: node _src/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = dirname(fileURLToPath(import.meta.url));
const out = join(src, '..');
const read = (f) => readFileSync(join(src, f), 'utf8');

const head = `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Anton&family=Black+Han+Sans&family=IBM+Plex+Sans+KR:wght@400;500;600;700&display=swap" rel="stylesheet">
<script>(function(){try{var s=localStorage.getItem('ab-sky');var q=/[?&]sky=(night|sunset)/.exec(location.search);if(q)s=q[1];if(s)document.documentElement.setAttribute('data-sky',s);}catch(e){}})();</script>
<style>
${read('shared.css')}
</style>`;

const skyswitch = `<div class="skyswitch" role="group" aria-label="배경 분위기">
  <button type="button" data-sky-set="sunset" aria-pressed="true" aria-label="노을"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="9" r="3.6" fill="currentColor"/><path d="M1 13h14M3.5 4.5l1.2 1.2M8 2v1.8M12.5 4.5l-1.2 1.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><span class="lbl">노을</span></button>
  <button type="button" data-sky-set="night" aria-pressed="false" aria-label="밤"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11.8 10.6A5.4 5.4 0 0 1 5.4 4.2a5.6 5.6 0 1 0 6.4 6.4Z" fill="currentColor"/></svg><span class="lbl">밤</span></button>
</div>`;

const scene = `<script>\n${read('scene.js')}\n</script>`;

for (const page of ['landing', 'workspace', 'home']) {
  const html = read(`${page}.html`)
    .replace('<!--@head-->', head)
    .replaceAll('<!--@skyswitch-->', skyswitch)
    .replace('<!--@scene-->', scene);
  writeFileSync(join(out, `${page}.html`), html);
  console.log('wrote', page + '.html', (html.length / 1024).toFixed(1) + 'KB');
}
