// Measures time from host page load to the preview app's "preview-ready" message, real time (no virtual clock).
import { spawn } from 'node:child_process';
const C = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ch = spawn(C, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9333', '--user-data-dir=/tmp/spike-chrome-m', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(2500);
const tabs = await (await fetch('http://localhost:9333/json')).json();
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) pend.get(m.id)(m.result); };
const call = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await call('Page.enable'); await call('Network.enable'); await call('Network.setCacheDisabled', { cacheDisabled: true });
for (let n = 0; n < 3; n++) {
  await call('Page.navigate', { url: 'http://localhost:8095/preview.html?run=' + n + '#m=clean&s=light' });
  let v; for (let i = 0; i < 50; i++) { await sleep(200); const r = await call('Runtime.evaluate', { expression: 'window.__ready' }); v = r.result.value; if (v) break; }
  console.log('run', n, 'ready ms after host load (cache disabled, localhost):', v);
}
ch.kill();
process.exit(0);
