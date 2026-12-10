# Security review: data-spec compiler M0+M1 and the v2 migration

> **기록 문서 (2026-12-11 표시)** — 데이터 양식 보안 검토 라운드 1 기록이다. 개별 항목의 현재 상태는 확인 안 됨.

Date: 2026-12-07 (harness clock). Everything ran on the local Docker harness (`zz-wall-*` containers, 127.0.0.1, removed after each run). No real database, no `.env`, no model calls, and the repo was not changed.

Scripts and output are in `scratchpad/review-spec/`:

| Script | What it does | Output |
|---|---|---|
| `a-validators.js` | Pure JS: spec validator, compiler and action validator | `a-out.txt`, `nasty.sql` |
| `b-db.js` | Migration, roster and matrix attacks | `b-out.txt` |
| `c-nasty.js` | Applies the injection-attempt spec | `c-out.txt` |

Run them from `generator/` with `node <script>`.

## Verdict

**The wall does not hold as built.** The core redesign holds against every route tried:
- The model writes no SQL.
- Identifiers are strictly `[a-z0-9_]`, and literals are quoted correctly whatever `standard_conforming_strings` is set to.
- The app claim plus roster check works.
- TEMP is revoked for every role.
- The cap holds under a race.

But four things in the new code break the four properties:
1. A wildcard bug lets one app's teardown delete another app's tables (property 1 and data loss).
2. The roster RPCs let any account, from any app's token, squat, fill or strip another app's roster and roles (properties 3 and 4).
3. The access matrix cannot detect a compiler bug that widens a write rule, which is exactly what it exists to catch.
4. The action allow-list has a scope hole that reaches `pg_catalog`. It is latent until actions are compiled in M3.

## Summary

| # | Severity | Finding | Reproduced |
|---|---|---|---|
| S1 | CRITICAL | `teardown_app` / `verify_app` treat `_` in a prefix as a LIKE wildcard. Tearing down `club_board` dropped `clubxboard__notes` along with its data. | yes |
| S2 | HIGH | The access matrix misses widened `WITH CHECK` on update and create policies: 0 mismatches with both mutated to `true`. | yes |
| S3 | HIGH | Roster integrity: `firstMember` role squatting, the 20-seat cap filled with free accounts (the creator gets `app_full`), and `leave`/`enrol` accepting any app's token. A cross-app `leave` handed the owner's `max:1` role to the next joiner. | yes |
| S4 | HIGH (design) | X2 is not closed on the web either. The exchange takes the shared-pool token, which every app's page holds, and an `Origin` header proves nothing to a creator with curl. | reasoning |
| S5 | MEDIUM (HIGH at M3) | Action validator: a CTE name declared anywhere makes the same bare name legal everywhere. `UPDATE pg_settings` then set `statement_timeout = 0` and `work_mem = 1GB` session-wide on the pooled API connection, and they persisted after the request. | yes |
| S6 | MEDIUM | X5: raw `LOCK TABLE … ACCESS EXCLUSIVE` by an API role holding another app's token still succeeds. "No SQL path" holds today for PostgREST, RPC, GraphQL and Realtime, but S5 shows the first SQL path to be added is not airtight. | yes |
| S7 | MEDIUM | Join-limit denial of service: 10 free accounts use up the per-app budget of 50 failures an hour, which blocks honest joiners indefinitely. 100 pending approval requests close an approval app. | by construction (author measured the budget) |
| S8 | MEDIUM | `compile()` trusts `spec.app`. A spec naming another app compiles to `configure_app('victim', {"method":"anyone"})` plus tables in the victim's namespace. | compiled (not applied) |
| S9 | LOW | No modification path (re-apply fails: fail closed). Supabase schema reserve list incomplete. Over-long generated names throw (fail closed). Policy-text check in `verify_app` also uses LIKE with `_`. | partly |

**Refuted (held under attack):**
- SQL injection through every spec field. Enum values, defaults, `fieldIn` and labels containing `'); drop …; --`, `$f$`, `\'`, `*/ /*`, U+2028 and `U&'…'` compiled, applied and were stored verbatim (`c-out.txt`). Re-applying with `standard_conforming_strings = off` failed closed.
- pg_temp hijack: TEMP is false for anon, authenticated, service_role, authenticator and `app_*_owner`.
- The cap race: 40 concurrent enrolments left exactly 20 on the roster.
- Cross-app reads with the wrong token: 0 rows (the author's matrix, re-checked).
- `set_config`, `LOCK`, qualified operators and `current_user` in actions are all rejected.

---

## S1 — CRITICAL: one app's teardown destroys another app's data (LIKE wildcard)

`teardown_app` (migration lines 801, 816, 822) and `verify_app` (965, 974, 1029, 1038, 1058) select objects with `relname like (p || '\_\_%')`. The `__` is escaped, but every `_` inside the prefix is a single-character wildcard. Prefixes may contain `_` (`^[a-z][a-z0-9]*(_[a-z0-9]+)*$`).

**Reproduction** (`b-db.js` R1):
1. Deploy `clubxboard` (victim, one row `VICTIM DATA`) and `club_board`.
2. `verify_app('club_board')` already reports `clubxboard__notes: not owned by the owner role`. It sees the victim's table as part of its own app.
3. `teardown_app('club_board')` runs.
4. The victim's tables are gone (`[]`), and `verify_app('clubxboard')` now reports `relations differ: actual  expected clubxboard__notes`.

**Who can trigger it:**
- Any creator. Pick a project name whose prefix equals the victim's with `_` at a differing position, then delete your project.
- Also an honest creator by accident: deleting `my_app` wipes `my1app`, `myxapp` and so on.
- It drops tables with CASCADE, plus functions and types.

**Fix:**
- Never use LIKE for names. Compare exactly: `pg_catalog.left(c.relname, pg_catalog.length(p) + 2) = p || '__'`, or `starts_with(relname, p || '__')`. Apply this in `teardown_app`, `verify_app` (all five places) and the policy-text check (lines 1009–1010).
- Add a regression test with a `_`-prefix app next to its wildcard twin.
- Gate teardown on a dry-run list that must equal `app_builder.expected[p]`.

## S2 — HIGH: the access matrix cannot see a widened write rule

The matrix *is* generated from the spec. `whichEval` is an independent JS oracle that never reads SQL; that part is good. But each update cell tries one alternative value per column (`altValue`: the first enum value that differs, the first number in range), and each create cell tries one valid row. Neither looks for the boundary of the rule. So a compiler bug that widens `WITH CHECK` is invisible.

**Mutation test** (`b-db.js` R6, market spec, 166 cells):

| Mutation | Mismatches |
|---|---|
| None (baseline) | 0 |
| `items_upd_1` and `items_upd_2` `WITH CHECK (true)` (the seller can now move an item to `done`; the buyer can set any status) | **0** |
| `items_ins_1` `WITH CHECK (true)` | **0** |
| Public read widened to `open OR reserved` | 2 (caught) |
| Field trigger also lets the buyer change `price` | 1 (caught) |

The author's three mutations are all USING/read-side mutations, which the matrix does catch.

**Fix.** For every update line, generate the *forbidden* transitions as well: each enum value outside a `fieldIn`/`field` condition, the owner or `$me` column pointed at someone else, a `ref` pointed at a parent row the actor cannot see, and a range or `compare` boundary ±1. Do the same for create. Then make a fixed mutation suite part of the probe, so CI fails if any mutation survives:
- every `using` → `true`
- every `with check` → `true`
- drop each permissive line
- drop each restrictive wall
- widen each trigger's `allowed` list

## S3 — HIGH: roster integrity (an app vs its own users, and app vs app)

These are reproduced in `b-db.js` R2 and R3.

**`firstMember` squatting.** In an `anyone` app with `boss {grantedBy:{firstMember:true}, max:1, canSuspend:true}`, whoever enrols first becomes boss. A squatter did (`[{"squatter":true}]`). Prefixes are slugs, which are guessable, and the creator is not enrolled at provisioning.

**Cap fill.** 1 squatter plus 19 free accounts, then the creator: `{"ok":false,"error":"app_full"}`. Anonymous sign-in is on, so the accounts cost nothing.

**Cross-app `leave` and `enrol`.** Neither checks the token's app (only `actor_check` does):
- `app_builder_leave('cafe')` with a token for *another* app returned `{"ok":true}` and removed cafe's boss. The role cascades away with the roster row.
- The next joiner was then granted boss through `firstMember` (`[{"thief":true}]`), because `firstMember` means "nobody holds it now", not "first ever".
- `app_builder_enrol('cafe')` with another app's token: `{"ok":true}`.
- So D's code can silently enrol its users into C (using C's 20 seats) or make them leave C.

**Fix:**
- Provisioning enrols the creator and grants every `firstMember` role to the creator. The current "first to join" rule becomes "creator at provision" and never fires again; store a `granted_once` flag.
- `enrol`, `leave` and `decide` require `app_builder.app() = p`. The relay mints the token after an app-bound login, so a user joins only through that app.
- Refuse anonymous users (`is_anonymous` claim, or `auth.users.is_anonymous`) in `enrol` unless the spec opts in, and do not count them toward the cap. Otherwise the cap is a denial-of-service lever.
- When a holder of a `max` role leaves, do not hand the role to the next joiner. The app's creator re-grants it.

## S4 — HIGH (design): the X2 residual is wider than stated

Design F-1 says the web is checked by `Origin` and only the APK is unprovable. But the exchange (`POST /v1/session/exchange`) takes the user's **shared-pool** access token. Every app's page holds that token, and its refresh token, in its own storage. D's page can send both to D's creator, who calls the exchange for app C with any `Origin` header from curl. `Origin` binds browsers, not attackers.

Result: for every user who is in both C and D, D's creator gets C tokens indefinitely. The 20-user cap bounds the damage but does not close it.

**Fix (pick one and state it):**
- App code never holds a shared-pool token. Login happens per app through the relay (an app-bound OAuth/PKCE flow whose redirect is the app's own origin or deep link), and the relay returns only `app = P` tokens. The exchange endpoint is removed. The APK still has no binding, so the cap stays there.
- Or accept the residual explicitly for web and APK, and keep the cap and the "pre-publication only" rule.

## S5 — MEDIUM now, HIGH at M3: the action allow-list's CTE scope hole reaches pg_catalog

`action-validator.js` collects every `CommonTableExpr` name from the whole body into one set. `checkRelation` then accepts any bare relation with one of those names, in any statement and at any query level. The bare name resolves through the function's search path (`pg_catalog, pg_temp`) to the real catalog relation.

These bodies were **accepted** (`a-out.txt`): `cte_scope_pg_settings`, `cte_scope_pg_proc`, `pg_stat_activity`, `cte_inner_scope_same_stmt`, `cte_shadow_other_app`. The last one becomes another app's table if a future search path ever includes `public`.

**Runtime** (`b-db.js` R5). The accepted body was created as M3 would (definer, owner `app_cafe_owner`, `search_path = pg_catalog, pg_temp`) and called by a member:

```sql
begin atomic
  with pg_settings as (select 1 as name) select name from pg_settings;
  update pg_settings set setting = '0' where name = 'statement_timeout';
  update pg_settings set setting = '1GB' where name = 'work_mem';
  with pg_proc as (select 1 as proname) select 1;
  return (select pg_catalog.count(*)::text from pg_proc);
end
```

- The request returned `{"n":"3426","st":"0","wm":"1GB"}`.
- The pooled API connection **after the request committed** still had `statement_timeout = 0` and `work_mem = 1GB`. The `pg_settings` rule uses `set_config(…, false)`, which is session-level. It persists for every later request on that connection unless PostgREST re-applies the role settings per request.
- `role` and `request.jwt.*` are not in `pg_settings`, so identity is not reachable this way.

**Fix:**
- Resolve CTE names by scope: a bare name is legal only inside the `SelectStmt`/`WithClause` that defines it and below. Simplest: reject any bare relation name that is not a CTE of an enclosing `WITH` on the current path.
- Make the M3 post-creation check mandatory, not optional: every relation and function OID in `prosqlbody` and `pg_depend` must be one of `public.P__*`, a CTE, or the allow-listed functions.
- Add a regression case for each accepted body above.

## S6 — MEDIUM: X5 (LOCK), and whether "no SQL path" holds

The author's claim is reproduced (R7): `LOCK TABLE public.cafe__notes IN ACCESS EXCLUSIVE MODE` as `authenticated` with an unrelated app's token returns `LOCK acquired`. Any table with an update or delete access line grants UPDATE/DELETE to the shared `authenticated` role, and that is enough.

**Is there an SQL path today?**
- PostgREST issues only SELECT/INSERT/UPDATE/DELETE with filters, plus RPC calls to functions in `public`/`graphql_public` that the role may execute: the `app_builder_*` roster RPCs.
- `pg_graphql` generates DML only. Realtime evaluates RLS only.
- None issues LOCK or calls `set_config` with a caller-supplied value. So as configured, "no SQL path" holds.
- It becomes false at the first compiled action that passes S5-style holes, or at any PostgREST-exposed function written with dynamic SQL.

**The real fix: per-app API roles.** The relay mints `role = app_P_user`, which `authenticator` is a member of, and grants go to that role only. LOCK, sequence and large-object reach is then confined to the app's own tables. Without them, any future SQL path turns X5 back into cross-app denial of service. Until they exist, also:
- Keep the action validator rejecting `LockStmt`, row locking and `pg_*`.
- Fix S5.
- Add a CI check that no function in `public`/`graphql_public` that anon/authenticated can execute contains EXECUTE or is not SQL-standard.

Verify on hosted Supabase that `authenticator` can be granted thousands of roles (M7).

## S7 — MEDIUM: the join limits are themselves a denial-of-service lever

- **Failure budget.** The per-app budget (50 failures an hour, counted across all callers) means 10 free accounts × 5 wrong codes keep an invite-code app closed to honest joiners every hour. While the budget is spent, even the right code gets `app_rate_limited`. The author accepted this ("honest joiners wait up to an hour"), but an attacker can repeat it every hour.
- **Approval queue.** It is capped at 100 pending requests per app. Fill it with free accounts and `approval` apps refuse everyone.
- **Fix.**
  - Apply the budget per IP or device at the relay, not per app in the database.
  - Let valid codes bypass the app budget. Check the code first, then count the failure. The per-user throttle and IP limit bound guessing.
  - Refuse anonymous accounts (S3).
  - Expire pending requests after N hours and cap them per user per hour.

## S8 — MEDIUM: `compile()` does not bind the prefix

The design says `app` is "filled by the platform; the model cannot change it" (A-1), but `compile(spec)` uses whatever `spec.app` says. A spec with `app: 'victim'` compiled to `select app_builder.configure_app('victim', '{"method":"anyone"}', …)` plus `create table public.victim__attacker_notes …` (`a-out.txt`). If the pipeline ever forwards the model's JSON, one build re-opens another app's join and adds tables to its namespace. `set_expected` then overwrites the victim's expected list, so `verify_app` alarms only after the fact.

**Fix:**
- `compile(spec, { prefix })` overwrites `spec.app` with the provisioned prefix.
- The compiled script asserts `app_builder_apps.project_id` = the building project before `configure_app`.
- `configure_app` / `set_expected` take the project id and refuse a mismatch.

## S9 — LOW

- **Careless creator.** There is no modification path (M5 not built). Re-applying a compiled spec fails on the first `create table` (shown in `c-out.txt`), so nothing is dropped or widened silently today. The danger is a future shortcut of "teardown and recompile". M5 must keep the design's rule: every destructive change needs a creator-confirmed diff and a snapshot. Access lines are rebuilt per table in one transaction, with the S2 matrix run before commit.
- `RESERVED_APPS` / `provision_app` omit hosted schemas: `pgsodium_masks`, `_realtime`, `_analytics`, `pgmq`, `pgtle`, `supabase_admin`-owned schemas, `tiger` and others. An existing schema is already refused. A future schema that Supabase creates on extension enable could collide with an app named the same. Prefix app schemas (for example `a_<prefix>`).
- An over-long table plus check name makes `compile` throw in `quoteIdent` (fail closed, crash rather than a validation error). Validate the generated-name lengths in `validateSpec`.

## Must be verified on real Supabase before any use

1. `revoke temporary … from public, anon, authenticated, service_role` sticks, including after restart and upgrade, and Supabase does not re-grant it (`has_database_privilege(r, db, 'TEMP')` for every API role and `authenticator`).
2. Platform-signed `app = P` tokens are accepted by PostgREST and Realtime, and **no GoTrue hook or setting lets a user obtain a top-level `app` claim**. `user_metadata` is user-editable; the claim must not be read from it.
3. Whether PostgREST re-applies `statement_timeout`/`work_mem` per request. S5 showed session-level GUCs persisting on a pooled connection. Also whether any `DISCARD`/`RESET` runs between requests.
4. Whether `authenticator` can be a member of many `app_P_user` roles, and the PostgREST role-switch cost (the S6 real fix).
5. `pg_graphql`: introspection or exposure of `public.P__*` to anon/authenticated, and that `graphql_public` exposes nothing else executable.
6. The anonymous sign-in rate and whether `is_anonymous` is in the JWT (S3, S7).
7. The admin can `create role … nologin`, `grant … with set true`, `alter … owner to app_P_owner` and `drop owned` under supautils.
8. Everything the author already lists in report §"Must be verified" items 1–13.
