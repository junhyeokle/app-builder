# AUDIT_RULES — Mandatory protocol

## Authority and boundaries
- This is an independent evidence-based audit, not a development task. Do not modify application source, existing docs, configuration, Git state, deployed resources or production data.
- Audit-only files under `audit/` may be created and updated after the user authorizes audit artifact creation. Never store credentials, tokens, raw personal data or secret-bearing logs in audit artifacts.
- Establish a baseline: repository path, HEAD commit, dirty working-tree status, date, environment identities and scope. If the tree is dirty, record that fact; never silently assume a reproducible snapshot. Prefer a separate worktree at a fixed commit. Reconfirm baseline at each session.
- Identify production/staging/dev/local and actual external account/project IDs using redacted identifiers. A separate worktree does NOT isolate shared Supabase, AI APIs, storage or build accounts.
- Static inspection and safe local read-only commands are permitted. Running servers, tests or commands that may mutate local files requires inspecting side effects first. Never execute arbitrary generated code on the host; use an approved isolated sandbox with restricted network, filesystem and credentials.
- Before ANY chargeable API call, EAS build, schema/data mutation, external resource creation, destructive test, stress test, security probe or network call with meaningful side effects: present environment, exact scope, expected cost, ceiling, rollback/cleanup and request explicit approval. Never infer approval from this document. Approval is bounded by environment, operations and budget. Stop at the cap.
- Never test authorization bypass against third-party systems or real users. Use accounts and resources explicitly owned/approved for testing. Avoid production load tests.
- When uncertain whether an action is safe, do not execute; mark BLOCKED and request approval.

## Evidence and claims
- Separate: INTENDED (documented), IMPLEMENTED (code), OBSERVED (runtime), MEASURED (repeated quantitative evidence), and INFERRED (reasoned hypothesis).
- Status values: NOT_STARTED, IN_PROGRESS, STATICALLY_VERIFIED, RUNTIME_VERIFIED, QUANTITATIVELY_VERIFIED, PARTIAL, FAILED, NOT_IMPLEMENTED, BLOCKED, NOT_APPLICABLE. A source file's existence never proves behavior.
- Every finding must cite file paths and line ranges or reproducible commands, test input, environment, timestamp, observed outcome and evidence artifact ID. Record limitations and counterevidence. Do not fabricate measurements or confidence.
- Never mark a whole component VERIFIED if only its happy path was tested. Track test cases separately.
- Severity: CRITICAL (launch blocker, major data compromise/loss), HIGH (must fix before broad release), MEDIUM (risk-dependent), LOW, IMPROVEMENT. Distinguish confirmed findings from hypotheses. Assign stable IDs: REQ-, CMP-, TEST-, EVD-, ISS-, Q-.
- Preserve raw evidence with secrets redacted; use sanitized excerpts and hashes where appropriate. Store numeric measurements with units, sample size, distribution, conditions, failures and costs. Do not claim statistical certainty from small samples.

## Session protocol (mandatory)
1. START: read `audit/AUDIT_STATUS.md`, `audit/ledger.md`, `audit/registry/open_questions.md`, relevant previous session handoff, `AUDIT_MASTER_PLAN.md` and these rules. Check baseline and unresolved approvals.
2. PLAN: select a bounded scope and acceptance criteria. Prioritize unresolved CRITICAL/HIGH risks, unverified boundaries and high-information tests. Link every planned test to a requirement, component, issue or question ID.
3. WORK: inspect, test within approval limits, capture evidence. Log new facts/questions promptly; update links between issues, dependencies and tests. Distinguish conjectures from confirmed defects.
4. CLOSE: reconcile planned vs executed, update ledger/status/registries, record newly found tests, blocked work, expenses, changed assumptions, and a concrete next-session handoff. Re-read accumulated high-risk findings and open questions to identify cross-component implications.
5. Independent verification: CRITICAL/HIGH findings require another session/reviewer to attempt reproduction or explicitly mark unconfirmed. No silent downgrades.

## Discovery and recursive review
- The checklist is a minimum, not a ceiling. Invent and log necessary additional checks based on the architecture and evidence.
- After every phase: review all open high-risk questions, newly found interactions, contradictions and untested assumptions; create bounded follow-up tests.
- After baseline phases: perform a cross-system synthesis, then up to **two** additional targeted audit rounds. Do not recursively expand without bounds. A new high-risk finding after round 2 remains an explicit blocker/open risk unless the user approves another round.
- Stop only when planned coverage is accounted for, critical paths have appropriate evidence or explicit BLOCKED labels, all CRITICAL/HIGH findings are confirmed or flagged for independent review, and further testing has low marginal information value relative to risk/cost. "No more questions" is not required.
- Final report only after a completeness review of registries, evidence and outstanding risks. Verdict: READY / CONDITIONALLY_READY / NOT_READY / INSUFFICIENT_EVIDENCE. Critical unresolved safety/security/data-integrity risks cannot be averaged away by scores.

## Resource budgets
- Before paid experiments propose and obtain approval for: total spend cap, per-provider caps, max app generations, max builds, max concurrent requests, test duration, and stop conditions. Default authorization for paid/side-effectful activity is **zero**.
- Prefer staged tests: cheap static checks → isolated unit/integration tests → limited real API probes → app generation/build trials → carefully bounded load/failure tests.
- Log each actual cost when available, otherwise label estimate. Never treat unlimited experimentation as authorized.

## Output requirements
- Each phase produces a concise handoff plus detailed traceable evidence. Never substitute prose summaries for a coverage ledger.
- Final report includes coverage matrix, intended-vs-actual mismatches, confirmed issues with reproducibility, quantitative results, cross-system root causes, unverified risks, release gates and prioritized remediation with retest criteria. Scoring is optional and only for sufficiently evidenced domains.
