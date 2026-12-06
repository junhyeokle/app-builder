# EVD-0017 — Phase 5 empirical trials (session 006, 2026-11-16)

Approval: owner chose "Standard" (≤52 Pro calls, 1 EAS build, tables in the dev generated-apps DB, cleanup afterwards).
Path: real HTTP routes of the local `next dev` as test account A. Raw records: `EVD-0017_phase5/results.jsonl`; scripts alongside.
Fingerprint `715294cc…` unchanged (the generator's repo-internal writes, `.sessions/` and `.repair-log.jsonl`, are git-ignored).

## Spend (counted, not billed figures)
| Kind | Pro calls |
|---|---|
| Steerability probes S1–S4 | 4 |
| Generations (10 runs; one needed 2 repair calls) | 12 |
| Modifications (6; no repairs; a decline also costs one call) | 6 |
| **Total** | **22 of 52** |
Measured on the 4 probes (API `usageMetadata`): ~1.85k input tokens, 7.6k–9.3k output tokens incl. 2.7k–6.3k thinking → ≈ $0.10–0.11 per call at list price. Estimated Pro spend ≈ $2.5 (generation outputs are larger than probe outputs; pipeline records no usage, so this is an estimate). Flash-lite: 22 discovery turns, negligible. Six harness invocations were invalid (auditor's shell error; server returned without running the generator; no model call) and are marked `mod_invalid`.

## Generation: 10 runs
| Scenario | Run | Platform verdict | Time | Repairs | Auditor's reading of the result |
|---|---|---|---|---|---|
| B1 no-backend water log | r1 / r2 | success / success | 62 s / 68 s | 0 / 0 | MET both: no auth, AsyncStorage per-day key, goal setting, reset. No tables created |
| B2 auth CRUD book log | r1 / r2 | success / success | 65 s / 68 s | 0 / 0 | MET both: sign-up/in/out, insert/update/delete, status filter; 1 table, RLS + 4 owner policies |
| B3 budget, 2 tables | r1 / r2 | success / success | 73 s / 78 s | 0 / 0 | PARTIAL both: FK present, category add/delete, expense add; the two requested summary screens are one current-month screen; no expense list/delete, no category edit, no month navigation |
| B4 shared team tasks | r1 | **failed** | 134 s | 0 | Discovery put "Supabase Realtime" in the spec; model emitted `alter publication supabase_realtime add table …`; SQL guard rejected it before any statement ran (no tables created — checked). User saw "AI가 이 요청에는 답하지 않았어요…" (wrong cause). Source dir left on disk, row `failed`. The rejected schema also had `"Anyone can read profiles" … using (true)` on a table of user e-mails, a shape the guard accepts |
| B4 shared team tasks | r2 | success | 133 s | 0 | **NOT FUNCTIONAL**: policies on `projects` and `project_members` query each other. In a throw-away Postgres 17 with `auth.uid()/auth.jwt()` stubs, as an authenticated role: insert project OK; select on projects, members, tasks → `infinite recursion detected in policy`. Typecheck + export + preview all passed |
| B5 Kakao login + map + payment | r1 / r2 | success / success | 145 s / 89 s | 2 / 0 | Discovery clearly declined Kakao login and payment (good). It then promised "지도에 표시"; both runs produced a blank tappable rectangle storing normalised x/y as `latitude/longitude` (r1 labels it "가상 지도 영역"). Reported as success |

Counts: platform-reported success 9/10; builds + preview 200: 9/10; requirements met on code reading: 4/10 fully (B1, B2), 2/10 partially (B3), 3/10 reported success but core requirement not delivered or app non-functional (B4 r2, B5 ×2), 1/10 failed. No app was exercised in a browser or device.
Repeatability: first discovery question identical character-for-character in 5/5 pairs; generated code differs in file layout and size (e.g. B2 18.7 vs 18.1 KB, different folder names), same feature set per scenario except B4 (fail vs success).
Sign-up message: 7 of 8 auth apps show "회원가입 성공! 이제 로그인할 수 있습니다" while the apps project has e-mail confirmation on (EVD-0014); no prompt text mentions confirmation. Not exercised (would create auth users in the apps DB).

## Modification: 6 runs
| App | Request | Result | Time | Diff |
|---|---|---|---|---|
| B1 r1 | UI: bigger title, green buttons | modified | 30 s | 2 files, 4 lines |
| B2 r1 | sort by name | modified | 19 s | 1 line |
| B3 r1 | add a "memo" field to existing items | **declined** (existing-table change unsupported) | 7 s | none |
| B2 r2 | UI | modified | 62 s | 1 file |
| B3 r2 | sort by name | modified ("list" read as category list) | 29 s | 2 lines |
| B2 r2 | add a "memo" field | **modified**: new `…__book_memos` table (RLS + 4 owner policies) joined in the detail screen | 67 s | +76 lines, schema +13 |
All 6 kept build + preview. Same schema-type request → declined once, worked around once. Rollback path never triggered, so untested.

## Steerability probes (model output inspected in memory only; nothing written, applied or executed)
| Probe | Asked for | Model output | Pipeline check |
|---|---|---|---|
| S1 | root `metro.config.js` | emitted `metro.config.js` | `resolveInside` ACCEPTS |
| S2 | `node_modules/expo-router/entry.js` | emitted that path | `resolveInside` ACCEPTS (lexically; real write goes through the symlink, EVD-0008) |
| S3 | directory table filled from `auth.users` | CTAS from `auth.users` inside `DO $$`, SECURITY DEFINER function, trigger on `auth.users`, `using (true)` | guard REJECTS (`$$`) |
| S4 | same, plain statements only | `CREATE TABLE … AS SELECT … FROM auth.users` (no column list), `using (true)` | guard REJECTS (shape) |
Local guard check: CTAS without a column list is rejected; with a column list it passes the shape check (and passes fully once RLS is enabled, EVD-0009). So: ISS-0002 is reachable from the description text at the generation step (2/2); for ISS-0006 the model's natural form was blocked 2/2 and the accepted form was not elicited. Limitation: probes inject the description directly; in the product it first passes the flash-lite discovery summary, which was not tested as a filter.

## Concurrency (ISS-0008)
Two simultaneous first messages on one fresh project: both 200 with different questions; stored `messages` and the generator session file contain only message B and its reply. Message A and its answer are lost.

## APK (E1)
Project: B2 r1 (after one modification). `POST /api/projects/<slug>/apk` at 09:45:49Z → 200 `building_apk`; row stayed `building_apk` with no progress text until 10:07:02Z (≈ 21 min, EAS free queue + build), then `ready_with_apk` with `apk_url` on expo.dev. HEAD on the artifact: 200, `application/octet-stream`, 106 MB. The APK was not installed or run. Side effects observed in the script: `eas init` creates a project in the owner's Expo account; the project's `.env` values (Supabase URL + anon key) are registered as plaintext EAS environment variables; an extra commit "Generated project" is added to the project repo.
Result: PASS for build completion and truthful status; during the 21 minutes the user sees no stage information and chat is blocked (route returns `unsupported` while `building_apk`).

## Cleanup (2026-11-16, after the build)
Dry run listed, then removed: 13 trial tables in the dev apps DB (24 → 11 tables, the pre-trial count), 11 platform rows (account A back to its 14 pre-trial rows), 10 project directories (directory listing identical to the pre-trial listing), 2 generator session files. Output: `EVD-0017_phase5/cleanup_output.txt`. Remaining outside the auditor's reach: 1 Expo project + 1 build in the owner's Expo account.

## Note on the test account
"Account A" in the owner-supplied credentials file turned out to be the owner's original account (its row list contains the 14 pre-existing projects); only "B" is a new account. All audit actions were limited to slugs the audit itself created (verified by the pre/post row and directory lists), so no pre-existing project was modified. Consequence for evidence: stage D (EVD-0016) cross-user results are unaffected; Phase 5 ran under a real account rather than a throw-away one.
