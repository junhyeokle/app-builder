# Session 001 — Phase 0 / baseline and audit workspace

- Baseline commit / dirty status: `b904c1fa99387af53d61a61cbc46ef39219cec6d` on `main` (= origin/main) + DIRTY tree (20 M, 3 D, 17 untracked app paths; +2741/−616). Fingerprint `715294cc0aa5e1c0c87999949d7845085677b97da91c8789c8f96a8024de8604` (136 files).
- Date / environment: 2026-11-15 18:57 KST → paused by owner 19:00 → resumed and closed 2026-11-16 15:10 KST. Local macOS (Darwin 24.6.0), node 24.16.0. Fingerprint re-verified identical on resume.
- Permissions and budget: audit-file writes approved for `app_platform_audit/` only. External/paid calls: none approved, cap 0. Local side-effectful commands: none approved.
- Prior handoff read: none existed (first session). All registries were empty templates.

## Plan and acceptance criteria
Establish HEAD, dirty status, docs, environments, safety boundaries; initialise registries with IDs. Acceptance: baseline is re-checkable by command; every external account is listed without exposing secrets; open questions persisted.

## Tests performed (IDs, commands, inputs, results, evidence)
- TEST-0001 baseline → STATICALLY_VERIFIED (EVD-0001, EVD-0002).
- TEST-0002 environment identities → PARTIAL (EVD-0003).
- TEST-0003 secrets in git → PARTIAL (EVD-0003).
- TEST-0004 local runtime state → STATICALLY_VERIFIED, point-in-time (EVD-0004).
- TEST-0005 docs/tests inventory → STATICALLY_VERIFIED (EVD-0005).

Fingerprint re-check command (run from repo root; compare to the value above):
```
git ls-files -co --exclude-standard -z -- . ':!app_platform_audit' | xargs -0 shasum -a 256 | shasum -a 256
```
On mismatch: regenerate the per-file list and `diff` it (sorted by path) against `evidence/EVD-0002_worktree_manifest.sha256` to see which files changed.

## New issues and questions (IDs)
- Issues: none registered. Nothing observed so far meets the bar for a confirmed finding; everything is a question.
- Questions: Q-0001 … Q-0012 (see registry). Needing the owner: Q-0002, Q-0008, Q-0012.

## Cross-system implications and contradictions
- Q-0004 + Q-0002: the generator's DB role is the common factor behind both the legacy-credential exposure and the cross-tenant blast radius; Phase 3 should treat "what can the generator's DB credential do" as one question across all three Supabase refs.
- Q-0007 + Q-0010 + Q-0001: no tests, a self-authored prior audit, and a large uncommitted delta together mean documented "resolved" statuses carry no evidential weight for the current tree; Phase 1 must re-derive them from code.
- Q-0005 + CMP-0005: a dev server on all interfaces that can spawn paid generator runs links network exposure to cost control (Phase 6 economics).
- README vs code on freeform modification (Q-0006) — first intended-vs-actual mismatch candidate.

## Planned vs completed / blocked
- Completed: all Phase 0 items in the master plan except those below.
- Not done: inventory of logs (only `.repair-log.jsonl` noted, unread), test credentials, test device/emulator, cost budgets — none exist in the repo; carried as Q-0009 and status next-actions.
- Correction made during session: generated-project count first reported to owner as 25 (included `.`/`..`), actual 23; records use 23.
- Blocked: nothing.

## Spend and side effects / cleanup
- Spend: 0. External calls: 0. No server, build, install or test was run.
- Files written: only under `app_platform_audit/` (evidence ×3, AUDIT_STATUS, ledger, 6 registries, this file) and one temp file in the session scratchpad.
- Not created by the audit: `app_platform_audit/.omc/` (agent-harness state that appeared 2026-11-15 18:57; contains no audit evidence).
- App source, docs, config and git state untouched (fingerprint identical before and after).

## Updated registries
components (20), requirements (15), dependencies (11 inferred edges), test_cases (8), evidence (5), open_questions (12), issues (0), ledger, AUDIT_STATUS.

## Next-session handoff (first actions, unresolved approvals)
1. Read AUDIT_RULES, AUDIT_STATUS, ledger, open_questions, this file. Re-run the fingerprint command; record drift under Q-0001.
2. Ask the owner Q-0012 (MVP acceptance bar, hosting target), Q-0002 (legacy project/keys), Q-0008 (are generated outputs in scope).
3. Phase 1, static only: (a) read all docs fully and extract claims into requirements.md; (b) read every route handler and generator script, confirm/split CMP rows, fill dependencies.md contracts and failure modes; (c) diff working tree vs HEAD by area to know which code is uncommitted; (d) reconcile PROBLEM.md "resolved" items against current code (TEST-0007).
4. No approvals are needed for step 3. Do not run `tsc`/`eslint`/`next build` until their side effects (`.next/`, `tsconfig.tsbuildinfo`) are presented and approved.
