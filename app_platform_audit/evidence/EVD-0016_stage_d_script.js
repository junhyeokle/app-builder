// Audit stage D: two-account authorization tests against the local dev server.
// Touches ONLY rows created here (slug prefix "audit-") and one hand-made dummy directory.
// Never prints e-mails, passwords or tokens. No generator/AI/EAS call is triggered.
const fs = require('fs');
const path = require('path');
const repo = process.argv[2];
const credFile = process.argv[3];
const nm = path.join(repo, 'platform', 'node_modules');
const { createServerClient } = require(path.join(nm, '@supabase', 'ssr'));

const env = Object.fromEntries(
  fs.readFileSync(path.join(repo, 'platform', '.env.local'), 'utf8').split('\n').filter((l) => l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')])
);
const creds = Object.fromEntries(
  fs.readFileSync(credFile, 'utf8').split('\n').filter((l) => /^[AB]=/.test(l))
    .map((l) => { const v = l.slice(2); const i = v.indexOf(','); return [l[0], { email: v.slice(0, i).trim(), password: v.slice(i + 1).trim() }]; })
);
const BASE = 'http://localhost:3000';
const PROJECTS = path.resolve(repo, '..', 'app-builder-generated-projects');
const rand = Math.random().toString(36).slice(2, 8);
const log = (...a) => console.log(...a);

async function login(who) {
  const jar = new Map();
  const sb = createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (cs) => { for (const c of cs) { if (c.value) jar.set(c.name, c.value); else jar.delete(c.name); } } },
  });
  const { data, error } = await sb.auth.signInWithPassword(creds[who]);
  if (error) throw new Error(`login ${who} failed: ${error.message}`);
  const cookie = () => [...jar].map(([n, v]) => `${n}=${v}`).join('; ');
  return { sb, uid: data.user.id, cookie, cookieNames: [...jar.keys()].map((n) => n.replace(/sb-[a-z]{20}/, 'sb-<ref>')) };
}
const http = async (u, cookie, opts = {}) => {
  const r = await fetch(BASE + u, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
  const text = await r.text();
  return { status: r.status, type: r.headers.get('content-type'), csp: r.headers.get('content-security-policy'), xfo: r.headers.get('x-frame-options'), body: text };
};

(async () => {
  const A = await login('A'); const B = await login('B');
  log('login A ok, login B ok, distinct users:', A.uid !== B.uid, '| auth cookie names:', A.cookieNames.join(','));
  const created = [];
  const cleanupDirs = [];
  try {
    // ---------- T1: ISS-0016 — can a user write server-owned columns directly? ----------
    log('\n== T1 direct row writes through the Supabase API (user B, own rows only)');
    const s1 = `audit-b-${rand}`;
    let r = await B.sb.from('platform_projects').insert({ user_id: B.uid, slug: s1, status: 'ready', mode: 'template', app_name: 'audit' }).select('slug,status,mode').single();
    log('insert own row with status=ready, mode=template  ->', r.error ? 'REJECTED: ' + r.error.message : 'ACCEPTED ' + JSON.stringify(r.data)); if (!r.error) created.push([B, s1]);
    const s2 = `../audit-trav-${rand}`;
    r = await B.sb.from('platform_projects').update({ slug: s2, status: 'ready_with_apk', apk_url: 'https://example.invalid/x.apk', spec: { mode: 'freeform', description: 'client-supplied' } }).eq('slug', s1).select('slug,status,apk_url').single();
    log('update own row: slug -> "../audit-trav-…", status, apk_url, spec ->', r.error ? 'REJECTED: ' + r.error.message : 'ACCEPTED ' + JSON.stringify(r.data));
    if (!r.error) { created.pop(); created.push([B, s2]); }
    r = await B.sb.from('platform_projects').insert({ user_id: A.uid, slug: `audit-forge-${rand}` }).select('slug').single();
    log('insert a row owned by A while signed in as B      ->', r.error ? 'REJECTED (expected): ' + r.error.code : 'ACCEPTED (unexpected)'); if (!r.error) created.push([A, `audit-forge-${rand}`]);
    r = await B.sb.from('platform_projects').select('slug', { count: 'exact', head: true }).neq('user_id', B.uid);
    log('rows of other users visible to B via API          ->', r.count);

    // ---------- fixture for T2/T3: A owns a project whose directory is a hand-made dummy ----------
    const sv = `audit-victim-${rand}`;
    const dir = path.join(PROJECTS, sv);
    fs.mkdirSync(path.join(dir, 'dist'), { recursive: true }); fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<!doctype html><title>audit dummy</title><script>document.title="AUDIT-MARKER-SCRIPT"</script>A-ONLY-PREVIEW-CONTENT');
    fs.writeFileSync(path.join(dir, 'src', 'secret.ts'), '// A-ONLY-SOURCE');
    cleanupDirs.push(dir);
    r = await A.sb.from('platform_projects').insert({ user_id: A.uid, slug: sv, status: 'ready', mode: 'freeform', app_name: 'audit victim' }).select('slug').single();
    if (r.error) throw new Error('fixture insert failed: ' + r.error.message); created.push([A, sv]);

    // ---------- T3: ISS-0004 — preview across users, isolation headers ----------
    log('\n== T3 preview of A\'s project');
    let h = await http(`/preview/${sv}`, B.cookie());
    log('B  GET /preview/<A slug>      ->', h.status, h.type, '| contains A content:', h.body.includes('A-ONLY-PREVIEW-CONTENT'), '| inline script served:', h.body.includes('AUDIT-MARKER-SCRIPT'), '| CSP:', h.csp, '| X-Frame-Options:', h.xfo);
    h = await http(`/preview/${sv}/x.png`, null);
    log('anonymous GET /preview/<A slug>/x.png ->', h.status, h.type, '| contains A content:', h.body.includes('A-ONLY-PREVIEW-CONTENT'));
    h = await http('/api/projects', B.cookie());
    log('same-origin API with only B\'s cookies (what a preview script could call) ->', h.status, '| is JSON list:', h.body.trim().startsWith('['));

    // ---------- T5: other routes across users (read-only ones + rename) ----------
    log('\n== T5 B against A\'s project on the other routes');
    for (const [m, u, body] of [['GET', `/api/projects/${sv}/code`], ['GET', `/api/projects/${sv}/download`], ['GET', `/api/projects/${sv}/progress`], ['POST', `/api/projects/${sv}/cancel`], ['PATCH', `/api/projects/${sv}`, { app_name: 'renamed-by-B' }]]) {
      h = await http(u, B.cookie(), { method: m, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}) });
      log(`B ${m.padEnd(5)} ${u.replace(sv, '<A slug>').padEnd(36)} -> ${h.status} ${h.body.slice(0, 60).replace(/\s+/g, ' ')}`);
    }
    h = await http(`/api/projects/${sv}/code`, A.cookie());
    log('A GET   own /code (control)                      ->', h.status, '| has own source:', h.body.includes('A-ONLY-SOURCE'));

    // ---------- T2: ISS-0003 — B deletes A's project files ----------
    log('\n== T2 B sends DELETE for A\'s project');
    log('before: dir exists =', fs.existsSync(dir));
    h = await http(`/api/projects/${sv}`, B.cookie(), { method: 'DELETE' });
    log('B DELETE /api/projects/<A slug> ->', h.status, h.body.slice(0, 80));
    log('after : dir exists =', fs.existsSync(dir));
    r = await A.sb.from('platform_projects').select('slug,status').eq('slug', sv).maybeSingle();
    log('A\'s row still present =', !!r.data, r.data ? `(status ${r.data.status})` : '');
    h = await http(`/preview/${sv}`, A.cookie());
    log('A GET own preview afterwards ->', h.status, h.body.slice(0, 70));
  } finally {
    log('\n== cleanup');
    for (const [who, slug] of created) {
      const { error, count } = await who.sb.from('platform_projects').delete({ count: 'exact' }).eq('slug', slug);
      log('delete audit row', slug.replace(rand, '…'), '->', error ? 'ERROR ' + error.message : `removed ${count}`);
    }
    for (const d of cleanupDirs) { if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true }); log('dummy dir removed/absent:', !fs.existsSync(d)); }
    for (const [name, who] of [['A', A], ['B', B]]) {
      const { data } = await who.sb.from('platform_projects').select('slug').like('slug', 'audit-%');
      const { data: d2 } = await who.sb.from('platform_projects').select('slug').like('slug', '../audit-%');
      log(`remaining audit rows for ${name}:`, (data || []).length + (d2 || []).length);
    }
  }
})().catch((e) => { console.log('STAGE_D_ERROR:', String(e.message).replace(/eyJ[\w.-]+/g, '<token>')); process.exit(1); });
