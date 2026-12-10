# Data spec M0 + M1 report (2026-12-07)

> **기록 문서 (2026-12-11 표시)** — 데이터 양식 M0·M1 작업 기록이다. 지금 코드는 `generator/lib/data-spec/`에 있고 생성 과정에 연결됐다 (`generator/lib/shared-data/`).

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

## Security review fixes (round 1, S1-S8)

All local harness. Final: `app-data-regression.js` 265/265, `data-spec-probe.js` 305/305 (full run, 7 minutes), existing probes exit 0, `tsc --noEmit` clean in app-template and platform.

| # | Status | What changed | Permanent cases |
|---|---|---|---|
| S1 | fixed | No LIKE anywhere. Ownership by name is `app_builder.owns_name` (text before the first `__` equals the prefix). `teardown_app` builds a dry-run list and stops on anything the registry (`app_builder.expected`, with OIDs) does not list unless `p_force`. `verify_app` compares recorded OIDs. `lib/data-spec/names.js` is the JS twin. | wildcard twins `clubxboard` / `clubzboard` / `club_board` / `club`; property test over 480 generated names, SQL and JS agree; audit check that the migration has no LIKE/ILIKE/SIMILAR TO and lib/data-spec no startsWith/endsWith on prefixes |
| S2 | fixed | Matrix tries every enum value, the actor's own id, other users' ids, every parent row and range bounds per column, no-op updates, create variants, forged server-set columns; seeds one row per author per state; runs open, write-frozen and closed. Mutation testing is part of the probe (below). | 1473 cells (club board), 2814 (market) incl. three states |
| S3 | fixed | Creator seat reserved and outside the cap; `firstMember` roles go to the creator at `configure_app`; every roster function takes the app from the token claim and refuses a mismatch before counting anything; anonymous accounts refused; creator cannot leave; `app_builder_remove_member`. | cross-app tokens on all 9 roster functions, throttle not burned, anonymous by account and by claim, cap with creator |
| S4 | DB side only | `app_credentials`, `issue_app_credential`, `check_app_credential`, `may_mint` (credential AND active seat). Options and relay requirements below. | credential isolation, rotation, hash-only storage, not callable by the API role |
| S5 | fixed | WITH names are scoped (visible only in the statement that defines them, in order); never a DML target; no `pg_` or `__` names; ONLY rejected. Second allow-list: `app_builder.function_deps` (dependencies PostgreSQL records) plus `validateDeparsedFunction` (re-validates `pg_get_functiondef`). Measured limit: PostgreSQL records no dependency on pinned objects, so the second pass for built-ins is the re-validation. | reviewer's five bodies, 38-item evasion corpus, DB cases that create the bad functions and show both checks catch them |
| S6 | residual, tripwire | `lib/data-spec/tripwire.js`: fails on any executable function in an exposed schema that is not a roster RPC, dynamic SQL, other languages, new executable `app_builder` functions, a grown exposed-schema list, TEMP/CREATE for API roles. | self-tests for each kind |
| S7 | fixed | Approval queue expires after 24 h, 5 pending per account across apps, 100 per app, creator clears it (`app_builder_reset_limits`); budget per app settable by the platform. | |
| S8 | fixed | `compile(spec, {prefix, projectId})`; spec naming another app rejected (`app_mismatch`); every registry write asserts the project (`assert_project`). | |

### Mutation score (matrix, S2)

Mutants come from `compile().parts` (SQL level: every policy USING to true, WITH CHECK to true, dropped, every trigger dropped) and from the spec (which to all, leaves to all, children dropped, and/or swapped, fields widened/narrowed, role dropped/swapped, verbs added/removed, member read to anyone). Club board 54/54, market 61/61, total 115/115 = 100 %. Not scored, with a proof each: identical SQL, same oracle verdict in every cell (spec-level equivalents, and dropping a policy whose line another line already covers), parent rule `all` (foreign key guarantees the parent), `app_builder_open` on a table nobody reads anonymously (catalogue-checked), and one half of an update/frozen policy pair whose other half enforces the same predicate (the pair weakened together is killed: 12 pair mutants).

## Round 2 fixes (N1-N3)

Final: `app-data-regression.js` 265/265, `data-spec-probe.js` 305/305 (full, includes 4c and 4d), existing probes exit 0 (app-wall, device-link, sql-guard re-run after the last migration change), `tsc --noEmit` clean in app-template and platform.

### N1 action cost

- `WITH RECURSIVE` was missed because libpg-query puts the flag on the WITH clause; now `recursive_cte_not_allowed`.
- Cost is bounded by shape: at most 4 range items per FROM/USING list and 8 relations per body, every join needs a key equality between two column references in ON/WHERE (comma lists, CROSS JOIN, `ON true`, `ON 1=1`, inequality-only, `key OR true`, NATURAL, UPDATE FROM / DELETE USING without a key are all `cross_join_not_allowed`), no LATERAL, VALUES at most 100 rows. Set-returning functions stay impossible (not on the function list, RangeFunction is not an allowed node). `has_role('<app>', ...)` must name the action's own app as a literal.
- Corpus: 29 new cases (recursion in six positions, nine cross-join shapes, relation counts, LATERAL, generate_series/unnest, big VALUES, SIMILAR TO ESCAPE, backtracking regex, foreign `has_role`) plus four accepted controls.

### N2 content verification

- `app_builder.snapshot(p)` is the normalised content of everything that belongs to the app: per relation owner, RLS, FORCE RLS, persistence, table and column privileges, columns (type, default, identity, generated), constraints and indexes as deparsed, every policy (command, roles, permissive flag, USING and WITH CHECK via `pg_get_expr`), triggers (enabled state and definition), rules, inheritance; per function the md5 of `pg_get_functiondef`, owner, SECURITY DEFINER, volatility, strictness, search_path and settings, language, EXECUTE grants; role attributes and memberships, schema owner and grants, default privileges for the owner role or schema, types. The compiled script records it last (`record_snapshot`); `verify_app` recomputes it and `snapshot_diff` reports anything extra, missing or different, naming the fields.
- The state the compiled club board must leave is pinned as `lib/data-spec/specs/club-board.shared.snapshot.json`.
- Fixed on the way: `verify_app` appended some messages as bare literals, which PostgreSQL read as array literals (the message never appeared, the call errored).
- Mutants (`lib/data-spec/ddl-mutants.js`) are applied after a correct build and verified-clean baseline. 26 classes. Score: `verify_app` 97/97 on the club board and 47/47 on the market = 144/144 = 100 %. Matrix on behaviour-changing mutants (flagged true): 25/25 and 13/13 = 38/38.

| class | club verify | market verify | matrix on behaviour change |
|---|---|---|---|
| rls_disabled | 2/2 | 1/1 | 3/3 |
| force_rls_added | 2/2 | 1/1 | (maybe: matrix saw 1 of 2) |
| extra_permissive_policy | 4/4 | 2/2 | 3/3 (the others: anon policy, no privilege) |
| table_grant_added (truncate, anon select, service_role) | 6/6 | 2/2 | none change behaviour |
| column_grant_added | 4/4 | 2/2 | none change behaviour |
| column_changed / index_added | 6/6 | 2/2 | none change behaviour |
| wall_dropped | 10/10 | 5/5 | 13/13 |
| wall_made_permissive / wall_names_other_app / wall_widened | 6/6 | 3/3 | 9/9 |
| policy_role_swapped (anon, public) | 16/16 | 8/8 | maybe: matrix saw 11 of 24 |
| policy_command_moved (FOR ALL) | 8/8 | 4/4 | maybe: matrix saw 6 of 12 |
| policy_clause_widened | 8/8 | 4/4 | maybe: matrix saw 5 of 12 |
| trigger_dropped / trigger_disabled / trigger_body_changed | 12/12 | 6/6 | 9/9 (the field-guard trigger; the author trigger is also seen by the matrix) |
| helper_body_changed / helper_security_invoker / helper_owner_changed / helper_search_path_changed | 4/4 | none in this spec | matrix silent, see below |
| helper_execute_changed | 2/2 | none | 1/1 |
| default_privilege_added / extra_object / role_changed / schema_changed | 7/7 | 6/6 | none change behaviour |

Matrix-silent mutants have a stated reason in the probe output. The helper mutants (`chk_posts_1` to true, SECURITY INVOKER, owner changed) are matrix-silent on the club board because the parent rule is `all` and every member can read every post; they are flagged `maybe` and are caught by content verification, which is the point of N2. The reviewer's M14 (helper to true) therefore passed the matrix honestly; it now fails `verify_app` (`functions public/club.chk_posts_1: content differs (definition_md5)`).

Not added: a matrix parent row the actor cannot read. That needs a spec whose parent rule is not `all`; the market spec has no parent rule. Content verification covers it; a third spec with a restricted parent is the right follow-up for the matrix.

### N3 invite codes

- No function stores a code someone chose. `issue_invite_code` generates 12 characters from a 31-symbol alphabet without look-alikes (about 59 bits), returned once, hash only stored; comparison ignores case and dashes. Creator RPCs: `app_builder_rotate_code` (revokes all earlier codes, clears the block, returns the new code) and `app_builder_join_attempts` (block time, level, counts, last 20 results; no user ids, no codes).
- Per-app: when the failure budget (50) is spent the app refuses proof-based joins BEFORE looking at the proof, so right and wrong codes get the identical answer. Block lasts 15 min x 2^level (2 h cap), level rises each time the budget is spent again and falls after a quiet hour. Valid codes no longer bypass the block (that was the oracle). Cost: while blocked, honest joiners wait or the creator rotates the code.
- Per-account across apps: 5 failures per window; the window is 10 min x 2^level (24 h cap); level rises when the limit was reached, falls after a quiet window.
- Cases: identical answers while blocked, first block 15 min, second block 30 min, rotation by creator only and with the app's own token, old code dead after rotation, per-account level, per-account limit applies in another app, 300 codes unique with all 31 symbols present, revoke_others.

### Not done

- N4 (removal is not a ban) and N5 (cap fill by throwaway accounts) were not in this round; unchanged.
- The `has_role` literal check covers only `has_role`; `in_app` is not on the action function list.
- 4c plus 4d make the full `data-spec-probe` take about 7 minutes; `DATA_SPEC_FAST=1` skips both for development and must not be used for the recorded run.
- The prefix grammar drift between SQL `owns_name` and JS `prefixOfObject` on names like `club___x` (review section 2) is not unified; neither side can produce such names.
- The matrix has no restricted-parent case (above).


## M2

Milestone M2 as the team lead scoped it (the design's table H row "M3": state transitions, per-person limits, derived values, groups and restricted-parent rules, server-set values in full, action compilation, and the `dedicated` target). No model calls, no hosted database; everything ran on the local Docker harness (`postgres:17-alpine`, containers `zz-wall-*`).

### What was added

- Compiler (`lib/data-spec/compile.js`): helpers `chk_*` (restricted parent), `mem_*` (group membership), `blk_*` (two-way blocks), `cpy_*` (copied column), `cnt_*` (rows per person since); a `trg_bi` / `trg_bu` trigger pair on every table (uid, now, created_at, action-only defaults, copied columns, per-person limit under `pg_advisory_xact_lock`, transition check `transition_not_allowed`); derived views (`security_invoker`); actions as `public.<app>__<name>` with the platform guard prepended (`in_app`, `app_writable`, who). Targets `shared` and `dedicated` (`apps-db/dedicated/base.sql` supplies `app_builder.*` and `public.app_builder_app_roles`; no wall, no registry).
- Apply check: `lib/data-spec/apply.js` runs the stored function definitions through the JS allow-list before COMMIT; `app_builder.assert_function` is the in-script second check.
- Hand-written specs (`lib/data-spec/specs/`): `cafe.js` (owner/staff/customer, order status transitions, stamps, copied unit price, restricted-parent items, daily sales), `bazaar.js` (two-way blocks, 1:1 chat, ratings, listings), `ledger.js` (shared book as a group + private accounts + balance + elevated and invoker actions), `arcade.js` (the cheat-proof spec: daily limit, coins, hearts with time refill, bonus, score limit). Goldens (`<name>.shared.sql`, `<name>.dedicated.sql`, `<name>.shared.snapshot.json`) are checked byte for byte.
- Grammar: `names.js` is the single source of the name grammar (`IDENT`, `IDENT_SOURCE`, `ownsName`); the SQL `owns_name` now also checks it; a property test over 3000+ generated pairs compares SQL and JS (`app-data-regression.js`, section M2-A).
- N4 (removal vs ban): `app_builder.bans`, `app_builder_remove_member` bans, `app_builder_forgive`, `app_builder_members`. N5 (cap fill by throwaway accounts): enrolment needs a confirmed address, an hourly `join_rate` per app (`join_rate_limited`), 'full' and 'rate' attempts logged. Section M2-B / M2-C of `app-data-regression.js`.
- Matrix additions (`matrix.js`, `matrix-run.js`): oracle for transitions, NOT NULL / checks / unique, FK restrict, limits (full / room / others), derived views, action guards, forged server-set values; create cells again with the actor's own parent rows, and again with the author's own row removed first where a unique key hides the rules behind it; blind UPDATE and DELETE cells (a statement with no WHERE reads no column, so SELECT rules do not apply; this found that the update/delete USING half must hold on its own); owner-role cells (checks, NOT NULL, duplicate key, parent delete with restrict / cascade / set null, defaults of action-only columns) for what only an elevated action can reach; action cells now also assert that a permitted caller is NOT refused by the guard; memberships get a second seed row in which the author is the member.

### Commands (all local, run from `generator/`)

```
node scripts/app-data-regression.js                       # 312/312
node scripts/data-spec-probe.js                           # M1 probe, full run by default: 303/303
node scripts/data-spec-m2-probe.js                        # the whole M2 probe, one process (several hours; see below)
DATA_SPEC_FAST=1 node scripts/data-spec-m2-probe.js       # development run without mutation sections: 326/326
DATA_SPEC_ONLY=cafe DATA_SPEC_STEPS=mutants DATA_SPEC_SLICE=0/3 node scripts/data-spec-m2-probe.js   # one slice of one part
```

`DATA_SPEC_ONLY` is cafe, bazaar, ledger, arcade or dedicated; `DATA_SPEC_STEPS` is mutants, ddl, actions; `DATA_SPEC_SLICE=i/n` runs every n-th mutant. The full mutation runs are long (a cafe matrix is about 14,000 cells times three app states per mutant), so the final numbers below come from slices run in parallel and added together. The single-process default run was NOT done as one process; its parts were. Each slice prints one failing check that is only the "at least 60 mutants scored" size check, which a slice cannot meet; no slice has any other failing check.

### Final counts (code frozen, every number from the last run of that part)

Matrix cells per spec in one run (open, write-frozen and closed states of the shared target; dedicated runs the open state): cafe 14,049; bazaar 13,548; ledger 10,992; arcade 3,102. Scenario checks (positive paths and attacks, all passing): cafe 39, bazaar 32, ledger 19, arcade 43.

| part | matrix mutants killed / scored (equivalent, proved, not scored) | content verification (verify_app) | matrix on behaviour-changing content mutants | action-body mutants killed by scenarios |
|---|---|---|---|---|
| cafe | 178 / 178 (54) | 180 / 180 | 57 / 57 | 21 / 21 |
| bazaar | 215 / 215 (68) | 226 / 226 | 75 / 75 | no actions |
| ledger | 157 / 157 (38) | 214 / 214 | 69 / 69 | 13 / 13 |
| arcade | 79 / 79 (34) | 127 / 127 | 37 / 37 | 33 / 33 |
| club board (M1 probe, shared) | 64 / 64 | in the 303 | in the 303 | n/a |
| market (M1 probe) | 67 / 67 | in the 303 | in the 303 | n/a |

Dedicated target (same specs compiled for their own project, applied to a separate database, matrix on the open state): club board 48 / 48, cafe 153 / 153, bazaar 185 / 185, ledger 123 / 123, arcade 58 / 58 mutants killed; 168/168 checks in each of the three slices.

Other runs on the final code: `app-wall-probe.js` 169/169; `sql-guard`, `device-link` (275), `core-gap` (70), `app-identity`, `modification-guard`, `llm-layer` (89), `generation-pipeline` (81), `payment-decline` (37), `phone-features`, `session-cancel` all with 0 failures; `npx tsc --noEmit` clean in `app-template` and `platform`.

Not run (listed in the logs as "not run", not counted): mutants whose changed spec no longer validates (for example granting `anyone` on a table with private rows, adding a role to a line that has no such field) or that the database refused (return type mismatch): cafe 11, bazaar 13, ledger 3, arcade 1 over the shared slices, plus a few syntax-invalid operator swaps in action bodies (arcade 5, cafe 4).

### Mutants judged equivalent (proved, not scored)

Each class is checked against the catalogue or by running a stronger pair, never assumed:
- `same_oracle`: the changed spec yields the identical matrix, so it is the same access policy written differently.
- `redundant_half`: USING or WITH CHECK weakened alone where the other half enforces the same predicate; the pair "both true" is run and must be killed.
- `open_wall`: the anon-read wall policy on a table nobody reads anonymously (catalogue: no anon SELECT privilege, wall present).
- `restrictive_moot`: a write-frozen restrictive policy for a verb that no permissive policy grants (catalogue count is 0).
- `layered`: a policy half that is exactly "the owner column is the caller" on a table whose owner column the platform writes; run with the trigger removed as well, which must be killed.
- `parent_all`: a parent rule whose inner rule is `all`, where a foreign key already guarantees the parent.
- `trigger_moot`, `unwritable`: the insert trigger or the server-set marker of a table that no access line lets anybody write.
- `definer_same`, `guard_redundant`, `identical`, `dedicated_constant` (the dedicated base functions `in_app` / `app_writable` are always true for a signed-in caller and anon has no EXECUTE on the action; verified against the catalogue).

A soundness correction made along the way: an earlier class "a SELECT rule covers an UPDATE USING half" was wrong (a blind UPDATE reads no column and bypasses SELECT policies); it was removed and replaced by the blind cells above.

### Bugs found in the test tooling while getting to these numbers (all fixed)

- SQL-level helper and action-guard mutants were built from the reference app's text, so they named a different app and were either not applied or accidentally "survived"; they are now built from each app's own compile.
- Spec-level mutants of specs with action bodies were all rejected as invalid (the body names the app's tables); the app name is now rewritten.
- The shared "other app" fixture was provisioned twice in one process (a script error after the mutation section); fixed in all three mutation runners.
- Seeds: a membership table had no row in which the author is the member, so no rule needing membership could ever allow the author; a second seed row now exists (except where a check forbids author = member).

### Known limits and not done

- Not compiled (refused with a clear error): automations, schedules, realtime, files, soft delete, file columns, transition `set`, limit `scope`, `min`/`max` of a date, actions that `return` a row. `per: ever` limits cannot be seeded by the matrix.
- Action bodies are judged by scenarios, not by the matrix: a wrong version of a body is killed only if a scenario checks the thing it changes (boundary values, empty inputs, second call). Five action-body mutants first survived (the arcade start_game as invoker, the claim_bonus boundary at exactly 24 hours, an order with no items, the second stamp, a transfer of 1) and needed new scenario checks; any body written later needs its own.
- The advisory lock in the limit trigger is load-bearing (the arcade run proves the race scenario fails without it); `cnt_*` stays STABLE.
- N5 residual: confirmed-address enrolment assumes Supabase sets `email_confirmed_at` the way the migration expects; disposable confirmed addresses still count against `join_rate`, which only slows a fill, not stops it.
- Real-Supabase items stay as listed above; nothing in M2 was applied to a hosted database. The `dedicated` base file's claims helper (`app_builder.claims`) reads `request.jwt.claims` the way PostgREST sets it; that is to be checked on a real project.
- The single-process default run of `data-spec-m2-probe.js` (all parts, one process) was not executed; its parts were run as the slices described above.

## Round 3 fixes (review-spec-3.md)

Harness: local Docker only, nothing committed, no hosted database. Independent attack test: `generator/scripts/data-spec-r3-probe.js` (no oracle, plain SQL attacks on the compiled output, shared and dedicated). On the code before the round-3 changes it passed 9 of 37 checks; now 39/39.

| Finding | What changed | Check that failed on the old code |
|---|---|---|
| H1 copy leak | `cpy_*` helper is SECURITY INVOKER; the insert/update triggers raise `source_not_readable` when the caller cannot read the source row under the source table's own rule. Oracle: `copyOk` requires a readable source. | r3 H1 (lockbox spec, shared and dedicated): Bob inserts a note pointing at Alice's secret, and also re-points an existing note by update; both must be refused and no value copied. |
| H2 dedicated join rule | Dedicated now has its own roster (`app_builder_app_settings/members/attempts/snapshots`), `in_app` (signed in, not anonymous, address confirmed, member under the join rule), join RPCs, and a restrictive `app_builder_wall` policy on every table. Matrix actors added: suspended, banned, anonymous, unconfirmed, unenrolled. | r3 H2/M5: anonymous, unconfirmed and outsider refused; join with the arcade invite code works; refused without it. |
| M1 delete + re-create | Limits count an append-only `limit_log` (not client-readable, written only by the definer trigger `trg_lim`, which takes the lock, counts, records). | r3 M1 and arcade scenario: deleting a row does not give the slot back. |
| M2 raced check-then-write | Action guard calls compiler-emitted `app_builder.lock_actor('P','actor'\|'app')`; spec key `serialize: 'actor'\|'app'`; model-written locking is still banned. cafe `add_stamp` uses `serialize: 'app'`. | r3 M2: 10 concurrent `claim_bonus` pay once; scenario: 8 concurrent `add_stamp` stamp once. |
| M3 fake join keys | Validator `isEq` key rule: an equality counts as a join key only between columns of two different range items where one side is `id` or a ref column (2- or 3-part refs). | r3 M3: `a.id = a.id`, low-cardinality column, nested EXISTS are refused cases; honest joins accepted. |
| M4 unrun "equivalent" mutants | `same_oracle` mutants are now run against the database and called equivalent only if the run also shows no difference; seeds hold more than one row per group (derived groups 3 values, refill periods alternate 2.5 and 200). The 14 derived/refill mutants are now killed. Audit below. | Mutation slices (counts below). |
| M5 dedicated roster/helpers | Roster controls: `app_builder_suspend/unsuspend/remove_member` (remove = ban), `forgive`, `decide`, `members`; helper functions revoked from API roles unless a line is `anyone` (then anon+authenticated, else authenticated only); `cnt_*`/`rec_*` and `limit_log` not reachable by clients; `verify_dedicated` / `snapshot_dedicated`. | r3 H2/M5: suspend, unsuspend, ban, forgive; direct `cnt`/`rec` call refused; `limit_log` unreadable. |
| L1 | `app_builder_decide` refuses a banned account. | r3 L1: approving a banned account is `rejected`. |
| L2 | `budget_fail(p, p_uid)`: at most 3 wrong answers per account per hour besides the per-app budget. | r3 L2: ten spare accounts failing five times each do not lock out an honest joiner (shared). |
| L3 | same lock as M2, plus `greatest(0, ...)` in `spend_heart` and the refill view. | r3 L3: 10 concurrent `spend_heart` lose no hearts. |

### Counts on the final code

- `data-spec-r3-probe.js`: 39/39. `app-data-regression.js`: 312/312. `data-spec-probe.js` (full, 2 runs): 303/303 each. `DATA_SPEC_FAST=1 data-spec-m2-probe.js`: 348/348. `tsc --noEmit` clean in app-template and platform.
- Mutation slices, run on the final code in 31 jobs (3 at a time). Every slice ended with zero survivors. The only failing check lines are slice artefacts: the thresholds "suite is substantial (>= 60 mutants)" and "content verification total >= 60" apply to a whole run and fail for a one-third slice (e.g. 59, 53, 49, 47 scored); no survivor, no verify miss.
  - matrix mutants killed (slice sums): cafe 59+61+58 = 178, bazaar 76+75+69 = 220, ledger 53+50+57 = 160, arcade 26+30+32 = 88, lockbox 49. All killed, 0 survivors.
  - content (ddl) mutants, verify_app: cafe 60+60+60 = 180/180, bazaar 80+79+80 = 239/239, ledger 72+71+71 = 214/214, arcade 46+47+47 = 140/140, lockbox 99/99; matrix on behaviour-changing ones: cafe 57/57, bazaar 78/78, ledger 69/69, arcade 40/40, lockbox 32/32.
  - action-body mutants (scenarios): cafe 21/21, ledger 13/13, arcade 35/35 (not run: 4, 0, 5; spec invalid after mutation).
  - dedicated target (3 slices each): clubBoard 20+20+14, cafe 54+55+55, bazaar 68+64+70, ledger 46+45+49, arcade 28+25+24, lockbox 15+14+10; all killed, 0 survivors. 179/179 checks in each slice.
- "Not run" mutants (e.g. 5 in cafe) are ones whose mutated spec the validator or database refuses (`bad_who`, `bad_fields`, `public_mismatch`); they are listed in the probe output, not scored.

### M4: audit of the "equivalent" classes (shared slices; dedicated lists have the same classes)

Totals over the shared mutant slices: same_oracle 56, restrictive_moot 37, redundant_half 36, open_wall 32, layered 13, identical 13, definer_same 2, unwritable 1, trigger_moot 1, guard_redundant 1. A class counts only with the argument and a run; each run below is the full matrix on that mutant (not only the oracle).

- identical: the mutated SQL text equals the original. Argument is the text equality; nothing to run.
- redundant_half: USING (or WITH CHECK) weakened alone where the other half enforces the same row-independent or immutable-column predicate. Run: weakening BOTH halves must be killed, and it is (pair mutants killed are counted in the probe output).
- restrictive_moot: a `frozen_*` restrictive policy weakened or dropped on a command the table's permissive policies already refuse while frozen. Run: the matrix runs the frozen app for every actor and verb; no difference.
- open_wall: `app_builder_open` weakened on a table nobody reads anonymously; the wall policy and the missing anon SELECT grant already refuse the same rows. Checked in the catalogue and run.
- layered: a WITH CHECK dropped where a trigger or other policy half enforces the same predicate on the same command. Run: killed when both are removed.
- definer_same / dedicated_constant / guard_redundant / trigger_moot / unwritable: a function or guard whose result is constant in that target, or a trigger or server-set column on a table no client can write. Each was checked against the catalogue and the matrix run.
- same_oracle (56): the mutated spec produces the same oracle verdict in every cell and the database run agrees. Sub-types: 17 "verb read added", 14 "verb create added", 6 update, 6 delete, 3 "who -> member", 3 "root -> all", 3 "and.N -> all", 3 "child removed". Argument: an added verb adds a permissive policy that is OR-ed with an existing one, so it only changes behaviour for rows the existing policy does not already admit; in these specs the extra rows are either admitted by another line for the same actor (e.g. bazaar listings#3 read vs the `own` read line), forced into the existing set by a server-set owner/uid column (create), or the rule is the same set under the actors of that table (participant rules over a two-person chat). This argument is by class, written by me, and NOT proved per mutant: for the 56 the evidence is the multi-row database run showing no difference. That is the same matrix that could share a blind spot, so I list them as unproved-but-run, not as covered. Full per-mutant lists are in the probe output (`EQUIVALENT (name) by class:`).

### Not fixed / limits

- Dedicated: after hand-over the creator is project admin, so the wall, roster and helpers can be altered by them; `verify_dedicated` and the snapshot only detect the change, they cannot prevent it. The invite budget in dedicated is per account only (no per-app counter beyond the account's own).
- `lock_actor` serialises per actor unless the action says `serialize: 'app'`; two different actors racing on shared state (e.g. a global counter) need `serialize: 'app'` in the spec, and nothing forces the author to say so.
- Real-Supabase semantics not verified (local Postgres only): `is_anonymous` claim, `email_confirmed_at`, which schemas PostgREST exposes. Helpers are granted/revoked to API roles, but I did not test against a hosted project.
- N5 residual (disposable confirmed addresses count against `join_rate`, which only slows them) is unchanged.
- same_oracle equivalences: see above, unproved per mutant.

## Round 4 fixes (in progress)

Status written when the work was paused (2026-12-09). Nothing is running and nothing is committed.

Fixed and covered by `generator/scripts/data-spec-r4-probe.js` (36 checks; 17 of its 36 pass on f921d27; its three N-D mutant checks add 3 more, 39 in all, and pass on the current code):
N-A (copy check for the acting user inside elevated actions), N-B (compiler picks the lock; app-wide unless every write is provably the caller's own rows), N-C (connected-graph key rule, `ref = ref` and `JOIN USING` refused), N-D (seeds carry every parent state owned by the actor and by others, a spare unreferenced row for restrict parents, create cells under an allowed parent combination), N-E (cafe `confirm_order` sets status `확정` in the same UPDATE; validator rule `derived_value_not_frozen`), N-F (`ratee` copied from the chat seller, only the buyer rates), N-G (dedicated approval queue capped at 100, attempts pruned after 7 days).

Known gap (round-5 review, R5-1 and R5-2): the N-B lock choice looks only at writes, and the N-E rule misses CTE and `UPDATE ... FROM` shapes and child UPDATE lines. Not fixed here; see the isolation experiment below.

Mutation slices: all 31 jobs of `scratchpad/q/jobs.txt` finished on the final round-4 tree. Their logs are newer than the last edit of matrix.js, compile.js, mutants.js and action-validator.js (the only later change is the test harness, whose default behaviour is unchanged). 0 survivors. The only FAIL lines are the whole-run thresholds (">= 60 mutants", "content verification total >= 60") that a one-third slice cannot meet. Counts summed over the slices:
- matrix mutants killed: cafe 183, bazaar 221, ledger 161, arcade 88, lockbox 49.
- content (ddl) mutants, verify_app: cafe 180/180, bazaar 245/245, ledger 214/214, arcade 140/140, lockbox 99/99; matrix on the behaviour-changing ones: cafe 57/57, bazaar 80/80, ledger 69/69, arcade 40/40, lockbox 32/32.
- action-body mutants: cafe 21/21, ledger 13/13, arcade 35/35.
- dedicated target (3 slices each): clubBoard 54, cafe 169, bazaar 203, ledger 141, arcade 77, lockbox 39, all killed; 179/179 checks per slice.

Slices still running or not started: none.

Not re-run on the final tree (do these on resume, in this order):
1. `cd generator && node scripts/data-spec-probe.js --update-golden && node scripts/data-spec-probe.js` (full M1 probe, about 17 minutes; the goldens were last refreshed by the FAST m2 run).
2. `cd generator && node scripts/data-spec-r4-probe.js` (includes the three N-D mutants).
3. `cd generator && node scripts/app-data-regression.js && node scripts/data-spec-r3-probe.js && DATA_SPEC_FAST=1 node scripts/data-spec-m2-probe.js` and `npx tsc --noEmit` in app-template and platform.
4. If any slice has to be redone: `cd generator && DATA_SPEC_ONLY=<cafe|bazaar|ledger|arcade|lockbox|dedicated> DATA_SPEC_STEPS=<mutants|ddl|actions> DATA_SPEC_SLICE=<i>/3 node scripts/data-spec-m2-probe.js` (the full list of the 31 jobs is `scratchpad/q/jobs.txt`).

Still to write when round 4 is closed: the per-class argument for the remaining same_oracle mutants (9 arcade, 14 cafe, 31 bazaar, 12 ledger by the fingerprint list) and the final "Round 4 fixes" one-line-per-finding table.

## Round 5: SERIALIZABLE and declared invariants (implemented 2026-12-09, local harness only, nothing committed, nothing applied to a hosted database)

Owner decision: "let the database detect conflicts". No action takes a lock any more; the API roles run SERIALIZABLE and a calculated value is a declared invariant checked at commit.

Changed (all under `generator/`):
- `apps-db/migrations/2026-12-07_app_data_v2.sql`, `apps-db/dedicated/base.sql`: `alter role anon / authenticated set default_transaction_isolation = 'serializable'` plus `notify pgrst, 'reload config'`; `app_builder.lock_actor` removed (definition, grants, the dedicated base now has 18 functions); `verify_app` and `verify_dedicated` report `isolation: <role> does not run serializable` when a role lacks the setting.
- `lib/data-spec/compile.js`: the action guard no longer calls a lock; the limit trigger no longer takes an advisory lock (measured: the race stays closed without it, see below); new compiled parts per invariant: a volatile SECURITY DEFINER check function `P.inv_<name>_<n>(uuid)` and two `deferrable initially deferred` constraint triggers (`trg_inv_<name>_p` on the parent, `_c` on the child) with definer trigger functions; all registered in the expected lists, so the snapshot, `verify_app` and the shared/dedicated comparison cover them.
- `lib/data-spec/validate.js`: new top-level `invariants`; `serialize` on an action is now an unknown key; new rule `computed_value_needs_invariant`; the round-4 rule `derived_value_not_frozen` is skipped for a column that has an invariant.
- `lib/data-spec/action-validator.js`: `actorScopedWrites` (the cause of R5-2) deleted; new `computedColumns` finds columns an action fills with a calculated value (sub-select in an UPDATE / ON CONFLICT assignment, a column of the FROM side in UPDATE ... FROM, an aggregate / sub-select / GROUP BY in an INSERT's select list); `lock_actor` is no longer an allowed platform function.
- `lib/data-spec/specs/cafe.js`: `serialize` removed, `invariants: [total_matches]` added (`sum(qty * unit_price) = total`, an empty total is not checked).
- Test infrastructure: `matrix.js` seeds invariant columns in a satisfying state (empty for `=`, a large cap for `<=`); `matrix-run.js` switches the invariant triggers off while the fixture is loaded and on again before the commit; `mutants.js` / `ddl-mutants.js` leave the commit-time parts to the concurrency probe (stated reason in the code); `harness/supabase-standin.sql` gives the stand-in `postgres` role the ADMIN option on anon / authenticated / service_role (the migration needs it for ALTER ROLE; see "unverified").
- Probes: new `scripts/data-spec-concurrency-probe.js` (51 checks); `scripts/data-spec-serializable-probe.js` is now measurement only; `data-spec-r4-probe.js` N-B and N-E checks rewritten for the new rules; `data-spec-m2-probe.js` isolation check replaces the "advisory lock is load-bearing" check; `data-spec-probe.js` N1 checks pass `refColumns` (they had been failing since round 4's N-C).

Invariant language (the limits): `{ name, table, column | value, op, of: { table, via, count | sum, where? } }` reads "for every row P of `table`: count (or sum) of the rows of `of.table` whose `via` is P, `op` the column of P (or the number)". One parent table, one child table linked by a ref column that points at the parent; the aggregate is `count`, `sum(col)` or `sum(col * col)`; the filter is one `{field, equals}`; against a column only `=` (the column must be optional, empty means not calculated yet) and `<=` (a cap); against a number any of `< <= = >= >`. Not expressible: conditions on one row only (use `checks`), two-level paths, conditions across two children, averages / min / max, conditions that depend on the caller or on time, a sum of a sum. The validator rule only recognises the calculation shapes listed above; a value computed in a way `computedColumns` does not recognise (for example through a function the allow-list lets in that returns a table's data) is not forced to have an invariant.

Tests (all on the final tree, local Docker, foreground):
- `data-spec-concurrency-probe.js` 51/51: shared and dedicated event seats (12 simultaneous requests for 3 seats as actions, as direct inserts and mixed; exactly 3 get in; capacity lowered under the registrations is refused), cafe confirm_order against 11 simultaneous item inserts, six simultaneous confirms (one wins), eight simultaneous add_stamp (one stamp), arcade claim_bonus 1/10, spend_heart 5/10, spend_coins(4) 2/10, 12 simultaneous scores against the limit of 5 (exactly 5); the three non-race R5-1 shapes (CTE total, UPDATE ... FROM total, later quantity change, and a later item insert): refused by the validator without an invariant, refused at commit with it; a deliberately wrong total (`sum + 1`) is refused at commit; 10 mutants of the new parts (child / parent trigger dropped, child trigger disabled, check function always true, weakened twice, sum ignoring the quantity, event cap weakened) each caught by an attack, each structural one also by `verify_app`; API roles back on READ COMMITTED: the seat race overbooks (3 / 11 / 5 / 7 / 8 / 9 seats) and `verify_app` and `verify_dedicated` name both roles; with the setting restored both are clean and the race is closed.
- `data-spec-r4-probe.js` 39/39, `data-spec-r3-probe.js` 39/39, `app-data-regression.js` 312/312, `data-spec-probe.js` FAST 293/293 (goldens refreshed), `data-spec-m2-probe.js` FAST 349/349 (goldens refreshed), `npx tsc --noEmit` clean in `app-template` and `platform`.
- Not run (the team lead runs them): the long mutation slices, the full `data-spec-probe.js`. Expected effect there: matrix mutants of the new parts are excluded on purpose, ddl mutants of the new objects are marked "not observable by the matrix" with the reason; both need one confirming run.

Measurements (`data-spec-serializable-probe.js`, one run each, local container on a laptop, so only the ratios mean something; harness retries 40001 like PostgREST). "20 users": every user fires requests back to back, no pause (worst case). "100 members": the trial cap, all 100 enrolled; assumed active at once: 10% (10 members) and 25% (25), each acting about every 150 ms (a real person is slower, so this is heavier than reality); every member is active once, in waves; 4 staff poll for the whole run. Cafe mix: menu read, order, two items, confirm, orders read; staff move orders along and stamp.
| case | mode | requests | median ms | p95 ms | max ms | retries (share) | max retries of one request |
|---|---|---|---|---|---|---|---|
| cafe, 20 users (LOAD_SCALE=3) | read committed | 4925 | 6.0 | 9.7 | 31 | 0 | 0 |
| | serializable | 4947 | 6.3 | 14.9 | 128 | 1123 (18.5%) | 11 |
| | serializable, invariant triggers dropped | 4939 | 5.8 | 14.0 | 92 | 957 (16.2%) | 9 |
| bazaar, 20 users (LOAD_SCALE=3) | read committed | 2920 | 7.4 | 13.1 | 26 | 0 | 0 |
| | serializable | 2920 | 7.8 | 14.0 | 39 | 61 (2.0%) | 4 |
| cafe, 100 members, 10 active | read committed | 2826 | 5.3 | 11.4 | 34 | 0 | 0 |
| | serializable | 2772 | 4.5 | 11.1 | 33 | 303 (9.9%) | 4 |
| | serializable, invariant triggers dropped | 2844 | 4.4 | 11.3 | 32 | 333 (10.5%) | 4 |
| cafe, 100 members, 25 active | read committed | 1773 | 6.6 | 17.1 | 32 | 0 | 0 |
| | serializable | 1778 | 5.8 | 14.9 | 40 | 182 (9.3%) | 4 |
| | serializable, invariant triggers dropped | 1793 | 5.4 | 14.2 | 49 | 128 (6.7%) | 4 |
Reading: serializable costs retries, not latency, at these sizes: nobody gave up, a request is retried at most 11 times in the worst case (4 in the 100-member runs), and the retries come mostly from several staff members working on the same orders. Median is unchanged; p95 grows by about 5 ms in the worst case and not at all in the 100-member runs. The commit-time invariant checks cost about 1 ms at p95 and a few more retries in the 20-user worst case and are inside the noise in the 100-member runs. Both end states are correct in every mode that has the checks; read committed without the invariant triggers is the only mode that can end wrong (concurrency probe).

Recorded, not solved:
- PostgREST retries a 40001 without a limit (it retried an always-failing function until the client gave up, round-5 experiment): the platform needs a request timeout in front of it, and a statement that can never succeed would hold a connection until then.
- Roles that bypass PostgREST (the platform's own admin connection, `service_role`, a creator's own SQL in a dedicated project) run at the database default, READ COMMITTED: they are not covered by the setting, and the invariants only protect them where the commit-time triggers fire (they do fire for every role unless the creator disables them; `verify_dedicated` is a detector, not a lock).
- Retrying is safe only while an action has no effect outside the database. Push, storage, e-mail or any call to an outside service from inside a transaction would run again; today actions cannot do that, but the services work in the owner's list (push, storage) must keep outside effects out of the retried transaction (for example write an outbox row and send after commit).
- The migration sets the isolation for the whole project's `anon` and `authenticated`, so in a dedicated project it also changes the creator's other tables and functions; an application that relies on READ COMMITTED behaviour there will see 40001 where it saw none.
- Unverified on a hosted Supabase project: that `postgres` may run `alter role anon / authenticated set default_transaction_isolation` (Supabase's own timeouts guide shows `alter role authenticated set statement_timeout`; the local stand-in was given the ADMIN option to mirror that), the hosted PostgREST version and its 40001 retry behaviour (verified only against v12.2.12 in a throwaway container; the PostgREST documentation states the per-role setting but neither the retry nor a minimum version), and that the config reload notification takes effect without a restart. The migration default `user_cap` is still 20; I did not change it to the owner's 100 (no instruction), the 100-member runs raise it per app with `admin_set_limits`.
- Matrix seeds are fixtures: their invariant triggers are off while loading, so a seeded state does not have to satisfy an invariant.

## Round 6 fixes (review-spec-6.md, 2026-12-09)

R6-1 (default-deny for stored values). `computedColumns` (`generator/lib/data-spec/action-validator.js`) was rewritten: it no longer looks for calculation shapes, it asks of every column an action writes (INSERT, UPDATE, ON CONFLICT DO UPDATE, also inside WITH) whether the value is provably plain. Plain: a literal / DEFAULT, an action argument, `app_builder.uid()`, `now()`, `gen_random_uuid()`, a column of the very row being updated (and `excluded.*`), a bare column (no arithmetic around it) of one row of a plain table in the same SELECT / UPDATE ... FROM when the SELECT has no GROUP BY / HAVING / DISTINCT / window / set operation, a bare column of a data-modifying WITH query's RETURNING (the id just inserted) or of a sub-select / WITH query whose own item is plain, and arithmetic / comparison / CASE / COALESCE / LEAST / GREATEST / casts / a short function list (abs, round, floor, ceil, extract, date_trunc, make_interval, length, lower, upper, trim, substr ...) over those. Everything else counts as calculated. A calculated column needs a declared invariant `column = aggregate` on exactly that table.column (`<=` and number-form invariants do not pin what was stored); if the written table has no child table pointing at it no invariant can exist and the spec is refused with `computed_value_unguarded` (a disclosed "cannot be built yet" case), otherwise with `computed_value_needs_invariant`.
Cost in expressiveness: none for the six shipped specs (cafe, bazaar, ledger, arcade, lockbox, club board, plus market and mini): the only action with a calculated value is the cafe `confirm_order` total, which already has its invariant. Newly refused shapes (all tested in the concurrency probe, section 4b): the reviewer's 4th shape (`INSERT ... SELECT p_order, x.t FROM (select sum(...) ...) x`) and its WITH form, a sub-select as a value, an aggregate with GROUP BY in an INSERT select list, arithmetic over another table's row (`i.qty * i.unit_price`), a sub-select that does arithmetic over another table, whenever the target column cannot be described by an invariant. Still accepted: values from arguments, literals, the caller, now(), the row itself, bare copies of one row (add_stamp, transfer, create_book).
R6-2 (fail closed). New `app_builder.is_serializable()` (migration, dedicated base; 19 functions in the base now). Compiled rules that depend on SERIALIZABLE check it first and raise `not_serializable` (P0001, not 40001, so PostgREST does not retry): the first statement of every action guard, the limit trigger (inside its `if`), and both invariant trigger functions (which also cover direct client writes to those tables). Decision for trusted paths: the platform admin connection opens its transactions SERIALIZABLE (it sets `default_transaction_isolation` on its own connection; the harness stand-in gives `postgres` and `supabase_admin` that role default); an admin transaction forced to READ COMMITTED is refused like any other. Test helper `asRolledBack` now begins at the role's isolation like PostgREST does. With the role setting removed, the API now fails closed (every write refused) instead of overbooking as in round 5.
R6-3 is not fixable locally and is not in the code: it is on the list to verify on a hosted project: a request timeout in front of PostgREST (nothing in the database bounds 40001 retries) and a health check that an `authenticated` request really reports `current_setting('transaction_isolation') = 'serializable'` after every config reload.
Also: the migration default `user_cap` is 100 (owner decision 2026-12-09); the regression checks about the cap pin their test apps at 20 and a new check asserts the default of 100.
Tests (final tree, foreground): concurrency probe 85/85 (new: section 4b default-deny, section 6 plain SET ROLE path refused on shared and dedicated, the reviewer's 5-per-day limit attack at READ COMMITTED refused with 0 of 10 accepted and the same attack through the API path accepting exactly 1, trusted admin path works and is refused when forced to READ COMMITTED; section 7 mutants with each assertion removed: the matching write gets through and only that one, verify_app names the changed definition, and the reviewer's attack against the mutated limit trigger stores 14 of 5), r4 39/39, r3 39/39, regression 314/314, data-spec-probe FAST 293/293, m2 FAST 349/349, tsc clean in app-template and platform. Not re-measured: the load numbers of round 5 (the assertion is one `current_setting` call per guarded write). Not run: the long mutation slices and the full data-spec-probe.
Not closed: `computedColumns` classifies by the parse tree, so a calculation hidden in a construct it treats as plain (none known) would pass; the allow-list is small on purpose. The matrix cannot see the fail-closed assertions (every cell runs at SERIALIZABLE like the API), so their mutants are tested only by the concurrency probe. A creator's own SQL in a dedicated project that opens plain READ COMMITTED transactions is now refused by the guards on the compiled tables, which is the intended effect but will surprise a creator who writes to those tables directly.

## Round 7 fixes (review-spec-7.md)

Measurement first. If any arithmetic, CASE, COALESCE or function over a stored column (the row's own columns included) counted as calculated, four shipped actions would be refused: cafe `add_stamp` (stamp_count + 1), arcade `claim_bonus` (coins + 10), `spend_heart` (hearts_stored), `spend_coins` (coins - p_cost). Ledger `transfer` and cafe `confirm_order` stay valid; bazaar, lockbox, club-board have no actions. These four are plain counters over arguments and literals on columns no other table feeds, so the literal fix would refuse correct specs without closing anything more than the column-level version does.

Implemented instead:
- R7-1: `analyseWrites` (action-validator.js) records for every written column the stored columns its value reads (through CTEs, sub-selects and RETURNING), and whether they pass through arithmetic. validate.js computes, over ALL actions, the set of foreign-fed columns (written from another table's column, a bare copy included, or from another foreign-fed column) as a fixed point. Arithmetic, CASE, COALESCE or a function over a foreign-fed column, the row's own included, is a calculated value and needs the `column = aggregate` invariant, else the spec is refused. New tests (probe section 4c): the reviewer's two steps, three steps, a second helper column, a second action, ON CONFLICT, CASE, a function; accepted: argument counters on a column no table feeds, a bare copy alone, the same steps with the invariant declared.
- R7-2: a second fixed point, client-writable-fed. A server-only column (action_only, copy, or a cap `<=` invariant column) must not be filled, directly or through other columns, from a column members can write through an access line; the refusal (`server_value_from_client_column`) names the source column. Columns pinned by an `= aggregate` invariant are exempt (the database refuses a wrong value at commit). Tests: the reviewer's checkout (names quotes.amount), a chain through an internal table (names scratch.amount), exempt with invariant, not applied to a column members may write anyway.
- R7-3: every app table gets restrictive policies `app_builder_serial_i/_u/_d` calling `app_builder.is_serializable()` (shared and dedicated). A refused insert shows as a row-level security error, a refused update or delete as zero rows. verify_app checks that these policies call the isolation check. The matrix cannot see them (every cell runs SERIALIZABLE), so they are excluded from matrix mutants with a stated reason and mutated in the concurrency probe: dropping the policy lets exactly its own write through (block insert, chat under a parent-state rule, listing status change), and the older trigger-assertion mutants now need the policy dropped too (layering is checked).

Numbers: concurrency probe 107/107, r3 39/39, r4 39/39, regression 314/314, FAST data-spec-probe 293/293, FAST m2 349/349, tsc clean (app-template, platform). No shipped action is refused.

Cannot be caught by this validator: wrong logic where the client chooses the number (total = total + p_amount, coins = coins + p_coins, a stamp for any order the caller names) or a rule the action simply does not state. The validator checks where stored values come from, not whether the action's own arithmetic is what the creator meant.

## Round 8 fixes (review-spec-8.md: R8-A1, B3)

R8-A1: the update trigger now refreshes copy columns (and now_on_update columns) inside the owner-role branch, before its early return, on both targets; the trigger is also created when a table has such a column but no update access line. The validator refuses an action that assigns a copy column (`copy_column_written`). The matrix expects the owner role's write of a copy column to be re-derived (that cell used to fail on the NOT NULL check).
B3: an aliased update target is no longer visible under its table name when resolving column sources.
Owner-role writes, rule by rule (insert BI / update BU / limit trigger / constraints): copy columns now enforced on insert and update; now_on_update now enforced for actions (was skipped: same bug); now, created_at, limits, checks, required, unique, foreign keys, invariants, serializable policies and guards: enforced for the owner role. Skipped for the owner role on purpose: field list and transitions (the action's own `who` is its permission), the uid/action_only reset on insert (that is what an action is for).
Tests: concurrency probe section 8 (reviewer's change_item attack on both targets, mutant with the owner-branch refresh cut out gets the attack through), 4c (alias). Numbers: concurrency 118/118, r3 39/39, r4 39/39, regression 314/314, FAST probe 293/293, FAST m2 349/349, tsc clean.

## Round 9 fixes (review-spec-9.md: R9-1, R9-2, R9-3)

Principle: an owner-role (action) write gets every declared rule at run time, except what elevation is for (writing columns and tables members cannot write through the table API: the field list, access lines, action_only columns). "No acting member" (uid() null: seeding, platform-side) is left as given.
- R9-1: the insert trigger refuses an owner-role insert whose uid column is another member unless the column is declared `serverSet: {kind: 'uid', forOthers: true}` (cafe stamps.customer); the update trigger refuses changing a uid column unless forOthers. Limits count and record against the caller. Validator: `uid_column_not_caller` (the value must be app_builder.uid(); a forOthers column may only be copied from a row the statement reads).
- R9-2: transitions are enforced in the owner branch: the (old, new) pair must match a declared transition and the caller must be allowed it (who), or the transition names actions (`by`; then `who` may be omitted: an action-only move). An owner-role insert must start in the default state. Validator: `state_change_not_declared` (a governed column is assigned only a literal that a declared transition leads to). Cafe: 접수 -> 확정 declared with by: ["confirm_order"].
- R9-3: created_at is the database clock for an acting member's insert (owner role included), cannot be changed by an owner-role update, and the limit log records now().
Final owner-role exemptions: field list and access lines (what elevation means); action_only columns (an action's purpose); platform-side writes without an acting member; the `who` of an action as its permission. Everything else is enforced.
Matrix: owner-role copy cell as in round 8; limit fixtures are placed platform-side (claims cleared while the owner role loads them).
Tests: concurrency probe section 9 (the reviewer's three attacks, shared and dedicated, plus four mutants). Numbers: concurrency 159/159, r3 39/39, r4 39/39, regression 314/314, FAST probe 293/293, FAST m2 349/349, tsc clean.

## Round 10 fixes (review-spec-10.md: R10-1)

The compiled action prologue sets a transaction-local marker `app_builder.action` = the action's name (`pg_catalog.set_config(..., true)`). In the owner-role transition check, a `by` move needs the marker to be one of the named actions; a who-based move needs the acting member's who AND the row scope of an update line that lets that member change the column (so "member transitions carry no row scope for actions" is closed at run time: an action cannot make a who-move on a row the member could not change through the table API). The validator is the early error: the assigned literal must be reachable by a transition that names the action or whose who covers the action's callers.
Forging: a client has no SQL path (the request settings PostgREST sets are request.*); an action body cannot call set_config (not on the allow-list; the stored-definition pass accepts exactly the compiler's prologue form and nothing else); a client that sets the marker itself only affects client writes, which never read it; every elevated action overwrites the marker in its own prologue, and owner-role writes happen only inside elevated actions, so a marker left over from an earlier action in the same transaction is never trusted by another. Not cleared at the end of an action (a function body that returns a value cannot run a statement after its result).
Tests: concurrency probe section 10 (reviewer's reopen, forged marker, by with from "*", by with who, row scope, a mutant with the marker comparison removed), both targets. Numbers: concurrency 194/194, r3 39/39, r4 39/39, regression 314/314, FAST probe 293/293, FAST m2 349/349, tsc clean.

## Round 11 fixes (review-spec-11.md: NULL fail-open class)

One emit helper, `closed(expr)` = `coalesce((expr), false)`, is now how every compiled "refuse unless" check is written (compile.js). Audit of every emitted condition (NULL today -> now):
- Transition checks, owner branch and client branch: NULL passed (fail open) -> closed(). Covers the row-scope term (R11-1) and a NULL old state (R11-2).
- `by` marker term: unset marker gave NULL -> coalesce(current_setting(..., true), '') (R11-3) and the whole term is closed().
- Governed (transition) column: nullable allowed a NULL state -> compiled NOT NULL, and the validator requires `required` (R11-2).
- Invariant check calls (three places): the check function never returns NULL; wrapped in closed() anyway.
- Limit trigger's `who` test: has_role never NULL; now `coalesce(..., true)` (unknown means the limit applies).
- Field list (`v_allowed` blocks): NULL means no allowance (closed already); the final `is distinct from` comparison is never NULL.
- Copy readability: `not exists (...)`; exists is never NULL, a NULL scope drops the row, so refused (closed already).
- uid / created_at / initial-state checks: `is distinct from` and `is not null` only (never NULL).
- Action guard: app_builder.require(cond) raises unless cond is true (closed already).
- RLS policy expressions: NULL is "not allowed" for permissive and restrictive policies (closed already).
- Platform helpers in_app, has_role, app_writable, is_serializable: never NULL (tested). Roster / dedicated functions that did `if not X`: now `if X is not true` (migration lines for in_app, throttle_take, budget_ok, v_ok, rolcreaterole; dedicated is_creator and v_ok).
Tests: concurrency probe section 11 (NULL row scope through an action, NULL state, unset marker on a fresh session; mutants that drop each protection, plus layered ones). Numbers: concurrency 224/224, r3 39/39, r4 39/39, regression 314/314, FAST probe 293/293, FAST m2 349/349, tsc clean.

## Round 12 fixes (review-spec-12.md: empty values vs invariants and checks)

Decision: "optional + check" is not allowed. A column an invariant reads (sum, times, where field, via, a `<=` cap) or that a range / not_negative / compare check covers, or the `when` column of a required_if, must be `required` (validator: `invariant_input_optional`, `check_column_optional`), and the compiler makes those columns NOT NULL whatever the spec says. An optional "is set" flag can sit next to a checked value. `=` invariants keep their optional column (empty means "not calculated yet").
Second layer (fails closed without the first): compiled range, not_negative, compare and required_if checks are `coalesce(check, false)` (an empty value is refused); the invariant check function treats a child row with an empty input (sum, times, where field, via) as a violation; a `<=` invariant with an empty cap is a violation (an empty cap allows nothing).
Shipped specs that needed `required: true`: cafe order_items.unit_price (a copy column), arcade wallet.coins and wallet.hearts_stored (action_only with defaults), bazaar ratings.ratee (a copy column; its `ratee <> rater` check passed on an empty value).
Tests: concurrency probe section 12 (the reviewer's seats attack and cafe attack, an empty cap, a where filter, compare, validator refusals, mutants that remove each NULL protection in turn).
Derived views with a `where` on an optional column are display only and unchanged.
Recorded, no code: a unique key with a NULL part allows duplicates (NULLs are distinct; the invariants do not count rows with an empty via, and via is now required for them; `nulls not distinct` needs PostgreSQL 15+ if wanted); odd `sub` claims fail with a cast error (closed), upper case or braces normalise to the same uuid, and Supabase signs `sub`.
Numbers: concurrency 262/262, r3 39/39, r4 39/39, regression 314/314, FAST probe 293/293, FAST m2 349/349, tsc clean.

## Round 13 fixes (review-spec-13.md: extreme values, required_if, unique-key oracle)

R13-1: one helper, `finiteCond(expr, type)` in compile.js, closes each type at the type level. It is used by the column DDL (a `check` on every numeric, date and timestamp column whether or not the spec declares a rule) and by the action prologue (`select app_builder.require(coalesce((<finite>), true), 'bad_value')` for every numeric, date and timestamp argument, before the who check; a NULL argument is left to the body as before).

| Type | What it accepts that a rule would not expect | Closed by |
|---|---|---|
| numeric | NaN, Infinity, -Infinity (NaN sorts above every number) | finiteness check on the column; prologue check on arguments |
| date | 'infinity', '-infinity' | same helper |
| timestamp (timestamptz) | 'infinity', '-infinity' | same helper |
| int, money (int4, int8) | nothing special; overflow raises | no change |
| text | length up to the cap only; NUL bytes refused by the type | existing `char_length` check |
| enum | only the IN list | existing check |
| geo (float8 lat/lng) | NaN and Infinity fail `between` (NaN sorts above every number) | existing range check |
| bool, user, ref (uuid) | nothing extra | none |
| interval, float, json, array | not offered by the spec language | n/a |

Not closed: very early or very late finite dates (year 5874897 and similar) are valid dates; a rule about "reasonable" dates is a declared check (`compare`), not a type rule.

Regression fixed: only the `when` column of a `required_if` is forced NOT NULL; the target stays optional (`inputOf` skips `required_if` targets).

R13-2: validator WARNING `unique_existence_oracle` (the result now carries `warnings`, errors unchanged) when a unique key covers a non-user column that not every member can read (no `member`/`anyone` read line with `which: all` that includes the column). Behaviour is unchanged; the spec stays valid. Recorded: a duplicate-key refusal, or a silent `on conflict do nothing`, tells a member whether a value exists. Scoping the key per owner avoids it.

Tests (probe section 13, shared and dedicated): NaN, Infinity and -Infinity through the table API on a `not_negative` column and on a min-only range; 'infinity' and '-infinity' on timestamp and date; an update to NaN; the same values as action arguments (`bad_value`); mutant dropping only the action line (the column check still refuses), mutant dropping the finiteness checks (NaN passes `not_negative`, and `sum(price)` becomes NaN), both dropped (an action stores Infinity); required_if in both directions plus a mutant that drops it; validator warning present, absent when readable, absent without a unique key.

Goldens refreshed (arcade, the only shipped spec with a numeric column). Numbers: concurrency probe 332/332, r3 39/39, r4 39/39, regression 314/314, FAST data-spec-probe 293/293, FAST m2 349/349, tsc clean (app-template, platform).
