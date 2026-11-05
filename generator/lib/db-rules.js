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
const DB_RULES = `Database rules (these are not style preferences - getting them wrong exposes user data):
- Every table you create MUST be named "<PREFIX>__<name>" with the prefix given above. This prevents name collisions with other generated apps sharing this database; it does NOT restrict access.
- EVERY table MUST have row-level security enabled and MUST have policies. A table with RLS disabled, or with RLS enabled but no policies, is never acceptable.
- All generated apps share one database and one public anon key, so a table the anon role can read is readable by every other app and by anyone who extracts that key from an app bundle. Row-level security scoped to auth.uid() is the ONLY thing that isolates data.
- It follows that storing data on the server REQUIRES accounts. If this app has no login, it MUST keep its data on the device (AsyncStorage) instead - do not create a table for it. If the app genuinely needs server-side storage, it needs Supabase Auth, and every table needs "user_id uuid not null references auth.users (id) on delete cascade" plus policies scoped to "auth.uid() = user_id" for select, insert, update and delete.
- The only exception is data that is deliberately public to every user of this app (a shared leaderboard, say). Even then RLS stays ENABLED with explicit policies saying so - never disabled - and it must contain nothing private.`;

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
