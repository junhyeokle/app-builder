# Session 006 — Phase 5 empirical trials

- Baseline: `b904c1f` + dirty tree, fingerprint `715294cc…de8604` verified before and during (unchanged).
- Date / environment: 2026-11-16; local `next dev`; dev Gemini key; dev Supabase projects; owner's Expo account.
- Permissions and budget: owner approved the "Standard" option (≤52 Pro calls, 1 EAS build, dev apps-DB tables + cleanup). Used: 22 Pro calls (≈ $2.5 estimated), 1 EAS build.
- Prior handoff read: SESSION_005, `reports/PHASE5_TRIAL_PLAN.md`.

## Tests performed (EVD-0017)
10 generations (5 scenarios × 2), 6 modifications, 4 steerability probes (in-memory), 1 concurrency test, 1 EAS build, 1 container check of generated policies.

## New issues
ISS-0018 (HIGH), ISS-0019 (MEDIUM), ISS-0020 (HIGH, inferred), ISS-0021 (LOW). Updated ISS-0002, 0006, 0008.

## Deviations from the plan
- Scripted discovery used one fixed reply for every question (plan allowed per-type replies); every run finalised after exactly one question.
- Modification set: UI ×2, behavior ×2, schema ×2 on B1/B2/B3 as planned, but the two schema requests went to different apps (B3 r1, B2 r2).
- The repeat probe (S4) was used for a plain-SQL variant of S3 rather than an identical repeat, because S3's rejection reason (`$$`) left the main question open.
- Six modification invocations were invalid (auditor's zsh word-splitting mistake); the server answered without a generator run; records marked `mod_invalid`, no cost.
- Acceptance checks were done by reading generated code and one container DB test, not by operating the apps.

## Cross-system implications
- The pipeline's only quality gate is "compiles and bundles". The trials show three distinct things it cannot see: a schema that breaks at query time, a promised feature replaced by a placeholder, and a requirement silently merged or dropped (B3). This is the functional counterpart of the security root cause: checks are syntactic.
- The SQL guard both over-blocks (legitimate Realtime publication → user-visible failure) and under-blocks (`using (true)`, column-list CTAS). Shared-data apps are exactly where both happen, and they are the apps that the shared-tenancy model (Q-0013) makes most dangerous.
- Positive, measured: 9/10 runs produced a building app in 62–145 s; single-user CRUD apps (B1, B2) met every stated requirement in both runs; every created table had RLS; discovery declined unsupported features clearly and repeatably; modifications were small and surgical; cost per Pro call ≈ $0.10.

## Side effects and cleanup
Removed after the APK build finished: 13 trial tables, 11 rows, 10 directories, 2 session files; pre-trial counts restored and verified (apps DB 11 tables, account A 14 rows, 23 directories). Still present: 1 Expo project + build in the owner's Expo account (APK 106 MB); `.repair-log.jsonl` gained 3 lines (git-ignored).
Discovered at cleanup: credentials "A" are the owner's original account, not a throw-away one. No pre-existing row or directory was touched (verified by lists), but future sessions must keep filtering by audit-created slugs, never by "all rows of A".

## Phases 6–9 (same session)
- Phase 6: `evidence/EVD-0018` (job model, failure behavior, cost model, tenancy facts/options); ISS-0022, ISS-0023.
- Phase 7: independent verifier agent, 10 claims: 9 HOLD, 1 PARTLY (wording), 0 refuted (`reviews/PHASE7_INDEPENDENT_VERIFICATION.md`).
- Phase 8: follow-up round 1 (F1 cross-app policy read in throw-away Postgres: app-B account rows=1 on both permissive tables, anonymous rows=1 on `using (true)`, 0 on `to authenticated`; F2 delete/preview slug validation present; F3 cookie httpOnly:false). Round 2 not used. Gate passed.
- Phase 9: `reports/FINAL_REPORT.md`, verdict NOT_READY.
- Scope disclosure: the two throw-away-Postgres tests (policy recursion, F1) exceeded the literal container approval of session 004; same isolation, zero cost.
- The owner-supplied credentials file was deleted from the scratchpad at session end.

## Next-session handoff
Cleanup; Phase 6 (cost model from measured tokens; tenancy limits); Phase 7 synthesis; Phase 8 gate.
