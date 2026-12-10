// Headless check of the kit on the web build (dist/): screenshots + touch size + clipped text + a few real clicks.
// Needs: `npx expo export -p web` first. One Chrome, debugging port 9861, static server on 9865. Run: node scripts/kit-shots.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const shots = process.env.SHOTS_DIR ?? join(root, 'shots');
mkdirSync(shots, { recursive: true });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf' };
const server = createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  const f = join(root, p);
  if (!f.startsWith(dist) || !existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream' }); res.end(readFileSync(f));
}).listen(9865);

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ch = spawn(CHROME, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9861', '--user-data-dir=/private/tmp/kit-shots-chrome', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const done = (code) => { try { ch.kill(); } catch {} server.close(); process.exit(code); };
await sleep(2500);
const tabs = await (await fetch('http://localhost:9861/json')).json();
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
const errs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) pend.get(m.id)(m);
  else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description?.split('\n')[0] ?? m.params.exceptionDetails.text);
  else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push('console.error: ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
};
const call = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); }).then((m) => m.result);
const ev = async (expr) => { const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); return r.result?.value; };
await call('Page.enable'); await call('Runtime.enable');
const setSize = (h) => call('Emulation.setDeviceMetricsOverride', { width: 390, height: h, deviceScaleFactor: 1, mobile: true });
await setSize(844);

// Runs in the page. Returns { small: [...], clipped: [...], ellipsized: n, overflowX: [...], interactive: n }
const MEASURE = `(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden' || e.getAttribute('aria-hidden') === 'true') return false; } return r.top < innerHeight - 1; };
  const sel = '[role=button],[role=switch],[role=tab],[role=link],[role=checkbox],[role=slider],[role=adjustable],button,a[href],input,textarea,[tabindex="0"]';
  const small = []; let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    if (!vis(el)) continue; n++;
    const r = el.getBoundingClientRect();
    if (r.width < 43.5 || r.height < 43.5) small.push((el.getAttribute('aria-label') || el.textContent || el.tagName).slice(0, 30) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' role=' + (el.getAttribute('role') || el.tagName));
  }
  const clipped = []; let ellipsized = 0, texts = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let tn; (tn = walker.nextNode()); ) {
    if (!tn.textContent.trim()) continue; const el = tn.parentElement; if (!el || !vis(el)) continue; texts++;
    const cs = getComputedStyle(el);
    const clamp = cs.textOverflow === 'ellipsis' || (cs.webkitLineClamp && cs.webkitLineClamp !== 'none');
    if (clamp) { ellipsized++; continue; }
    const label = tn.textContent.trim().slice(0, 24);
    if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) { clipped.push('own-overflow: ' + label + ' ' + el.scrollWidth + 'x' + el.scrollHeight + ' in ' + el.clientWidth + 'x' + el.clientHeight); continue; }
    const rg = document.createRange(); rg.selectNodeContents(tn); const tr = rg.getBoundingClientRect();
    let hx = false, hy = false; // once a scroller contains the text, the axis it scrolls on is no longer a clip
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const acs = getComputedStyle(a); if (acs.overflowX === 'visible' && acs.overflowY === 'visible') continue;
      const sx = acs.overflowX === 'auto' || acs.overflowX === 'scroll', sy = acs.overflowY === 'auto' || acs.overflowY === 'scroll';
      const chkX = !hx, chkY = !hy; if (sx) hx = true; if (sy) hy = true;
      const ar = a.getBoundingClientRect();
      if ((chkX && !sx && (tr.right > ar.right + 1 || tr.left < ar.left - 1)) || (chkY && !sy && (tr.bottom > ar.bottom + 1 || tr.top < ar.top - 1))) { clipped.push('ancestor-clip: ' + label + ' tr=' + Math.round(tr.left) + '-' + Math.round(tr.right) + ',' + Math.round(tr.top) + '-' + Math.round(tr.bottom) + ' anc=' + Math.round(ar.left) + '-' + Math.round(ar.right) + ',' + Math.round(ar.top) + '-' + Math.round(ar.bottom) + ' ov=' + acs.overflowX + '/' + acs.overflowY); break; }
    }
  }
  const overflowX = document.documentElement.scrollWidth > 391 ? ['page scrollWidth ' + document.documentElement.scrollWidth] : [];
  return { small, clipped, ellipsized, texts, overflowX, interactive: n };
})()`;

async function show(view, mood, scheme, density = 'comfortable') {
  const hash = `kit=${view}&mood=${mood}&scheme=${scheme}&density=${density}`;
  await ev(`location.hash = ${JSON.stringify(hash)}`);
  await sleep(900);
}
async function fullShot(file) {
  const h = await ev(`Math.max(844, ...[...document.querySelectorAll('*')].filter(e => ['auto','scroll'].includes(getComputedStyle(e).overflowY)).map(e => e.scrollHeight))`);
  const H = Math.min(h + 120, 9000);
  await setSize(H); await sleep(500);
  const r = await call('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, file), Buffer.from(r.data, 'base64'));
  const m = await ev(MEASURE);
  await setSize(844);
  return { m, H };
}

await call('Page.navigate', { url: 'http://localhost:9865/dist/index.html#kit=gallery&mood=clean&scheme=light' });
for (let i = 0; i < 60; i++) { await sleep(500); if ((await ev('document.body.innerText.includes("부품 갤러리")')) === true) break; }
await sleep(800);
if (!(await ev('document.body.innerText.includes("부품 갤러리")'))) { console.log('HTML:', (await ev('document.documentElement.outerHTML')).slice(0, 600)); console.log('APP DID NOT RENDER. page errors:\n' + [...new Set(errs)].join('\n')); done(1); }

const views = ['gallery', 'cafe', 'board', 'board-form'];
const agg = {}; let total = 0;
for (const view of views) for (const mood of ['cozy', 'clean', 'sharp']) for (const scheme of ['light', 'dark']) {
  await show(view, mood, scheme);
  const { m, H } = await fullShot(`kit-${view}-${mood}-${scheme}.png`);
  total++;
  const key = view;
  agg[key] ??= { small: new Set(), clipped: new Set(), ellipsized: 0, interactive: 0, runs: 0, overflowX: new Set() };
  m.small.forEach((s) => agg[key].small.add(s)); m.clipped.forEach((s) => agg[key].clipped.add(s)); m.overflowX.forEach((s) => agg[key].overflowX.add(s));
  agg[key].ellipsized = m.ellipsized; agg[key].interactive = m.interactive; agg[key].runs++;
  console.log(`${view} ${mood}/${scheme}: height ${H}, interactive ${m.interactive}, text nodes ${m.texts}, small ${m.small.length}, clipped ${m.clipped.length}, intentional ellipsis ${m.ellipsized}`);
}
// compact density + gallery
await show('gallery', 'clean', 'light', 'compact');
{ const { m } = await fullShot('kit-gallery-clean-light-compact.png'); console.log(`gallery compact: interactive ${m.interactive}, small ${m.small.length}, clipped ${m.clipped.length}`); m.small.forEach((s) => agg.gallery.small.add('[compact] ' + s)); m.clipped.forEach((s) => agg.gallery.clipped.add('[compact] ' + s)); }

console.log('\n--- violations (unique) ---');
let bad = 0;
for (const [v, a] of Object.entries(agg)) {
  for (const s of a.small) { bad++; console.log(`${v} SMALL TARGET: ${s}`); }
  for (const s of a.clipped) { bad++; console.log(`${v} CLIPPED: ${s}`); }
  for (const s of a.overflowX) { bad++; console.log(`${v} OVERFLOW: ${s}`); }
}
console.log(bad ? `${bad} unique violation(s)` : 'no small targets, no clipped text, no horizontal overflow');

// real clicks on the cafe screen
async function click(expr) {
  const box = await ev(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (!box) return false;
  for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(450); return true;
}
const text = () => ev('document.body.innerText');
const results = [];
const check = (name, ok) => { results.push(`${ok ? 'ok  ' : 'FAIL'} ${name}`); };
await show('cafe', 'clean', 'light');
await setSize(844);
check('cafe starts with 3개 in the bar', (await text()).includes('3개') && (await text()).includes('13,800원'));
await click(`document.querySelector('[aria-label$="수량 늘리기"]')`);
check('stepper plus: bar shows 4개', (await text()).includes('4개') && (await text()).includes('19,600원'));
await click(`[...document.querySelectorAll('[role=button]')].find(e => e.getAttribute('aria-label') === '주문하기')`);
await sleep(600);
check('order button opens the sheet', (await text()).includes('내 주문'));
await click(`[...document.querySelectorAll('[role=button]')].find(e => e.getAttribute('aria-label') === '장바구니 비우기')`);
check('clear opens confirm with consequences', (await text()).includes('담아 둔 메뉴 4개가 모두 빠져요'));
await click(`[...document.querySelectorAll('[role=button]')].find(e => e.getAttribute('aria-label') === '비우기')`);
check('confirm empties the cart and shows an undo toast', (await text()).includes('비웠어요') && (await text()).includes('되돌리기'));
await click(`[...document.querySelectorAll('[role=button]')].find(e => e.getAttribute('aria-label') === '되돌리기')`);
check('undo restores 4개', (await text()).includes('4개'));
await show('board-form', 'clean', 'light');
check('form shows the disabled reason and no error before typing', !(await text()).includes('제목을 한 글자 이상') && (await text()).includes('제목을 입력하면 올릴 수 있어요'));
await ev(`(() => { const i = document.querySelector('input[aria-label="제목"]'); i.focus(); })()`);
await call('Input.insertText', { text: '송년회 안내' }); await sleep(300);
check('typing a title clears the error', !(await text()).includes('제목을 한 글자 이상'));
console.log('\n--- page errors (unique) ---\n' + ([...new Set(errs)].join('\n') || 'none'));
console.log('\n--- clicks ---\n' + results.join('\n'));
done(0);
