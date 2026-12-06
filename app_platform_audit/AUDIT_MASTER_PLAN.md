# AUDIT_MASTER_PLAN — AI App Development SaaS

## Objective
Independently establish whether the actual platform matches intended product behavior, documented status, and requirements; whether the entire natural-language-to-running-app workflow works reliably; and whether the system is safe and operationally ready for paying customers. No assumed implementation is accepted without evidence.

## Context to verify, not assume
Potential architecture: Next.js platform; React Native / Expo Router generated apps; Supabase/Postgres/Auth/RLS/Storage; project-specific tables possibly named `<slug>__<table>`; AI requirements-to-code pipeline, incremental schema edits such as ADD_FIELD and rollback, preview, EAS APK build, deployment. Determine what actually exists, what is MVP scope, and what is aspirational. Ask the owner to resolve ambiguous product intent; never silently infer it from code.

## Audit layers
1. Platform internals: application, API, auth, data, infrastructure and admin.
2. Generation pipeline: requirement fidelity, orchestration, templates, code/schema changes, versioning, rollback.
3. Generated product: functionality, security, accessibility, usability, build/install/runtime.
4. Commercial operation: reliability, observability, unit economics, limits, incident recovery and support.

## Execution phases (separate bounded sessions as needed)

### 0. Establish baseline and audit workspace
- Confirm repo, branch/commit/dirty tree, accessible documents, environment, external dependencies, safe testing permissions.
- Inventory available logs, test credentials, staging infrastructure, cost budgets and test device/emulator.
- Initialize registries and map scope to IDs. If audit artifact creation has not been approved, ask first.

### 1. Inventory, architecture and documentation reconciliation
- Inventory active code, routes, services, modules, schemas, migrations, infra, tests, docs, abandoned and duplicate code.
- Reverse-engineer actual control/data flows; map boundaries, state ownership, async jobs, retries, caches, storage and dependencies.
- Build requirement traceability: source intent → design → implementation → tests → runtime evidence.
- Cross-check README, TODO, CHANGELOG, prior AI summaries and claimed fixes against actual reachable code and current behavior.

### 2. Core generation and editing engine
- Prompt interpretation, ambiguity/unsupported requests, plan/schema generation, templates, generated files, dependencies, compilation, output validation.
- Requirement preservation from input to output; hallucinated/missing features; prompt/model versions and reproducibility.
- Iterative edits: scoped changes, regressions, project state, ADD_FIELD/type/delete/NOT NULL, schema-code synchronization, migrations and rollback.
- Partial failure, timeout, retries, duplicate work, idempotency, cancellation, concurrency, stale results and transactional boundaries.
- Generated code isolation: prompt injection, malicious packages/commands, secrets, sandbox escape and unsafe execution.

### 3. Database, identity and multi-tenancy
- Schema/constraints/indexes/relationships/migrations; integrity under partial changes, delete, restore and concurrent edits.
- Auth lifecycle: sign-up, sign-in/out, sessions, token refresh, recovery, guest/owner/admin roles where implemented.
- RLS on all generated and platform tables: SELECT/INSERT/UPDATE/DELETE; direct API paths, service-role use, storage policies, cross-tenant and cross-project access.
- Project-specific naming collisions, SQL identifier handling, table proliferation, orphan objects, ownership transfer and deletion lifecycle.
- Security: IDOR, access-control bypass, injection, XSS/CSRF/SSRF, CORS, secrets, dependencies, rate limits, resource exhaustion. Only approved, isolated tests.

### 4. End-to-end integration, preview, build and deployment
- Real user journey: signup → project → prompt → generation → preview → edit → DB/auth → build → download → reopen → modify → rebuild.
- UI/backend/DB/job status consistency; truthful progress/success messages; refresh/reconnect/retry/restart recovery.
- API contract, validation, error codes, auth, timeouts, async jobs, queues, callback integrity, idempotency.
- Expo/EAS config, dependency installation, build state, artifact ownership/permissions, APK installation and device runtime; production vs dev differences.
- Verify admin/operations controls, storage cleanup, billing/entitlements if in MVP scope.

### 5. Empirical quantitative trials
- Design a requirements-based benchmark suite: simple static apps; authenticated CRUD apps; relational/multiscreen apps; complex workflows; iterative edit/regression scenarios.
- For each: fixed input and acceptance criteria, environment/model/version, seed, run count, observed success/failure, exact unmet requirements, duration, API tokens/cost, build/install/run status, regressions and cleanup.
- Measure requirement satisfaction separately from generation completion, compilation, build and usable behavior. A "success" message is not evidence of success.
- Repeat within explicit approved budget. Sample counts chosen by risk/cost; report uncertainty and never overclaim.

### 6. Reliability, performance, operations and economics
- Latency p50/p95/p99 when sample sizes justify; throughput, concurrency, memory/CPU, DB queries, generated table growth, API quota/rate limits.
- Failure injection only in sandbox: network loss, AI API failure, database outage, build failure, server restart, timeout and partial completion.
- Logs, tracing, request/job IDs, monitoring, alerting, incident response, backups, restore drills, rollbacks, secrets and environment isolation.
- Costs: per generation/edit/build, token efficiency, retries, storage, abuse controls, quotas, billing mismatch and runaway spending.
- Accessibility, UX, mobile compatibility, supportability, privacy/data retention, license and dependency supply chain.

### 7. Independent verification and synthesis
- Independently reproduce CRITICAL/HIGH findings; identify false positives and missing evidence.
- Correlate issues across components to find shared root causes (e.g., inconsistent job-state machine across AI, DB, UI and build).
- Inspect ledger for undocumented requirements, uncovered paths, contradictions and risks introduced by proposed fixes.

### 8. Targeted recursive audit and completeness gate
- After full first pass, derive NEW tests from combined findings; prioritize by severity, blast radius, uncertainty, cost and information gain.
- Perform up to two bounded follow-up rounds under AUDIT_RULES; record why each was added and what changed.
- Audit the audit: reconcile scope, tests, evidence, blocked items, assumptions, unverified areas and confidence.

### 9. Final report (only after gate)
- Executive summary, exact audited revision/environment, actual architecture, scope/coverage, discrepancies, reproducible findings, quantitative tables, risks/limitations, independent checks, cross-system root causes.
- Verdict READY / CONDITIONALLY_READY / NOT_READY / INSUFFICIENT_EVIDENCE with explicit release gates.
- P0/P1/P2/P3 prioritized remediation: owner/area, evidence, fix approach, dependencies, rough effort, acceptance/retest criteria.
- Avoid ungrounded 0–100 scoring; scores only when clear rubric and adequate evidence exist.

## Cross-cutting test prompts to derive from real code
- What if the AI output is malformed, delayed, partial, adversarial or inconsistent?
- What if DB migration succeeds but code generation fails, or vice versa?
- What if the UI says success while the job is still running or has failed?
- What if two users or two requests race on the same project?
- What if a generated app uses a different auth context than the platform?
- What if a user deletes a project while a build is running?
- What if a generated package executes unsafe install scripts?
- What if a project is reopened months later after SDK/model/API upgrades?
- What if retries double-bill, double-create tables or overwrite a newer edit?
- What if quotas, build concurrency or table counts increase by 10x?
These are hypotheses to test where applicable, not claims about current implementation.

## Session contract
Read AUDIT_RULES, AUDIT_STATUS, ledger, open questions and previous handoff; announce phase and exact scope; execute only authorized checks; capture evidence; update registries; close with a cross-record review and next-session handoff. New important questions must persist beyond the session. Never issue a final readiness verdict before phase 8 completeness gate.
