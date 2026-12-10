// Milestone M1 probe (docs/research/data-spec-design.md G-2, G-3, H): the spec
// validator, the action allow-list validator, the compiler, the generated
// TypeScript, and the club-board access matrix on the local harness.
// LOCAL ONLY (Docker postgres:17 harness, no .env, no model calls); the
// container is removed at the end. Unit parts need no Docker.
//
//   1. spec validator: accepted spec and rejected shapes
//   2. action allow-list validator: accepted bodies and rejected shapes
//   3. compiler: deterministic, golden SQL file, quoting, not_compiled_yet,
//      target seam
//   4. database: apply, verify_app, the FULL access matrix (generated from the
//      spec), and mutation checks showing the matrix can fail
//   5. generated TypeScript typechecks against app-template's tsconfig
//
// Usage: node scripts/data-spec-probe.js [--update-golden]
//   The FULL run (mutation testing and content verification included) is the default and the only run that counts.
//   DATA_SPEC_FAST=1 skips sections 4c and 4d for development and prints "NOT A FULL RUN".
const fs = require('fs');
const path = require('path');
const { bootEnv, claims, compileFor } = require('../lib/data-spec/test-env');
const { init, validateActionBody } = require('../lib/data-spec/action-validator');
const { validateSpec } = require('../lib/data-spec/validate');
const { compile } = require('../lib/data-spec/compile');
const { generateTypeScript } = require('../lib/data-spec/ts');
const { typecheck } = require('../lib/data-spec/ts-check');
const { clubBoard } = require('../lib/data-spec/specs/club-board');
const { market } = require('../lib/data-spec/specs/market');
const { setup, runMatrix } = require('../lib/data-spec/matrix-run');
const { makeProbe } = require('../lib/data-spec/probe-util');

const { check, info, section, finish } = makeProbe();
const started = Date.now();
const GOLDEN = path.join(__dirname, '..', 'lib', 'data-spec', 'specs', 'club-board.shared.sql');
const GOLDEN_SNAPSHOT = path.join(__dirname, '..', 'lib', 'data-spec', 'specs', 'club-board.shared.snapshot.json');
const clone = (x) => JSON.parse(JSON.stringify(x));
const matrixTotals = [];

const rejects = (label, mutate, code) => {
  const s = clone(clubBoard());
  const out = mutate(s);
  const r = validateSpec(out === undefined ? s : out);
  check(!r.ok && (!code || r.errors.some((e) => e.code === code)), `spec rejected: ${label}`, r.ok ? 'ACCEPTED' : r.errors.slice(0, 2).map((e) => `${e.path} ${e.code}`).join('; '));
};

(async () => {
  await init();

  // ==========================================================================
  section('1. spec validator');
  {
    const ok = validateSpec(clubBoard());
    check(ok.ok, 'the hand-written club-board spec is valid', JSON.stringify(ok.errors));
    check(validateSpec(clubBoard('other')).ok, 'the same spec under another app name is valid');
    rejects('not an object', () => null, 'not_object');
    rejects('an array', () => [], 'not_object');
    rejects('unknown top-level key', (s) => { s.extra = 1; }, 'unknown_key');
    rejects('wrong specVersion', (s) => { s.specVersion = 2; }, 'bad_version');
    rejects('app name reserved (public)', (s) => { s.app = 'public'; }, 'reserved_name');
    rejects('app name reserved (auth)', (s) => { s.app = 'auth'; }, 'reserved_name');
    rejects('app name with a quote', (s) => { s.app = 'a"b'; }, 'bad_identifier');
    rejects('app name with uppercase', (s) => { s.app = 'Club'; }, 'bad_identifier');
    rejects('app name with a double underscore', (s) => { s.app = 'a__b'; }, 'bad_identifier');
    rejects('app name too long', (s) => { s.app = 'a'.repeat(31); }, 'bad_identifier');
    rejects('app name starting app_builder', (s) => { s.app = 'app_builder_x'; }, 'reserved_name');
    rejects('app name starting pg_', (s) => { s.app = 'pg_x'; }, 'reserved_name');
    // SQL keywords are fine (every identifier is quoted); only the data API's own query words are refused
    rejects('table name is a word the data API uses (select)', (s) => { s.tables[0].name = 'select'; }, 'reserved_name');
    { const s = clone(clubBoard()); s.tables[0].columns[1].name = 'end'; JSON.parse(JSON.stringify(s)); const r = validateSpec(s); check(!r.errors.some((e) => e.code === 'reserved_name'), 'spec: a column named after an SQL keyword ("end") is not refused as reserved', JSON.stringify(r.errors.filter((e) => e.code === 'reserved_name'))); }
    rejects('table name carrying SQL', (s) => { s.tables[0].name = 'posts"; drop table x; --'; }, 'bad_identifier');
    rejects('table name with a double underscore', (s) => { s.tables[0].name = 'po__sts'; }, 'bad_identifier');
    rejects('duplicate table', (s) => { s.tables[1].name = 'posts'; }, 'duplicate');
    rejects('column named id', (s) => { s.tables[0].columns[1].name = 'id'; }, 'reserved_name');
    rejects('column named created_at', (s) => { s.tables[0].columns[1].name = 'created_at'; }, 'reserved_name');
    rejects('column named after a keyword', (s) => { s.tables[0].columns[1].name = 'select'; }, 'reserved_name');
    rejects('duplicate column', (s) => { s.tables[0].columns[2].name = 'title'; }, 'duplicate');
    rejects('unknown column type', (s) => { s.tables[0].columns[1].type = 'jsonb'; }, 'bad_type');
    rejects('unknown column key', (s) => { s.tables[0].columns[1].sql = 'x'; }, 'unknown_key');
    rejects('enum without values', (s) => { s.tables[0].columns[1] = { name: 'kind', label: '종류', type: 'enum' }; }, 'bad_values');
    rejects('enum value too long', (s) => { s.tables[0].columns[1] = { name: 'kind', label: '종류', type: 'enum', values: ['x'.repeat(41)] }; }, 'bad_values');
    rejects('enum values duplicated', (s) => { s.tables[0].columns[1] = { name: 'kind', label: '종류', type: 'enum', values: ['a', 'a'] }; }, 'bad_values');
    rejects('default is a function call', (s) => { s.tables[0].columns.push({ name: 'at', label: '때', type: 'timestamp', default: 'now()' }); }, 'bad_default');
    rejects('default of the wrong type', (s) => { s.tables[0].columns[1].default = 5; }, 'bad_default');
    rejects('default on a ref column', (s) => { s.tables[1].columns[0].default = 'x'; }, 'bad_default');
    rejects('ref to a table outside the spec (another app)', (s) => { s.tables[1].columns[0].ref.table = 'other__posts'; }, 'bad_ref');
    // a table pointing at itself is a tree (replies, sub-categories): fine when optional; a required one could never hold its first row
    { const s = clone(clubBoard()); s.tables[0].columns.push({ name: 'parent', label: '부모', type: 'ref', ref: { table: 'posts', onDelete: 'cascade' } }); const r = validateSpec(s); check(r.ok, 'spec accepted: an optional reference to its own table (a tree)', JSON.stringify(r.errors.slice(0, 2))); }
    rejects('a REQUIRED reference to its own table', (s) => { s.tables[0].columns.push({ name: 'parent', label: '부모', type: 'ref', required: true, ref: { table: 'posts', onDelete: 'cascade' } }); }, 'bad_ref');
    rejects('two tables pointing at each other', (s) => { s.tables[0].columns.push({ name: 'top_comment', label: '대표 댓글', type: 'ref', ref: { table: s.tables[1].name, onDelete: 'set_null' } }); }, 'ref_cycle');
    rejects('set_null on a required column', (s) => { s.tables[1].columns[0].ref.onDelete = 'set_null'; }, 'bad_ref');
    rejects('owner is not a user column', (s) => { s.tables[0].owner = 'title'; }, 'bad_owner');
    rejects('owner without serverSet uid', (s) => { delete s.tables[0].columns[0].serverSet; }, 'bad_owner');
    rejects('uid on a non-user column', (s) => { s.tables[0].columns[1].serverSet = { kind: 'uid' }; }, 'bad_server_set');
    rejects('unknown serverSet kind', (s) => { s.tables[0].columns[1].serverSet = { kind: 'sql' }; }, 'bad_server_set');
    rejects('unique on an unknown column', (s) => { s.tables[0].unique = [['nope']]; }, 'bad_unique');
    rejects('check on a text column (range)', (s) => { s.tables[0].checks = [{ kind: 'range', column: 'title', min: 1 }]; }, 'bad_check');
    rejects('unknown check kind', (s) => { s.tables[0].checks = [{ kind: 'sql', expr: '1=1' }]; }, 'bad_check');
    rejects('access on a table outside the spec', (s) => { s.access[0].what = 'other__posts'; }, 'unknown_table');
    rejects('access who is an unknown role', (s) => { s.access[4].who = { role: 'boss' }; }, 'bad_who');
    rejects('anyone may create', (s) => { s.access[0].who = 'anyone'; s.access[0].can = ['create']; }, 'bad_who');
    rejects('can is empty', (s) => { s.access[0].can = []; }, 'bad_can');
    rejects('can has an unknown command', (s) => { s.access[0].can = ['truncate']; }, 'bad_can');
    rejects('fields name a column that does not exist', (s) => { s.access[2].fields = ['nope']; }, 'bad_fields');
    rejects('fields include the server-set column', (s) => { s.access[2].fields = ['author']; }, 'bad_fields');
    rejects('fields on a line that cannot update', (s) => { s.access[0].fields = ['title']; }, 'bad_fields');
    rejects('which with an unknown form', (s) => { s.access[0].which = { sql: '1=1' }; }, 'bad_which');
    rejects('which own on a table without owner', (s) => { s.tables[0].owner = undefined; s.tables[0].columns[0].serverSet = undefined; s.access[2].which = { own: true }; delete s.tables[0].owner; }, 'bad_which');
    rejects('which nested deeper than 3', (s) => { s.access[0].which = { and: [{ or: [{ and: [{ or: [{ all: true }] }] }] }] }; }, 'too_deep');
    rejects('which parent via a column that is not a ref to it', (s) => { s.access[5].which = { parent: 'posts', via: 'body', which: { all: true } }; }, 'bad_which');
    rejects('which field of the wrong type', (s) => { s.access[0].which = { field: 'title', equals: 5 }; }, 'bad_which');
    rejects('which and with no conditions', (s) => { s.access[0].which = { and: [] }; }, 'bad_which');
    rejects('which participant with non-user columns', (s) => { s.access[0].which = { participant: ['title', 'body'] }; }, 'bad_which');
    rejects('line text empty', (s) => { s.access[0].text = ''; }, 'bad_text');
    rejects('line text with a control character', (s) => { s.access[0].text = 'a\u0000b'; }, 'bad_text');
    rejects('line source unknown', (s) => { s.access[0].source = 'model'; }, 'bad_source');
    rejects('table says public but no anyone line', (s) => { s.tables[0].public = 'read'; }, 'public_mismatch');
    rejects('anyone line without public read on the table', (s) => { s.access.push({ who: 'anyone', can: ['read'], what: 'posts', which: { all: true }, text: '누구나', source: 'user' }); }, 'public_mismatch');
    rejects('duplicate role', (s) => { s.roles.push(clone(s.roles[0])); }, 'duplicate');
    rejects('role named member', (s) => { s.roles[0].name = 'member'; }, 'reserved_name');
    rejects('role granted by an unknown role', (s) => { s.roles[0].grantedBy = { role: 'ghost' }; }, 'unknown_role');
    rejects('roles granting each other in a cycle', (s) => { s.roles = [{ name: 'a', label: 'a', grantedBy: { role: 'b' } }, { name: 'b', label: 'b', grantedBy: { role: 'a' } }]; s.access = s.access.filter((x) => !x.who.role); }, 'role_cycle');
    rejects('grantedBy with two keys', (s) => { s.roles[0].grantedBy = { code: true, firstMember: true }; }, 'bad_granted_by');
    rejects('role max out of range', (s) => { s.roles[0].max = 0; }, 'bad_max');
    rejects('join method unknown', (s) => { s.join = { method: 'password' }; }, 'bad_join');
    rejects('email_domain with a bad domain', (s) => { s.join = { method: 'email_domain', domains: ['not a domain'] }; }, 'bad_domains');
    rejects('approval by an unknown role', (s) => { s.join = { method: 'approval', approverRole: 'ghost' }; }, 'unknown_role');
    rejects('label with a control character', (s) => { s.tables[0].label = 'a\u0007'; }, 'bad_label');
    rejects('too many tables', (s) => { s.tables = Array.from({ length: 41 }, (_, i) => ({ name: `t${i}`, label: 't', columns: [{ name: 'a', label: 'a', type: 'int' }] })); s.access = []; }, 'bad_tables');
    rejects('too many access lines', (s) => { s.access = Array.from({ length: 201 }, () => clone(s.access[0])); }, 'bad_access');
  }

  // ==========================================================================
  section('2. action allow-list validator (libpg-query, parse-tree allow-lists)');
  {
    const v = (body, args = [], returns) => validateActionBody({ app: 'club', tables: ['posts', 'comments'], args, body, returns, refColumns: ['post_id'] });
    const good = (label, body, args, returns) => { const r = v(body, args, returns); check(r.ok, `action body accepted: ${label}`, r.ok ? '' : JSON.stringify(r.errors)); };
    const bad = (label, body, code, args) => { const r = v(body, args); check(!r.ok && (!code || r.errors.some((e) => e.code === code)), `action body rejected: ${label}`, r.ok ? 'ACCEPTED' : r.errors.map((e) => e.code).join(',')); };
    const post = [{ name: 'p_post', type: 'ref' }];
    good('require + update + subquery (the design B-3 shape)', `begin atomic
      select app_builder.require(exists (select 1 from public.club__posts o where o.id = p_post and o.author = app_builder.uid()), 'not_yours');
      update public.club__posts set title = lower(title) where id = p_post;
      select count(*) from public.club__comments c where c.post_id = p_post;
    end`, post);
    good('insert ... select, arithmetic, now(), IN list (the design B-5 shape)', `begin atomic
      select app_builder.require(p_amt > 0, 'bad_amount');
      insert into public.club__comments(post_id, author, body) select p.id, app_builder.uid(), 'x' from public.club__posts p where p.id in (p_post, p_post);
      select app_builder.require((select count(*) from public.club__comments e where e.created_at = pg_catalog.now() and e.post_id in (p_post, p_post)) = 1, 'failed');
    end`, [...post, { name: 'p_amt', type: 'money' }]);
    good('CASE, COALESCE, GREATEST, BETWEEN, extract, date_trunc, casts', `begin atomic
      select case when length(title) between 1 and 5 then greatest(1, 2) else coalesce(nullif(1, 2), 3) end, extract(day from now()), date_trunc('day', now()), p_n::pg_catalog.int8
        from public.club__posts where round(abs(1.5)) >= 1 and floor(2.5) <> 3 and ceil(1.2) is not null;
    end`, [{ name: 'p_n', type: 'int' }]);
    good('WITH (non-recursive), INSERT ... ON CONFLICT DO UPDATE, DELETE ... RETURNING', `begin atomic
      with x as (select id from public.club__posts where author = app_builder.uid()) select count(*) from x;
      insert into public.club__posts(title, body) values ('a', 'b') on conflict (id) do update set title = 'c';
      delete from public.club__comments where post_id = p_post returning id;
    end`, post);
    good('final RETURN of an expression', `begin atomic select 1; return 1 + 1; end`, [], 'int');
    good('platform helpers uid/has_role and the app-schema membership function', `begin atomic select app_builder.has_role('club', 'president'), club.is_member_book(p_post); end`, post);

    bad('a plpgsql string body', `as $$ begin perform 1; end $$`, 'not_begin_atomic');
    bad('no BEGIN ATOMIC at all (RETURN form)', `return 1`, 'not_begin_atomic');
    bad('a second statement after END', `begin atomic select 1; end; drop table public.club__posts`, null);
    bad('options after END (language plpgsql AS ...)', `begin atomic select 1; end language plpgsql as 'begin end'`, null);
    bad('an empty body', `begin atomic end`, null);
    bad('21 statements', `begin atomic ${'select 1; '.repeat(21)} end`, 'too_many_statements');
    bad('RETURN not last', `begin atomic return 1; select 2; end`, 'statement_not_allowed');
    bad('syntax error', `begin atomic selec 1; end`, 'syntax_error');
    for (const [label, sql] of [['LOCK', 'lock table public.club__posts'], ['SET', "set role service_role"], ['RESET', 'reset all'], ['CREATE TABLE', 'create table public.club__x (a int)'],
      ['DROP', 'drop table public.club__posts'], ['ALTER', 'alter table public.club__posts add column z int'], ['TRUNCATE', 'truncate public.club__posts'], ['COPY', "copy public.club__posts to '/tmp/x'"],
      ['CALL', 'call club.p()'], ['DO', "do $$ begin end $$"], ['EXECUTE', 'execute some_prepared_statement'], ['NOTIFY', 'notify x'], ['LISTEN', 'listen x'],
      ['GRANT', 'grant all on public.club__posts to anon'], ['CREATE DOMAIN', 'create domain pg_temp.uuid as pg_catalog.uuid'], ['DECLARE CURSOR', 'declare c cursor for select 1'],
      ['COMMIT', 'commit'], ['SAVEPOINT', 'savepoint a']]) {
      bad(`statement ${label}`, `begin atomic ${sql}; end`, null);
    }
    bad('SELECT ... FOR UPDATE', `begin atomic select * from public.club__posts for update; end`, 'select_not_allowed');
    bad('SELECT INTO', `begin atomic select 1 into public.club__x; end`, null);
    bad('UNION', `begin atomic select 1 union select 2; end`, 'select_not_allowed');
    bad('WITH RECURSIVE', `begin atomic with recursive r as (select 1 union all select 1 from r) select * from r; end`, null);
    for (const [label, rel] of [['another app prefix', 'public.other__posts'], ['the roster', 'public.app_builder_app_users'], ['the platform schema', 'app_builder.outbox'], ['auth.users', 'auth.users'],
      ['pg_catalog table', 'pg_catalog.pg_proc'], ['pg_proc unqualified', 'pg_proc'], ['information_schema', 'information_schema.tables'], ['pg_settings', 'pg_settings'],
      ['pg_temp', 'pg_temp.x'], ['an unknown own-prefix table', 'public.club__nope'], ['the app schema', 'club.x'], ['storage.objects', 'storage.objects'], ['a catalog-qualified name', 'postgres.public.club__posts']]) {
      bad(`relation: ${label}`, `begin atomic select 1 from ${rel}; end`, null);
    }
    bad('relation in INSERT target', `begin atomic insert into public.other__posts(a) values (1); end`, 'relation_not_allowed');
    bad('relation in a sub-select', `begin atomic select (select count(*) from auth.users); end`, 'relation_not_allowed');
    bad('relation in DELETE USING', `begin atomic delete from public.club__posts using public.other__posts o where o.id = club__posts.id; end`, 'relation_not_allowed');
    for (const fnc of ['set_config(\'role\', \'x\', true)', 'current_setting(\'x\')', 'pg_sleep(1)', 'pg_notify(\'a\', \'b\')', 'pg_advisory_xact_lock(1)', 'lo_create(0)', 'lo_from_bytea(0, \'x\')',
      'dblink(\'a\', \'b\')', 'query_to_xml(\'select 1\', true, true, \'\')', 'regexp_replace(\'a\', \'b\', \'c\')', 'format(\'%s\', 1)', 'string_agg(title, \',\')', 'unnest(array[1])',
      'generate_series(1, 2)', 'pg_terminate_backend(1)', 'pg_read_file(\'x\')', 'app_builder.enqueue(\'club\', \'x\', \'{}\')', 'app_builder.in_app(\'other\')', 'app_builder.app_writable(\'other\')', 'app_builder.provision_app(\'a\', \'b\', \'c\')',
      'club.trg_posts_bu()', 'public.anything()', 'pg_temp.f()', 'pg_catalog.set_config(\'a\', \'b\', true)', 'to_char(now(), \'x\')', 'md5(\'x\')', 'random()', 'txid_current()', 'pg_backend_pid()']) {
      bad(`function ${fnc.split('(')[0]}`, `begin atomic select ${fnc}; end`, 'function_not_allowed');
    }
    for (const t of ['regclass', 'oid', 'jsonb', 'pg_temp.uuid', 'text[]', 'xml', 'interval', 'pg_catalog.regprocedure']) bad(`cast to ${t}`, `begin atomic select 1::${t}; end`, 'type_not_allowed');
    for (const [label, expr] of [['||', "'a' || 'b'"], ['~', "'a' ~ 'b'"], ['LIKE', "'a' like 'b'"], ['ILIKE', "'a' ilike 'b'"], ['SIMILAR TO', "'a' similar to 'b'"], ['->>', "'{}'::text ->> 'a'"], ['@>', 'array[1] @> array[1]'],
      ['IS DISTINCT FROM', '1 is distinct from 2'], ['= ANY (array)', '1 = any (array[1])'], ['custom OPERATOR()', '1 operator(pg_catalog.+) 2']]) {
      bad(`operator ${label}`, `begin atomic select ${expr}; end`, null);
    }
    bad('IN with a sub-select', `begin atomic select 1 where 1 in (select id from public.club__posts); end`, 'sublink_not_allowed');
    bad('ALL sub-select', `begin atomic select 1 where 1 > all (select 1); end`, null);
    bad('ARRAY sub-select', `begin atomic select array(select 1); end`, null);
    bad('current_user', `begin atomic select current_user; end`, 'node_not_allowed');
    bad('current_timestamp', `begin atomic select current_timestamp; end`, 'node_not_allowed');
    bad('window function', `begin atomic select count(*) over () from public.club__posts; end`, 'function_not_allowed');
    bad('aggregate FILTER', `begin atomic select count(*) filter (where true) from public.club__posts; end`, 'function_not_allowed');
    bad('ROW constructor', `begin atomic select row(1, 2); end`, 'node_not_allowed');
    bad('ARRAY constructor', `begin atomic select array[1, 2]; end`, 'node_not_allowed');
    bad('array subscript', `begin atomic select (array[1])[1]; end`, 'node_not_allowed');
    bad('COLLATE', `begin atomic select 'a' collate "C"; end`, 'node_not_allowed');
    bad('set-returning function in FROM', `begin atomic select * from generate_series(1, 2); end`, null);
    // ---- S5: WITH names are scoped; catalogue relations never resolve -------
    bad('S5 reviewer: CTE named pg_settings, then UPDATE pg_settings in the next statement', `begin atomic with pg_settings as (select 1 as name) select name from pg_settings; update pg_settings set setting = '0' where name = 'statement_timeout'; return 'x'; end`, null);
    bad('S5 reviewer: CTE named pg_proc, used again in RETURN', `begin atomic with pg_proc as (select 1 as prosrc) select prosrc from pg_proc; return (select max(prosrc) from pg_proc); end`, null);
    bad('S5 reviewer: CTE name defined in a sub-query, bare name used outside it', `begin atomic return (select max(x.setting) from (select 1 as a, (with pg_settings as (select 1) select 1) as b) s, pg_settings x); end`, null);
    bad("S5 reviewer: CTE named like another app's table, used in the next statement", `begin atomic with other__secret as (select 1) select 1; return (select max(s) from other__secret); end`, null);
    bad('S5 reviewer: CTE named pg_stat_activity', `begin atomic with pg_stat_activity as (select 1 as query) select 1; return (select max(query) from pg_stat_activity); end`, null);
    bad('S5: a WITH name from statement 1 is not visible in statement 2', `begin atomic with a as (select 1 as x) select x from a; select x from a; end`, 'relation_not_allowed');
    bad('S5: a WITH name from a sibling sub-query is not visible', `begin atomic return (select max(x) from (with a as (select 1 as x) select x from a) s, a); end`, 'relation_not_allowed');
    bad('S5: a WITH name is not visible before it is defined', `begin atomic with b as (select x from a), a as (select 1 as x) select x from b; end`, 'relation_not_allowed');
    bad('S5: a WITH name is never a DML target', `begin atomic with a as (select 1 as x) update a set x = 1; end`, 'relation_not_allowed');
    bad('S5: a WITH name that looks like a catalogue relation (pg_ prefix)', `begin atomic with pg_x as (select 1 as x) select x from pg_x; end`, 'cte_name_not_allowed');
    bad('S5: a WITH name that is a platform-looking double-underscore name', `begin atomic with club__posts as (select 1 as x) select x from club__posts; end`, 'cte_name_not_allowed');
    good('S5: a WITH name used inside its own statement, chained', `begin atomic with a as (select 1 as x), b as (select x from a) select x from b; end`);
    good('S5: a data-modifying WITH on the own table', `begin atomic with a as (update public.club__posts set title = 'x' returning id) select id from a; end`);
    {
      const evasions = [
        ['quoted lower-case catalogue name', `select * from "pg_settings"`], ['quoted upper-case', `select * from "PG_SETTINGS"`], ['unicode escape in a quoted name', `select * from U&"pg\\005fsettings"`],
        ['schema-qualified pg_catalog', `select * from pg_catalog.pg_settings`], ['upper-case schema', `select * from PG_CATALOG.pg_proc`], ['quoted schema and name', `select * from "pg_catalog"."pg_class"`],
        ['information_schema', `select * from information_schema.columns`], ['TABLE form', `table pg_settings`], ['TABLE form in a WITH', `with a as (select 1) table pg_settings`],
        ['ONLY on an own table', `select * from only public.club__posts`], ['second catalogue relation in a join list', `select * from public.club__posts, pg_stat_activity`],
        ['catalogue relation in a LATERAL', `select * from public.club__posts p, lateral (select * from pg_settings) s`], ['catalogue relation in a sub-select default', `insert into public.club__posts (title) values ((select setting from pg_settings limit 1))`],
        ['catalogue relation in UPDATE ... SET', `update public.club__posts set title = (select setting from pg_settings limit 1)`], ['catalogue relation in INSERT ... SELECT', `insert into public.club__posts (title) select name from pg_settings`],
        ['catalogue relation in EXISTS', `select 1 where exists (select 1 from pg_roles)`], ['regclass cast of a literal', `select 'pg_class'::regclass`], ['qualified regclass cast', `select 'pg_class'::pg_catalog.regclass`],
        ['regclass cast of a column', `select title::regclass from public.club__posts`], ['to_regclass', `select to_regclass('pg_class')`], ['pg_get_expr', `select pg_get_expr(null, 0)`],
        ['current_setting', `select current_setting('role')`], ['set_config in a CTE', `with a as (select set_config('a', 'b', false)) select * from a`], ['set_config in a RETURN', `return set_config('a', 'b', false)`],
        ['UPDATE of a catalogue table', `update pg_catalog.pg_settings set setting = '0'`], ['UPDATE pg_class', `update pg_class set relrowsecurity = false`], ['DELETE pg_policy', `delete from pg_policy`],
        ['unqualified own-looking table', `select * from club__posts`], ['own table of another app, quoted', `select * from public."other__posts"`], ['three-part name with the catalogue', `select * from postgres.public.club__posts`],
        ['column reference with a catalogue', `select postgres.public.club__posts.title from public.club__posts`], ['temp relation', `select * from pg_temp.x`], ['schema P table (app schema)', `select * from club.posts`],
        ['CTE defined in an UPDATE then used by a later statement', `with a as (select 1 as x) update public.club__posts set title = 'x'; select x from a`], ['xmlforest style catalogue read', `select query_to_xml('select 1', true, true, '')`],
        ['SELECT FROM a function', `select * from pg_settings()`], ['VALUES with a catalogue sub-select', `select * from (values ((select 1 from pg_settings))) v`], ['alias named like a catalogue relation still needs its source in scope', `select pg_settings.setting from pg_settings`],
      ];
      let accepted = [];
      for (const [label, sql] of evasions) {
        const body = /^return\s/i.test(sql) ? `begin atomic ${sql}; end` : `begin atomic ${sql}; end`;
        const r = validateActionBody({ app: 'club', tables: ['posts', 'comments'], args: [], body, returns: /^return/i.test(sql) ? 'text' : undefined });
        if (r.ok) accepted.push(label);
      }
      check(accepted.length === 0, `S5: fuzz corpus of ${evasions.length} evasions (quoted names, unicode escapes, schema-qualified, regclass casts, sub-selects in values, catalogue DML): none accepted`, accepted.join('; '));
    }
    // ---- N1: cost is bounded by the shape of the statement ------------------
    {
      const P = 'public.club__posts'; const C = 'public.club__comments';
      const cost = [
        ['WITH RECURSIVE counting', `with recursive r(n) as (select 1 union all select n + 1 from r) select count(*) from r`, 'recursive_cte_not_allowed'],
        ['WITH RECURSIVE with a column list and a bound that is not a bound', `with recursive r(n) as (select 1 union all select n + 1 from r where n < 1000000000) select n from r`, 'recursive_cte_not_allowed'],
        ['WITH RECURSIVE inside a sub-select', `select (with recursive r as (select 1 as n union all select n + 1 from r) select max(n) from r)`, 'recursive_cte_not_allowed'],
        ['WITH RECURSIVE in front of an INSERT', `with recursive r as (select 1 as n union all select n + 1 from r) insert into ${P}(title) select 'x' from r`, 'recursive_cte_not_allowed'],
        ['WITH RECURSIVE in front of a DELETE', `with recursive r as (select 1 as n union all select n + 1 from r) delete from ${P} where id in (select 1 from r)`, null],
        ['comma cross join', `select 1 from ${P} a, ${C} b`, 'cross_join_not_allowed'],
        ['four-way comma cross join', `select 1 from ${P} a, ${P} b, ${P} c, ${P} d`, 'cross_join_not_allowed'],
        ['CROSS JOIN', `select 1 from ${P} a cross join ${C} b`, 'cross_join_not_allowed'],
        ['JOIN ... ON true', `select 1 from ${P} a join ${C} b on true`, 'cross_join_not_allowed'],
        ['JOIN ... ON 1 = 1', `select 1 from ${P} a join ${C} b on 1 = 1`, 'cross_join_not_allowed'],
        ['JOIN ... ON an inequality only', `select 1 from ${P} a join ${C} b on a.created_at < b.created_at`, 'cross_join_not_allowed'],
        ['JOIN ... ON a key OR true', `select 1 from ${P} a join ${C} b on a.id = b.post_id or true`, 'cross_join_not_allowed'],
        ['NATURAL JOIN', `select 1 from ${P} a natural join ${C} b`, 'cross_join_not_allowed'],
        ['comma list with only a non-key WHERE', `select 1 from ${P} a, ${C} b where a.title = 'x'`, 'cross_join_not_allowed'],
        ['comma list with the key only inside OR', `select 1 from ${P} a, ${C} b where a.id = b.post_id or a.title = 'x'`, 'cross_join_not_allowed'],
        ['UPDATE ... FROM without a key', `update ${P} set title = 'x' from ${C} c`, 'cross_join_not_allowed'],
        ['DELETE ... USING without a key', `delete from ${P} using ${C} c where c.body = 'x'`, 'cross_join_not_allowed'],
        ['five relations in one FROM', `select 1 from ${P} a join ${C} b on a.id = b.post_id join ${P} c on c.id = a.id join ${P} d on d.id = a.id join ${P} e on e.id = a.id`, 'too_many_relations'],
        ['nine relations across sub-selects', `select (select count(*) from ${P} a where a.id = a.id) ${(', (select count(*) from ' + P + ' z where z.id = z.id)').repeat(8)}`, 'too_many_relations'],
        ['LATERAL sub-select', `select 1 from ${P} a join lateral (select 1 as x from ${C} b where b.post_id = a.id) s on s.x = a.id`, null],
        ['generate_series', `select * from generate_series(1, 1000000000)`, null],
        ['generate_series in the select list', `select generate_series(1, 1000000000)`, 'function_not_allowed'],
        ['unnest of a huge array', `select unnest(array[1, 2])`, 'function_not_allowed'],
        ['VALUES with 101 rows', `select * from (values ${Array.from({ length: 101 }, (_, i) => `(${i})`).join(', ')}) v(a) join ${P} p on p.id = p.id`, null],
        ['SIMILAR TO ... ESCAPE', `select 1 where 'a' similar to 'a%' escape 'x'`, null],
        ['regexp with backtracking', `select 1 where 'aaaa' ~ '(a+)+$'`, null],
        ['has_role of another app', `select app_builder.has_role('victim', 'admin')`, 'function_not_allowed'],
        ['has_role with a non-literal app', `select app_builder.has_role(title, 'admin') from ${P}`, 'function_not_allowed'],
      ];
      for (const [label, sql, code] of cost) bad(`N1: ${label}`, `begin atomic ${sql}; end`, code);
      good('N1: a keyed join with a filter is fine', `begin atomic select a.id from ${P} a join ${C} b on a.id = b.post_id and b.body = 'x' where a.title = 'y'; end`);
      good('N1: a keyed comma join is fine', `begin atomic select a.id from ${P} a, ${C} b where a.id = b.post_id and a.title = 'y'; end`);
      good('N1: UPDATE ... FROM with a key is fine', `begin atomic update ${P} set title = 'x' from ${C} c where c.post_id = ${P}.id; end`);
      good('N1: has_role with the own prefix is fine', `begin atomic select app_builder.has_role('club', 'president'); end`);
    }
    bad('argument with a bad type', `begin atomic select 1; end`, 'bad_args', [{ name: 'p', type: 'jsonb' }]);
    bad('argument with an unsafe name', `begin atomic select 1; end`, 'bad_args', [{ name: 'p"; drop', type: 'int' }]);
    check(validateActionBody({ app: 'club', tables: ['posts'], args: [], body: `begin atomic select 1; end`, returns: 'row' }).ok === false, 'action body rejected: returns row (not supported yet)');
    const specWithBadAction = { ...clone(clubBoard()), actions: [{ name: 'pwn', args: [], who: ['member'], elevated: false, body: `begin atomic select set_config('role', 'x', true); end`, text: 'x' }] };
    check(!validateSpec(specWithBadAction).ok, 'a spec carrying a bad action body is invalid');
    const specWithGoodAction = { ...clone(clubBoard()), actions: [{ name: 'tidy', args: [{ name: 'p_post', type: 'ref' }], who: ['member'], elevated: false, body: `begin atomic update public.club__posts set title = lower(title) where id = p_post; end`, text: '글 제목을 소문자로' }] };
    check(validateSpec(specWithGoodAction).ok, 'a spec with an allow-listed action is valid');
    let compiledAction = null; try { compiledAction = compileFor(specWithGoodAction); } catch (e) { compiledAction = e; }
    check(compiledAction && compiledAction.actions && compiledAction.actions.length === 1 && /security invoker/.test(compiledAction.sql) && /app_builder\.require\(app_builder\.in_app\('club'\)/.test(compiledAction.sql), 'M2: an action compiles (guard inside the body, security invoker for a non-elevated one)', compiledAction && compiledAction.message);
  }

  // ==========================================================================
  section('3. compiler');
  {
    const a = compileFor(clubBoard()); const b = compileFor(clubBoard());
    check(a.sql === b.sql, 'compile is deterministic');
    if (process.argv.includes('--update-golden')) fs.writeFileSync(GOLDEN, a.sql);
    check(fs.existsSync(GOLDEN) && fs.readFileSync(GOLDEN, 'utf8') === a.sql, 'compiled SQL equals the golden file specs/club-board.shared.sql (run with --update-golden after an intended change)');
    check(/^begin;/m.test(a.sql) && /commit;\s*$/.test(a.sql) && a.sql.includes('set local search_path = pg_catalog, pg_temp;'), 'the script is one transaction with a pinned search_path');
    check(!/\bplpgsql\b.*\$\$/.test(a.sql) && !/execute\s+'/i.test(a.sql) && !/\bexecute format/i.test(a.sql), 'no dynamic SQL in the output');
    check(!a.sql.includes('게시글') && !a.sql.includes('작성자') && !a.sql.includes('회장'), 'labels and board text never reach the SQL');
    for (const t of ['publication']) {
      let e = null; try { compileFor(clubBoard(), { target: t }); } catch (x) { e = x; }
      check(e && e.code === 'not_compiled_yet', `target "${t}" is the seam: not_compiled_yet`, e && e.message);
    }
    let sp = null; try { compileFor({ ...clubBoard(), app: 'public' }); } catch (x) { sp = x; }
    check(sp && sp.code === 'invalid_spec', 'compile refuses an invalid spec (SpecError)');
    const notYet = (label, mutate) => {
      const s = clone(clubBoard()); mutate(s);
      let e = null; try { compileFor(s); } catch (x) { e = x; }
      check(e && e.code === 'not_compiled_yet', `compile refuses a later-milestone feature explicitly: ${label}`, e && e.message);
    };
    notYet('transition "set"', (s) => { s.tables[0].columns.push({ name: 'st', label: 'st', type: 'enum', values: ['a', 'b'], default: 'a', required: true }); s.transitions = [{ table: 'posts', column: 'st', from: 'a', to: 'b', who: ['member'], set: { x: { kind: 'now' } } }]; });
    notYet('limit "scope"', (s) => { s.limits = [{ table: 'posts', op: 'create', who: 'member', max: 1, per: 'day', scope: 'x' }]; });
    notYet('derived min of a date', (s) => { s.tables[0].columns.push({ name: 'dd', label: 'dd', type: 'date' }); s.derived = [{ name: 'n', kind: 'min', of: 'posts.dd', groupBy: 'author', visibleTo: ['member'] }]; });
    notYet('automations', (s) => { s.automations = [{ on: { table: 'posts', event: 'create' }, do: { push: {} }, text: 'x' }]; });
    notYet('realtime', (s) => { s.realtime = ['posts']; });
    notYet('softDelete', (s) => { s.tables[0].softDelete = true; });
    notYet('file column', (s) => { s.tables[0].columns.push({ name: 'pic', label: '사진', type: 'file' }); });
  }

  // ==========================================================================
  const env = await bootEnv({ log: (m) => info(m) });
  const { admin } = env;
  try {
    await env.applyMigration();

    section('3b. quoting: hostile but valid values reach the database only as literals');
    {
      const nasty = clone(clubBoard('nasty'));
      nasty.tables[0].columns.push({ name: 'kind', label: "x'; drop table y; --", type: 'enum', values: ["it's", 'a\\b', 'x"y', '; drop table posts; --', '$f$ end $f$', '한글'], default: "it's" });
      nasty.tables[0].columns.push({ name: 'note', label: 'n', type: 'text', max: 100, default: "$$ ' \\ $f$ ;" });
      nasty.access.push({ who: 'member', can: ['update'], what: 'posts', which: { field: 'kind', equals: '$f$ end $f$' }, fields: ['note'], text: '메모는 특별 종류 글에서', source: 'user' });
      check(validateSpec(nasty).ok, 'the hostile spec is valid (every value is data)', JSON.stringify(validateSpec(nasty).errors.slice(0, 2)));
      const c = compileFor(nasty);
      await env.provision('nasty');
      let applyErr = null;
      try { await env.runAdmin(c.sql); } catch (e) { applyErr = e; }
      check(applyErr === null, 'it compiles to SQL the database accepts (dollar-quote tags and quotes are escaped)', applyErr && applyErr.message);
      if (!applyErr) {
        const u = await env.addUser('nasty');
        const nastyCode = (await admin.query(`select app_builder.issue_invite_code('nasty') c`)).rows[0].c;
        await env.enrol(u, 'nasty', nastyCode);
        const tok = claims(u, 'nasty');
        const got = await env.asRolledBack(env.api, tok, async (q) => {
          const ins = await q(`insert into public.nasty__posts (title, body, kind) values ('t', 'b', $1) returning kind, note`, ['$f$ end $f$']);
          await q(`update public.nasty__posts set note = 'ok' where id = (select id from public.nasty__posts limit 1)`);
          const bad = await q(`insert into public.nasty__posts (title, body) values ('t2', 'b2') returning kind, note`);
          return { ins: ins.rows[0], def: bad.rows[0] };
        }).catch((e) => ({ error: e.message }));
        check(got.ins && got.ins.kind === '$f$ end $f$' && got.def.kind === "it's" && got.def.note === "$$ ' \\ $f$ ;", 'enum values, defaults and a trigger literal containing quotes, backslashes and dollar tags work as plain data', JSON.stringify(got));
        const e1 = await env.asRolledBack(env.api, tok, (q) => q(`insert into public.nasty__posts (title, body, kind) values ('t', 'b', 'not a value')`)).then(() => null, (e) => e);
        check(e1 && e1.code === '23514', 'a value outside the enum is refused by the check constraint');
        check((await admin.query(`select app_builder.verify_app('nasty') v`)).rows[0].v.length === 0, 'verify_app is clean for the hostile-but-valid spec');
      }
    }

    // ========================================================================
    section('4. database: apply, verify, the full access matrix');
    const ctx = await setup(env, clubBoard('club'), clubBoard('other'));
    const v = (await admin.query(`select app_builder.verify_app('club') v`)).rows[0].v;
    check(v.length === 0, 'club: verify_app finds nothing wrong', JSON.stringify(v));
    // N2: the catalogue state the compiled club-board script must leave, pinned as a file (policies with command/roles/expressions,
    // owners, FORCE RLS, grants, functions by definition hash, triggers). A compiler change that alters any of it shows up here.
    {
      const snap = (await admin.query(`select snapshot from app_builder.expected where app_prefix = 'club'`)).rows[0].snapshot;
      const text = `${JSON.stringify(snap, null, 1)}\n`;
      if (process.argv.includes('--update-golden')) fs.writeFileSync(GOLDEN_SNAPSHOT, text);
      check(fs.existsSync(GOLDEN_SNAPSHOT) && fs.readFileSync(GOLDEN_SNAPSHOT, 'utf8') === text, 'the catalogue state left by the compiled club board equals the golden snapshot specs/club-board.shared.snapshot.json');
      const pol = snap.relations['public.club__posts'].policies;
      check(snap.relations['public.club__posts'].rls === true && snap.relations['public.club__posts'].force_rls === false && pol.length >= 10 && pol.every((x) => x.length === 6), 'the snapshot carries RLS, FORCE RLS and every policy with command, roles, flag and both expressions', `${pol.length} policies`);
    }
    const tabs = (await admin.query(`select c.relname, c.relrowsecurity, c.relowner::regrole::text o from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname like 'club\\_\\_%' and c.relkind = 'r' order by 1`)).rows;
    check(tabs.length === 2 && tabs.every((t) => t.relrowsecurity && t.o === 'app_club_owner'), 'tables owned by app_club_owner with RLS on');
    const grants = (await admin.query(`select has_table_privilege('authenticated', 'public.club__posts', 'truncate') tr, has_table_privilege('authenticated', 'public.club__posts', 'references') rf, has_table_privilege('anon', 'public.club__posts', 'select') asel, has_table_privilege('service_role', 'public.club__posts', 'select') ssel, has_table_privilege('authenticated', 'public.club__posts', 'delete') del`)).rows[0];
    check(!grants.tr && !grants.rf && !grants.asel && !grants.ssel && grants.del, 'privileges: no truncate/references, nothing for anon or service_role, delete only where a line grants it');

    const plan = ctx.plan;
    const actors = plan.actors.map((a) => a.id);
    const tablesInSpec = clubBoard().tables.map((t) => t.name);
    // coverage: every actor x table x op is present
    const cover = new Map();
    plan.cells.forEach((c) => cover.set(`${c.actor}|${c.table}|${c.op}`, true));
    const missing = [];
    for (const a of actors) for (const t of tablesInSpec) for (const op of ['list', 'read', 'update', 'delete', 'create']) if (!cover.has(`${a}|${t}|${op}`)) missing.push(`${a}|${t}|${op}`);
    check(missing.length === 0, `the matrix covers every actor x table x operation (${actors.length} actors, ${tablesInSpec.length} tables)`, missing.slice(0, 4).join(','));
    const cols = clubBoard().tables.flatMap((t) => ['id', 'created_at', ...t.columns.map((c) => c.name)].map((c) => `${t.name}.${c}`));
    const updCols = new Set(plan.cells.filter((c) => c.op === 'update').map((c) => `${c.table}.${c.column}`));
    check(cols.every((c) => updCols.has(c)), 'update is tested column by column, including id, created_at and the server-set author', [...updCols].length);
    for (const need of ['unenrolled', 'dual_wrong_token', 'dual_right_token', 'other_only', 'suspended_member', 'suspended_president', 'role_president', 'anon', 'member_a', 'member_b']) {
      check(actors.includes(need), `the actor set includes ${need}`);
    }
    const res = await runMatrix(env, ctx);
    info('matrix', `${res.total} cells (${res.allowedCells} expected to succeed, ${res.deniedCells} expected to be refused)`);
    check(res.total >= 300, `access matrix size: ${res.total} cells`);
    matrixTotals.push(res);
    check(res.mismatches.length === 0, `every matrix cell matches the expectation derived from the spec (${res.total - res.mismatches.length}/${res.total})`, JSON.stringify(res.mismatches.slice(0, 3)));
    check(res.allowedCells >= 40, 'the matrix has real positive cases (not only refusals)', res.allowedCells);

    // server-set author cannot be spoofed
    {
      const [a, b] = [ctx.users.get('member_a'), ctx.users.get('member_b')];
      const r = await env.asRolledBack(env.api, claims(a, 'club'), (q) => q(`insert into public.club__posts (author, title, body) values ($1, 't', 'b') returning author`, [b]));
      check(r.rows[0].author === a, 'serverSet uid: an explicit author in the insert is overwritten by the caller');
      const e = await env.asRolledBack(env.api, claims(a, 'club'), (q) => q(`update public.club__posts set author = $1 where author = $2`, [b, a])).then(() => null, (x) => x);
      check(e && /field_not_allowed/.test(e.message), 'serverSet uid: changing the author is refused with field_not_allowed', e && e.message);
      const e2 = await env.asRolledBack(env.api, claims(a, 'club'), (q) => q(`update public.club__posts set title = 'x', author = $1 where author = $2`, [b, a])).then(() => null, (x) => x);
      check(e2 && /field_not_allowed/.test(e2.message), 'a mixed update (allowed + forbidden column) is refused as a whole');
      const e3 = await env.asRolledBack(env.api, claims(a, 'club'), (q) => q(`insert into public.club__comments (post_id, body) values ('00000000-0000-0000-0000-000000000000', 'x')`)).then(() => null, (x) => x);
      check(e3 !== null, 'a comment on a post that does not exist is refused');
    }
    // enrolment-linked behaviour that the matrix cannot show: roster change takes effect immediately
    {
      const ua = ctx.users.get('member_a');
      const before = (await env.asRolledBack(env.api, claims(ua, 'club'), (q) => q(`select count(*)::int c from public.club__posts`))).rows[0].c;
      await admin.query(`select app_builder.admin_set_status('club', $1, 'suspended')`, [ua]);
      const mid = (await env.asRolledBack(env.api, claims(ua, 'club'), (q) => q(`select count(*)::int c from public.club__posts`))).rows[0].c;
      await admin.query(`select app_builder.admin_set_status('club', $1, 'active')`, [ua]);
      const after = (await env.asRolledBack(env.api, claims(ua, 'club'), (q) => q(`select count(*)::int c from public.club__posts`))).rows[0].c;
      check(before > 0 && mid === 0 && after === before, 'suspending a member cuts access on the very next request, unsuspending restores it', `${before} ${mid} ${after}`);
    }

    section('4a. a second spec: public read, fieldIn, or/and, $me, participant, geo, range check');
    {
      check(validateSpec(market()).ok, 'the market spec is valid', JSON.stringify(validateSpec(market()).errors.slice(0, 2)));
      const mctx = await setup(env, market('mkt'), market('mkto'));
      const mv = (await admin.query(`select app_builder.verify_app('mkt') v`)).rows[0].v;
      check(mv.length === 0, 'mkt: verify_app finds nothing wrong', JSON.stringify(mv));
      const mres = await runMatrix(env, mctx);
      info('matrix (market)', `${mres.total} cells (${mres.allowedCells} expected to succeed, ${mres.deniedCells} refused)`);
      check(mres.mismatches.length === 0, `market matrix: every cell matches the expectation derived from the spec (${mres.total - mres.mismatches.length}/${mres.total})`, JSON.stringify(mres.mismatches.slice(0, 4)));
      const anonOk = mctx.plan.cells.filter((c) => c.actor === 'anon' && c.op === 'list');
      const anonCount = (await env.asRolledBack(env.api, null, (q) => q('select count(*)::int c from public.mkt__items'))).rows[0].c;
      check(anonCount === anonOk[0].expectedCount && anonCount > 0, 'anon reads exactly the public rows (status open) of a public-read table', `${anonCount}`);
      check(((await env.asRolledBack(env.api, claims(mctx.users.get('unenrolled'), 'mkt'), (q) => q('select count(*)::int c from public.mkt__items'))).rows[0].c) === 0, 'a signed-in non-member is walled off even from a public table (they can use the anon key)');
      matrixTotals.push(mres);
    }

    section('4b. the matrix can fail: three mutations of a copy must be caught');
    {
      const mutate = async (name, sqlFn) => {
        const c = await setup(env, clubBoard(name), clubBoard(`${name}o`));
        await sqlFn(name);
        const r = await runMatrix(env, c);
        return r;
      };
      const r1 = await mutate('mutone', (n) => env.runAdmin(`drop policy "app_builder_wall" on public.${n}__posts`));
      check(r1.mismatches.length > 0 && r1.mismatches.some((m) => /unenrolled|dual_wrong_token|suspended/.test(m.cell)), 'mutation 1 (wall policy dropped): the matrix reports the cross-app and suspended cells', `${r1.mismatches.length} mismatches`);
      const r2 = await mutate('muttwo', (n) => env.runAdmin(`alter policy "posts_del_1" on public.${n}__posts using (true)`));
      check(r2.mismatches.length > 0 && r2.mismatches.some((m) => /posts\.delete/.test(m.cell)), 'mutation 2 (delete policy loosened): the matrix reports who can now delete others\' posts', `${r2.mismatches.length} mismatches`);
      const r3 = await mutate('muttre', (n) => env.runAdmin(`drop policy "posts_del_2" on public.${n}__posts`));
      check(r3.mismatches.length > 0 && r3.mismatches.some((m) => /president/.test(m.cell)), 'mutation 3 (the president\'s delete rule dropped): the matrix reports the president cells', `${r3.mismatches.length} mismatches`);
      const vm = (await admin.query(`select app_builder.verify_app('mutone') v`)).rows[0].v;
      check(vm.some((x) => /policies differ/.test(x)), 'verify_app also reports mutation 1 (structure check)', JSON.stringify(vm).slice(0, 120));
    }

    section('4c. mutation testing: every deliberately wrong version of the compiled rules must make the matrix FAIL (S2)');
    if (process.env.DATA_SPEC_FAST) info('4c skipped (DATA_SPEC_FAST is set: development runs only; the real probe never sets it)');
    else {
      const { runMutants } = require('../lib/data-spec/mutants');
      const score = [];
      for (const [name, make, tag] of [['club board', clubBoard, 'mc'], ['market', market, 'mm']]) {
        const r = await runMutants(env, make, { tag, otherSpec: make(`${tag}other`), log: () => {} });
        score.push(r);
        const eq = {}; r.equivalent.forEach((e) => { eq[e.why] = (eq[e.why] || 0) + 1; });
        info(`mutants (${name})`, `${r.killed}/${r.total} killed in ${r.seconds.toFixed(0)} s; sql ${JSON.stringify(r.byKind.sql || {})} spec ${JSON.stringify(r.byKind.spec || {})}; equivalent (proved, not scored) ${r.equivalent.length} ${JSON.stringify(eq)}, pair mutants killed ${r.pairsKilled}; not run ${r.invalid.length}`);
        info(`equivalent mutants (${name})`, r.equivalent.map((e) => `${e.why}: ${e.desc}`).join(' | ').slice(0, 900));
        if (r.invalid.length) info(`mutants not run (${name})`, r.invalid.join(' | ').slice(0, 380));
        check(r.survivors.length === 0, `${name}: every mutant is killed by the matrix (${r.killed}/${r.total})`, r.survivors.join(' | '));
        check(r.total >= 40, `${name}: the mutation suite is substantial (${r.total} mutants run)`);
      }
      const killed = score.reduce((a, r) => a + r.killed, 0); const total = score.reduce((a, r) => a + r.total, 0);
      check(killed === total, `mutation score ${killed}/${total} = ${(100 * killed / total).toFixed(1)} % (must be 100 %)`);
    }

    section('4d. content verification: every wrong version applied after a correct build must be reported by verify_app, and by the matrix where behaviour changes (N2)');
    if (process.env.DATA_SPEC_FAST) info('4d skipped (DATA_SPEC_FAST is set: development runs only)');
    else {
      const { runDdlMutants } = require('../lib/data-spec/ddl-mutants');
      let allTotal = 0; let allVerify = 0; let allBehav = 0; let allBehavKilled = 0;
      for (const [name, make, tag] of [['club board', clubBoard, 'dc'], ['market', market, 'dm']]) {
        const r = await runDdlMutants(env, make, { tag, otherSpec: make(`${tag}o`) });
        const rows = Object.entries(r.byClass).map(([c, v]) => `${c} verify ${v.verifyKilled}/${v.total}${v.behavioural ? ` matrix(behaviour) ${v.behaviouralMatrixKilled}/${v.behavioural}` : ''}${v.matrixKilled > v.behaviouralMatrixKilled ? ` matrix(other) ${v.matrixKilled - v.behaviouralMatrixKilled}` : ''}`);
        info(`ddl mutants (${name})`, rows.join(' | '));
        if (r.notRun.length) info(`ddl mutants not run (${name})`, r.notRun.join(' | ').slice(0, 300));
        const silent = r.results.filter((x) => !x.matrixKilled && x.behaviour === false).map((x) => `${x.cls}: ${x.reason}`);
        info(`ddl mutants the matrix rightly cannot see (${name}, behaviour unchanged, reason given)`, [...new Set(silent)].join(' | ').slice(0, 700));
        check(r.failures.length === 0, `${name}: every content mutant is reported by verify_app and every behaviour-changing one by the matrix`, r.failures.join(' | '));
        for (const v of Object.values(r.byClass)) { allTotal += v.total; allVerify += v.verifyKilled; allBehav += v.behavioural; allBehavKilled += v.behaviouralMatrixKilled; }
        check(Object.keys(r.byClass).length >= 18, `${name}: ${Object.keys(r.byClass).length} classes of weakening are covered`, Object.keys(r.byClass).join(','));
      }
      check(allVerify === allTotal, `content verification score ${allVerify}/${allTotal} (must be 100 %), matrix on behaviour-changing mutants ${allBehavKilled}/${allBehav}`);
    }

    // ========================================================================
    info('matrix totals', matrixTotals.map((m) => `${m.total} cells`).join(' + '));
    section('5. generated TypeScript');
    {
      const files = generateTypeScript(clubBoard());
      const again = generateTypeScript(clubBoard());
      check(JSON.stringify(files) === JSON.stringify(again), 'generation is deterministic');
      check(Object.keys(files).sort().join() === 'client.ts,db.ts,schema.ts', 'three files: schema.ts, db.ts, client.ts');
      check(!/club__/.test(files['schema.ts'] + files['db.ts'] + files['client.ts']), 'the physical table names never appear in the generated text (db.ts builds them from APP_PREFIX)');
      const good = `import { db, membership } from './db';
import type { PostsRow } from './schema';
export async function screen(): Promise<PostsRow[]> {
  const r = await db.posts.list({ order: { column: 'created_at', ascending: false }, limit: 20 });
  await db.posts.insert({ title: 't', body: 'b' });
  await db.posts.update('id', { title: 'new' });
  await db.comments.insert({ post_id: 'p', body: 'c' });
  await db.posts.remove('id');
  await membership.join({ code: 'x' });
  return r.data ?? [];
}
`;
      const t0 = Date.now();
      const tc = typecheck({ ...files, 'screen.ts': good });
      check(tc.ok, `generated files and a screen using them typecheck against app-template's tsconfig (tsc ${((Date.now() - t0) / 1000).toFixed(1)} s)`, tc.output);
      const badScreen = `import { db } from './db';
export async function screen() {
  await db.posts.insert({ titel: 't', body: 'b' });
  await db.nope.list();
  await db.posts.update('id', { author: 'someone' });
  await db.comments.insert({ body: 'no post id' });
}
`;
      const bad = typecheck({ ...files, 'screen.ts': badScreen });
      const lines = bad.output.split('\n').filter((l) => /error TS/.test(l));
      check(!bad.ok && lines.length === 4, 'a screen with a misspelled column, an unknown table, a server-set column and a missing field fails tsc with 4 errors', `${lines.length} errors`);
    }
  } catch (e) {
    console.error('SCRIPT ERROR', e);
    check(false, `script error: ${e.message}`);
  } finally {
    await env.stop();
    console.log(`\ncontainer removed: ${env.h.name}`);
    // the full run (mutation testing included) is the default and the only run that counts; DATA_SPEC_FAST=1 is for development and says so
    if (process.env.DATA_SPEC_FAST) info('NOT A FULL RUN', 'DATA_SPEC_FAST is set: sections 4c and 4d (mutation testing, content verification) were skipped');
    else info('FULL RUN', 'mutation testing and content verification included');
    process.exitCode = finish(started);
  }
})();
