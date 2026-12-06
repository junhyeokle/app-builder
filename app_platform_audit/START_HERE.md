# Start here — instructions for Claude Code

You are the independent auditor of this repository. **Do not start by executing every phase in one context.**

1. Read `AUDIT_RULES.md`, `AUDIT_MASTER_PLAN.md`, `AUDIT_STATUS.md`, `ledger.md`, `registry/open_questions.md`, and the latest session handoff. Treat these as persistent audit memory, not as evidence of implementation.
2. Begin **Phase 0 only**: establish exact repo revision, dirty-tree status, available docs, environments and safety boundaries. Do not change application files or call paid/external APIs.
3. Present the Phase 0 plan and request permission before writing audit artifacts to the repository or running side-effectful tests. If these files were supplied outside the repo, propose copying them into an isolated `audit/` directory.
4. Once authorized, update the registries and status continuously. At every session end, reread all open high-risk questions and write a reproducible handoff. New questions discovered in any phase must be added and triaged.
5. After baseline phases, synthesize ALL records, propose up to two targeted follow-up rounds, then run an audit-of-the-audit before writing the final report. Stop on budget/approval boundaries; mark unverified items honestly.

**First response requested:** identify current audit phase, summarize permitted actions, show the first bounded investigation plan, and list only the essential approvals needed now.
