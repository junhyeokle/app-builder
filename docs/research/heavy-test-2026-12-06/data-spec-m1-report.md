# Data spec M0 + M1 report (2026-12-07)

Local only: Docker postgres:17 harness, nothing applied to any real database, no .env read, no model calls, nothing committed, :3000 untouched. Docker was running; all results below are real runs.

## Not done (read first)

- Actions are validated but NOT compiled (M3): `compile` throws `not_compiled_yet` for actions, transitions, limits, derived, automations, schedules, realtime, files, softDelete, group, `file` columns, serverSet `copy`/`action_only`, `which` `member`/`notBlocked`. The spec validator accepts the full section-A grammar for these, but only checks transitions/limits/derived/automations/schedules/realtime/files for "is an array of at most 100"; their inner shapes are NOT validated yet.
- Post-creation re-check of an action against `pg_proc.prosqlbody` is not built (nothing is created). The practical second check is `pg_depend` rows of the created function; to do in M3. `app_builder.members_view(P)` (allowed in the design's relation list) is not allowed by the validator yet (function-in-FROM is a RangeFunction, rejected).
- `target: 'dedicated'` (publication) throws `not_compiled_yet`; no second expected-SQL file exists (design I-1 asks for both from M1; only the shared golden file `generator/lib/data-spec/specs/club-board.shared.sql` exists).
- Migration is not tested when applied from an app-poisoned session (there is no app session). The migration file itself was applied only in a clean session; the compiled SQL and provisioning were applied in a trapped session (X3).
- X5 cannot be made to fail at the database level (see X5). Per-app API roles are NOT built.
- The relay token exchange (`POST /v1/session/exchange`) does not exist (M4). `client.ts` calls it; typechecked only, never run. The generated client was never run against a real PostgREST (only typechecked).
- Realtime, files, push/outbox executor, modification diff (M5): not built. `outbox` table and `enqueue` exist and are tested in isolation.
- Group (`member`) and block (`notBlocked`) policies, `copy`/`action_only` server sets: not compiled.

## Files

New
- `generator/apps-db/migrations/2026-12-07_app_data_v2.sql` (draft, supersedes `2026-12-06_app_wall.sql`; refuses to run if the old draft's `finish_build` exists)
- `generator/lib/data-spec/`: `validate.js`, `compile.js`, `which.js`, `sqlq.js`, `reserved.js`, `action-validator.js`, `ts.js`, `ts-check.js`, `matrix.js`, `matrix-run.js`, `test-env.js`, `probe-util.js`, `specs/club-board.js`, `specs/market.js`, `specs/mini.js`, `specs/club-board.shared.sql` (golden)
- `generator/scripts/app-data-regression.js` (M0: platform + X1-X10)
- `generator/scripts/data-spec-probe.js` (M1)
Changed
- `generator/package.json`, `package-lock.json`: added `libpg-query` 17.8.3 (exact). Why: the design names libpg_query for the action allow-list; this is the official pganalyze parser compiled to WASM for PG 17 (`parseSync` after `loadModule()`), installs with no native build, tested here. Only `generator/` imports it.
- `generator/apps-db/harness/supabase-standin.sql`: `auth.users.email_confirmed_at` column (Supabase has it; the email_domain join reads it). `harness/README.md`, `migrations/README.md`: one-line notes. The old `app-wall-probe` still passes (169/169).
Not touched: `freeform.js`, `lib/llm/*`, `lib/file-stream.js`, `lib/generation-pipeline.js`, any other uncommitted file.

## Probe counts (final runs)

- `app-data-regression.js`: 160/160 checks (X1-X10, immunity, roster, caps, verify/teardown)
- `data-spec-probe.js`: 247/247 checks
- Existing probes all exit 0: app-identity, app-wall (169/169), device-link (275), generation-pipeline (81), llm-layer (89), modification-guard (ALL PASS), payment-decline (37), phone-features (0 failures), session-cancel, sql-guard (218 cases + 41 + 21).
- `npx tsc --noEmit`: app-template exit 0, platform exit 0.

## Access matrix

Generated from the spec only (oracle in plain JS, `which.js` `whichEval`, never reads SQL). Each cell runs as that actor in a rolled-back request on the real compiled schema.
- Club board: 10 actors (member_a, member_b, president, suspended_member, suspended_president, unenrolled, other_only [member of another app, that app's token], dual_wrong_token [member of both, other app's token], dual_right_token, anon) x 2 tables x {list, read self/other, delete self/other, update self/other per column (id, created_at, every column), create} = 306 cells, 54 expected to succeed, 252 expected to be refused, 0 mismatches.
- Market spec (public read, fieldIn, or/and, `$me`, participant, geo, range check): 166 cells (26 succeed), 0 mismatches.
- The matrix can fail: three mutations of a copy (wall policy dropped; delete policy loosened to true; president delete rule dropped) are each reported with mismatches, and `verify_app` reports the dropped policy.
- Expected-outcome rules used (PostgreSQL RLS facts the compiler relies on): update/delete with WHERE also need a read rule on the old row; an update needs some update rule on the new row; a signed-in non-member (wall) gets less than anon on a public table, by design (they can use the anon key).

## X1-X10

| X | (a) spec/action body | (b) runtime | Result |
|---|---|---|---|
| X1 | plpgsql/AS bodies, `set_config`, `current_setting`, the `'--'` trick, smuggled second statement, options after END: all rejected (tree-checked, not text). A spec with such an action is invalid. | owner role cannot log in; API role cannot create function/table/schema in public or the app schema (42501); `/rpc/pg_catalog.set_config`, `/rpc/club.*`, `/rpc/app_builder.*` -> PGRST106; no function the API roles can run contains dynamic SQL. | closed. NOTE measured: raw SQL as the API role can still `set_config('role','service_role')` (vanilla Supabase fact). Closed only because no path carries SQL to the database. |
| X2 | spec cannot ref another app's table; action body naming another app's table rejected. | dual member with the OTHER app's token: 0 rows, insert 42501, update 0 rows; token without app claim: 0 rows; non-roster user with club token: 0 rows; right token works. Also in the matrix (dual_wrong_token). | closed |
| X3 | `create domain pg_temp...` rejected as statement; pg_temp relation/type rejected | provision + compiled SQL applied in an admin session with 12 trap domains (pg_temp.uuid/text/oid/...) and `standard_conforming_strings=off`: catalogue fingerprint identical to a clean build, no pg_temp reference, verify_app clean. No build session exists in v2. | closed |
| X4 | pg_proc, pg_catalog.*, information_schema, platform tables rejected | invite codes/roster tables not readable (42501); no function source contains an invite code (hashed, in an unreadable table); catalogue not an exposed schema. | closed for secrets. Table/policy names remain readable by raw SQL (no path). |
| X5 | LOCK, advisory locks, SELECT FOR UPDATE rejected | MEASURED: raw `LOCK TABLE public.club__posts ... ` as an API role with an unrelated app's token SUCCEEDS (any role with table UPDATE/DELETE). No views, no rules, no dynamic-SQL function: no path to issue it. | NOT closable in the database. Closed by absence of an SQL path. Per-app API roles become mandatory the moment any SQL path appears (design G-4). `authenticator` lock_timeout 8s bounds one statement. |
| X6 | `create domain pg_temp.uuid`, cast to pg_temp.uuid rejected | API role cannot create temp domain/table (42501, TEMP revoked). Immunity: control proves Supabase's own `auth.uid()` IS hijacked by a planted `pg_temp.uuid/jsonb` in the harness; with 15 trap domains planted in the serving session, `in_app`, `has_role`, `app_open`, `app_writable`, `uid`, `app`, policies, the parent helper, trigger templates (insert/update/comment), enrol, suspend, leave, enqueue all run without a trap firing and give right answers. | closed |
| X7 | (fails closed already) | default text with backslash+quote survives `standard_conforming_strings=off`; literals use E'' when needed. | closed |
| X8 | `UPDATE pg_settings`, pg_notify, lo_*, set_config(any), dblink, query_to_xml rejected | `UPDATE pg_settings` as API role: no identity change; `/rpc/pg_catalog.pg_notify` PGRST106; pooled session clean after. | closed (no path) |
| X9 | - | 30 free accounts x 6 guesses: exactly 50 guesses reach the code check, per-user (5) and per-app (50/h) limits both fire; wrong-code limit window resets; while the app is over budget even the right code is refused (cost: honest joiners wait up to an hour). | closed |
| X10 | - | `verify_app` flags admin-owned `P__*` function/view, extra function in schema P, RLS off, TRUNCATE grant, missing wall policy; `teardown_app` removes tables, admin-owned `P__*` functions, schema, role, registry rows (all counts 0) and the prefix can be re-provisioned. | closed |

## Decisions and deviations (safer option chosen)

1. `has_role` also requires the wall (`in_app`), so a role row of a suspended or foreign-token caller is worthless. Design had it roster-only.
2. Policies: wall split into `app_builder_wall` (ALL, authenticated) + `app_builder_open` (SELECT) + three `app_builder_frozen_*` (INSERT/UPDATE/DELETE), all restrictive, so a write-frozen app also blocks DELETE (design's single `with check` would not).
3. `anyone` lines compile to `to anon, authenticated`; a signed-in non-member is blocked by the wall even from public tables. `public:'read'` must agree with the presence of an anyone-read line (validator checks).
4. Grants are least-privilege: only the commands that appear in access lines are granted to `authenticated`; `anon` gets SELECT only for public tables; no truncate/references/trigger; nothing to service_role.
5. Added `Role.canSuspend` (not in the design) so a role can be allowed to suspend/unsuspend; nobody suspends themselves, and holders of such a role cannot be suspended through the RPC.
6. Join `email_domain` reads `auth.users.email` with `email_confirmed_at is not null` (not the JWT claim). `approval` caps pending requests at 100 per app. The hourly enrol cap of the draft was dropped (the 20-user cap and the failure budget replace it).
7. Per-app failure budget 50/hour counts only code failures; `app_full` and `rate_limited` do not count.
8. Field restriction trigger uses `to_jsonb(new) - allowed[]` vs old, so every column (id, created_at, server-set ones, future columns) is protected by default. `fields` of several update lines are unioned per row (who and which are evaluated on the OLD row inside the trigger).
9. `parent` which compiles to a SQL-standard definer helper owned by the app owner role (design B-4 pattern), avoiding policy recursion.
10. Trigger bodies are dollar-quoted with a tag chosen not to occur in the body (a spec literal containing `$f$` cannot break out). Every identifier goes through `quoteIdent`, which refuses anything but `[a-z0-9_]`.
11. Compiled script sets `search_path = pg_catalog, pg_temp`, `standard_conforming_strings = on`, `check_function_bodies = on` locally and is one transaction. It grants `CREATE ON SCHEMA public` to the owner role only for the duration of the script (needed for ALTER OWNER) and revokes it at the end.
12. Ref cycles (including self references) are rejected by the validator; the compiler orders tables topologically.
13. Seeding in the matrix runs as `SET LOCAL ROLE app_club_owner` (what a definer action would do); suspended president's role row is inserted directly (role max 1 would refuse a second holder).
14. The SQL-standard function body check in the validator treats `begin atomic` bodies only; `RETURN expr` as a whole body is refused.
15. Bodies may only call: aggregates, now, date_trunc, extract, make_interval, abs/round/floor/ceil, length/lower/upper/trim variants, substr(ing), gen_random_uuid, `app_builder.{uid,has_role,require,distance_km,contains_text}`, and `<app>.is_member_*`. `distance_km`/`contains_text` are allow-listed names only; the functions do not exist in the migration yet.
16. `libpg-query` needs `await init()` once (WASM load) before `validateSpec` sees actions; the probes do this.

## Must be verified on a real Supabase project later (exact statements)

1. `select has_database_privilege('authenticated', current_database(), 'TEMP')` (and anon, service_role, authenticator) after `revoke temporary on database <db> from public, anon, authenticated, service_role` as the `postgres` role; and that it stays revoked after a project restart/upgrade.
2. Whether platform-signed JWTs (`{role:'authenticated', sub, app:'<P>', exp}`) are accepted by PostgREST (and Realtime): which signing key/secret the project accepts, and that `current_setting('request.jwt.claims', true)::jsonb ->> 'app'` returns the claim inside a request. Also whether `supabase-js@2.117.2` `createClient(url, anon, { accessToken })` sends it on `.from()` and `.rpc()`.
3. As `postgres` on the hosted DB: `create role app_x_owner nologin ...; grant app_x_owner to postgres with inherit true, set true; create schema x authorization app_x_owner; alter table ... owner to app_x_owner; alter function ... owner to app_x_owner;` all succeed (supautils may restrict reserved/owner changes), and `grant create on schema public to app_x_owner` / `revoke create ...` work.
4. `create table ... references auth.users(id)` as `postgres` (REFERENCES privilege on auth.users), and `drop role app_x_owner` after `drop owned by`.
5. `select pg_catalog.sha256(...)`, `jsonb - text[]`, SQL-standard `begin atomic` bodies with `set search_path` on the hosted 17.x (works on the harness's 17.12; stage 0 measured 17.11).
6. `auth.users.email_confirmed_at` exists and is populated (email_domain join).
7. Hosted `authenticated` has no EXECUTE on `app_builder.*` except the grants in the migration, and `public.app_builder_*` functions are not re-granted by default privileges: `select proname from pg_proc p where has_function_privilege('authenticated', p.oid, 'execute') and pronamespace = 'public'::regnamespace`.
8. `pg_graphql`: whether `graphql_public` exposes app tables/columns to anon/authenticated (introspection) despite RLS and revoked grants.
9. PostgREST connection pooling behaviour: that no temp/session state survives between requests (X6/X8 premise), and `request.jwt.claims` is the GUC name used by the hosted PostgREST version (the code reads only that, not `request.jwt.claim.sub`).
10. Anonymous sign-in rate limits (X9 premise: the per-app budget bounds guessing even if accounts are free).
11. `service_role`: confirm `set_config('role','service_role',true)` from an `authenticated` request is possible on hosted (harness says yes); this is why no SQL path may ever be added (X1/X5).
12. `pg_notify('pgrst','reload schema')` effect, large objects, advisory locks from an API role on hosted (all are only reachable through raw SQL, which has no path).
13. Realtime publication change by the admin role (not used yet).
