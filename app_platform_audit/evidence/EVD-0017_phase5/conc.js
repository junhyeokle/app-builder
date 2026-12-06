// C1: two simultaneous chat POSTs on one fresh discovery-stage project (flash-lite turns only).
const fs = require('fs'); const path = require('path'); const http = require('http');
const [repo, credFile] = process.argv.slice(2);
const { createServerClient } = require(path.join(repo, 'platform', 'node_modules', '@supabase', 'ssr'));
const env = Object.fromEntries(fs.readFileSync(path.join(repo, 'platform', '.env.local'), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]));
const cv = fs.readFileSync(credFile, 'utf8').split('\n').find((l) => l.startsWith('A=')).slice(2); const ci = cv.indexOf(',');
const req = (method, p, cookie, body) => new Promise((res, rej) => { const d = body ? Buffer.from(JSON.stringify(body)) : null; const r = http.request({ host: 'localhost', port: 3000, path: p, method, headers: { Cookie: cookie, ...(d ? { 'Content-Type': 'application/json', 'Content-Length': d.length } : {}) } }, (x) => { const c = []; x.on('data', (y) => c.push(y)); x.on('end', () => { let j = null; try { j = JSON.parse(Buffer.concat(c).toString()); } catch {} res({ status: x.statusCode, json: j }); }); }); r.on('error', rej); if (d) r.write(d); r.end(); });
(async () => {
  const jar = new Map();
  const sb = createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (cs) => { for (const c of cs) { if (c.value) jar.set(c.name, c.value); else jar.delete(c.name); } } } });
  const { error } = await sb.auth.signInWithPassword({ email: cv.slice(0, ci).trim(), password: cv.slice(ci + 1).trim() }); if (error) throw new Error('login');
  const cookie = [...jar].map(([n, v]) => `${n}=${v}`).join('; ');
  const slug = (await req('POST', '/api/projects', cookie, { mode: 'freeform' })).json.slug;
  const t0 = Date.now();
  const [a, b] = await Promise.all([
    req('POST', `/api/projects/${slug}/chat`, cookie, { message: '메시지 A: 반려동물 산책 기록 앱을 만들고 싶어' }),
    req('POST', `/api/projects/${slug}/chat`, cookie, { message: '메시지 B: 영화 감상 기록 앱을 만들고 싶어' }),
  ]);
  const { data: row } = await sb.from('platform_projects').select('status,messages').eq('slug', slug).single();
  const rec = { kind: 'concurrency', slug, ms: Date.now() - t0, responses: [a, b].map((x) => ({ status: x.status, type: x.json?.type, q: String(x.json?.question || x.json?.message || '').slice(0, 160) })),
    rowStatus: row.status, storedMessages: row.messages.map((m) => `${m.role}: ${String(m.content ?? m.text ?? '').slice(0, 70)}`),
    sessionFile: (() => { const f = path.join(repo, 'generator', '.sessions', `freeform-${slug}.json`); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).map((h) => `${h.role}: ${JSON.stringify(h.parts || h).slice(0, 80)}`) : null; })() };
  fs.appendFileSync(path.join(__dirname, 'results.jsonl'), JSON.stringify(rec) + '\n'); console.log(JSON.stringify(rec, null, 1));
})().catch((e) => { console.log('ERR', e.message); process.exit(1); });
