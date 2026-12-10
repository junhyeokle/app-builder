# Security review, data spec round 11 (class A only: R10-1 fix, the action marker)

> **기록 문서 (2026-12-11 표시)** — 데이터 양식 보안 검토 라운드 기록이다. 지적 사항은 다음 라운드 문서에서 다뤘다. 개별 항목의 현재 상태는 확인 안 됨.

Date: 2026-12-09. Reviewer: security-reviewer (independent of the fix author).
Scope: `generator/lib/data-spec/compile.js` (owner-branch transition check with the `by` marker and the row-scope term, lines ~375-390; action prologue, line ~512; client-branch `trans` check), `generator/lib/data-spec/action-validator.js` (marker exception, lines 187-191), `generator/lib/data-spec/validate.js` (`state_change_not_declared`). Shared and dedicated.
Method: local Docker harness only (throwaway `zz-wall-*` containers removed after each run; `contract-xray-db-1` untouched), foreground, no hosted DB, no paid calls, no `.env`, no source edits. Raw owner-role statements with a member's claims stand for "any write path running as the owner role".

Scripts and output:
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-11/r11.js` + `r11-out.txt` (marker, name variants, same-transaction chain, R10-1 re-test)
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-11/r11b.js` + `r11b-out.txt` (NULL row scope; run with `R11_OPT=1` -> `r11c-out.txt`, optional state column)

## Verdict (class A)

**REJECT, 2 findings (R11-1 HIGH, R11-2 MEDIUM) plus 1 LOW latent case (R11-3), all from one root cause: the transition check is written `if not (A or B ...) then raise`, and SQL three-valued logic makes it pass when the condition is NULL instead of false.**

R10-1 as reported is **closed** on both targets, and the marker is not forgeable through any path I found. The new row-scope term is what opened R11-1.

## R10-1 and the marker: closed

| Check | Result (shared and dedicated) |
|---|---|
| R10-1 exact shape (member `reopen` with a staff transition to 확정) | Validator refuses it (`state_change_not_declared`). |
| A staff action not named in `by` (`reopen_staff`, validates), on a 접수 order | `transition_not_allowed`; on a 준비완료 order (the declared staff move) allowed. |
| Owner-role 접수 -> 확정 with marker `''`, `confirm`, `confirm_order ` (space), `Confirm_order`, `"confirm_order"` | all refused; only the exact `confirm_order` passes. |
| Action named `confirm` (prefix of `confirm_order`) setting 확정 | refused by the validator. |
| Marker in a model-written body: `set_config` plain, `pg_catalog.`, inside `require(...)`, in a CTE, in WHERE; `SET`, `SET LOCAL`, `RESET`; `current_setting` | all refused (`function_not_allowed` / `statement_not_allowed`). |
| Same transaction (SQL level): `confirm_order` then a direct client update of another order to 확정, marker still `confirm_order` | 0 rows (the client branch has no `by` term; the stale marker is ignored). |
| Shipped `confirm_order` | still works. |

Marker-forging paths reviewed by reading (no finding): PostgREST maps headers, cookies and JWT claims into `request.*` settings only (and per-claim `request.jwt.claim.*` in legacy mode), never into `app_builder.*`. Role and database settings are admin-only. One PostgREST request calls one function. Action bodies cannot call actions. The remaining owner-role writes without a prologue are the definer limit trigger (writes only `limit_log`, which has no transition), invariant and copy helpers (read only), and foreign-key actions (set null / cascade, run as the table owner). None of these changes a governed column. I did not run real PostgREST (see Not checked).

## R11-1. Row scope over a NULL column lets any member move another member's row through an action (HIGH, class A)

- **Category:** A01 Broken Access Control (cross-user write of a declared state).
- **Location:** `compile.js` owner-branch term `(who) and (rowScope)`, where rowScope is built from update lines (e.g. `old.assignee = app_builder.uid()`), inside `if not ( ... ) then raise`.
- **Exploitability:** remote, any member. It needs an update line whose row rule reads a column that can be NULL (unassigned, optional reviewer, and so on), and any validated action that makes a member-allowed move on that table.
- **Proof (both targets):** `tickets` spec. The update line is "the assignee moves the state" (`{field: 'assignee', equals: '$me'}`, fields `[state]`), the transitions are open -> doing -> done for members, and the action `start(p_ticket)` sets `state = 'doing'` (it validates). Member B is not the assignee:
  - through the table API, on an unassigned ticket and on C's ticket: 0 rows each (RLS treats NULL as no);
  - through `start()` on C's ticket: `transition_not_allowed` (correct);
  - through `start()` on the **unassigned** ticket: **ok, state `doing`**. The term is `true and true and true and NULL` = NULL, and `not NULL` does not raise.
- **Remediation:** make every check fail closed.
  ```sql
  -- BAD
  if not ((old.state = 'open' and new.state = 'doing' and (true) and ((old.assignee = app_builder.uid()))) or ...) then raise ...
  -- GOOD
  if not coalesce(((old.state = 'open' and new.state = 'doing' and (true) and ((old.assignee = app_builder.uid()))) or ...), false) then raise ...
  ```
  Apply the same to the client-branch `trans` check and to every other `if not (...)` the compiler emits. A grep for `if not (` in the compiled SQL is the audit list.

## R11-2. A state column that is not `required` can be set to NULL and then moved anywhere a member may move it, through the table API (MEDIUM, class A)

- **Category:** A04 / A01 (declared transitions bypassed by plain client writes; pre-existing since transitions were compiled, found now).
- **Location:** client-branch `trans` check (`if new.state is distinct from old.state then if not (terms) then raise`). Each term starts with `old.state = '<from>'`, which is NULL when the old state is NULL. The validator requires a `default` for a governed column but not `required`, so the column stays nullable.
- **Proof (both targets, `R11_OPT=1`):** the same `tickets` spec with `state` `default: 'open'` but not required. The assignee updates `state = null` through the table API (accepted: `new.state = 'doing'` and the other terms are NULL), then `null -> done` (accepted). The declared order open -> doing -> done is skipped. The shipped specs (cafe, bazaar, market) mark their state columns `required: true`, so they are not affected; a generated spec that omits `required` is.
- **Remediation:** the `coalesce(..., false)` from R11-1 closes it. In addition, have the validator (or compiler) make every governed column `NOT NULL`, since it already must have a default.

## R11-3. With no marker set, a `by` move is allowed to any owner-role write (LOW, latent)

- **Location:** the `byTerm` `current_setting('app_builder.action', true) = any (...)`. When the marker is unset this is NULL, and `old = from and new = to and (NULL or false)` is NULL, so the check does not raise.
- **Proof (both targets):** a raw owner-role update 접수 -> 확정 by a member with no marker set is **accepted** (the row labelled `"null": true` in r11-out). With the empty string or any wrong name it is refused.
- **Why LOW:** every action prologue sets the marker, and I found no owner-role write path without a prologue that changes a governed column (see the marker paragraph above). Any future path of that kind (a platform helper, a new trigger, a dashboard edit run as the owner role with a member's claims) would get `by` moves for free. The R11-1 `coalesce` fixes this too. Alternatively write `coalesce(current_setting('app_builder.action', true), '') = any (...)`.

## Row-scope term: other checks

- Bazaar `mark_sold` (a member action with no seller check in its guard): another member gets `transition_not_allowed`, the seller succeeds. The scope correctly mirrors the update line.
- Shipped specs: only cafe `confirm_order` makes a state change inside an action, and it is a `by` move. No shipped who-move became impossible or newly possible.
- A who-move whose role has no update line covering the column compiles to `false`. That fails closed (the move is silently impossible through actions); it is not a security issue. The validator could warn about it.

## Not checked
- Real PostgREST: the claim that headers, `Prefer`, and bulk RPC (`params=multiple-objects`, if the deployed version still has it) never set `app_builder.*`, and that one request is one function call, comes from my knowledge of PostgREST, not from a run.
- Hosted Supabase; R6-3 unchanged.
- The matrix and mutation runs, and the full regression suite (not re-run).
- Every other `if not (...)` the compiler emits (field list, limits, copy readability, parent rules) for the same NULL pattern. Only the transition checks were exercised.
- Group and block rules; `from: '*'` with `by`.
- Dependency audit.

## Security checklist
- [x] No hardcoded secrets in scope
- [x] Marker not settable from model bodies or (by review) from PostgREST
- [x] R10-1 closed
- [ ] Transition checks fail closed on NULL: R11-1, R11-2, R11-3
- [ ] No cross-user write: R11-1
- [x] Cross-app: no finding
- [ ] Dependencies audited: not run
