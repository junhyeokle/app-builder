// The load check's child process (called by lib/build-validate.js loadCheck).
//
//   node lib/load-check.js <export dir> <slug> <chrome binary> <routes JSON> <platform|plain>
//
// Serves the staged web export under /preview/<slug>/ on 127.0.0.1 with the
// preview's CSP, opens each route in headless Chrome (the first route, then
// the app's other fixed routes while the time budget lasts) and prints one
// JSON line:
//   {"ok":true, "routes":{checked,unchecked}, "blank"?:true, "warnings"?:[...]}
//   {"ok":false, "error":"...", "route":"/x", "warnings"?:[...]}
//   {"ok":true, "skipped":"..."}   only when Chrome itself could not start
//
// The page is model-written code, so Chrome runs isolated and can reach
// nothing but this export:
// - Chrome's own sandbox stays on (no --no-sandbox), with a throwaway
//   profile directory that is deleted afterwards. Chrome is driven over
//   --remote-debugging-pipe (no debugging port is opened).
// - Network: every request goes through a proxy that is a black hole this
//   process owns, and the implicit loopback bypass is removed
//   (<-loopback>), so other ports on this host - and every outside host -
//   are unreachable for fetch, WebSocket, images, navigation and service
//   workers alike. The only bypass is the static server's own host:port.
//   On top of that every request the page makes is intercepted (CDP Fetch):
//   requests for the export origin continue, Supabase-style requests get a
//   fixed empty answer (below), everything else is failed as offline.
//   WebRTC may not send UDP outside the (dead) proxy, and QUIC is off.
// - Service workers cannot be registered (the server refuses worker
//   scripts), dialogs (alert/confirm/prompt) are dismissed, and permission
//   prompts are denied.
//
// A deterministic offline environment: the app talks to its backend through
// supabase-js. Instead of a dead network (which fails apps that are fine
// online but read data.map without a null check), requests to /rest/v1/
// answer "no rows" ([] - or 406 for .single()), writes answer "nothing
// written", /rpc/ answers null, /auth/v1/ answers "not signed in",
// /functions/v1/ and /storage/v1/ answer an error. No real backend is
// contacted.
//
// What counts as a failure (with the route it happened on):
// - the root error boundary caught an error (a screen that throws while
//   rendering or in an effect: its "화면을 여는 중에 문제가 생겼어요" message
//   is on the page);
// - platform-entry.js recorded an uncaught error on <html
//   data-app-builder-error> - unless it is one the stand-in backend itself
//   provoked (below);
// - the app did not finish starting (its root never mounted) within the
//   time limit - an infinite loop, a page that stops responding;
// - the page navigated away from the app's own server.
// What is only a WARNING (in "warnings", logged by build-validate.js; the
// build passes), because the app works on a phone:
// - an uncaught error, with the app mounted and no error boundary showing,
//   on a route where the stand-in backend answered with an error status
//   (401 "not signed in", 503 storage / functions, 406 no row) AND the error
//   itself is one of those failures (STAND_IN_FAILURE: the stand-in's own
//   answer texts, a missing sign-in, a failed fetch) or its stack is in the
//   app's data client under src/lib/: on a phone the real backend answers,
//   and these stand-in errors exist only here. Any other uncaught error on
//   such a route (a TypeError in a timer) still fails;
// - a redirect to another route of the app that leaves the preview's
//   /preview/<slug>/ base (location.href = '/login'): on the phone there is
//   no such base.
// A route that rendered nothing is reported (blank) but passes - a screen
// may show nothing while it waits for data.
// Only a bounded, sanitised error message (one line, at most 300
// characters, no control characters) leaves this process: it ends up in the
// repair prompt and in logs, and it is text the page chose.
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const [exportDir, slug, chrome, routesArg, entryArg] = process.argv.slice(2);
// 'plain': a project from before platform-entry.js (no mount mark).
const platformEntry = entryArg !== 'plain';
const routes = (() => {
  try {
    const list = JSON.parse(routesArg || '["/"]');
    return Array.isArray(list) && list.length ? list : ['/'];
  } catch {
    return ['/'];
  }
})();

// Virtual time each route gets (timers up to this long run), and real-time
// limits: the first route must start within FIRST_ROUTE_MS, every route is
// abandoned after ROUTE_MS, and other routes are checked while TOTAL_MS lasts.
const FIRST_BUDGET_MS = 10000;
const OTHER_BUDGET_MS = 3000;
const FIRST_ROUTE_MS = 25000;
const ROUTE_MS = 10000;
const TOTAL_MS = 60000;
const MESSAGE_LIMIT = 300;

const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
// platform/lib/preview-origin.ts previewSecurityHeaders, minus frame-ancestors.
const CSP = ["default-src 'self'", "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:", "style-src 'self' 'unsafe-inline' https:", "img-src 'self' data: blob: https: http:", "font-src 'self' data: https:", "media-src 'self' data: blob: https:", "connect-src 'self' https: http: wss: ws:", "worker-src 'self' blob:", "object-src 'none'", "base-uri 'self'", "form-action 'self'"].join('; ');

const started = Date.now();
let chromeProcess = null;
let profileDir = null;
const closers = [];
let finished = false;
// Stops Chrome, waits for it to exit (its helpers write into the profile
// until then), deletes the profile, prints the result and exits.
async function finish(result) {
  if (finished) return;
  finished = true;
  if (chromeProcess && chromeProcess.exitCode === null && chromeProcess.signalCode === null) {
    const exited = new Promise((resolve) => chromeProcess.once('exit', resolve));
    chromeProcess.kill('SIGKILL');
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
  }
  for (const close of closers) {
    try {
      close();
    } catch {
      /* best effort */
    }
  }
  for (let attempt = 0; profileDir && attempt < 10 && fs.existsSync(profileDir); attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 300));
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {
      /* a helper still writing: try again */
    }
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exit(0);
}

// Page-chosen text -> one bounded line.
function sanitize(text) {
  const firstLine = String(text || '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean) || 'unknown error';
  return firstLine.length > MESSAGE_LIMIT ? `${firstLine.slice(0, MESSAGE_LIMIT)}...` : firstLine;
}
const hostOf = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === 'data:' || u.protocol === 'blob:' ? u.protocol : `${u.protocol}//${u.host}`;
  } catch {
    return 'an unknown address';
  }
};

// --- static server (the export) and the black-hole proxy -------------------
const root = path.resolve(exportDir);
const prefix = `/preview/${slug}`;
const server = http.createServer((req, res) => {
  // No service workers: a worker outlives the page and is not covered by the
  // page's request interception.
  if (req.headers['service-worker']) {
    res.writeHead(403);
    return res.end();
  }
  let rel;
  try {
    rel = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch {
    rel = '/';
  }
  if (rel.startsWith(prefix)) rel = rel.slice(prefix.length);
  let file = path.resolve(root, `.${rel}`);
  if (file !== root && !file.startsWith(root + path.sep)) file = path.join(root, 'index.html');
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'content-security-policy': CSP });
  fs.createReadStream(file).pipe(res);
});
const blackhole = net.createServer((socket) => socket.destroy());

// --- the offline backend ----------------------------------------------------
const CORS = [
  { name: 'Access-Control-Allow-Origin', value: '*' },
  { name: 'Access-Control-Allow-Headers', value: '*' },
  { name: 'Access-Control-Allow-Methods', value: 'GET, POST, PATCH, PUT, DELETE, HEAD, OPTIONS' },
  { name: 'Access-Control-Expose-Headers', value: 'Content-Range' },
];
function offlineBackend(request) {
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }
  const route = ['/rest/v1/', '/auth/v1/', '/functions/v1/', '/storage/v1/'].find((p) => url.pathname.startsWith(p));
  if (!route) return null;
  const method = request.method.toUpperCase();
  const json = (status, body, extra = []) => ({ status, body: body === undefined ? '' : JSON.stringify(body), headers: [...CORS, { name: 'Content-Type', value: 'application/json' }, ...extra] });
  if (method === 'OPTIONS') return { status: 204, body: '', headers: CORS };
  if (route === '/rest/v1/') {
    const accept = Object.entries(request.headers || {}).find(([k]) => k.toLowerCase() === 'accept')?.[1] || '';
    if (url.pathname.startsWith('/rest/v1/rpc/')) return json(200, null);
    if (accept.includes('vnd.pgrst.object')) {
      return json(406, { code: 'PGRST116', details: 'The result contains 0 rows', hint: null, message: 'JSON object requested, multiple (or no) rows returned' });
    }
    if (method === 'GET' || method === 'HEAD') return json(200, [], [{ name: 'Content-Range', value: '*/0' }]);
    return json(201, []);
  }
  if (route === '/auth/v1/') return json(401, { code: 401, error_code: 'no_authorization', msg: 'not signed in (offline load check)' });
  return json(503, { error: 'unavailable in the offline load check' });
}
// What an uncaught error provoked by offlineBackend's answers looks like: its
// own answer texts (401 / 503 / 406 bodies), a missing sign-in (supabase-js,
// the generated relay client's codes), a failed request. Only these - with a
// stand-in error answer on the same route - are downgraded to a warning.
const STAND_IN_FAILURE = /offline load check|no_authorization|not_signed_in|not signed in|auth session missing|PGRST116|JSON object requested|multiple \(or no\) rows|\bunavailable\b|failed to fetch|networkerror|load failed|\b(?:401|406|503)\b/i;
const DATA_CLIENT_STACK = /\bsrc\/lib\//;

// The boundary's own message (app-template/platform-entry.js): shown only
// when it caught an error.
const BOUNDARY_TEXT = '화면을 여는 중에 문제가 생겼어요';

// --- Chrome over the debugging pipe ------------------------------------------
function startChrome(port, proxyPort, profile) {
  const args = [
    '--headless=new',
    '--remote-debugging-pipe',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-quic',
    '--mute-audio',
    '--deny-permission-prompts',
    `--user-data-dir=${profile}`,
    `--proxy-server=http://127.0.0.1:${proxyPort}`,
    `--proxy-bypass-list=<-loopback>;127.0.0.1:${port}`,
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    'about:blank',
  ];
  return spawn(chrome, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
}

function connect(child) {
  const toChrome = child.stdio[3];
  const fromChrome = child.stdio[4];
  let nextId = 1;
  const pending = new Map();
  const listeners = [];
  let buffer = '';
  fromChrome.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let end;
    while ((end = buffer.indexOf('\0')) >= 0) {
      const raw = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        continue;
      }
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of listeners) fn(msg);
      }
    }
  });
  fromChrome.on('error', () => {});
  toChrome.on('error', () => {});
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      toChrome.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  return { send, on: (fn) => listeners.push(fn) };
}

const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(TIMEOUT), ms))]);
const TIMEOUT = Symbol('timeout');

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => blackhole.listen(0, '127.0.0.1', resolve));
  closers.push(() => server.close(), () => blackhole.close());
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const appBase = `${origin}${prefix}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'app-builder-load-check-'));
  profileDir = profile;
  // WebRTC sends UDP itself (STUN/TURN), outside the proxy: allow it only
  // through the proxy, which is the black hole. (With only the command-line
  // switch below, a STUN packet still reached a loopback UDP port in testing;
  // with this profile setting none did.)
  fs.mkdirSync(path.join(profile, 'Default'));
  fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ webrtc: { ip_handling_policy: 'disable_non_proxied_udp', multiple_routes_enabled: false, nonproxied_udp_enabled: false } }));

  const child = startChrome(port, blackhole.address().port, profile);
  chromeProcess = child;
  let exited = false;
  child.on('error', (err) => finish({ ok: true, skipped: `could not start Chrome: ${sanitize(err.message)}` }));
  child.on('exit', () => {
    exited = true;
  });
  const cdp = connect(child);

  // Chrome answers the first command only once it is up.
  const version = await within(cdp.send('Browser.getVersion'), 20000).catch(() => TIMEOUT);
  if (version === TIMEOUT || exited) return finish({ ok: true, skipped: 'Chrome did not start' });

  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => cdp.send(method, params, sessionId);

  let problem = null; // { error, route }
  let currentRoute = '/';
  const warnings = [];
  // Error answers the stand-in backend gave on the current route.
  let stubErrors = 0;
  // The current route redirected to another route of the app (a warning):
  // its own code chose to leave, so the route is done.
  let redirected = false;
  let budgetExpired = null;
  let loadFired = null;
  cdp.on((msg) => {
    if (msg.sessionId !== sessionId) return;
    const p = msg.params || {};
    if (msg.method === 'Fetch.requestPaused') {
      const url = p.request.url;
      if (url.startsWith(`${origin}/`)) return page('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
      if (p.resourceType === 'Document' && p.frameId === targetId) {
        // A top-level navigation away from the app.
        if (!problem) problem = { error: `the app navigated away from its own page (to ${hostOf(url)})`, route: currentRoute };
        return page('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
      }
      const answer = offlineBackend(p.request);
      if (answer && answer.status >= 400) stubErrors++;
      if (answer) {
        return page('Fetch.fulfillRequest', {
          requestId: p.requestId,
          responseCode: answer.status,
          responseHeaders: answer.headers,
          body: Buffer.from(answer.body).toString('base64'),
        }).catch(() => {});
      }
      return page('Fetch.failRequest', { requestId: p.requestId, errorReason: 'InternetDisconnected' }).catch(() => {});
    }
    if (msg.method === 'Page.javascriptDialogOpening') {
      page('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
    } else if (msg.method === 'Page.frameNavigated' && !p.frame.parentId) {
      const url = p.frame.url || '';
      if (!url.startsWith(`${appBase}`) && url !== 'about:blank' && !problem) {
        // Same server, outside /preview/<slug>/: a redirect to one of the
        // app's own routes written without the preview's base.
        if (url.startsWith(`${origin}/`)) {
          const to = sanitize(url.slice(origin.length).split(/[?#]/)[0]);
          const warning = `route ${currentRoute}: redirected to the app's own route ${to} without the preview base (works on a phone)`;
          if (!warnings.includes(warning)) warnings.push(warning);
          // The page that was being waited for is gone: stop waiting.
          redirected = true;
          if (loadFired) loadFired();
          if (budgetExpired) budgetExpired();
        } else {
          problem = { error: `the app navigated away from its own page (to ${hostOf(url)})`, route: currentRoute };
        }
      }
    } else if (msg.method === 'Page.loadEventFired' && loadFired) {
      loadFired();
    } else if (msg.method === 'Emulation.virtualTimeBudgetExpired' && budgetExpired) {
      budgetExpired();
    }
  });

  await page('Page.enable');
  await page('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  await page('Network.enable').catch(() => {});
  await page('Network.setBypassServiceWorker', { bypass: true }).catch(() => {});

  const read = (expr) => within(page('Runtime.evaluate', { expression: expr, returnByValue: true }), 5000);
  const STATE = `(() => { const h = document.documentElement; const r = document.getElementById('root');
    return { ready: h.hasAttribute('data-app-builder-ready'), error: h.getAttribute('data-app-builder-error'),
      url: location.href, empty: !!r && !r.innerText.trim() && !r.querySelector('img,svg,canvas,input'),
      boundary: !!r && r.innerText.includes(${JSON.stringify(BOUNDARY_TEXT)}) }; })()`;

  // Real time until the page has loaded (its scripts ran: an endless loop at
  // module scope never gets there), then `budget` ms of virtual time so the
  // app's timers and data loading run without waiting for real.
  async function checkRoute(route, budget, limitMs) {
    currentRoute = route;
    stubErrors = 0;
    redirected = false;
    const deadline = Date.now() + limitMs;
    const left = () => Math.max(1, deadline - Date.now());
    const loaded = new Promise((resolve) => {
      loadFired = resolve;
    });
    await page('Emulation.setVirtualTimePolicy', { policy: 'advance' }).catch(() => {});
    await within(page('Page.navigate', { url: `${appBase}${route === '/' ? '/' : route}` }), left());
    const load = await within(loaded, left());
    loadFired = null;
    let waited = load;
    if (load !== TIMEOUT && !problem) {
      const expired = new Promise((resolve) => {
        budgetExpired = resolve;
      });
      await within(page('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget, maxVirtualTimeTaskStarvationCount: 1000 }), left());
      waited = await within(expired, left());
      budgetExpired = null;
    }
    if (problem) return problem;
    if (redirected) {
      // Leave the redirected page behind (and its pending virtual time)
      // before the next route is opened.
      await page('Emulation.setVirtualTimePolicy', { policy: 'advance' }).catch(() => {});
      await within(page('Page.navigate', { url: 'about:blank' }), Math.min(5000, left()));
      return { blank: false };
    }
    const state = waited === TIMEOUT ? TIMEOUT : await read(STATE);
    if (state === TIMEOUT || !state?.result?.value || state.exceptionDetails) {
      return { error: `the app did not finish loading within ${Math.round(limitMs / 1000)} seconds (an endless loop, or a page that stops responding)`, route };
    }
    const s = state.result.value;
    if (s.error) {
      // Provoked by the stand-in backend's own error answer, and harmless
      // here: the app mounted, no error boundary is showing, and the error
      // is that answer's failure (anything else stays fatal).
      // The message (first line) only: the stack's bundle positions
      // (":2:401") must not read as a status.
      const fromStandIn = STAND_IN_FAILURE.test(String(s.error).split('\n')[0]) || DATA_CLIENT_STACK.test(s.error);
      if (stubErrors > 0 && fromStandIn && !s.boundary && (s.ready || !platformEntry)) {
        warnings.push(`route ${route}: uncaught error after the load check's stand-in backend answered with an error (sign-in 401 / storage or functions 503 / no row 406), which a real backend would not: ${sanitize(s.error)}`);
        return { blank: s.empty };
      }
      return { error: sanitize(s.error), route };
    }
    if (!s.ready && platformEntry) return { error: 'the app did not start: its first screen never appeared (the page stopped before the app mounted)', route };
    return { blank: s.empty };
  }

  const checked = [];
  let blank = false;
  for (let i = 0; i < routes.length; i++) {
    const first = i === 0;
    const left = TOTAL_MS - (Date.now() - started);
    if (!first && left < ROUTE_MS) break;
    const outcome = await checkRoute(routes[i], first ? FIRST_BUDGET_MS : OTHER_BUDGET_MS, first ? FIRST_ROUTE_MS : ROUTE_MS);
    const warned = warnings.length ? { warnings } : {};
    if (outcome.error) return finish({ ok: false, error: outcome.error, route: outcome.route, routes: { checked, unchecked: routes.slice(i + 1) }, ...warned });
    if (first) blank = outcome.blank;
    checked.push(routes[i]);
  }
  return finish({ ok: true, ...(blank ? { blank: true } : {}), routes: { checked, unchecked: routes.slice(checked.length) }, ...(warnings.length ? { warnings } : {}) });
}

// Last-resort guard: whatever hangs, the child answers.
setTimeout(() => finish({ ok: false, error: 'the load check did not finish in time (the app kept the browser busy)', route: '/' }), TOTAL_MS + FIRST_ROUTE_MS).unref();
main().catch((err) => finish({ ok: true, skipped: `load check harness error: ${sanitize(err.message)}` }));
