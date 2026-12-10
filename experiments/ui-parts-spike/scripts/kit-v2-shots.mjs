// v2 captures: 390 wide, every mood x scheme, saved as shots/v2-*.png. Needs `npx expo export -p web` first. Run: node scripts/kit-v2-shots.mjs [view ...]
// Needs: `npx expo export -p web` first. One Chrome, debugging port 9871, static server on 9875. Run: node scripts/kit-shots.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const shots = join(root, 'shots');
mkdirSync(shots, { recursive: true });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf' };
const server = createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  const f = join(root, p);
  if (!f.startsWith(dist) || !existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream' }); res.end(readFileSync(f));
}).listen(9875);

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ch = spawn(CHROME, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9871', '--user-data-dir=/private/tmp/kit-v2-chrome', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const done = (code) => { try { ch.kill(); } catch {} server.close(); process.exit(code); };
await sleep(2500);
const tabs = await (await fetch('http://localhost:9871/json')).json();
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


const views = process.argv.slice(2).length ? process.argv.slice(2) : ['cafe', 'board', 'board-form'];
await call('Page.navigate', { url: 'http://localhost:9875/dist/index.html#kit=cafe&mood=clean&scheme=light' });
for (let i = 0; i < 60; i++) { await sleep(500); if ((await ev('document.body.innerText.length')) > 20) break; }
await sleep(800);
for (const view of views) for (const mood of ['cozy', 'clean', 'sharp']) for (const scheme of ['light', 'dark']) {
  await ev(`location.hash = ${JSON.stringify(`kit=${view}&mood=${mood}&scheme=${scheme}`)}`);
  await sleep(900);
  const h = await ev(`Math.max(844, ...[...document.querySelectorAll('*')].filter(e => ['auto','scroll'].includes(getComputedStyle(e).overflowY)).map(e => e.scrollHeight))`);
  await setSize(Math.min(h + 110, 1400)); await sleep(400);
  const r = await call('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, `v2-${view}-${mood}-${scheme}.png`), Buffer.from(r.data, 'base64'));
  await setSize(844);
}
if (errs.length) console.log('page errors:', [...new Set(errs)].join('\n'));
console.log('done');
done(0);
