# Remediation log (after the audit closed)

> **기록 문서 (2026-12-11 표시)** — 2026-11 수정 기록이다. 감사 항목별 현재 상태는 [FINAL_REPORT.md](FINAL_REPORT.md) 맨 위, 전체 현황은 [docs/STATUS.md](../../docs/STATUS.md).

## 2026-11-18 — P0 round 1 (branch `fix/p0-audit-findings`, uncommitted working-tree changes on top of baseline `715294cc…`)
Author: executor agent; independent review: code-reviewer agent (verdict REQUEST CHANGES → 9 code-only follow-ups applied); retests by the auditor with the audit's own fixtures.

| Issue | Change | Retest | Result |
|---|---|---|---|
| ISS-0001 | `modify.js`, `generate.js`, `freeform.js`, `build-apk.js`: argv-based `execFileSync`, no shell | EVD-0015 C2 fixture, unmodified apart from the new files | marker NOT created; commit subject contains the literal `$(…)` |
| ISS-0002 (a) | `resolveModelPath`: model paths only under `src/`, realpath containment, no `node_modules`/`.git` segments (case-insensitive); `schema.sql` exception only for generate.js's first write | 19+7 probe inputs; container run with a stub model returning `metro.config.js` + `node_modules/…` | all rejected before any write; `src/…` (incl. new subdirectory) still written |
| ISS-0002 (b) | `build-validate.js`: allowlisted env, timeouts with SIGKILL | EVD-0015 C1 fixture through the real `validateBuild` | build ok; config marker sees no secret-named variable |
| ISS-0016 (path half) | `lib/slug.js` + check at the top of all 8 generator scripts; 400 in chat/apk/cancel/progress routes; DB CHECK in `schema.sql` + migration file (NOT applied) | EVD-0015 C4 fixture | `Invalid project slug`; outside file untouched. All 15 existing slugs/dirs valid under the new pattern |
| ISS-0003 | DELETE removes the directory only when the RLS-scoped delete returned a row; else 404 | code review only | two-account runtime retest PENDING (no credentials file) |
| ISS-0004 (ownership) | preview route: 401 without session, 404 unless owner | anonymous requests to `*.png` / `*.svg` preview paths | 401 (was 200). Cross-user runtime retest PENDING |
| ISS-0005 (part) | apk route: status guard, conditional update decides who spawns | code review only | not exercised |
tsc exit 0, eslint exit 0, `node --check` on all generator files.

## Still open after this round
- ISS-0016 remainder, now with a concrete path found by the reviewer (HIGH): users can still insert/rename their own rows, so they can claim an unused slug — including a deleted project's — and inherit its leftover directory/spec file and its tables in the apps DB (tables are never dropped on delete). Needs server-only writes with a service-role key + column/insert restrictions + table cleanup or slug tombstones.
- Preview on the platform origin (ISS-0004 remainder): generated script can read its owner's session cookie; needs a separate preview origin.
- Not exercised with the fixed code: a real generation, a real modification, an APK build (paid); two-account delete/preview tests.
- Migration `platform/supabase/migrations/2026-11-18_slug_shape_check.sql` not applied to any database.
- Unchanged by design: ISS-0005 quotas, ISS-0006/0023 (tenancy decision), P1–P3.

## 2026-11-18 — Small-fix batch (same branch, uncommitted)
Author: executor agent (`small-fixer`); independent review: code-reviewer agent (`small-reviewer`, verdict REQUEST CHANGES: 2 HIGH, 5 MEDIUM, 6 LOW → 13 follow-ups A–M + one further guard tightening applied); re-verification by the auditor. No paid API call, no database connection, nothing committed. Database-side behaviour (chat lock, stale-build expiry, table rollback, atomic schema apply) is verified by reading and with fake clients only — NOT against a live database.

| Issue | Change | Check | Result |
|---|---|---|---|
| ISS-0017 | progress route returns 404 when the RLS-scoped select finds no row | code review | not exercised at runtime |
| ISS-0012 | chat route: 400 for malformed JSON, non-string/empty/NUL message, > 4000 chars | code review | not exercised |
| ISS-0015 | page/API selects are explicit column lists; `last_error`/`spec` no longer sent; chat response no longer returns `spec`. Migration `2026-11-18_hide_internal_columns.sql` (table SELECT → column grant) written, NOT applied | grep: no `select('*')` left in `platform/app`, `platform/lib` | code half done; DB half pending owner |
| ISS-0008 | per-project chat lock on existing columns (`progress_stage` non-null = in flight, `updated_at` = holder token, stale after 60 min), released in `finally`; cancel clears only a stale lock; DELETE refuses (409) while locked or building | reviewer confirmed acquisition is atomic and nothing else writes the token during a turn | not exercised at runtime |
| ISS-0009 | APK child output → `<state>/logs/apk-<slug>.log` (0600); `building_apk` older than 60 min expires to `apk_failed`; APK claim requires the chat lock free; final status write conditional on the claim token; failure reason stored | code review | not exercised (no EAS build) |
| ISS-0019 | root cause: only stdout was captured and a log line containing "safety net" matched `/SAFETY/i`. stderr now captured, guard rejection has its own user message, SAFETY rule case-sensitive, realtime added to `PLATFORM_LIMITS`; 401/403/429 matching limited to HTTP context | code review | not exercised with a model |
| ISS-0020 (prompt part) | sign-up confirmation rule in `ENV_CONSTRAINTS`; template `signUp` returns `needsConfirmation`, login screen says to confirm by e-mail | code review | mailer limit (2/h) unchanged — needs SMTP |
| ISS-0021 | one explicit rule: new field = `alter table … add column if not exists` (nullable or NOT NULL with literal default) on own tables; side tables for extra fields forbidden; destructive changes declined. Guard tightened to match | probe | included in 73 cases |
| ISS-0006 (policy part) | policy check is now positive: every USING / WITH CHECK must contain `auth.uid() = <column>` (or a correlated `exists` on an own-prefix parent: alias required, `alias.col = auth.uid()` AND `alias.col = <policy table>.col`), no OR / NOT / BETWEEN, no dollar-quoting, no `to anon` / `to public`; quoted table names must be lowercase. `DB_RULES` states the same rule | `generator/scripts/sql-guard-probe.js`: 73 cases, 0 mismatches; 12 existing schemas still accepted; auditor's own 20 + 5 bypass attempts all rejected | CTAS half of ISS-0006 still open |
| ISS-0007 | `lib/schema-rollback.js`: tables that did not exist before a generation are dropped on its failure or SIGTERM/SIGINT (own prefix only, no CASCADE); modify flows apply new SQL in one transaction with savepoints | fake-client tests by the author; reviewer confirmed pre-existing tables are never dropped | not run against a database |
| ISS-0011 (part) | sessions/specs/logs move to `<generated-projects>/.state` (override `APP_BUILDER_STATE_DIR`), read fallback to the old in-repo location; delete cleans both | code review | 6 old spec files remain tracked in git |
| ISS-0013 (part) | `/login/reset` (same reply whether or not the e-mail exists) and `/login/update-password` (form unlocks only on the PASSWORD_RECOVERY event) | checked against installed `@supabase/ssr` 0.12.7 types | not exercised; needs redirect URL allow-listed |
tsc exit 0, eslint exit 0, `node --check` on all generator files.

### Owner actions for this batch
- Apply `platform/supabase/migrations/2026-11-18_hide_internal_columns.sql` to the platform project (and `2026-11-18_slug_shape_check.sql` from the previous round). Columns added later must be added to the grant.
- Add `<site-origin>/login/update-password` to the platform project's Redirect URL allow-list; check Site URL.

### Known limits of this batch
- The chat lock, APK claim and stale expiry are built on columns the owner can still write directly through the Supabase API (ISS-0016 remainder). They prevent accidental overlap, not deliberate abuse, until project-row writes are server-only.
- Two overlapping generations for one slug could drop each other's new tables (review finding 7); unreachable while the lock holds, same dependency on ISS-0016.
- Cancel force-kills the generator ~2 s after SIGTERM, so table cleanup can be cut short on a slow connection.
- On a 409 from delete the sidebar shows its generic failure alert, not the reason.
- Not done: README corrections (ISS-0010), CTAS in the SQL guard (ISS-0006), removal of tracked `generator/specs/*.json`.
- Nothing in this batch or the previous one has been exercised with a real generation, modification or APK build. (Superseded on 2026-11-19 for generation and modification — see below. APK build still not exercised.)

## 2026-11-19 — Small-fix batch 2, database changes applied, paid verification run (same branch, uncommitted)
Author: executor agent (`small-fixer`), three rounds; independent review: code-reviewer agent (`small-reviewer`), two passes (pass 1: REQUEST CHANGES — 1 CRITICAL, 3 MEDIUM, 4 LOW; pass 2: CLEARED for the paid run with 1 new HIGH, 1 MEDIUM, 2 LOW — all applied); re-verification by the auditor after each round.

### Owner approvals used (2026-11-19)
- Apply both pending platform migrations and verify: used once.
- One paid generation + one modification (about $0.2–0.3): used once, 2 generation-model calls. Not a standing budget.
- Two-account retests: declined for now (no credentials file) — still pending.

### Database changes applied to the development PLATFORM project
`2026-11-18_slug_shape_check.sql` and `2026-11-18_hide_internal_columns.sql`, in one transaction that committed only after 35 role-simulated checks passed (script: scratchpad `apply-migrations.js`; dry run first, then commit).
- 21 read/write shapes copied from the platform code succeed as `authenticated` (RETURNING limited to the selected columns, as PostgREST generates it — confirmed in PostgREST source `Query/SqlFragment.hs` `returningF` and `Plan.hs`).
- Refused as intended: `select last_error`, `select spec`, `select *`, `update … returning *` (42501); five malformed slugs (23514); a row owned by someone else (42501); any anonymous read (42501).
- Through the real REST endpoint with the anon key: HTTP 401 / 42501 for anonymous reads.
- NOT verified: a signed-in browser session against the real stack (no test account). Undo statements are in each migration file's header.

### Code changes
| Issue | Change | Check | Result |
|---|---|---|---|
| new (found while reading) | Cancelling a modification left the model's edits in the tree and the next modification committed them. New `lib/modification-guard.js` (both modify flows): signal while editing → restore last commit and exit 1; `cleanStart()` reverts leftovers of a killed run; restore scope is exactly `src/` + `supabase/schema.sql`; once the DB step starts a signal is ignored and the run finishes with exit 0 | `scripts/modification-guard-probe.js`, 35 checks in throwaway repos | pass; cancel itself not exercised on a live run |
| new | `expo export` wrote straight into `dist/`, which the preview serves, so a cancel or a rollback left a broken or wrong preview. Export now goes to `.expo/preview-next`; `publishPreview()` swaps on success (commit first, then publish); rollback/cancel discard | real scaffold + symlinked `node_modules` + template source: 22 checks; then the paid run | pass (paid run: `dist/` published, nothing staged left behind) |
| ISS-0006 (rest) | `create table` / `create index` bodies are an allow-list: nothing after the column list (no CTAS, inherits, partition, like), no SELECT outside strings, `references` only own-prefix tables or `auth.users`, function calls only from `ALLOWED_FUNCTIONS` (shared with `DB_RULES`) | probe | see totals below |
| new CRITICAL (review pass 1; predates batch 1) | `E'\''` is a complete string for Postgres but the guard read on to the next quote, so one "statement" could carry `; drop table …`. Fix (a) lexer: reject any quote directly after an identifier character or `&` (E'', U&'', B'', X'', N''), any backslash in a literal, unterminated quotes, nested block comments; (b) backstop: all model SQL goes through `runModelStatement` (`queryMode: 'extended'`, verified in installed pg 8.23.1 source) so Postgres refuses multiple commands | before the fix the auditor reproduced ACCEPTED (guard saw 3 statements, Postgres would run 5). After: rejected. Against the real apps DB (read-only): `select length(E'\'')` = 1; two commands via `runModelStatement` → 42601 | fixed |
| new HIGH (review pass 2) | JS `\s` treated U+00A0 / U+3000 as whitespace, Postgres as identifier characters → a twin table `"name<NBSP>"` without RLS. Outside literals, quoted names and comments only printable ASCII + `\t \n \r` is accepted; NUL rejected anywhere | probe + auditor's 8 own cases (Korean comments, literals and policy name still accepted) | fixed |
| ISS-0022 (small part) | `lock_timeout` 5 s / `statement_timeout` 15 s on every connection that applies model SQL (`set local` inside the atomic transaction); timeout → normal rollback path and a Korean message | real apps DB (read-only): both settings take effect | lock wait itself not provoked |
| new MEDIUM | Freeform apps were all named "app-template" (web title, APK). `freeform.js` sets `expo.name`; APK build falls back to the row's `app_name` | paid run: `app.json` name = generated app name | pass; APK not built |
| new MEDIUM | Cancel outcomes made deterministic in `generator-runs.ts`: a cancelled run's result stands only if durably applied (modification applied / generation ok); UI waits for the real outcome, at most 30 s | code review, tsc | not exercised live |
| ISS-0009 / cancel | `KILL_GRACE_MS` 2 s → 20 s (handlers need a DB round trip); analyze scripts defer exit until the child finished cleaning up; `finished` flag stops a late cancel from dropping a successful generation's tables | code review | not exercised live |
| new | `POST /api/projects` without `mode` created a template project → freeform by default | code review | no caller exists today |
| new | Template login title hard-coded `Todo` → app name; template `app.json` name written by `generate.js` | app-template tsc | template path not run |
| known limit of batch 1 | Failed delete shows the server's reason; DELETE/PATCH errors are Korean user sentences, raw DB error no longer returned | tsc, eslint | not exercised |
| new | Scaffold copied `.claude/`, `.omc/`, `AGENTS.md`, `CLAUDE.md`, `.DS_Store` from app-template into every generated project → skipped in both copy paths | paid run: none present | pass |
| ISS-0010, ISS-0015 (rest) | README / PROBLEM.md / ROADMAP corrected (freeform is the only UI path and is modifiable; "compiles and bundles ≠ works as requested"; legacy project ref removed; password reset exists; session-mode DB URL required) | read | — |
| ISS-0011 (rest) | `generator/specs/proj-*.json` ignored. Still tracked, to untrack at commit time: `proj-4w01ru.json`, `proj-sbfk6n.json` | — | pending commit |

Totals after the last round: platform `tsc` 0, `eslint` 0, app-template `tsc` 0, `node --check` on all generator files; `sql-guard-probe.js` 152 cases + 8 apply checks, 0 mismatches (12 real schemas accepted); auditor's own probe 43 attacks rejected / 27 legitimate accepted.

### Paid verification run (generator scripts spawned as the platform spawns them; not through the HTTP routes)
Request: reading-log app with login, own rows only, add/edit/delete, status filter; one fixed reply to the clarifying question; then "add a memo field to existing items".
| Step | Result |
|---|---|
| Discovery | 1 question (3 s), then finalized. The synthesized description now says "A React Native / Expo application … expo-router … @expo/ui" (before the 11-15 change this stage designed React web apps) |
| Generation | ok in 64 s, 0 repairs; 9 files / 23.9 KB under `src/`; no root config files; committed; preview published; app name written to `app.json`; Korean UI text; sign-up screen tells the user to confirm by e-mail |
| Schema | 1 table with own prefix, RLS on, 4 owner policies (`auth.uid() = user_id`) — accepted by the tightened guard and present in the DB as written |
| Modification | applied in 63 s, 0 repairs; `alter table … add column if not exists memo text` (the new deterministic rule; in the audit the same request was declined once and done via a side table once); column present in the DB; second commit; preview republished; nothing staged left behind |
| Cost | 2 generation-model calls (budget 3), about $0.21 at the audit's measured rate |
| Cleanup | test table dropped, directory removed, no state files, no platform row; generated-projects count back to 23 |
Not covered by this run: the chat route (lock, input validation), cancel, a failing build / automatic repair / rollback, a guard rejection on real model output, shared-data apps (the audit's failing scenario), the template pipeline, APK build, the app running in a browser or on a device.

### Still open
- ISS-0016 remainder (HIGH): project-row writes are not server-only; a user can claim an unused or deleted slug and inherit leftovers. Needs the service-role key (owner action) — locks and claims below it stop accidents, not abuse.
- ISS-0004 remainder: preview is served from the platform origin.
- ISS-0005: no per-user limits or spend cap. ISS-0018: "success" still means compiles and bundles. ISS-0023: tenancy decision. ISS-0013/0014/0022 remainder.
- Two-account runtime retests (delete, preview) and a signed-in check of the column grant.
- Not done: `middleware.ts` → `proxy.ts` rename (deprecation only; deliberately left out of a bug batch).
- Noted by the fixer, not changed: 13 existing generated projects have `.omc/state` (agent replay logs copied from app-template) committed in their own git repos — an APK build of those projects would upload it to EAS; all generated apps share the deep-link scheme `apptemplate`; preview asset URLs contain the platform repo's folder name; a cancelled question turn may leave its message in the discovery session file.
- Owner action still needed: add `<site-origin>/login/update-password` to the platform project's Redirect URLs.

## 2026-12-01 — Launch-prep batch: preview origin, server-only writes, limits, account deletion, generator guards, model layer (same branch, uncommitted)

No database change, no paid call, no commit in this batch. Everything below was verified offline (probes with fake Supabase/LLM clients, stand-in child processes) plus `tsc`, `eslint` and `next build`. Nothing was run against a real Supabase project, a real browser, a real model or EAS.

Process: three executor lanes on disjoint files (preview / server / generator), two independent reviews, fixes, a second independent review of the fix round, fixes again, then the orchestrator's own re-run of every check.

### Preview (ISS-0004)
- Preview is served from a separate origin: `PLATFORM_ORIGIN` (required), `PREVIEW_ORIGIN` (per-project `scheme://{slug}.<suffix>` pattern), `PREVIEW_TOKEN_SECRET`. Links are HMAC tokens in the path, 2 h TTL, renewed by the workspace 5 min before expiry. `frame-ancestors` comes from `PLATFORM_ORIGIN`, not the request URL.
- Production refuses (503, reason logged once) when `PREVIEW_ORIGIN` is missing (`ALLOW_SAME_ORIGIN_PREVIEW=1` to override) or is a fixed origin without `{slug}` (`ALLOW_SHARED_PREVIEW_ORIGIN=1` to override).
- `middleware.ts` → `proxy.ts`.
- Files: `platform/lib/preview-origin.ts`, `platform/proxy.ts`, `platform/app/preview/[slug]/[[...path]]/route.ts`, `platform/app/api/projects/[slug]/preview-url/route.ts`, `platform/app/projects/[slug]/project-workspace.tsx`, `platform/scripts/probe-preview-token.mjs`.

### Server (ISS-0016, ISS-0005, ISS-0013)
- Project-row writes go through the service role (`platform/lib/supabase/admin.ts`, `lib/project-store.ts`); slugs are server-generated (`proj-` + 12 random chars); every write in a chat turn is conditional on the lock token. In production without the key, writes answer 503 (`APP_BUILDER_ALLOW_NO_SERVICE_KEY=1` to override).
- Limits (`lib/usage-limits.ts`, env-configurable): generations 10/day, modifications 30/day, questions 60/day, APK builds 3/day, 20 projects per user (enforced in the database function `platform_create_project`), 1 concurrent turn per user, 3 server-wide, server-wide daily caps of 300 paid turns and 20 APK builds. A pre-build turn claims its generation up front and gives it back if no build starts. Usage is keyed by a salted HMAC of the normalised e-mail (`APP_BUILDER_USAGE_KEY_SALT`, ≥ 32 chars) so delete-and-re-register does not reset it.
- Generator runs: overall timeout (`APP_BUILDER_GENERATOR_TIMEOUT_MINUTES`, default 20, clamped 1–120), exit tracking, cancel reports whether a live process was signalled, usage released when the generator cannot start, APK spawn errors handled, APK build treated as stale after 90 min, a project with a running APK build cannot be deleted.
- Account deletion: `/account` page and `DELETE /api/account` (current password required). New work is refused while deleting, running processes are waited for (45 s, then 409 with nothing deleted), a tombstone under `<state>/account-deletions/` survives a crash and is swept later (`platform/scripts/sweep-account-deletions.mjs`).
- Migrations written, NOT applied: `platform/supabase/migrations/2026-12-01_usage_events.sql` (usage table + `platform_create_project`), `2026-12-01_server_only_project_writes.sql`. `schema.sql` matches both.

### Generator (ISS-0018 partial, plus items noted on 2026-11-19)
- `lib/sql-guard.js`: policy-cycle check including policies already in the database (`pg_policies`; fails closed when unreadable), function allow-list inside policies, sub-selects in a policy limited to the parent lookup, index and constraint names must carry the project prefix, any `__` name must be the project's own, identifiers over 63 bytes rejected, `app_builder_` policy names reserved, a duplicate policy (42710) is compared with the deployed one and rejected when it differs. `lib/db-rules.js` tells the model the same rules.
- Per-app identity: scheme `appbuilder-<slug>`, Android package `com.appbuilder.<slug>` with Java and Kotlin keywords avoided (`lib/slug.js`, `lib/scaffold.js`).
- Project repos: baseline ignore files always written; a `.git` is moved aside only when git itself says it is not a repository; inherited `GIT_*` variables stripped.
- Discovery turns journal the pre-turn session/spec to disk; cancel restores it, and a turn killed outright is restored by the next turn. A failed template generation no longer leaves a spec for an app that was never built.
- `app-template/metro.config.js` + `scripts/metro-asset-paths.js` (asset URLs no longer contain the platform folder name); `generator/scripts/clean-project-junk.js` (dry-run by default; never run with `--apply`).
- Correction to the 2026-11-19 note: 12, not 13, existing generated projects have agent state files committed in their own repos.

### Model layer (new feature, generator only)
- `generator/lib/llm/` (catalogue, call surface, Gemini and Claude providers); the six generation/chat scripts call it; `lib/gemini.js` and `lib/model-config.js` removed. Model chosen by `APP_BUILDER_GENERATION_MODEL` / `APP_BUILDER_CHAT_MODEL`, defaults unchanged. Selectable: the two Gemini models in use plus ten Claude models; Fable listed but locked; nine further Gemini ids listed but hidden; Gemini prices are null. Every run reports `llmUsage` (tokens and USD) in `RESULT_JSON`.
- Fixed on the way: `modify.js` threw a ReferenceError on every run (missing import).
- Not done: platform UI for choosing a model, per-model metering, any real Claude call (`ANTHROPIC_API_KEY` not configured).

### Verification (orchestrator's own final runs, 2026-12-01)
| Check | Result |
|---|---|
| `platform`: `npx tsc --noEmit`, `npx eslint .` | exit 0, exit 0 |
| `platform`: `npx next build` | compiled; one Turbopack warning (dynamic filesystem access in `lib/generated-projects.ts` traces the whole project) |
| `platform/scripts/probe-server.mjs` | 88 passed, 0 failed |
| `platform/scripts/probe-preview-token.mjs` (with a real export) | 26 checks passed |
| `generator/scripts/sql-guard-probe.js` | 218 cases + 21 apply checks, 0 mismatches; the 12 real schemas accepted |
| `generator/scripts/modification-guard-probe.js`, `session-cancel-probe.js`, `app-identity-probe.js`, `llm-layer-probe.js` | all pass (llm-layer 74 checks) |
| `node --check` on generator and app-template scripts; `app-template` `tsc` | clean |
The fixers also ran mutation checks (one fix removed at a time) on the server probe; those runs were theirs, not repeated here.

### Owner actions to activate (order matters)
1. Apply `2026-12-01_usage_events.sql`.
2. Put `SUPABASE_SERVICE_ROLE_KEY` and `APP_BUILDER_USAGE_KEY_SALT` in `platform/.env.local`, restart.
3. Apply `2026-12-01_server_only_project_writes.sql`. (Undo 3 before ever removing the key.)
4. Set `PLATFORM_ORIGIN`, `PREVIEW_ORIGIN`, `PREVIEW_TOKEN_SECRET`.
5. Supabase Auth: add `<site-origin>/login/update-password` to Redirect URLs; keep e-mail change disabled.

### Still open
- Unverified against real systems: grants and the RPC after the migrations, the advisory lock under real concurrency, `auth.admin` calls, the `pg_policies` read and the 42710 comparison, a real browser on the separate preview origin, a real generation / modification / APK build with these changes (the stricter guard may reject more model output), EAS honouring `.easignore`.
- Several accounts can occupy all server-wide slots (no sign-up gate or per-IP throttle). E-mail aliases on other domains and Gmail dots still give separate usage keys.
- Generator child processes orphaned by a server restart are not tracked; a worker that leaves the process group while holding stdout would leak the user's slot until restart.
- ISS-0018 beyond the static checks ("success" still means compiles and bundles), ISS-0022 job model, ISS-0014 operations readiness, ISS-0023 tenancy (one auth pool and one anon key for all apps).
- Account deletion does not remove a user's apps' tables in the apps database or those apps' end users. Terms and privacy text are missing.
- Feature gaps are tracked separately: `FEATURE_GAPS.md`, `docs/research/`.
