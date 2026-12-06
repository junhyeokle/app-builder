# Session 004 — Approved zero-cost runtime stages A, B, C, D(partial)

- Baseline commit / dirty status: `b904c1f` + dirty tree; fingerprint `715294cc…de8604` verified at start and end (unchanged).
- Date / environment: 2026-11-16; local macOS; Docker 29.8.2; dev Supabase projects (read-only).
- Permissions and budget: owner approved stages A–D (see AUDIT_STATUS). Spend cap 0; spent 0.
- Prior handoff read: SESSION_003 staged plan.

## Plan and acceptance criteria
Run exactly the approved stages; stop at their boundaries. Acceptance: each CRITICAL/HIGH issue either reproduced by a method different from session 002, or explicitly left pending.

## Tests performed
- A: TEST-0015 tsc/eslint/next build → pass (EVD-0014).
- B: catalog queries → TEST-0002, 0013 runtime-verified; new ISS-0016; Q-0003/0016/0019 resolved (EVD-0013).
- C: C1 config execution, C2 shell injection through real modify.js, C3 SQL effect, C4 slug traversal through real freeform-modify.js → all reproduced (EVD-0015).
- D: anonymous requests only → TEST-0016 (EVD-0014). Authenticated part not run.

## New issues and questions
ISS-0016 (CRITICAL). Q-0020, Q-0021, Q-0022.

## Cross-system implications and contradictions
- ISS-0016 changes the reachability of earlier findings: because `mode` and `status` are client-writable, the template path (ISS-0001) is reachable for any user regardless of what the UI offers, and a row can be placed in `ready` without any generation. It also removes the "slug is server-generated" assumption that made the unvalidated slug in chat/apk routes look safe in session 002.
- The first root cause from session 002 now has four independently reproduced instances (ISS-0001, 0002, 0006, 0016); the pattern is consistent: a syntactic check in one layer, full privilege in the next.
- Positive, now with runtime evidence: real dev DB matches the repo schema; every generated table has RLS and owner-only policies; RLS on the original victim table held in C3 (the leak is via copying, not via policy bypass); platform compiles, lints and builds; login redirect is active.
- Scale reality check for later phases: the system has only ever had 1 project owner and 2 users per project; nothing here is evidence about multi-user behavior.

## Planned vs completed / blocked
Completed A, B, C. D: anonymous half done; authenticated half BLOCKED (Q-0022). Not attempted and not approved: any model call.
Deviation from plan: C1 used the host's template `node_modules` mounted read-only in a Linux container instead of a fresh install; export succeeded, so no native-binary issue arose.

## Spend and side effects / cleanup
Spend 0. External calls: 2 read-only DB sessions; 2 GETs to Supabase public auth-settings endpoints; Docker Hub pulls (node:24-alpine, postgres:17-alpine, alpine git package); Google Fonts fetch during the scratchpad build.
Host side effects: three Docker images remain (`node:24-alpine`, `postgres:17-alpine`, `audit-node-git`) — owner may remove with `docker rmi`. Scratchpad build copy deleted. No repo, DB or generated-project change.

## Updated registries
issues (16), evidence (15), open_questions (22), ledger/test rows (18), AUDIT_STATUS.

## Next-session handoff
1. Fingerprint check; reread ISS-0001/0002/0006/0016 and Q-0013/0022.
2. If accounts are available: stage D authenticated tests with own rows only; never touch the owner's 14 real project rows or directories; use a hand-made dummy directory as the deletion target.
3. Draft the Phase 5 benchmark (prompts, acceptance criteria, run counts, cost estimate from token sizes) and request a cap before any call.
