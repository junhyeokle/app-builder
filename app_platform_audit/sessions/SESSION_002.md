# Session 002 — Phase 1 (partial) / platform API boundary, generator pipelines, generated outputs

- Baseline commit / dirty status: `b904c1f` + dirty tree; fingerprint `715294cc0aa5e1c0c87999949d7845085677b97da91c8789c8f96a8024de8604` re-verified at 15:21 KST (unchanged since session 001).
- Date / environment: 2026-11-16 15:21–16:20 KST, local macOS, static only.
- Permissions and budget: audit-file writes in `app_platform_audit/`. External/paid: none, cap 0. No server/build/DB.
- Prior handoff read: `sessions/SESSION_001.md`, AUDIT_STATUS, ledger, open_questions.

## Plan and acceptance criteria
Owner answers recorded first (public multi-user launch; legacy Supabase deleted; generated outputs in scope; tenancy model undecided).
Then Phase 1 by risk: (1) every HTTP entry point and its ownership check, (2) every place model output or user text reaches the filesystem, a shell or SQL, (3) the generated projects on disk. Acceptance: each claim cites lines; anything not read is listed.

## Tests performed (IDs, commands, inputs, results, evidence)
- TEST-0009 route ownership → FAILED static (EVD-0006) → ISS-0003, ISS-0004.
- TEST-0010 shell safety → FAILED, construct reproduced with an `echo` payload (EVD-0007) → ISS-0001.
- TEST-0011 path containment → FAILED, pure-function probe in scratchpad (EVD-0008) → ISS-0002.
- TEST-0012 SQL guard → FAILED for 3 of 8 inputs, no DB (EVD-0009) → ISS-0006.
- TEST-0013 on-disk schemas → STATICALLY_VERIFIED for 12 complete projects (EVD-0010).
- TEST-0014 cost controls → NOT_IMPLEMENTED (EVD-0006) → ISS-0005.
- TEST-0006/0007 → PARTIAL / IN_PROGRESS.

## New issues and questions (IDs)
ISS-0001…0012 (2 CRITICAL, 4 HIGH, 4 MEDIUM, 2 LOW). Q-0013…0019 added; Q-0004, 0005, 0006, 0014 converted/resolved; Q-0002, 0008, 0012 answered by owner.

## Cross-system implications and contradictions
- One root cause spans ISS-0001, 0002, 0004, 0006: **model output and user text are treated as trusted once they pass a narrow syntactic check** (a regex, a lexical path check, JSON quoting), and they are then executed with full host or database privilege (host shell, host build tools with secrets in env, privileged DB role, platform origin). Each individual guard added on 2026-11-04 is real, but there is no isolation layer behind any of them.
- A second root cause spans ISS-0003, 0007, 0008, 0009, 0011: **project state is split across four stores with no single owner** (platform DB row, apps DB tables, local directory, process memory/session files), and no operation updates them atomically or reconciles them.
- Tenancy (Q-0013, Q-0015) multiplies both: with one shared apps project and one privileged generator connection, any break in the first chain is cross-customer by default.
- Docs: ROADMAP.md:325-328 already lists cost control and preview ownership as pre-launch gaps (consistent with ISS-0004/0005), but states injection/traversal/SQL are solved — not consistent with ISS-0001/0002/0006. Q-0010's concern is therefore borne out at least once.
- Positive evidence worth keeping: argv-based spawning in the platform (`generator-runs.ts:64`), slug validation (`generated-projects.ts:22-30`), symlink-skipping and allow-listing in the code viewer, RLS consistency in all 12 complete generated schemas, user-facing error scrubbing.

## Planned vs completed / blocked
- Completed: route/ownership review; freeform generate/modify, template generate, APK build, shared libs at line level; generated-project survey.
- Not completed (carried): UI components, prompts, parts of modify.js, app-template source, ROADMAP/PROBLEM/MILESTONES claim reconciliation, requirement traceability.
- Blocked on approval: anything needing a running server, a database read, or a sandbox.
- Corrections: generated project counts recounted to 12 complete / 11 husks (earlier records said 13/10).

## Spend and side effects / cleanup
Spend 0; external calls 0. Probes wrote only to the session scratchpad (`symtest/`, a manifest copy). Repo files outside `app_platform_audit/` untouched.

## Updated registries
issues (12), open_questions (19), evidence (10), ledger/test_cases (14), AUDIT_STATUS. components/requirements/dependencies NOT yet revised with this session's facts — do it when Phase 1 completes.

## Next-session handoff (first actions, unresolved approvals)
1. Re-verify the fingerprint; reread ISS-0001…0006 and Q-0013/0015/0019.
2. Finish the unread list in EVD-0006, then reconcile PROBLEM.md P0/P1 "resolved" items one by one (TEST-0007) and update components/dependencies/requirements.
3. Reproduce ISS-0001…0006 independently from the cited lines without reusing this session's probes.
4. Present to the owner, with scope/cost/cleanup: read-only DB catalog queries; local two-account server test; isolated container + throw-away Postgres. Nothing is approved yet.
