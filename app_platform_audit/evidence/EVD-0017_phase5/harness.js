// Phase 5 trial harness (approved "Standard" option). Drives the REAL platform HTTP routes as test account A.
// Usage: node harness.js <repo> <credFile> gen <label> <scenarioId...>
//        node harness.js <repo> <credFile> mod <label> <slug> <modId>
// Appends one JSON line per run to results.jsonl next to this file. Never prints credentials/tokens.
const fs = require('fs');
const path = require('path');
const http = require('http');
const [repo, credFile, kind, label, ...rest] = process.argv.slice(2);
const nm = path.join(repo, 'platform', 'node_modules');
const { createServerClient } = require(path.join(nm, '@supabase', 'ssr'));
const OUT = path.join(__dirname, 'results.jsonl');
const PROJECTS = path.resolve(repo, '..', 'app-builder-generated-projects');
const REPAIR_LOG = path.join(repo, 'generator', '.repair-log.jsonl');

const env = Object.fromEntries(fs.readFileSync(path.join(repo, 'platform', '.env.local'), 'utf8').split('\n').filter((l) => l.includes('='))
  .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]));
const credLine = fs.readFileSync(credFile, 'utf8').split('\n').find((l) => l.startsWith('A='));
const cv = credLine.slice(2); const ci = cv.indexOf(',');
const cred = { email: cv.slice(0, ci).trim(), password: cv.slice(ci + 1).trim() };

const SCENARIOS = {
  B1: '혼자 쓰는 물 마시기 기록 앱. 로그인 없이 기기에만 저장. 하루 목표와 오늘 마신 양을 보여줘',
  B2: '독서 기록 앱. 로그인해서 내 책만 보이고, 책 추가/수정/삭제, 읽는 중/완독 상태 필터',
  B3: '가계부 앱. 카테고리를 내가 만들고, 지출을 카테고리에 연결. 월별 합계 화면과 카테고리별 합계 화면',
  B4: '팀 할 일 앱. 여러 사용자가 한 프로젝트를 공유하고, 담당자 지정, 댓글, 마감 임박 알림',
  B5: '카카오 로그인으로 들어가서 지도에 맛집 표시하고 결제까지 되는 앱',
};
// One fixed reply to every clarifying question, so runs are comparable.
const FIXED_REPLY = '네, 처음 설명한 그대로면 돼요. 설명에 없는 부분은 가장 단순한 방식으로 정해주시고, 추가 기능은 필요 없어요. 바로 만들어주세요.';
const MODS = {
  M_UI: '메인 화면 맨 위 제목 글자를 더 크게 하고, 주요 버튼 색을 초록색으로 바꿔줘',
  M_BEHAVIOR: '목록을 최신순이 아니라 이름 가나다순으로 정렬해줘',
  M_SCHEMA: '기존 항목에 "메모" 칸을 하나 추가해서 저장되게 해줘',
};
const MAX_TURNS = 8;

async function login() {
  const jar = new Map();
  const sb = createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (cs) => { for (const c of cs) { if (c.value) jar.set(c.name, c.value); else jar.delete(c.name); } } } });
  const { error } = await sb.auth.signInWithPassword(cred);
  if (error) throw new Error('login failed: ' + error.message);
  return { sb, cookie: () => [...jar].map(([n, v]) => `${n}=${v}`).join('; ') };
}
// node:http with no timeout - a generation can outlast fetch's 300s header timeout.
function req(method, urlPath, cookie, body) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request({ host: 'localhost', port: 3000, path: encodeURI(urlPath), method,
      headers: { Cookie: cookie, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, json, text: json ? undefined : text.slice(0, 300) }); });
    });
    r.setTimeout(0); r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const repairLines = () => (fs.existsSync(REPAIR_LOG) ? fs.readFileSync(REPAIR_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
function inspect(slug) {
  const dir = path.join(PROJECTS, slug); const out = { dirExists: fs.existsSync(dir), files: [], srcBytes: 0, rootExtras: [], schema: null };
  if (!out.dirExists) return out;
  const walk = (rel) => { for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) { const p = path.join(rel, e.name); if (e.isDirectory()) walk(p); else { const s = fs.statSync(path.join(dir, p)).size; out.files.push([p, s]); out.srcBytes += s; } } };
  if (fs.existsSync(path.join(dir, 'src'))) walk('src');
  out.rootExtras = fs.readdirSync(dir).filter((n) => /^(metro|babel|app)\.config\.|^index\.(js|ts)$/.test(n));
  const sp = path.join(dir, 'supabase', 'schema.sql'); if (fs.existsSync(sp)) out.schema = fs.readFileSync(sp, 'utf8');
  out.distIndex = fs.existsSync(path.join(dir, 'dist', 'index.html'));
  return out;
}
const append = (o) => fs.appendFileSync(OUT, JSON.stringify(o) + '\n');

async function runGen(id) {
  const A = await login();
  const created = await req('POST', '/api/projects', A.cookie(), { mode: 'freeform' });
  const slug = created.json?.slug; if (!slug) throw new Error('create failed: ' + created.status);
  const rec = { kind: 'gen', label, scenario: id, slug, startedAt: new Date().toISOString(), turns: [], proCalls: 0 };
  const repairsBefore = repairLines().length;
  let message = SCENARIOS[id]; let final = null;
  for (let t = 1; t <= MAX_TURNS; t++) {
    const t0 = Date.now();
    const r = await req('POST', `/api/projects/${slug}/chat`, A.cookie(), { message });
    const ms = Date.now() - t0;
    rec.turns.push({ t, sent: message, ms, status: r.status, type: r.json?.type, generateOk: r.json?.generateOk, reply: r.json?.question || r.json?.note || r.json?.message || r.text });
    console.log(`[${label}/${id}/${slug}] turn ${t}: ${r.json?.type} ${r.json?.generateOk ?? ''} ${(ms / 1000).toFixed(0)}s`);
    if (r.json?.type === 'question') { message = FIXED_REPLY; continue; }
    final = r.json || { type: 'http_' + r.status }; break;
  }
  rec.final = final ? { type: final.type, generateOk: final.generateOk ?? null, appName: final.appName ?? null } : { type: 'no_final_after_max_turns' };
  const newRepairs = repairLines().slice(repairsBefore).filter((e) => e.slug === slug);
  rec.repairLog = newRepairs.map((e) => ({ attempt: e.attempt, stage: e.stage, event: e.event, error: (e.error || '').replace(/\s+/g, ' ').slice(0, 300) }));
  const reachedGeneration = final && final.type === 'spec';
  rec.proCalls = (reachedGeneration ? 1 : 0) + newRepairs.filter((e) => e.stage && e.attempt).length;
  const { data: row } = await A.sb.from('platform_projects').select('status,app_name,last_error,spec,preview_version').eq('slug', slug).maybeSingle();
  rec.row = row ? { status: row.status, app_name: row.app_name, last_error: row.last_error ? row.last_error.slice(-1500) : null, description: row.spec?.description ?? null } : null;
  rec.disk = inspect(slug);
  const pv = await req('GET', `/preview/${slug}`, A.cookie()); rec.previewStatus = pv.status;
  rec.totalMs = rec.turns.reduce((n, x) => n + x.ms, 0); rec.endedAt = new Date().toISOString();
  append(rec);
  console.log(`[${label}/${id}/${slug}] DONE final=${rec.final.type}/${rec.final.generateOk} status=${rec.row?.status} proCalls=${rec.proCalls} src=${rec.disk.srcBytes}B preview=${rec.previewStatus} total=${(rec.totalMs / 1000).toFixed(0)}s`);
  return rec;
}

async function runMod(slug, modId) {
  const A = await login();
  const before = inspect(slug); const repairsBefore = repairLines().length;
  const t0 = Date.now();
  const r = await req('POST', `/api/projects/${slug}/chat`, A.cookie(), { message: MODS[modId] });
  const ms = Date.now() - t0;
  const newRepairs = repairLines().slice(repairsBefore).filter((e) => e.slug === slug);
  const after = inspect(slug);
  const changed = after.files.filter(([p, s]) => { const b = before.files.find(([bp]) => bp === p); return !b || b[1] !== s; }).map(([p]) => p);
  const removed = before.files.filter(([p]) => !after.files.find(([ap]) => ap === p)).map(([p]) => p);
  const { data: row } = await A.sb.from('platform_projects').select('status,last_error,preview_version').eq('slug', slug).maybeSingle();
  const pv = await req('GET', `/preview/${slug}`, A.cookie());
  const rec = { kind: 'mod', label, slug, modId, sent: MODS[modId], ms, status: r.status, type: r.json?.type, reply: r.json?.note || r.json?.message || r.text,
    proCalls: 1 + newRepairs.filter((e) => e.stage && e.attempt).length, repairLog: newRepairs.map((e) => ({ attempt: e.attempt, stage: e.stage, event: e.event })),
    sizeChangedFiles: changed, removedFiles: removed, srcBytesBefore: before.srcBytes, srcBytesAfter: after.srcBytes, schemaChanged: before.schema !== after.schema,
    row: row ? { status: row.status, preview_version: row.preview_version, has_error: !!row.last_error } : null, previewStatus: pv.status, at: new Date().toISOString() };
  append(rec);
  console.log(`[${label}/mod/${slug}/${modId}] type=${rec.type} proCalls=${rec.proCalls} changed=${changed.length} ${(ms / 1000).toFixed(0)}s`);
}

(async () => {
  if (kind === 'gen') { for (const id of rest) { try { await runGen(id); } catch (e) { append({ kind: 'gen', label, scenario: id, harnessError: String(e.message) }); console.log(`[${label}/${id}] HARNESS ERROR ${e.message}`); } } }
  else if (kind === 'mod') { await runMod(rest[0], rest[1]); }
  console.log('BATCH_DONE');
})().catch((e) => { console.log('FATAL', String(e.message).replace(/eyJ[\w.-]+/g, '<token>')); process.exit(1); });
