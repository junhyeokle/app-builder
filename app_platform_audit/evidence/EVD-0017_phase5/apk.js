// E1: one EAS build through the real route; then poll the row. mode: "start" or "poll".
const fs = require('fs'); const path = require('path'); const http = require('http');
const [repo, credFile, slug, mode] = process.argv.slice(2);
const { createServerClient } = require(path.join(repo, 'platform', 'node_modules', '@supabase', 'ssr'));
const env = Object.fromEntries(fs.readFileSync(path.join(repo, 'platform', '.env.local'), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]));
const cv = fs.readFileSync(credFile, 'utf8').split('\n').find((l) => l.startsWith('A=')).slice(2); const ci = cv.indexOf(',');
(async () => {
  const jar = new Map();
  const sb = createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (cs) => { for (const c of cs) { if (c.value) jar.set(c.name, c.value); else jar.delete(c.name); } } } });
  const { error } = await sb.auth.signInWithPassword({ email: cv.slice(0, ci).trim(), password: cv.slice(ci + 1).trim() }); if (error) throw new Error('login');
  const cookie = [...jar].map(([n, v]) => `${n}=${v}`).join('; ');
  const t0 = Date.now();
  if (mode === 'start') {
    const r = await new Promise((res, rej) => { const q = http.request({ host: 'localhost', port: 3000, path: `/api/projects/${slug}/apk`, method: 'POST', headers: { Cookie: cookie } }, (x) => { const c = []; x.on('data', (y) => c.push(y)); x.on('end', () => res({ status: x.statusCode, body: Buffer.concat(c).toString().slice(0, 200) })); }); q.on('error', rej); q.end(); });
    console.log(new Date().toISOString(), 'POST /apk ->', r.status, r.body);
  }
  let last = '';
  while (Date.now() - t0 < 9 * 60 * 1000) {
    const { data: row } = await sb.from('platform_projects').select('status,apk_url,last_error,progress_stage').eq('slug', slug).single();
    const s = `${row.status} | apk_url=${row.apk_url ? 'set (' + new URL(row.apk_url).host + ')' : 'null'} | stage=${row.progress_stage} | err=${row.last_error ? row.last_error.replace(/\s+/g, ' ').slice(-300) : 'null'}`;
    if (s !== last) { console.log(new Date().toISOString(), s); last = s; }
    if (row.status !== 'building_apk') { console.log('FINAL'); return; }
    await new Promise((r) => setTimeout(r, 20000));
  }
  console.log('STILL_BUILDING after 9 min');
})().catch((e) => { console.log('ERR', e.message); process.exit(1); });
