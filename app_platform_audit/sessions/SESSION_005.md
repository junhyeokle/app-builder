# Session 005 — Stage D authenticated tests

- Baseline: `b904c1f` + dirty tree, fingerprint `715294cc…de8604` verified before and after.
- Date / environment: 2026-11-16; local `next dev` (localhost:3000), dev platform Supabase project.
- Permissions and budget: stage D approval; two owner-created confirmed accounts (credentials in a 600-mode scratchpad file, never copied into audit artifacts). Spend 0.
- Prior handoff read: SESSION_004.

## Plan and acceptance criteria
Confirm or refute at runtime: ISS-0003, ISS-0004, ISS-0016 (client half); check the remaining routes across users. Only audit-created rows and one dummy directory; no generator run.

## Tests performed (EVD-0016)
- T1 direct row writes: insert with status=ready/mode=template ACCEPTED; update slug to `../audit-trav-…`, status, apk_url, spec ACCEPTED; forged owner REJECTED (42501); other users' rows visible: 0.
- T3 preview: B got A's preview (200, inline script, no CSP/XFO); anonymous got it through `/x.png`.
- T5 other routes across users: code/download/cancel/PATCH → 404 (correct); progress → 200 null (ISS-0017, low).
- T2 delete: B deleted A's directory (200 ok); A's row stayed `ready`; A's preview → 404.

## New issues and questions
ISS-0017 (LOW). Q-0022 resolved.

## Cross-system implications
- RLS on `platform_projects` does what it says for reads (B sees 0 foreign rows; forged owner rejected). Every confirmed break is on the other side of that line: the filesystem (ISS-0003), the preview origin (ISS-0004), or columns RLS was never asked to protect (ISS-0016). Row ownership is enforced; everything derived from the row is not.
- ISS-0003 produces exactly the inconsistent state described under the second root cause: a `ready` row with no files.

## Planned vs completed / blocked
Completed as planned. Not run by design: cross-user chat/apk calls and concurrent chat (a wrong assumption would start a paid run) — to be folded into Phase 5 if a budget is approved.

## Spend and side effects / cleanup
Spend 0. Created and removed: 2 project rows, 1 dummy directory (verified 0 remaining; generated-projects dir count 23 before and after). The two test accounts remain (owner to delete at audit end). Any blank project auto-created when the owner first visited `/` with those accounts was not touched.

## Next-session handoff
Phase 5 plan and cap request (`reports/PHASE5_TRIAL_PLAN.md`); Phase 6 static analysis.
