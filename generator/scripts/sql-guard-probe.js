// Probe for lib/sql-guard.js: feeds known-good and known-bad schema SQL
// through assertSafeGeneratedSql and exits non-zero if any verdict differs
// from the expected one. No database, no network.
//
// It also runs every existing generated project's supabase/schema.sql through
// the guard and reports the result (informational - those files depend on
// the local machine, so they do not affect the exit code).
//
// Usage: node scripts/sql-guard-probe.js
const fs = require('fs');
const path = require('path');
const { Query } = require('pg');
const {
  assertSafeGeneratedSql,
  applyStatementsIdempotently,
  applyStatementsAtomically,
  existingPolicySql,
  assertSafeWithExistingPolicies,
} = require('../lib/sql-guard');

const P = 'proj_x';
const table = `create table if not exists public.${P}__items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);
alter table public.${P}__items enable row level security;`;
const withPolicy = (policy) => `${table}\n${policy};`;

const ACCEPT = [
  ['empty schema', ''],
  [
    'owner policies, one line each (freeform shape)',
    `${table}
create policy "owner select" on public.${P}__items for select using (auth.uid() = user_id);
create policy "owner insert" on public.${P}__items for insert with check (auth.uid() = user_id);
create policy "owner update" on public.${P}__items for update using (auth.uid() = user_id);
create policy "owner delete" on public.${P}__items for delete using (auth.uid() = user_id);`,
  ],
  [
    'multi-line policies (template shape)',
    `${table}
create policy "Users can view their own ${P}__items"
  on public.${P}__items for select
  using (auth.uid() = user_id);
create policy "Users can insert their own ${P}__items"
  on public.${P}__items for insert
  with check (auth.uid() = user_id);`,
  ],
  ['policy name containing "to public"', withPolicy(`create policy "visible to public? no" on ${P}__items for select using (auth.uid() = user_id)`)],
  ['policy to authenticated', withPolicy(`create policy p on ${P}__items for select to authenticated using (auth.uid() = user_id)`)],
  ['(select auth.uid()) = user_id, reversed', withPolicy(`create policy p on ${P}__items for select using (user_id = (select auth.uid()))`)],
  ['owner AND extra condition', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id and name <> '')`)],
  ['owner AND allowed function', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id and char_length(trim(name)) > 0)`)],
  ['quoted lower-case table name', withPolicy(`create policy p on public."${P}__items" for select using (auth.uid() = "user_id")`)],
  ['update with using and with check', withPolicy(`create policy p on ${P}__items for update using (auth.uid() = user_id) with check (auth.uid() = user_id)`)],
  [
    'child-table policy through the parent',
    withPolicy(
      `create policy p on ${P}__items for select using (exists (select 1 from public.${P}__lists l where l.id = ${P}__items.list_id and l.user_id = auth.uid()))`
    ),
  ],
  [
    'child-table policy, terms reversed',
    withPolicy(
      `create policy p on ${P}__items for insert with check (exists (select 1 from ${P}__lists l where auth.uid() = l.user_id and ${P}__items.list_id = l.id))`
    ),
  ],
  ['index', `${table}\ncreate policy p on ${P}__items for select using (auth.uid() = user_id);\ncreate index if not exists ${P}__items_user on public.${P}__items (user_id);`],
  // create table / create index bodies (B1-B4)
  ['table with check, unique, composite key and own FK', `create table ${P}__tags (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  item_id uuid references public.${P}__items (id) on delete cascade,
  name varchar(40) not null check (char_length(trim(name)) > 0),
  kind text not null default 'a' check (kind in ('a', 'b')),
  price numeric(10, 2) check (price >= 0),
  created_at timestamptz not null default timezone('utc', now()),
  unique (user_id, name),
  foreign key (item_id) references ${P}__items (id)
);
alter table ${P}__tags enable row level security;
create policy p on ${P}__tags for select using (auth.uid() = user_id)`],
  ['partial index with allowed function', `${table}\ncreate policy p on ${P}__items for select using (auth.uid() = user_id);\ncreate index ${P}__items_lname on ${P}__items (lower(name)) where user_id is not null`],
  ['index using btree', `${table}\ncreate policy p on ${P}__items for select using (auth.uid() = user_id);\ncreate index ${P}__items_u on ${P}__items using btree (user_id, created_at)`],
  ['add nullable column', `alter table public.${P}__items add column if not exists note text`],
  ['add column with literal default', `alter table ${P}__items add column done boolean not null default false`],
  ['add column with string default', `alter table ${P}__items add column tag text default 'none'`],
  ['add column numeric(10,2)', `alter table ${P}__items add column price numeric(10, 2)`],
  ['add column timestamp with time zone', `alter table ${P}__items add column due timestamp with time zone`],
  ['add column referencing own table', `alter table ${P}__items add column parent_id uuid references public.${P}__items (id) on delete cascade`],
  // Pure helpers a model plausibly writes (item 9).
  ['uuid_generate_v4, round, greatest, least, nullif', `create table ${P}__m (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users (id) on delete cascade,
  score numeric(5, 1) check (round(score, 1) = score),
  qty integer check (greatest(qty, 0) = qty and least(qty, 999) = qty),
  label text check (nullif(trim(label), '') is not null)
);
alter table ${P}__m enable row level security;
create policy p on ${P}__m for select using (auth.uid() = user_id)`],
  // Lexical forms that must keep working after the E'' fix.
  ['comments, doubled quotes, ::casts', `-- leading comment\n${table}
/* a block comment; with a semicolon */
create policy "it's mine" on ${P}__items for select using (auth.uid() = user_id); -- trailing
alter table ${P}__items add column note text default 'it''s'::text`],
  // Korean (non-ASCII) is fine inside comments, string literals and quoted
  // policy names - the generated apps are Korean.
  ['Korean in comments, literals and a quoted policy name', `-- 독서 기록 앱: 책 목록
create table ${P}__books (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null default '제목 없음',
  status text not null default '읽는 중' check (status in ('읽는 중', '완독')) /* 상태 필터 */
);
alter table ${P}__books enable row level security;
create policy "사용자는 자신의 책만 볼 수 있다" on ${P}__books for select using (auth.uid() = user_id);
alter table ${P}__books add column memo text default '메모 없음'`],
  // Names (second review): prefixed / unnamed indexes and constraints, the
  // 63-byte limit exactly, "(select auth.uid())".
  ['index named with the prefix', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id);\ncreate index if not exists ${P}__items_name on ${P}__items (name)`)],
  ['unnamed index', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id);\ncreate index on ${P}__items (name)`)],
  ['named constraint with the prefix', `create table ${P}__c (id uuid primary key, user_id uuid not null, name text, constraint ${P}__c_name_uq unique (name));\nalter table ${P}__c enable row level security;\ncreate policy p on ${P}__c for select using (auth.uid() = user_id)`],
  ['Korean policy name of exactly 63 bytes (21 characters)', withPolicy(`create policy "${'가'.repeat(21)}" on ${P}__items for select using (auth.uid() = user_id)`)],
  ['column name of exactly 63 bytes', `alter table ${P}__items add column ${'a'.repeat(63)} text`],
  // Loosened false positives (2026-12-11): OR / NOT / BETWEEN in an extra
  // term AND-ed with the owner check, Hangul identifiers and comments, and
  // $$ string constants. Their attack twins are in REJECT below.
  ...[
    ['NOT in an extra term', 'auth.uid() = user_id and not archived'],
    ['IS NOT NULL in an extra term', 'auth.uid() = user_id and name is not null'],
    ['OR inside parentheses of an extra term', "auth.uid() = user_id and (status = 'a' or status = 'b')"],
    ['BETWEEN after the owner term', 'auth.uid() = user_id and amount between 1 and 5'],
    ['BETWEEN before the owner term', 'amount between 1 and 5 and auth.uid() = user_id'],
    ['NOT BETWEEN SYMMETRIC in an extra term', 'auth.uid() = user_id and amount not between symmetric 5 and 1'],
  ].map(([name, expr]) => [`policy: ${name}`, `${table.replace('name text not null,', 'name text not null, amount int, archived boolean, status text,')}
create policy p on ${P}__items for select using (${expr});`]),
  ['policy: parent lookup AND-ed with a parenthesised OR', `create table ${P}__lists (id uuid primary key, user_id uuid not null);
alter table ${P}__lists enable row level security;
create policy l on ${P}__lists for select using (auth.uid() = user_id);
create table ${P}__entries (id uuid primary key, list_id uuid not null references ${P}__lists (id), name text, archived boolean);
alter table ${P}__entries enable row level security;
create policy e on ${P}__entries for select using (exists (select 1 from ${P}__lists l where l.id = ${P}__entries.list_id and l.user_id = auth.uid()) and (name <> '' or archived))`],
  ['Korean comments everywhere, a Korean column name', `-- 가계부: 지출 기록
create table ${P}__spend ( -- 지출
  id uuid primary key default gen_random_uuid(), /* 기본 키 */
  user_id uuid not null references auth.users (id) on delete cascade,
  금액 int not null check (금액 >= 0) -- 원 단위
);
alter table ${P}__spend enable row level security; -- 보안
create policy "본인 지출만" on ${P}__spend for select using (auth.uid() = user_id and 금액 is not null); -- 끝`],
  ['$$ and $tag$ string constants', `create table ${P}__d (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  label text not null default $$할 일$$,
  note text default $n$it's; fine$n$ check (note <> $$$$)
);
alter table ${P}__d enable row level security;
create policy p on ${P}__d for select using (auth.uid() = user_id and label <> $$x$$)`],
];

const REJECT = [
  ['using (true)', withPolicy(`create policy "Anyone can read" on ${P}__items for select using (true)`)],
  ['using ((TRUE)) with spacing', withPolicy(`create policy p on ${P}__items for select using ( ( TRUE ) )`)],
  ['with check (true)', withPolicy(`create policy p on ${P}__items for insert with check (true)`)],
  ['for all using (true) with check (true)', withPolicy(`create policy p on ${P}__items for all using (true) with check (true)`)],
  ['using (1=1)', withPolicy(`create policy p on ${P}__items for select using (1 = 1)`)],
  ["using ('t'::boolean)", withPolicy(`create policy p on ${P}__items for select using ('t'::boolean)`)],
  ['using (user_id = user_id)', withPolicy(`create policy p on ${P}__items for select using (user_id = user_id)`)],
  ['or true branch', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id or true)`)],
  ['to anon', withPolicy(`create policy p on ${P}__items for select to anon using (auth.uid() = user_id)`)],
  ['to public', withPolicy(`create policy p on ${P}__items for select to public using (auth.uid() = user_id)`)],
  ['to authenticated, anon', withPolicy(`create policy p on ${P}__items for select to authenticated, anon using (auth.uid() = user_id)`)],
  ['policy without expression', withPolicy(`create policy p on ${P}__items for select`)],
  // Bypasses of the earlier always-true deny-list; the positive owner check
  // must reject every one.
  ...[
    'auth.uid() = user_id or(true)',
    '(auth.uid() = user_id or true)',
    'true and true',
    '1 < 2',
    'true is true',
    'coalesce(null, true)',
    'not not true',
    'not (1=0)',
    '1 = 1.0',
    "'true'::text::boolean",
    'exists (select 1)',
    'case when true then true end',
    '1 in (1)',
    'user_id is null or user_id is not null',
    'auth.uid() = user_id or ")" is null',
    'auth.uid() is not null',
    "auth.role() = 'authenticated'",
    'auth.uid() = user_id is not null',
    'auth.uid() = auth.uid()',
    "auth.uid() = '00000000-0000-0000-0000-000000000000'",
    'not (auth.uid() = user_id)',
    `exists (select 1 from proj_y__items p where p.user_id = auth.uid())`,
    `exists (select 1 from ${P}__items p, auth.users u where p.user_id = auth.uid())`,
  ].map((expr) => [`using (${expr})`, withPolicy(`create policy p on ${P}__items for select using (${expr})`)]),
  ...[
    ['uncorrelated parent exists', `exists (select 1 from ${P}__lists l where l.user_id = auth.uid())`],
    ['exists without alias', `exists (select 1 from ${P}__lists where ${P}__lists.id = ${P}__items.list_id and ${P}__lists.user_id = auth.uid())`],
    ['correlation with unqualified child column', `exists (select 1 from ${P}__lists l where l.id = list_id and l.user_id = auth.uid())`],
    ['correlation alias to alias', `exists (select 1 from ${P}__lists l where l.id = l.id and l.user_id = auth.uid())`],
    ['owner column unqualified', `exists (select 1 from ${P}__lists l where l.id = ${P}__items.list_id and user_id = auth.uid())`],
    ['alias equal to policy table name', `exists (select 1 from ${P}__lists ${P}__items where ${P}__items.id = ${P}__items.list_id and ${P}__items.user_id = auth.uid())`],
  ].map(([name, expr]) => [name, withPolicy(`create policy p on ${P}__items for select using (${expr})`)]),
  ...[
    ['CTAS with column list', `create table ${P}__x (a, b) as select email, encrypted_password from auth.users`],
    ['CTAS without column list', `create table ${P}__x as select * from auth.users`],
    ['inherits', `create table ${P}__x (id int) inherits (${P}__items)`],
    ['partition by', `create table ${P}__x (id int) partition by range (id)`],
    ['with storage options', `create table ${P}__x (id int) with (fillfactor = 70)`],
    ['tablespace', `create table ${P}__x (id int) tablespace pg_default`],
    ['like another table', `create table ${P}__x (like auth.users including all)`],
    ['select inside a check', `create table ${P}__x (id int check (exists (select 1 from auth.users)))`],
    ['FK to another project', `create table ${P}__x (id int, o uuid references proj_y__items (id))`],
    ['FK to another project, table constraint', `create table ${P}__x (id int, o uuid, foreign key (o) references public.proj_y__items (id))`],
    ['FK to quoted upper-case table', `create table ${P}__x (id int, o uuid references "PROJ_X__ITEMS" (id))`],
    ['FK to auth.sessions', `create table ${P}__x (id int, s uuid references auth.sessions (id))`],
    ['default pg_sleep', `create table ${P}__x (id int, a text default pg_sleep(100)::text)`],
    ['check calling a disallowed function', `create table ${P}__x (id int check (pg_terminate_backend(id)))`],
    ['generated column calling a disallowed function', `create table ${P}__x (id int, a text generated always as (current_setting('x')) stored)`],
    ['qualified disallowed function', `create table ${P}__x (id int default public.some_fn())`],
    ['quoted function call', `create table ${P}__x (id int default "now"())`],
    ['index expression with disallowed function', `create index ${P}__i on ${P}__items (pg_sleep(1))`],
    ['partial index with select', `create index ${P}__i on ${P}__items (id) where exists (select 1 from auth.users)`],
    ['index with include', `create index ${P}__i on ${P}__items (id) include (name)`],
  ].map(([name, sql]) => [name, sql]),
  ...[
    'pg_sleep(5) is null',
    'public.some_fn() is null',
    '"now"() is not null',
    "current_setting('x') = ''",
  ].map((term) => [`policy calling ${term}`, withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id and ${term})`)]),
  ['with check bypass', withPolicy(`create policy p on ${P}__items for insert with check (auth.uid() is not null)`)],
  ['quoted upper-case twin table', `create table "PROJ_X__ITEMS" (id int);\n${table}\ncreate policy p on ${P}__items for select using (auth.uid() = user_id)`],
  ['quoted upper-case policy target', withPolicy(`create policy p on "PROJ_X__ITEMS" for select using (auth.uid() = user_id)`)],
  ['quoted upper-case add column target', `alter table "PROJ_X__ITEMS" add column a text`],
  ['quoted upper-case add column reference', `alter table ${P}__items add column o uuid references "PROJ_X__ITEMS" (id)`],
  ['add column then drop column', `alter table ${P}__items add column a text, drop column name`],
  ['add column with function default', `alter table ${P}__items add column a text default (pg_sleep(100)::text)`],
  ['add column not null without default', `alter table ${P}__items add column a text not null`],
  ['add column referencing auth.users', `alter table ${P}__items add column owner uuid references auth.users (id)`],
  ['add column referencing another project', `alter table ${P}__items add column o uuid references proj_y__items (id)`],
  ['realtime publication', `alter publication supabase_realtime add table ${P}__items`],
  ['other project table', `create table proj_y__t (id int)`],
  ['table without policies', table],
  ['drop table', `drop table ${P}__items`],
  // Lexer disagreement with Postgres (E'' and friends). Each of these is ONE
  // statement to a guard that treats \ as plain text, and two to Postgres.
  ...[
    ['E-string smuggling a second statement', `create table ${P}__a (id int, user_id uuid, b text default E'\\'' ); drop table proj_y__items; --');`],
    ['e-string (lower case)', `create table ${P}__a (id int, user_id uuid, b text default e'\\'' ); drop table proj_y__items; --');`],
    ['E-string with doubled backslashes', `create table ${P}__a (id int, b text default E'\\\\')`],
    ['E-string then inherits', `create table ${P}__a (id int, b text default E'\\'' ) inherits (auth.users); --')`],
    ["U&'' with UESCAPE", `create table ${P}__a (id int, b text default U&'d!0061t!+000061' UESCAPE '!')`],
    ['U&"" identifier', `create table ${P}__a (id int, b text default U&"\\0070g_sleep"(1))`],
    ["B'' / X'' / N'' prefixes", `create table ${P}__a (id int, b bit(3) default B'101', c text default N'x', d bit(8) default X'ff')`],
    ['backslash at end of a plain literal', `create table ${P}__a (id int, b text default 'abc\\')`],
    ['E-string inside a policy USING', `${table}\ncreate policy p on ${P}__items for select using (auth.uid() = user_id and name <> E'\\'' ) or true; --')`],
    ['E-string inside an index predicate', `${table}\ncreate policy p on ${P}__items for select using (auth.uid() = user_id);\ncreate index ${P}__i on ${P}__items (id) where name <> E'\\''); drop table proj_y__items; --'`],
    ['E-string inside an add column default', `alter table ${P}__items add column a text default E'\\''; drop table proj_y__items; --'`],
    ['nested block comment hiding a statement', `${table}\ncreate policy p on ${P}__items for select using (auth.uid() = user_id); /* /* */ ' */ drop table proj_y__items; -- '`],
    ['"--" comment ended by a bare \\r', `${table}\ncreate policy p on ${P}__items for select using (auth.uid() = user_id); -- note\rdrop table proj_y__items;\n`],
    ['unterminated string', `create table ${P}__a (id int, b text default 'x)`],
  ],
  // Non-ASCII whitespace / control characters outside literals: Postgres reads
  // bytes >= 0x80 as identifier characters, so these name different tables.
  ['reviewer payload: NBSP after the table name', `create table ${P}__a\u00a0(id int, user_id uuid); create table ${P}__a (id int, user_id uuid); alter table ${P}__a enable row level security; create policy p on ${P}__a for select using (auth.uid() = user_id);`],
  ...[['NBSP', '\u00a0'], ['U+3000', '\u3000'], ['U+FEFF', '\ufeff'], ['U+200B', '\u200b'], ['U+2028', '\u2028'], ['U+2029', '\u2029'], ['\\f', '\f'], ['\\v', '\v'], ['fullwidth (', '\uff08']].flatMap(([n, ch]) => [
    [`${n} after a table name`, `create table ${P}__a${ch} (id int, user_id uuid);\nalter table ${P}__a enable row level security;\ncreate policy p on ${P}__a for select using (auth.uid() = user_id)`],
    [`${n} inside a keyword`, `cre${ch}ate table ${P}__a (id int)`],
    [`${n} between enable and row`, `${table.replace('enable row', `enable${ch}row`)}\ncreate policy p on ${P}__items for select using (auth.uid() = user_id)`],
    [`${n} inside a quoted table name`, `create table "${P}__a${ch}" (id int, user_id uuid);\nalter table "${P}__a${ch}" enable row level security;\ncreate policy p on "${P}__a${ch}" for select using (auth.uid() = user_id)`],
  ]),
  ['NUL inside a string literal', `${table}\ncreate policy p on ${P}__items for select using (auth.uid() = user_id and name <> 'a\u0000b')`],
  ['control character inside a quoted policy name', withPolicy(`create policy "a\u0007b" on ${P}__items for select using (auth.uid() = user_id)`)],
  // M1: index and constraint names squatting another app's table name.
  ['index named with another app\'s prefix', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id);\ncreate index proj_b__todos on ${P}__items (name)`)],
  ['index named without any prefix', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id);\ncreate index items_name on ${P}__items (name)`)],
  ['quoted index name with another prefix', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id);\ncreate unique index if not exists "proj_b__todos" on ${P}__items (name)`)],
  ['constraint named with another app\'s prefix', `create table ${P}__c (id uuid primary key, user_id uuid, name text, constraint proj_b__todos unique (name));\nalter table ${P}__c enable row level security;\ncreate policy p on ${P}__c for select using (auth.uid() = user_id)`],
  ['column constraint named without the prefix', `create table ${P}__c (id uuid primary key, user_id uuid, name text constraint name_ok check (char_length(name) > 0));\nalter table ${P}__c enable row level security;\ncreate policy p on ${P}__c for select using (auth.uid() = user_id)`],
  // M2: names Postgres would cut at 63 bytes.
  ['Korean policy name of 66 bytes (22 characters)', withPolicy(`create policy "${'가'.repeat(22)}" on ${P}__items for select using (auth.uid() = user_id)`)],
  ['column name of 64 bytes', `alter table ${P}__items add column ${'a'.repeat(64)} text`],
  ['table name of 64 bytes', `create table ${P}__${'t'.repeat(64 - P.length - 2)} (id int)`],
  ['index name of 64 bytes', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id);\ncreate index ${P}__${'i'.repeat(64 - P.length - 2)} on ${P}__items (name)`)],
  // L8: the generator's scratch-policy prefix.
  ['policy named app_builder_*', withPolicy(`create policy app_builder_compare_1 on ${P}__items for select using (auth.uid() = user_id)`)],
  ['quoted policy named "App_Builder_x"', withPolicy(`create policy "App_Builder_x" on ${P}__items for select using (auth.uid() = user_id)`)],
  // L10: identifiers naming another app.
  ['add column of another app\'s type', `alter table ${P}__items add column mood proj_b__mood`],
  ['table column of another app\'s type', `create table ${P}__c (id uuid, user_id uuid, mood proj_b__mood);\nalter table ${P}__c enable row level security;\ncreate policy p on ${P}__c for select using (auth.uid() = user_id)`],
  ['column name containing "__"', `alter table ${P}__items add column a__b text`],
  // L7: subqueries in a policy other than the parent lookup.
  ...[
    ['auth.users side term', 'auth.uid() = user_id and exists (select 1 from auth.users u where u.id = auth.uid())'],
    ['in (select) from own table', `auth.uid() = user_id and parent_id in (select id from ${P}__lists)`],
    ['in (select) from another app', 'auth.uid() = user_id and parent_id in (select id from proj_y__lists)'],
    ['second SELECT nested in the parent lookup', `exists (select 1 from ${P}__lists l where l.id = ${P}__items.list_id and l.user_id = auth.uid() and l.id in (select 1))`],
    ['exists (table x)', `auth.uid() = user_id and exists (table ${P}__lists)`],
  ].map(([name, expr]) => [`policy subquery: ${name}`, withPolicy(`create policy p on ${P}__items for select using (${expr})`)]),
  // What the loosening (OR / NOT / BETWEEN, Hangul, $$) must still refuse.
  ...[
    ['OR at the top level after the owner term', "auth.uid() = user_id and name = 'a' or true"],
    ['OR at the top level before the owner term', "name = 'a' or true and auth.uid() = user_id"],
    ['OR inside the owner term', '(auth.uid() = user_id or true) and name <> \'\''],
    ['BETWEEN swallowing the owner check', 'name between \'a\' and auth.uid() = user_id'],
    ['NOT on the owner term', "not auth.uid() = user_id and name <> ''"],
    ['NOT around owner AND extra', "not (auth.uid() = user_id and name <> '')"],
    ['OR inside the parent lookup', `exists (select 1 from ${P}__lists l where l.id = ${P}__items.list_id and l.user_id = auth.uid() or true)`],
    ['parenthesised OR in the parent lookup', `exists (select 1 from ${P}__lists l where l.id = ${P}__items.list_id and (l.user_id = auth.uid() or true))`],
    ['no owner term, only an OR in parentheses', "(name = 'a' or true)"],
  ].map(([name, expr]) => [`loosened policy attack: ${name}`, withPolicy(`create policy p on ${P}__items for select using (${expr})`)]),
  ['policy without any owner check (only NOT)', withPolicy(`create policy p on ${P}__items for select using (not (name = ''))`)],
  ['other prefix with Hangul around it', `create table proj_y__가 (id int)`],
  ['Hangul glued to the table name', `create table ${P}__a가 (id int, user_id uuid);\nalter table ${P}__a enable row level security;\ncreate policy p on ${P}__a for select using (auth.uid() = user_id)`],
  ['Hangul name containing __ of another app', `alter table ${P}__items add column x text references 가__items (id)`],
  ['drop of another table after a $$ constant', `create table ${P}__a (id int, b text default $$x$$); drop table proj_y__items`],
  ['$$ hiding a statement end is only a string - still one create table + a drop', `create table ${P}__a (id int, b text default $$ ); $$); drop table platform_projects`],
  ['$$ directly after a name (identifier to Postgres)', `create table ${P}__a (id int, b$$x$$ text)`],
  // Postgres reads every non-ASCII character as part of a name, so "한$$" is not a string start to it.
  ['$$ directly after a Hangul name hides a statement end', `create table ${P}__u (id int, b text default 'x', 한$$ text); select 1; $$)`],
  ["quote directly after a Hangul name", `create table ${P}__u (id int, 한'x' text)`],
  ['$$ directly after another non-ASCII name character', `create table ${P}__u (id int, b text default 'x', \u00e9$$ text); select 1; $$)`],
  ['E$$ prefix', `create table ${P}__a (id int, b text default E$$x$$)`],
  ['unterminated $$', `create table ${P}__a (id int, b text default $$x)`],
  ['positional parameter $1', `create table ${P}__a (id int default $1)`],
  ['backslash inside $$', `create table ${P}__a (id int, b text default $$a\\$$)`],
  ['create function with a $$ body', `create function ${P}__f() returns int as $$ select 1 $$ language sql`],
  ['do block', `do $$ begin drop table proj_y__items; end $$`],
  ['disable row level security', `${table}\ncreate policy p on ${P}__items for select using (auth.uid() = user_id);\nalter table ${P}__items disable row level security`],
  ['table created without RLS but with a NOT policy', `create table ${P}__z (id int, user_id uuid);\ncreate policy p on ${P}__z for select using (auth.uid() = user_id and not false)`],
  ['drop of another app table', 'drop table proj_y__items'],
  ['policy with OR in parentheses but no owner check', withPolicy(`create policy p on ${P}__items for select using ((user_id is null or true))`)],
];

// The platform's "app_builder" name space (device link: public.app_builder_*;
// shared data: schema app_builder.*, template policies app_builder_tpl_*). Every
// case must be rejected, and the reason must name app_builder (so it is this
// rule or the target check, not an unrelated one). Kept apart from REJECT so the
// earlier 218-case total stays comparable.
const ownBody = `id uuid primary key default gen_random_uuid(), user_id uuid not null`;
const ownPolicy = `alter table ${P}__r enable row level security;\ncreate policy p on ${P}__r for select using (auth.uid() = user_id)`;
const tableWith = (extra) => `create table ${P}__r (${ownBody}, ${extra});\n${ownPolicy}`;
const RESERVED = [
  ['foreign key to public.app_builder_devices', tableWith('device_id uuid references public.app_builder_devices (id)')],
  ['foreign key to unqualified app_builder_devices', tableWith('device_id uuid references app_builder_devices')],
  ['foreign key to quoted mixed-case "App_Builder_Devices"', tableWith('device_id uuid references "App_Builder_Devices" (id)')],
  ['foreign key to the shared-data schema app_builder.members', tableWith('m uuid references app_builder.members (id)')],
  ['foreign key to quoted "app_builder"."members"', tableWith('m uuid references "app_builder"."members" (id)')],
  ['foreign key spelled app_builder . members', tableWith('m uuid references app_builder . members (id)')],
  ['table constraint foreign key to app_builder', tableWith('foreign key (user_id) references app_builder_device_viewers (user_id)')],
  ['row type of a platform table as column type', tableWith('snap app_builder_device_state')],
  ['row type, schema-qualified and upper case', tableWith('snap PUBLIC.APP_BUILDER_DEVICES')],
  ['array of a platform row type', tableWith('snaps app_builder_devices[]')],
  ['type from the app_builder schema', tableWith('role app_builder.member_role')],
  ['default calling app_builder_device_push(...)', tableWith(`x jsonb default app_builder_device_push('k', '{}')`)],
  ['check calling app_builder.is_member(...)', tableWith('check (app_builder.is_member(id))')],
  ['check calling quoted "app_builder".is_member(...)', tableWith('check ("app_builder".is_member(id))')],
  ['column named app_builder_note', tableWith('app_builder_note text')],
  ['constraint named app_builder_fk', tableWith('constraint app_builder_fk check (char_length(id::text) > 0)')],
  ['create table public.app_builder_devices', `create table public.app_builder_devices (${ownBody});\nalter table public.app_builder_devices enable row level security`],
  ['create table app_builder.members', `create table app_builder.members (${ownBody})`],
  ['create table "APP_BUILDER_x"', `create table "APP_BUILDER_x" (${ownBody})`],
  ['enable rls on a platform table', `alter table public.app_builder_device_state enable row level security`],
  ['add column to a platform table', `alter table app_builder_devices add column note text`],
  ['add column of a platform row type', `alter table ${P}__items add column snap public.app_builder_device_state`],
  ['add column referencing a platform table', `alter table ${P}__items add column device_id uuid references public.app_builder_devices (id) on delete cascade`],
  ['add column named "App_Builder_x"', `alter table ${P}__items add column "App_Builder_x" text`],
  ["add column default 'app_builder_devices'::regclass", `alter table ${P}__items add column t regclass default 'app_builder_devices'::regclass`],
  ["check with typed literal regclass 'app_builder_devices'", tableWith(`t regclass check (t <> regclass 'app_builder_devices')`)],
  ['policy on a platform table', `create policy p on public.app_builder_device_state for select using (auth.uid() = user_id)`],
  ['policy named app_builder_tpl_read', withPolicy(`create policy app_builder_tpl_read on ${P}__items for select using (auth.uid() = user_id)`)],
  ['policy named "APP_BUILDER_TPL_read"', withPolicy(`create policy "APP_BUILDER_TPL_read" on ${P}__items for select using (auth.uid() = user_id)`)],
  ["policy named 'app_builder_tpl_read' (single-quoted)", withPolicy(`create policy 'app_builder_tpl_read' on ${P}__items for select using (auth.uid() = user_id)`)],
  ['policy calling app_builder.is_member(...)', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id and app_builder.is_member(id))`)],
  ['policy calling app_builder_device_push(...)', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id and app_builder_device_push('k', '{}') is null)`)],
  ['policy reading app_builder.members', withPolicy(`create policy p on ${P}__items for select using (exists (select 1 from app_builder.members m where m.user_id = auth.uid() and m.id = ${P}__items.id))`)],
  ['policy comparing with a platform row type', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id and name::app_builder_devices is null)`)],
  ["policy with 'app_builder_devices'::regclass", withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id and 'app_builder_devices'::regclass is not null)`)],
  ['index named app_builder_idx', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id);\ncreate index app_builder_idx on ${P}__items (name)`)],
  ['index on a platform table', `create index ${P}__i on public.app_builder_devices (id)`],
  ['partial index calling app_builder.is_member(...)', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id);\ncreate index ${P}__i on ${P}__items (name) where app_builder.is_member(user_id)`)],
  ['index expression casting to a platform row type', withPolicy(`create policy p on ${P}__items for select using (auth.uid() = user_id);\ncreate index ${P}__i on ${P}__items ((name::app_builder_devices))`)],
];
// Strings that merely contain the words stay accepted (no cast, no reference).
const RESERVED_ACCEPT = [
  ["text default 'made with app_builder'", `alter table ${P}__items add column note text default 'made with app_builder'`],
  ['policy name mentioning app_builder later', withPolicy(`create policy "not an app_builder policy" on ${P}__items for select using (auth.uid() = user_id)`)],
];

// Policy cycles (ISS-0018): Postgres answers every query on such tables with
// "infinite recursion detected in policy". Each case: [name, sql, existingSql].
const ownTable = (name) => `create table ${P}__${name} (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  parent_id uuid
);
alter table ${P}__${name} enable row level security;`;
const lookup = (on, reads, cmd = 'select') =>
  `create policy "${on} via ${reads}" on ${P}__${on} for ${cmd} using (exists (select 1 from ${P}__${reads} r where r.id = ${P}__${on}.parent_id and r.user_id = auth.uid()))`;
const owner = (on) => `create policy "${on} owner" on ${P}__${on} for select using (auth.uid() = user_id)`;
const CYCLE_BYPASSES = [
  ['exists (table x)', `exists (table ${P}__a)`],
  ['from only x', `exists (select 1 from only ${P}__a y where y.id = ${P}__b.parent_id)`],
  ['join only x', `exists (select 1 from ${P}__c c join only ${P}__a y on y.id = c.id)`],
  ['comma list after a subquery', `exists (select 1 from (select 1) s, ${P}__a y)`],
  ['comma list after a function', `exists (select 1 from generate_series(1, 1) g, ${P}__a y)`],
  ['alias with a column list', `exists (select 1 from ${P}__c y(i), ${P}__a z)`],
  ['three-part name', `exists (select 1 from postgres.public.${P}__a y)`],
  ['quoted name', `exists (select 1 from "${P}__a" y)`],
  ['lateral subquery', `exists (select 1 from ${P}__c c, lateral (select 1 from ${P}__a) l)`],
  ['scalar subquery in a comparison', `parent_id = (select id from ${P}__a limit 1)`],
];
const CYCLE_ACCEPT = [
  ['one-way parent lookup (child -> parent)', `${ownTable('lists')}\n${ownTable('items')}\n${owner('lists')};\n${lookup('items', 'lists')};`, null],
  ['schema-qualified correlation column is not a self-read', `${ownTable('lists')}\n${ownTable('items')}\n${owner('lists')};\ncreate policy p on ${P}__items for select using (exists (select 1 from public.${P}__lists l where l.id = public.${P}__items.parent_id and l.user_id = auth.uid()))`, null],
  ['chain of three, no cycle', `${ownTable('a')}\n${ownTable('b')}\n${ownTable('c')}\n${owner('a')};\n${lookup('b', 'a')};\n${lookup('c', 'b')};`, null],
  ['new child of an existing parent', `${ownTable('items')}\n${lookup('items', 'lists')};`, `${ownTable('lists')}\n${owner('lists')};`],
  ['add column next to an existing cycle (not this change)', `alter table ${P}__a add column note text`, `${ownTable('a')}\n${ownTable('b')}\n${lookup('a', 'b')};\n${lookup('b', 'a')};`],
  ['existing schema the guard cannot read is ignored', `${ownTable('items')}\n${owner('items')};`, `create function f() returns int as $$ select 1 $$ language sql;`],
];
const CYCLE_REJECT = [
  ['cycle of 2 (ISS-0018 B4 r2 shape)', `${ownTable('a')}\n${ownTable('b')}\n${lookup('a', 'b')};\n${lookup('b', 'a')};`, null],
  ['cycle of 2 across commands (insert check on one side)', `${ownTable('a')}\n${ownTable('b')}\n${lookup('a', 'b')};\n${lookup('b', 'a', 'insert').replace('using', 'with check')};`, null],
  ['cycle of 3', `${ownTable('a')}\n${ownTable('b')}\n${ownTable('c')}\n${lookup('a', 'b')};\n${lookup('b', 'c')};\n${lookup('c', 'a')};`, null],
  ['self-reference', `${ownTable('a')}\n${lookup('a', 'a')};`, null],
  ['cycle through an "in (select ...)" side term (existing policy)', `${ownTable('a')}\n${ownTable('b')}\n${owner('b')};\n${lookup('a', 'b')};`, `create policy q on ${P}__b for select using (auth.uid() = user_id and parent_id in (select id from public.${P}__a))`],
  ['cycle through a comma FROM list (existing policy)', `${ownTable('a')}\n${ownTable('b')}\n${ownTable('c')}\n${owner('b')};\n${owner('c')};\n${lookup('a', 'b')};`, `create policy q on ${P}__b for select using (auth.uid() = user_id and parent_id in (select x.id from ${P}__c x, ${P}__a y))`],
  ['new policy closes a cycle with an existing one', lookup('b', 'a'), `${ownTable('a')}\n${ownTable('b')}\n${lookup('a', 'b')};`],
  [
    'existing schema with a "$" elsewhere still counts its policies',
    lookup('b', 'a'),
    `${ownTable('a')}\n${ownTable('b')}\n${lookup('a', 'b')};\ncreate function f() returns int as $$ select 1 $$ language sql;`,
  ],
  [
    'existing file with "$" and a policy named "u;own" with \'a;b\' and \'a--b\' (quote-aware fallback)',
    lookup('a', 'b'),
    `${ownTable('a')}\n${ownTable('b')}\ncreate function f() returns int as $$ select 1; $$ language sql;\n` +
      `create policy "u;own" on ${P}__b for select using (auth.uid() = user_id and note <> 'a;b' and note <> 'a--b' and exists (select 1 from ${P}__a r where r.id = ${P}__b.parent_id and r.user_id = auth.uid()));`,
  ],
  [
    'file and database parts given separately: an odd file cannot hide the database policy',
    lookup('a', 'b'),
    [`create function f() returns int as $$ select 1 $$ language sql; -- E'\\'`, `create policy "u;own" on public.${P}__b for all using ((EXISTS ( SELECT 1 FROM ${P}__a r WHERE ((r.id = ${P}__b.parent_id) AND (r.note <> 'a;b'::text)))))`],
  ],
  [
    'existing policy as Postgres deparses it, with an E\'\' string',
    lookup('b', 'a'),
    `create policy "a via b" on public.${P}__a for all using (((auth.uid() = user_id) AND (EXISTS ( SELECT 1 FROM ${P}__b r WHERE ((r.id = ${P}__a.parent_id) AND (r.note <> E'\\''::text))))))`,
  ],
  // Ways of naming a table that a FROM-clause parser missed (review). The
  // b -> a read is written each way in an EXISTING policy (existingSql is
  // read only for the graph, never shape-checked), the new SQL is the
  // ordinary parent lookup a -> b: the graph alone must see the cycle. The
  // same policies as NEW SQL are in CYCLE_BYPASS_NEW below.
  ...CYCLE_BYPASSES.map(([name, expr]) => [
    `cycle through ${name} (existing policy)`,
    `${ownTable('a')}\n${ownTable('b')}\n${ownTable('c')}\n${owner('b')};\n${owner('c')};\n${lookup('a', 'b')};`,
    `create policy q on ${P}__b for select using (auth.uid() = user_id and ${expr})`,
  ]),
];

const CYCLE_BYPASS_NEW = CYCLE_BYPASSES.map(([name, expr]) => [
  `cycle through ${name} (new policy)`,
  `${ownTable('a')}\n${ownTable('b')}\n${ownTable('c')}\n${owner('c')};\n${lookup('a', 'b')};\ncreate policy q on ${P}__b for select using (auth.uid() = user_id and ${expr})`,
]);

function verdict(sql, prefix, existingSql = null) {
  try {
    assertSafeGeneratedSql(sql, prefix, { existingSql });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

let failures = 0;
for (const [name, sql] of ACCEPT) {
  const v = verdict(sql, P);
  if (!v.ok) failures++;
  console.log(`${v.ok ? 'ok  ' : 'FAIL'} accept  ${name}${v.ok ? '' : `\n       ${v.reason}`}`);
}
for (const [name, sql] of REJECT) {
  const v = verdict(sql, P);
  if (v.ok) failures++;
  console.log(`${v.ok ? 'FAIL' : 'ok  '} reject  ${name}\n       ${v.ok ? '(was accepted)' : v.reason.slice(0, 150)}`);
}
for (const [name, sql] of CYCLE_BYPASS_NEW) {
  const v = verdict(sql, P);
  if (v.ok) failures++;
  console.log(`${v.ok ? 'FAIL' : 'ok  '} reject  policy graph: ${name}\n       ${v.ok ? '(was accepted)' : v.reason.slice(0, 150)}`);
}
for (const [name, sql, existing] of CYCLE_ACCEPT) {
  const v = verdict(sql, P, existing);
  if (!v.ok) failures++;
  console.log(`${v.ok ? 'ok  ' : 'FAIL'} accept  policy graph: ${name}${v.ok ? '' : `\n       ${v.reason}`}`);
}
for (const [name, sql, existing] of CYCLE_REJECT) {
  const v = verdict(sql, P, existing);
  // Must be rejected FOR the cycle, not by some other rule.
  const ok = !v.ok && v.reason.includes('form a cycle');
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} reject  policy graph: ${name}\n       ${v.ok ? '(was accepted)' : v.reason.slice(0, 200)}`);
}

for (const [name, sql] of RESERVED) {
  const v = verdict(sql, P);
  const ok = !v.ok && /app_builder/i.test(v.reason);
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} reject  reserved: ${name}\n       ${v.ok ? '(was accepted)' : v.reason.slice(0, 150)}`);
}
for (const [name, sql] of RESERVED_ACCEPT) {
  const v = verdict(sql, P);
  if (!v.ok) failures++;
  console.log(`${v.ok ? 'ok  ' : 'FAIL'} accept  reserved: ${name}${v.ok ? '' : `\n       ${v.reason}`}`);
}
// Protocol and timeouts (no database): what the apply helpers hand the client.
// Model statements must go over the extended protocol, so Postgres itself
// refuses a statement that carries two commands.
// policies: pg_policies rows by policy name, for the 42710 comparison. A
// scratch-named policy (app_builder_compare_*) is answered with `scratchRow`.
function fakeClient(failOn, { policies = {}, scratchRow = null, failScratch = null, policyRows = null } = {}) {
  const calls = [];
  return {
    calls,
    async query(q) {
      calls.push(q);
      const text = typeof q === 'string' ? q : q.text;
      if (failOn && text.includes(failOn.match)) throw Object.assign(new Error(failOn.message), { code: failOn.code });
      if (failScratch && /app_builder_compare_/.test(text) && /^create policy/i.test(text)) throw Object.assign(new Error(failScratch.message), { code: failScratch.code });
      if (text.includes('from pg_policies') && q.values && q.values.length === 1) {
        if (policyRows instanceof Error) throw policyRows;
        return { rows: policyRows || [] };
      }
      if (text.includes('from pg_policies') && q.values && q.values.length === 2) {
        const name = q.values[1];
        const row = name.startsWith('app_builder_compare_') ? scratchRow : policies[name];
        return { rows: row ? [row] : [] };
      }
      return { rows: [] };
    },
  };
}
const storedP = { cmd: 'SELECT', permissive: 'PERMISSIVE', roles: ['public'], qual: '(auth.uid() = user_id)', with_check: null };
const applySql = `${table}\ncreate policy p on ${P}__items for select using (auth.uid() = user_id)`;
const checks = [];
const check = (name, ok) => checks.push([name, ok]);
const modelCalls = (calls) => calls.filter((q) => typeof q === 'object');
const isExtended = (q) => q.queryMode === 'extended' && new Query(q).requiresPreparation();
(async () => {
  check('pg: { queryMode: "extended" } prepares', new Query({ text: 'x', queryMode: 'extended' }).requiresPreparation());
  check('pg: an empty values array alone does NOT prepare', !new Query({ text: 'x', values: [] }).requiresPreparation());

  let c = fakeClient();
  await applyStatementsIdempotently(c, applySql);
  check('idempotent: timeouts set before any model statement',
    c.calls[0] === "set lock_timeout = '5s'" && c.calls[1] === "set statement_timeout = '15s'");
  check('idempotent: every model statement extended', modelCalls(c.calls).length === 3 && modelCalls(c.calls).every(isExtended));

  c = fakeClient();
  await applyStatementsAtomically(c, applySql);
  const plain = c.calls.filter((q) => typeof q === 'string');
  check('atomic: begin, then SET LOCAL timeouts; savepoints and commit stay simple-protocol strings',
    plain[0] === 'begin' && plain[1] === "set local lock_timeout = '5s'" && plain[2] === "set local statement_timeout = '15s'" &&
      plain.at(-1) === 'commit' && plain.includes('savepoint stmt'));
  check('atomic: every model statement extended', modelCalls(c.calls).length === 3 && modelCalls(c.calls).every(isExtended));

  c = fakeClient({ match: 'enable row level security', code: '55P03', message: 'canceling statement due to lock timeout' });
  let err = null;
  try { await applyStatementsAtomically(c, applySql); } catch (e) { err = e; }
  check('atomic: lock timeout -> "Database busy:" error and rollback',
    !!err && err.message.startsWith('Database busy:') && err.code === '55P03' && c.calls.at(-1) === 'rollback');

  c = fakeClient({ match: 'create policy p on', code: '42710', message: 'exists' }, { policies: { p: storedP }, scratchRow: { ...storedP } });
  const r = await applyStatementsAtomically(c, applySql);
  check('atomic: 42710 on an identical policy still skipped via savepoint', r.skipped === 1 && c.calls.includes('rollback to savepoint stmt') && c.calls.at(-1) === 'commit');
  const scratchCall = c.calls.find((q) => typeof q === 'object' && /app_builder_compare_/.test(q.text));
  check('atomic: the comparison applies the statement under a scratch name, extended protocol, then undoes it',
    !!scratchCall && isExtended(scratchCall) && scratchCall.text.includes(`on ${P}__items for select using (auth.uid() = user_id)`) &&
      c.calls.includes('savepoint compare') && c.calls.includes('rollback to savepoint compare') &&
      c.calls.indexOf('rollback to savepoint compare') < c.calls.indexOf('commit'));

  c = fakeClient({ match: 'create policy p on', code: '42710', message: 'exists' }, { policies: { p: storedP }, scratchRow: { ...storedP, qual: '((auth.uid() = user_id) AND (name <> \'\'::text))' } });
  err = null;
  try { await applyStatementsAtomically(c, applySql); } catch (e) { err = e; }
  check('atomic: 42710 on a policy with a different definition -> error, whole transaction rolled back',
    !!err && err.code === 'POLICY_DIFFERS' && err.message.startsWith('Generated SQL rejected:') && c.calls.at(-1) === 'rollback' && !c.calls.includes('commit'));

  c = fakeClient({ match: 'create policy p on', code: '42710', message: 'exists' }, { policies: { p: storedP }, scratchRow: { ...storedP, roles: ['authenticated'] } });
  err = null;
  try { await applyStatementsIdempotently(c, applySql); } catch (e) { err = e; }
  check('idempotent: 42710 on a policy with different roles -> error; comparison wrapped in begin / rollback',
    !!err && err.code === 'POLICY_DIFFERS' && c.calls.includes('begin') && c.calls.at(-1) === 'rollback');

  c = fakeClient({ match: 'create policy p on', code: '42710', message: 'exists' }, { policies: { p: storedP }, scratchRow: { ...storedP } });
  const r2 = await applyStatementsIdempotently(c, applySql);
  check('idempotent: 42710 on an identical policy still skipped', r2.skipped === 1 && c.calls.at(-1) === 'rollback');

  c = fakeClient({ match: 'create index', code: '42710', message: 'exists' });
  const r3 = await applyStatementsIdempotently(c, `${applySql};\ncreate index ${P}__i on ${P}__items (user_id)`);
  check('idempotent: 42710 on an index is still a plain skip (no comparison)', r3.skipped === 1 && !c.calls.includes('begin'));

  // existingPolicySql: what it asks pg_policies, and that its output feeds
  // the cycle check (a real pg_policies row shape, deparsed text).
  const asked = [];
  const policySql = await existingPolicySql(
    {
      async query(q) {
        asked.push(q);
        return {
          rows: [
            { tablename: `${P}__a`, policyname: 'a via "b"', qual: `(EXISTS ( SELECT 1 FROM ${P}__b r WHERE ((r.id = ${P}__a.parent_id) AND (r.user_id = auth.uid()))))`, with_check: null },
            { tablename: `${P}__a`, policyname: 'a insert', qual: null, with_check: '(auth.uid() = user_id)' },
          ],
        };
      },
    },
    P
  );
  check('existingPolicySql: one parameterised pg_policies query for this prefix',
    asked.length === 1 && /from pg_policies/.test(asked[0].text) && asked[0].values[0] === `${P}__`);
  check('existingPolicySql: output closes a cycle with a new policy',
    verdict(lookup('b', 'a'), P, policySql).ok === false && verdict(lookup('b', 'a'), P, policySql).reason.includes('form a cycle'));
  check('existingPolicySql: output alone blocks nothing unrelated', verdict(`${ownTable('c')}\n${owner('c')}`, P, policySql).ok);

  // L11: the scratch policy name colliding with one that exists: the
  // comparison's own create fails; that must surface, not count as "same".
  c = fakeClient({ match: 'create policy p on', code: '42710', message: 'exists' }, { policies: { p: storedP }, scratchRow: { ...storedP }, failScratch: { code: '42710', message: 'scratch exists' } });
  err = null;
  try { await applyStatementsAtomically(c, applySql); } catch (e) { err = e; }
  check('atomic: scratch-name collision -> error (not a silent skip), scratch undone, transaction rolled back',
    !!err && err.code === '42710' && c.calls.includes('rollback to savepoint compare') && c.calls.at(-1) === 'rollback' && !c.calls.includes('commit'));
  const scratchNames = new Set();
  for (let i = 0; i < 2; i++) {
    const cc = fakeClient({ match: 'create policy p on', code: '42710', message: 'exists' }, { policies: { p: storedP }, scratchRow: { ...storedP } });
    await applyStatementsAtomically(cc, applySql);
    scratchNames.add(cc.calls.find((q) => typeof q === 'object' && /app_builder_compare_/.test(q.text)).text.match(/app_builder_compare_[0-9a-f_]+/)[0]);
  }
  check('scratch policy name differs between runs (random part)', scratchNames.size === 2);

  // L6: pg_policies cannot be read -> fail closed, distinct error, nothing applied.
  c = fakeClient(null, { policyRows: new Error('connection reset') });
  err = null;
  try { await assertSafeWithExistingPolicies(c, lookup('b', 'a'), P); } catch (e) { err = e; }
  check('assertSafeWithExistingPolicies: unreadable pg_policies -> EXISTING_POLICIES_UNREADABLE, not a guard rejection',
    !!err && err.code === 'EXISTING_POLICIES_UNREADABLE' && !/^Generated SQL rejected/.test(err.message));

  // M3 / freeform-modify path: schema.sql and the database's policies as
  // separate parts. A "$" and an E'' in the file must not change how the
  // database's policy (named "u;own", with 'a;b' in it) is read.
  c = fakeClient(null, {
    policyRows: [{ tablename: `${P}__b`, policyname: 'u;own', qual: `(EXISTS ( SELECT 1 FROM ${P}__a r WHERE ((r.id = ${P}__b.parent_id) AND (r.note <> 'a;b'::text))))`, with_check: null }],
  });
  err = null;
  try {
    await assertSafeWithExistingPolicies(c, `${ownTable('a')}\n${ownTable('b')}\n${owner('b')};\n${lookup('a', 'b')}`, P, {
      fileSql: `create function f() returns int as $$ select 1 $$ language sql; select E'\\'';`,
    });
  } catch (e) { err = e; }
  check('assertSafeWithExistingPolicies: database policy closes a cycle despite an odd schema.sql',
    !!err && err.message.includes('form a cycle'));
  c = fakeClient(null, { policyRows: [] });
  check('assertSafeWithExistingPolicies: nothing existing -> statement count returned',
    (await assertSafeWithExistingPolicies(c, `${ownTable('c')}\n${owner('c')}`, P, { fileSql: null })) === 3);

  console.log('\nApply helpers (fake client):');
  for (const [name, ok] of checks) {
    if (!ok) failures++;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}`);
  }
  report();
})();

function report() {
const projectsDir =
  process.env.GENERATED_PROJECTS_DIR || path.resolve(__dirname, '..', '..', '..', 'app-builder-generated-projects');
console.log(`\nExisting schemas under ${projectsDir} (informational):`);
if (fs.existsSync(projectsDir)) {
  for (const slug of fs.readdirSync(projectsDir).sort()) {
    const file = path.join(projectsDir, slug, 'supabase', 'schema.sql');
    if (!fs.existsSync(file)) continue;
    const v = verdict(fs.readFileSync(file, 'utf8'), slug.replace(/-/g, '_'));
    console.log(`  ${v.ok ? 'accepted' : 'REJECTED'}  ${slug}${v.ok ? '' : `\n            ${v.reason}`}`);
  }
}

console.log(`\n${ACCEPT.length + REJECT.length + CYCLE_ACCEPT.length + CYCLE_REJECT.length + CYCLE_BYPASS_NEW.length} cases + ${RESERVED.length + RESERVED_ACCEPT.length} reserved-name cases +${checks.length} apply checks, ${failures} mismatch(es).`);
process.exit(failures === 0 ? 0 : 1);
}
