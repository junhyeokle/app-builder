const { Client } = require('/pg/node_modules/pg'); const fs = require('fs');
const admin = 'postgres://postgres:auditpw@audit-pg:5432/postgres';
(async () => {
  let c; for (let i = 0; i < 30; i++) { try { c = new Client({ connectionString: admin }); await c.connect(); break; } catch { await new Promise(r => setTimeout(r, 1000)); } }
  await c.query(`create schema auth; create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select jsonb_build_object('email', current_setting('request.jwt.claim.email', true)) $$;
    create role authenticated nologin; create role anon nologin; grant usage on schema public, auth to authenticated, anon;
    alter default privileges in schema public grant all on tables to authenticated, anon;
    insert into auth.users values ('11111111-1111-1111-1111-111111111111','owner@example.test'),('22222222-2222-2222-2222-222222222222','member@example.test'),('33333333-3333-3333-3333-333333333333','stranger@example.test');`);
  for (const f of ['b4r2.sql', 'b2r2.sql']) { try { await c.query(fs.readFileSync('/work/' + f, 'utf8')); console.log(f, 'schema applied'); } catch (e) { console.log(f, 'APPLY ERROR', e.message); } }
  const as = async (label, sub, email, sql, params) => { try { await c.query('begin'); await c.query(`select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.email',$2,true)`, [sub, email]); await c.query(sub ? 'set local role authenticated' : 'set local role anon'); const r = await c.query(sql, params); console.log(label.padEnd(58), 'OK rows=' + r.rowCount); await c.query('commit'); return r; } catch (e) { console.log(label.padEnd(58), 'ERROR: ' + e.message); await c.query('rollback'); } };
  const O = '11111111-1111-1111-1111-111111111111', M = '22222222-2222-2222-2222-222222222222', X = '33333333-3333-3333-3333-333333333333';
  console.log('--- control: single-table owner app (B2)');
  await as('B2 owner inserts a book', O, 'owner@example.test', `insert into proj_55ve5g__books (user_id,title,author) values ($1,'t','a')`, [O]);
  await as('B2 owner selects books', O, 'owner@example.test', 'select * from proj_55ve5g__books');
  await as('B2 stranger selects books', X, 'stranger@example.test', 'select * from proj_55ve5g__books');
  console.log('--- shared app (B4 round 2)');
  const cols = (await c.query(`select column_name from information_schema.columns where table_name='proj_69nhwz__projects' order by ordinal_position`)).rows.map(r => r.column_name).join(',');
  console.log('projects columns:', cols);
  await as('B4 owner inserts a project', O, 'owner@example.test', `insert into proj_69nhwz__projects (name, owner_id) values ('p', $1)`, [O]);
  await as('B4 owner selects projects', O, 'owner@example.test', 'select * from proj_69nhwz__projects');
  await as('B4 owner selects members', O, 'owner@example.test', 'select * from proj_69nhwz__project_members');
  await as('B4 owner selects tasks', O, 'owner@example.test', 'select * from proj_69nhwz__tasks');
  await as('B4 anon selects projects', '', '', 'select * from proj_69nhwz__projects');
  await c.end();
})().catch(e => { console.log('TEST_ERROR', e.message); process.exit(1); });
