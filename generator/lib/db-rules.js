// The rules for any table a generated app creates, shared by freeform.js and
// freeform-modify.js.
//
// These exist because of one fact that is easy to get wrong: every generated
// app lives in the SAME Supabase project and therefore ships the SAME anon
// key - which is public by design, embedded in every app bundle. So:
//
//   - The table-name prefix prevents name COLLISIONS between apps. It does
//     not prevent ACCESS. Any app, and anyone who reads an anon key out of
//     any bundle, can reach any table the anon role is allowed to touch.
//   - The only thing that isolates one app's (or one user's) rows from
//     everyone else is row-level security tied to auth.uid().
//   - Therefore storing data server-side REQUIRES accounts. There is no such
//     thing as private server data in an app with no login.
//
// freeform.js and freeform-modify.js both used to say the opposite - "if the
// app has no accounts, skip user_id and RLS" - and it did exactly what that
// invites: a no-login notepad asked to keep folders "on the server" got a
// table with RLS disabled and no policies, i.e. world-readable and
// world-writable through the shared anon key. Caught while testing
// freeform-modify.js; the table was dropped and the change rolled back.
// The SQL shapes below are enforced by lib/sql-guard.js; the function list
// comes from there so the prompt and the guard cannot drift apart.
const { ALLOWED_FUNCTIONS } = require('./sql-guard');

const DB_RULES = `Database rules (these are not style preferences - getting them wrong exposes user data):
- Every table you create MUST be named "<PREFIX>__<name>" with the prefix given above. This prevents name collisions with other generated apps sharing this database; it does NOT restrict access.
- EVERY table MUST have row-level security enabled and MUST have policies. A table with RLS disabled, or with RLS enabled but no policies, is never acceptable.
- All generated apps share one database and one public anon key, so a table the anon role can read is readable by every other app and by anyone who extracts that key from an app bundle. Row-level security scoped to auth.uid() is the ONLY thing that isolates data.
- It follows that storing data on the server REQUIRES accounts. If this app has no login, it MUST keep its data on the device (AsyncStorage) instead - do not create a table for it. If the app genuinely needs server-side storage, it needs Supabase Auth, and every table needs "user_id uuid not null references auth.users (id) on delete cascade" plus policies scoped to "auth.uid() = user_id" for select, insert, update and delete.
- There are no public or shared tables. Every USING and WITH CHECK expression must contain "auth.uid() = user_id" (or "auth.uid() = <the owner column>") as a top-level term, optionally combined with other conditions using AND. Never use OR, NOT or BETWEEN in a policy, never "using (true)", "auth.uid() is not null" or "auth.role() = 'authenticated'", and never "to anon" / "to public". A child table without its own user_id may use exactly this shape: "exists (select 1 from <PREFIX>__parent p where p.user_id = auth.uid() and p.id = <PREFIX>__child.parent_id)" - the parent MUST have an alias, and both sides of the parent-child link MUST be qualified (the parent's column by its alias, the child's column by the child table's full name). Anything else is rejected automatically and the whole generation fails.
- Policy lookups go one way only, toward the root: a policy may read only tables further up (child -> parent -> grandparent). No chain of policy lookups may lead back to a table already on it - a parent's policy must never read its child - and no policy may read its own table. Policies that read each other in a cycle fail every query with "infinite recursion detected in policy" and are rejected automatically.
- The only subquery a policy may contain is that parent lookup ("exists (select 1 from <PREFIX>__parent p where ...)" on one of this app's own tables, with no further SELECT inside it); "(select auth.uid())" is fine. No other subquery, no "in (select ...)", and never auth.users or another app's tables in a policy. Functions called in a policy come from the same list as in table definitions (below).
- Names: every index name and every named constraint MUST start with "<PREFIX>__" (or leave them unnamed - Postgres then derives the name from the table). No other name may contain "__" (columns, types), and no name may refer to another app's prefix. Every name - table, column, index, constraint, policy - must be at most 63 bytes; a Korean character is 3 bytes, so keep policy names short or in English. Policy names starting with "app_builder_" are reserved.
- Allowed statements, and nothing else: "create table", "alter table ... enable row level security", "alter table ... add column", "create policy", "create index". Anything else (alter publication, triggers, functions, views, grants, drop, ...) is rejected automatically.
- A "create table" contains only column definitions and constraints (primary key, unique, check, not null, default, foreign key), and NOTHING after its closing parenthesis - no "as select ...", "inherits", "partition by", "with (...)" or "tablespace", and no "like <table>". The word SELECT may not appear in it at all.
- Foreign keys ("references") may point only to this app's own <PREFIX>__ tables or to auth.users.
- The only functions that may be called in a table or index definition (defaults, checks, index expressions) are: ${ALLOWED_FUNCTIONS.map((f) => `${f}()`).join(', ')}. Type modifiers such as numeric(10, 2) or varchar(40) are fine. Use gen_random_uuid() for uuid ids, write casts as value::type (never cast(...)), and never schema-qualify a function (no pg_catalog.x(), extensions.x()) - auth.uid() is the only qualified call allowed.
- A "create index" is a column list (optionally "using btree") plus at most "where <condition>" - no "include (...)" or "with (...)".
- ${process.env.APP_BUILDER_SHARED_DATA === 'on'
    ? 'This app keeps every person\'s data private to them (data several people share goes through the platform\'s data service, which this app does not use): no table for a shared feed, a leaderboard, a team list or "everyone can read posts" - all apps share one login pool, so such a policy would expose the rows to users of every other app too.'
    : 'Data that everyone (or a group) can see - a shared feed, a leaderboard, a team list, "everyone can read posts" - is NOT available yet: all apps share one login pool, so such a policy would expose the rows to users of every other app too.'}`;

// The shape every per-user table must follow. `prefix` is the project prefix
// without the trailing "__".
function perUserTableExample(prefix) {
  return `create table if not exists public.${prefix}__example (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.${prefix}__example enable row level security;
create policy "owner select" on public.${prefix}__example for select using (auth.uid() = user_id);
create policy "owner insert" on public.${prefix}__example for insert with check (auth.uid() = user_id);
create policy "owner update" on public.${prefix}__example for update using (auth.uid() = user_id);
create policy "owner delete" on public.${prefix}__example for delete using (auth.uid() = user_id);`;
}

module.exports = { DB_RULES, perUserTableExample };
