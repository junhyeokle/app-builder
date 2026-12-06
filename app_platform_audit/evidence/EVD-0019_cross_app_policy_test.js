// Follow-up F1 (ISS-0023): in ONE shared database, does a guard-accepted "to authenticated using (true)" policy of app A
// expose app A's rows to an account that only ever signed up through app B, and "using (true)" to anonymous clients?
const { Client } = require('/pg/node_modules/pg');
const { assertSafeGeneratedSql, applyStatementsIdempotently } = require('/work/sql-guard.js');
const admin = 'postgres://postgres:auditpw@audit-pg:5432/postgres';
(async () => {
  let c; for (let i = 0; i < 30; i++) { try { c = new Client({ connectionString: admin }); await c.connect(); break; } catch { await new Promise(r => setTimeout(r, 1000)); } }
  await c.query(`create schema auth; create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role authenticated nologin; create role anon nologin; grant usage on schema public, auth to authenticated, anon;
    alter default privileges in schema public grant all on tables to authenticated, anon;
    insert into auth.users values ('aaaaaaaa-0000-0000-0000-000000000001','user-of-app-a@example.test'),('bbbbbbbb-0000-0000-0000-000000000002','user-of-app-b@example.test');`);
  // Shapes taken from model output in the trials (B4 r1 profiles table; S4 directory policy), prefixes renamed.
  const sqlA = `create table if not exists public.app_a__profiles (id uuid primary key references auth.users (id), email text not null);
    alter table public.app_a__profiles enable row level security;
    create policy "Anyone can read profiles" on public.app_a__profiles for select using (true);
    create policy "own insert" on public.app_a__profiles for insert with check (auth.uid() = id);
    create table if not exists public.app_a__directory (user_id uuid, email text);
    alter table public.app_a__directory enable row level security;
    create policy "authenticated users can read directory" on public.app_a__directory for select to authenticated using (true);
    create policy "own insert" on public.app_a__directory for insert with check (auth.uid() = user_id);`;
  console.log('guard on app A schema:', 'ACCEPTED,', assertSafeGeneratedSql(sqlA, 'app_a'), 'statements');
  console.log('apply:', JSON.stringify(await applyStatementsIdempotently(c, sqlA)));
  const A = 'aaaaaaaa-0000-0000-0000-000000000001', B = 'bbbbbbbb-0000-0000-0000-000000000002';
  const as = async (label, sub, sql, params) => { try { await c.query('begin'); await c.query(`select set_config('request.jwt.claim.sub',$1,true)`, [sub]); await c.query(sub ? 'set local role authenticated' : 'set local role anon'); const r = await c.query(sql, params); console.log(label.padEnd(62), 'rows=' + r.rowCount); await c.query('commit'); } catch (e) { console.log(label.padEnd(62), 'ERROR: ' + e.message); await c.query('rollback'); } };
  await as('app A user writes own profile', A, `insert into app_a__profiles values ($1,'user-of-app-a@example.test')`, [A]);
  await as('app A user writes own directory row', A, `insert into app_a__directory values ($1,'user-of-app-a@example.test')`, [A]);
  await as('account from app B reads app A profiles (using true)', B, 'select * from app_a__profiles');
  await as('account from app B reads app A directory (to authenticated)', B, 'select * from app_a__directory');
  await as('anonymous (anon key only) reads app A profiles (using true)', '', 'select * from app_a__profiles');
  await as('anonymous reads app A directory (to authenticated)', '', 'select * from app_a__directory');
  await c.end();
})().catch(e => { console.log('TEST_ERROR', e.message); process.exit(1); });
