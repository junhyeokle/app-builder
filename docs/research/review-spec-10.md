# Security review, data spec round 10 (class A only: R9-1, R9-2, R9-3 fixes)

> **기록 문서 (2026-12-11 표시)** — 데이터 양식 보안 검토 라운드 기록이다. 지적 사항은 다음 라운드 문서에서 다뤘다. 개별 항목의 현재 상태는 확인 안 됨.

Date: 2026-12-09. Reviewer: security-reviewer (independent of the fix author).
Scope: `generator/lib/data-spec/compile.js` (BI at 331-345, limit at 346-350, BU owner branch at 371-381 and 395-398), `generator/lib/data-spec/validate.js` (R9 rules at 562-579, `by` at 392), `app_builder.uid()`/`in_app()` in both bases. Shared and dedicated targets.
Method: local Docker harness only (throwaway `zz-wall-*` containers removed after each run; `contract-xray-db-1` untouched), foreground, no hosted DB, no paid calls, no `.env`, no source edits. Two kinds of test: (a) actions that pass `validateSpec`, called through the API connection; (b) raw statements run as the app owner role with a member's claims. These stand for any action body, and they test the run-time backstop independently of the validator.
Class B is out of scope and noted only where a probe touched it.

Scripts and output:
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-10/r10.js` + `r10-out.txt`
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-10/r10b.js` + `r10b-out.txt` (ON CONFLICT re-run with an unused member; in r10 the limit fired first)
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-9/r9.js` re-run unchanged (round-9 output kept as `r9-out.round9.txt`)

## Verdict (class A)

**REJECT: 1 finding, R10-1 MEDIUM** (a `by: [action]` transition is open to any validated action whose target state is also reachable by some `who` transition). R9-1, R9-2 (apart from R10-1) and R9-3 are closed on both targets. Cross-app: no finding. Cross-user: no finding. Concurrency: unchanged.

| Round-9 finding | Status | Evidence (both targets) |
|---|---|---|
| R9-1 uid column not the caller | **Closed** | Validator: `post_as` refused (`uid_column_not_caller`). Run time: owner-role insert `seller = s2` -> `owner_column_not_caller`; update `customer = staff` refused; ON CONFLICT DO UPDATE `set seller = s3` refused, seller stays s2. A same-column copy from another row (`clone_listing`) validates, but the trigger refuses it at run time. |
| R9-2 transitions skipped for actions | **Closed except R10-1** | Validator: argument status refused (`state_change_not_declared`). Run time as owner role: 접수 -> 픽업 (undeclared) refused; 접수 -> 거절 (owner only) refused for a member; 확정 -> 만드는중 refused for a member, allowed for staff; insert in 확정 or with null status refused; multi-row update refused as a whole when any row's move is not allowed; ON CONFLICT insert part in 숨김 refused; ON CONFLICT DO UPDATE to a member transition allowed. |
| R9-3 backdated created_at defeats the limit | **Closed** | 5 owner-role inserts with `created_at = 2001-01-01`: 3 accepted, then `limit_reached`; stored created_at is the database clock. Owner-role `update ... set created_at` keeps the old value silently. (The validator still accepts an action writing created_at; the value is overwritten, so this is harmless.) |

## R10-1. A `by` transition can be made by an action it does not name (MEDIUM, class A)

- **Category:** A01 Broken Access Control (a declared state rule bypassed).
- **Location:**
  - Run time: `compile.js` owner branch of BU, where the term for a transition with `by` is `true` for any owner-role write (`Array.isArray(x.by) && x.by.length ? 'true' : ...`).
  - Validator: `validate.js:577`. An action passes when *some* transition with the same `to` names it in `by` **or has any non-`nobody` `who`**. Neither the `from` state nor whether that `who` covers the action's own callers is considered.
- **Exploitability:** remote, any member. It needs a spec where the target state of a `by` move is also the target of a `who` transition from another state. That is common: "back to 확정", or 거절 from several states.
- **Proof (both targets):** cafe as shipped (`접수 -> 확정 by: [confirm_order]`), plus one staff transition `준비완료 -> 확정`, plus a member action `reopen(p_order)` that sets `status = '확정'` on the caller's own order. The spec validates. The customer calls `reopen` on a 접수 order: status `확정`, total `null`. confirm_order's total calculation was skipped, yet the order is now in the kitchen's queue. The `= aggregate` invariant does not fire because it only tests a non-null total. The item rule then closes the order to further items, as designed.
  The raw run-time check confirms it: an owner-role update 접수 -> 확정 by a member is accepted with no action named.
- **Remediation (either; the first is the cleaner):**
  1. Tell the trigger which action is running. The compiler already prepends a guard to every action. It can also set a transaction-local marker that the client cannot set (PostgREST exposes no `set_config`, and the action allow-list does not admit it):
     ```sql
     -- prepended to action confirm_order (compiled)
     select pg_catalog.set_config('app_builder.action', 'confirm_order', true);
     -- BU owner branch, the term of a `by` transition
     (old.status = '접수' and new.status = '확정'
        and pg_catalog.current_setting('app_builder.action', true) = any (array['confirm_order']))
     ```
     Reset or overwrite the marker at the start of every action, so that a second action in the same transaction cannot inherit it.
  2. Validator only: accept a literal state for action A only if **every** transition with that `to` either names A in `by`, or has a `who` that covers A's `who`. Otherwise require the statement's WHERE to pin `old` to the `from` of a transition A is allowed to make. This is weaker: it relies on reading the WHERE clause.

## Other new parts attacked (no class A finding)

- **uid() null exemption (platform-side writes).** No client path reaches it. Anon calling an action gets `permission denied for function`. An authenticated token without `sub`, or with an empty `sub`, gets `not_allowed` on actions and an RLS refusal on a direct insert. The reason is that `in_app()` requires a non-null uid on both targets.
- **Initial state.** An owner-role insert must use the default. A non-default value or null is refused, including through the insert part of ON CONFLICT.
- **Multi-row statements.** The checks are per row, and one bad row fails the whole statement.
- **DELETE.** Apart from access lines (exemption 1), no declared rule is skipped. Deleting the items of a confirmed order as the owner role fails at commit with `invariant_violated`. There is no BD trigger, and transitions and limits do not concern deletes (the limit log is append-only).
- **forOthers.** An owner-role insert can put a stamp on any member. The validator refuses an argument, an argument in a CTE, or a VALUES source. It accepts a copy from any row the statement reads, including a member-written row with a free `user` column (`gifts.recipient`) or any order's customer chosen by an argument. Who ends up as the victim is then decided by the action's guard. The spec opted into acting for others, so this is **class B** (guard logic), not A. Limits are counted against `coalesce(uid(), owner)`, which is the caller. The landed row is readable and deletable under the victim's owner lines, not the caller's (by the access lines; not separately tested).
- **Transitions with `who: member` through an action on another member's row** (s3 sets s2's listing to 거래완료 via ON CONFLICT DO UPDATE). This is allowed because transitions carry no row scope, and row scope for actions is the guard's job (exemption 1). Recorded as class B.
- **Observation, not a finding:** the `= aggregate` invariant treats a null column as "not yet set" (`p.total is not null and ...`). R10-1 uses that to leave a confirmed order without a total. If the R10-1 fix lands, this matters only for specs that rely on the invariant to force a value. The owner's planned platform-written totals would cover it.

## Not checked
- Real PostgREST and hosted Supabase (R6-3 unchanged).
- Matrix and mutation runs (not re-run). `verify_app` was checked on the shared apps only (dedicated has no registry call).
- A forOthers column on a table with a limit (the trigger code charges the caller; not exercised).
- A `by` transition with `from: '*'`, and specs where a `by` transition also has `who`.
- Group and block rules under actions.
- Dependency audit.

## Security checklist
- [x] No hardcoded secrets in scope
- [x] R9-1: uid columns are the caller on insert, update and ON CONFLICT, both targets
- [x] R9-3: created_at is the database clock; the limit records now()
- [ ] Declared transitions enforced for actions: R10-1 (`by` moves open to any validated action)
- [x] No client path to the uid()-null exemption
- [x] Cross-app / cross-user: no finding
- [ ] Dependencies audited: not run
