// Phase 5 cleanup: removes ONLY what the trial created (slugs taken from results.jsonl; dirs must be absent from dirs-before.txt).
const fs = require('fs'); const path = require('path');
const [repo, credFile, mode] = process.argv.slice(2); const DRY = mode !== 'apply';
const gen = path.join(repo, 'generator');
require(path.join(gen, 'node_modules', 'dotenv')).config({ path: path.join(gen, '.env'), quiet: true });
const { Client } = require(path.join(gen, 'node_modules', 'pg'));
const { createServerClient } = require(path.join(repo, 'platform', 'node_modules', '@supabase', 'ssr'));
const env = Object.fromEntries(fs.readFileSync(path.join(repo, 'platform', '.env.local'), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]));
const cv = fs.readFileSync(credFile, 'utf8').split('\n').find((l) => l.startsWith('A=')).slice(2); const ci = cv.indexOf(',');
const recs = fs.readFileSync(path.join(__dirname, 'results.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const slugs = [...new Set(recs.filter((r) => ['gen', 'concurrency'].includes(r.kind) && /^proj-[a-z0-9]{6}$/.test(r.slug || '')).map((r) => r.slug))];
const before = new Set(fs.readFileSync(path.join(__dirname, 'dirs-before.txt'), 'utf8').trim().split('\n'));
const PROJECTS = path.resolve(repo, '..', 'app-builder-generated-projects');
(async () => {
  console.log(DRY ? 'DRY RUN' : 'APPLY', '| trial slugs:', slugs.length, slugs.join(' '));
  if (slugs.some((s) => before.has(s))) throw new Error('a trial slug existed before the trial - abort');
  // 1. apps DB tables
  const db = new Client({ connectionString: process.env.APPS_DATABASE_URL }); await db.connect();
  const all = (await db.query(`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' order by 1`)).rows.map((r) => r.relname);
  const prefixes = slugs.map((s) => s.replace(/-/g, '_') + '__');
  const mine = all.filter((t) => prefixes.some((p) => t.startsWith(p)));
  console.log('tables in apps DB:', all.length, '| trial tables:', mine.length); for (const t of mine) console.log('   ', t);
  if (!DRY && mine.length) { await db.query('begin'); await db.query('drop table ' + mine.map((t) => `public."${t}"`).join(', ')); await db.query('commit');
    const after = (await db.query(`select count(*)::int n from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'`)).rows[0].n; console.log('dropped', mine.length, '| tables now:', after, '(expected', all.length - mine.length + ')'); }
  await db.end();
  // 2. platform rows (as test account A, RLS-scoped)
  const jar = new Map();
  const sb = createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (cs) => { for (const c of cs) { if (c.value) jar.set(c.name, c.value); else jar.delete(c.name); } } } });
  const { error } = await sb.auth.signInWithPassword({ email: cv.slice(0, ci).trim(), password: cv.slice(ci + 1).trim() }); if (error) throw new Error('login');
  const { data: rows } = await sb.from('platform_projects').select('slug,status').in('slug', slugs);
  console.log('platform rows matching:', rows.length, rows.map((r) => r.slug + ':' + r.status).join(' '));
  if (!DRY) { const { count, error: e } = await sb.from('platform_projects').delete({ count: 'exact' }).in('slug', slugs); console.log('rows deleted:', e ? 'ERROR ' + e.message : count); }
  const { data: rest } = await sb.from('platform_projects').select('slug,status'); console.log('rows remaining for account A:', rest.length, rest.map((r) => r.slug + ':' + r.status).join(' '));
  // 3. directories and generator session files
  for (const s of slugs) { const d = path.join(PROJECTS, s); const sf = path.join(gen, '.sessions', `freeform-${s}.json`);
    const has = fs.existsSync(d), hs = fs.existsSync(sf);
    if (!DRY) { if (has) fs.rmSync(d, { recursive: true, force: true }); if (hs) fs.rmSync(sf); }
    console.log('  ', s, 'dir:', has ? (DRY ? 'present' : 'removed') : 'none', '| session file:', hs ? (DRY ? 'present' : 'removed') : 'none'); }
  console.log('project dirs now:', fs.readdirSync(PROJECTS).length, '(before trial:', before.size + ')');
})().catch((e) => { console.log('CLEANUP_ERROR', String(e.message).replace(/postgres(ql)?:\/\/\S+/g, '<url>')); process.exit(1); });
