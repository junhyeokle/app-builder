# Phase 8 — Follow-up round and completeness gate (session 006, 2026-11-16)

## Follow-up round 1 (derived from combined findings)
| Test | Why added | Result | Evidence |
|---|---|---|---|
| F1 cross-app read through guard-accepted permissive policies in one shared DB | ISS-0023 rested on structure only; B4 r1 / S3 / S4 showed the model writes such policies | CONFIRMED in throw-away Postgres: an account that exists only "through app B" read app A's `using (true)` and `to authenticated using (true)` tables; an anonymous client read the `using (true)` table (not the `to authenticated` one) | `evidence/EVD-0019_cross_app_policy_test.js` (output in SESSION_006) |
| F2 slug traversal in DELETE / preview routes | ISS-0016 traversal + ISS-0003 could combine into arbitrary directory deletion | NOT PRESENT: both routes use `resolveProjectDir` (strict regex + containment). Traversal remains only in chat/apk routes → generator scripts | `platform/lib/generated-projects.ts`; verifier C6 |
| F3 session cookie readable by preview script | Decides the impact of ISS-0004 | `@supabase/ssr` default `httpOnly: false`, `path "/"` (library constant); cookie name observed in EVD-0016. Browser execution not performed | `node_modules/@supabase/ssr/dist/main/utils/constants.js` |
| F4 independent falsification of 10 claims | AUDIT_RULES: CRITICAL/HIGH need independent reproduction | 9 HOLD, 1 PARTLY (wording), 0 refuted | `reviews/PHASE7_INDEPENDENT_VERIFICATION.md` |
Follow-up round 2: NOT USED. Remaining candidates all need new owner approval or a browser/device and would not change the verdict category (see "Unverified").

## Audit of the audit
**Scope vs coverage.** 20 components, 15 requirements, 22 test cases. Every route under `platform/app/api` and all 8 generator entry scripts were read; both dev databases inspected at catalog level; freeform path exercised 10× + 6 modifications + 1 APK. The **template path was never run end-to-end** (static + container only); it is the path with ISS-0001.
**Evidence quality.** CRITICAL: ISS-0001 (container on unmodified file + independent probe), ISS-0002 (container + model probes + independent reading; not chained on the host by design), ISS-0016 (two halves confirmed separately; not chained). HIGH: 0003, 0004 runtime; 0005, 0013, 0014, 0022 absence-by-reading; 0006 guard + throw-away DB; 0018 trials; 0020 inferred; 0023 structure + throw-away DB.
**Deviations and auditor errors.** (1) Two throw-away-Postgres tests (policy recursion, F1) went beyond the literally approved container scope (ISS-0001/0002/0006); same isolation, zero cost, disclosed to the owner. (2) Owner-supplied "account A" was the owner's main account; all writes were filtered to audit-created slugs and pre/post counts verified. (3) Six invalid modification invocations (shell quoting), no cost. (4) Early miscounts of generated projects, corrected in session 002. (5) Phase 5 acceptance was judged by reading code, not operating apps.
**Assumptions still standing.** Vendor prices/limits as published on 2026-11-16; dev environment representative of the intended production design (no production exists); model behavior at n=2 per scenario.
**Unverified areas (explicit).** Generated apps running in a browser/device; end-user sign-up in generated apps (ISS-0020); load, concurrency, memory/CPU; failure injection (restart, network loss, model/API outage, DB outage); template path end-to-end; discovery step as a filter for steering; real-browser exploitation of ISS-0004; `npm audit`/licence scan; accessibility and mobile UX; iOS; EAS failure/stuck path (ISS-0009); long-term reopen after dependency upgrades; behavior with more than 2 users.
**Contradictions resolved.** PROBLEM.md "resolved" items: 4 of 8 P0 only partly fixed (EVD-0011). README "freeform cannot be modified" vs code: code wins (ISS-0010), confirmed by 6 runs.
**Confidence.** High that the system is not ready for public multi-user launch (multiple independent, reproduced, release-blocking findings). Low on any quantitative rate (success %, latency percentiles, cost at scale).

## Gate decision
First pass complete across phases 0–7; one follow-up round done; open items are listed as unverified rather than silently dropped. Gate PASSED for issuing a verdict limited to the stated acceptance bar (public multi-user launch) and the stated evidence.
