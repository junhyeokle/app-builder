# EVD-0018 — Phase 6: reliability, operations, economics, tenancy (session 006, 2026-11-16)

Method: code reading (IMPLEMENTED), measurements from EVD-0013/0014/0017 (MEASURED), vendor documentation looked up 2026-11-16 (external, may change; marked VENDOR). No new paid call, no load test, no failure injection on real services.

## 1. Latency and throughput (MEASURED, n small)
| Operation | n | Observed |
|---|---|---|
| Discovery turn (flash-lite) | 22 | 3–4 s |
| Generation incl. typecheck + web export | 10 | 58–142 s; simple apps 58–78 s, larger/repair 89–142 s |
| Modification | 6 | 7 s (decline) – 67 s |
| APK build | 1 | ≈ 21 min, no progress information meanwhile |
Percentiles are not reported: n is too small. Concurrency, CPU and memory were NOT measured (no load test; running generated-code builds on the host on purpose is outside the audit rules). Structural facts instead: every generation runs `tsc` and `expo export` (Metro bundler) as child processes of the single web server host; there is no queue or concurrency cap (ISS-0005), so N simultaneous users = N simultaneous bundler runs on one machine.

## 2. Job model and failure behavior (IMPLEMENTED; not failure-injected)
- A generation is one HTTP request held open for its whole duration (1–2.5 min observed; up to 10 min model timeout + unbounded build). No route `maxDuration`, no job table. Behind a typical proxy/serverless timeout the response would be lost while the work continues.
- `lib/build-validate.js` runs `execFileSync` with **no timeout**: a hung `expo export` blocks that generator process indefinitely; nothing reaps it.
- Children are spawned `detached` (`generator-runs.ts`), and the run registry is an in-memory `Map`. If the web server restarts mid-run, the child keeps running and writing files/tables, but nobody records its result; the row keeps its previous status with a stale `progress_stage`. No recovery sweep exists (grep: none).
- Retries: model calls retry up to 4× on retryable errors with 6/12/18 s waits; each successful Pro call is billed; repair adds up to 2 more Pro calls. A generation that fails after schema apply leaves tables (ISS-0007); a guard rejection leaves the source directory (EVD-0017 B4 r1).
- Observability: 0 `console.*` statements in `platform/app` and `platform/lib`; no logging/monitoring/tracing library; no request or job IDs; the only diagnostic store is `last_error` on the row and the git-ignored `.repair-log.jsonl`. Token usage is not recorded anywhere.
- Backups/restore, incident response, rollback of the platform itself: nothing in the repo (ISS-0014).

## 3. Cost model (MEASURED per call; projected figures are arithmetic, not observations)
- Pro call (probes, API usage metadata): 1.85k input + 7.6–9.3k output tokens (36–68 % of output is thinking) ≈ **$0.10–0.11** at $2 / $12 per 1M tokens (VENDOR list price; no free tier for this model).
- Observed calls per successful generation: 1.2 on average over 10 runs (one run needed 2 repairs). Per generation ≈ $0.12–0.35; worst case by code (32,768-token cap × 3 calls) ≈ $1.35. Modification ≈ $0.10. Discovery < $0.01.
- Nothing limits how many generations a signed-up user starts (ISS-0005). Illustration only: 100 users × 10 generations/day ≈ $120–350/day at observed sizes.
- VENDOR limits that bind first: Gemini preview-model rate limits are per API project and not published per model (one shared key for all users); EAS free plan ≈ 15 Android builds/month for the whole platform (one Expo account), low-priority queue (21 min observed for one build).
- Disk: each generated project directory holds source + `dist` (≈ 4–6 MB observed earlier) and symlinks one shared 577 MB `node_modules`; every project therefore depends on the template's current dependency versions (a template upgrade changes the build of every old project).

## 4. Tenancy analysis for Q-0013 / Q-0015 (facts and options; the choice is the owner's)
Current design: ONE generated-apps Supabase project for all customers' apps. Isolation = table-name prefix + RLS written by the model + a syntactic SQL guard.
Facts established:
| Fact | Class |
|---|---|
| All generated apps share one `auth.users`: an end user who signs up in app X is the same account in app Y (same e-mail/password); a customer cannot see, export or delete "their app's users" separately | IMPLEMENTED (one project, EVD-0013: 2 users for 11 tables of 9 apps) |
| All apps ship the same anon key and URL; any app's client can address any other app's tables, protected only by that table's policies | IMPLEMENTED |
| Policies of the form `using (true)` / `to authenticated` are accepted by the guard and were written by the model without being asked (B4 r1) and when asked (S3, S4). In a shared project "authenticated" means "a user of ANY app" | IMPLEMENTED + OBSERVED model output; not applied to the real DB |
| The generator role bypasses RLS and can read `auth.users` | OBSERVED (EVD-0013) |
| Auth settings (e-mail confirmation, sender, redirect URL, rate limits) are one set for every app | OBSERVED (EVD-0014) |
| Built-in auth mailer: ~2 e-mails/hour per project; free plan: 500 MB database, 50k MAU, project paused after ~1 week of low activity, 2 free projects per account | VENDOR |
| A customer's data cannot be handed over, backed up, restored or deleted per customer except by table-prefix operations; DELETE leaves tables behind (ISS-0007: 1 orphan table found) | IMPLEMENTED + OBSERVED |
Options (not evaluated by experiment):
| Option | What it changes | Cost/complexity signal (VENDOR, to re-check) |
|---|---|---|
| A. Keep one shared project, harden | Keeps cost flat; requires a least-privilege generator role, schema-per-app instead of prefixes, policy validation, per-app auth separation cannot be achieved (single `auth.users` remains) | No extra vendor cost; shared limits remain |
| B. One Supabase project per generated app (or per customer) via the Management API (`POST /v1/projects`; "Supabase for Platforms") | Real isolation of data, auth users, keys, limits; customer can claim/export the project | Paid org required; compute billed per project (docs example: $25 org plan + ≈ $15/month per small instance; Nano instances can scale to zero); project creation is asynchronous (health polling) |
| C. Hybrid: shared project for previews/drafts, dedicated project when the customer publishes | Limits cost to published apps; needs a migration path from shared to dedicated | As B for published apps only |
Which of these fits is a product/price decision; evidence relevant to it: every confirmed cross-tenant risk in this audit (ISS-0006, `using (true)`, shared sign-up limits, ISS-0020) exists only because of the shared project.

## 5. Other Phase 6 items
- Privacy/data retention: no retention rule, no account deletion (ISS-0013); user prompts and full conversations are stored in `platform_projects.messages` and sent to Google's API; no notice of this in the UI (no privacy page).
- Licence: generated projects carry the Expo template's `LICENSE` file (MIT, © 650 Industries) as the project's licence file; ownership/licence of generated code is not stated anywhere.
- Supply chain: generated apps may only import from the template's fixed package list (prompt rule; not enforced by a check — a missing import fails the build, an existing-but-unintended package passes). `npm audit` was NOT run (would send dependency lists to the registry; not in the approved scope).
- Accessibility / mobile compatibility of generated apps and of the platform UI: NOT assessed (no browser/device session in this audit). INSUFFICIENT_EVIDENCE.
