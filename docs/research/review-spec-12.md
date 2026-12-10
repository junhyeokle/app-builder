# Security review, data spec round 12 (class A only: NULL fixes and a three-valued-logic hunt)

> **기록 문서 (2026-12-11 표시)** — 데이터 양식 보안 검토 라운드 기록이다. 지적 사항은 다음 라운드 문서에서 다뤘다. 개별 항목의 현재 상태는 확인 안 됨.

Date: 2026-12-09. Reviewer: security-reviewer (independent of the fix author).
Scope: `generator/lib/data-spec/compile.js` (`closed()` at line 285 and its uses; BI/limit; invariants at ~430-460; `tableChecks` at 90-111), `generator/lib/data-spec/validate.js` (governed columns `required`), `generator/apps-db/migrations/2026-12-07_app_data_v2.sql` roster functions (enrol, actor_check, grant/revoke role, set_status, decide, leave, remove_member, throttle_take, budget_ok/fail, code_valid, issue_invite_code), `generator/apps-db/dedicated/base.sql` (join, is_creator, set_member_status, forgive, decide, in_app). Shared and dedicated.
Method: local Docker harness only (throwaway `zz-wall-*` containers removed after each run; `contract-xray-db-1` untouched), foreground, no hosted DB, no paid calls, no `.env`, no source edits.

Scripts and output (scratchpad):
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-11/r11.js`, `r11b.js` re-run unchanged (round-11 outputs kept as `*.round11.txt`)
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-12/r12.js` + `r12-out.txt`

## Verdict (class A)

**REJECT, 1 finding: R12-1 MEDIUM.** A declared invariant or check is satisfied by a row whose input column is empty: an optional column that an invariant sums, or that a range check covers, takes NULL and the row counts as nothing. R11-1, R11-2 and R11-3 are **closed** on both targets. One LOW (R12-2) and two record-only items follow. The roster functions showed no hole.

## R11-1..R11-3: closed (shared and dedicated)

| Finding | Re-run result |
|---|---|
| R11-1 NULL row scope | Member B's `start()` on an unassigned ticket: `transition_not_allowed` (was: moved to `doing`). On C's ticket: still refused. |
| R11-2 optional state column | Validator: "a column governed by transitions must be required". The tickets spec with an optional state no longer validates. |
| R11-3 no marker | Raw owner-role 접수 -> 확정 with no marker: refused (was accepted). `confirm_order` still works; all name variants still refused. |
| R10-1 / round-11 checks | unchanged: all pass as in round 11. |

## R12-1. Empty values defeat declared invariants and checks (MEDIUM, class A)

- **Category:** A04 Insecure Design (a declared rule bypassed with NULL through the plain table API).
- **Location:**
  - `compile.js` invariant aggregate, `sum(c.col)` and `sum(c.col * c.times)`: rows with NULL are left out of the sum.
  - `tableChecks`: `check (qty >= 1 and qty <= 20)` passes on NULL, as every SQL CHECK does.
  - The validator accepts an optional (`required` not set) column as an invariant `sum`/`times` input and as a `range` / `not_negative` / `compare` check column.
- **Exploitability:** remote, any member who may insert child rows. It needs a spec where such a column is optional. That is easy to generate: the model leaves `required` off and it validates.
- **Proof (both targets):**
  - Shipped cafe with only `order_items.qty` made optional (`range 1..20` and the invariant `total = sum(qty * unit_price)` unchanged). It validates. A customer inserts one item with `qty = NULL` and one latte with qty 1, then confirms: **total 5000** for two lines. The NULL line is free, and the 1..20 check let it in.
  - events/bookings with `sum(seats) <= capacity` (capacity 2) and `bookings.seats` optional with `range 1..4`: four members book with `seats = NULL`, and **all four are accepted**.
- **Remediation:** have the validator require `required: true` (compiled NOT NULL) on every column an invariant reads (`sum`, `times`, `where.field`, `via`), and on every column a `range` / `not_negative` / `compare` check covers when that column feeds an invariant or an action. Simpler: on every check column; an optional rating can use a separate "is set" flag. If optional checked columns must stay, compile the check so that an empty value is an explicit choice:
  ```sql
  -- BAD (passes on NULL)
  constraint "x__order_items_chk1" check ("qty" >= 1 and "qty" <= 20)
  -- GOOD (for a column that is meant to be present)
  "qty" pg_catalog.int4 not null,
  constraint "x__order_items_chk1" check ("qty" >= 1 and "qty" <= 20)
  ```
  For invariants specifically, either NOT NULL on the inputs, or `sum(coalesce(c.qty, <declared fallback>))`. NOT NULL is the one that cannot be misread.

## R12-2. A cap invariant on an empty cap column is no cap (LOW, class A by shape)

- `compile.js` invariant test `p.cap is not null and not (...)`. For `=` invariants this means "not set yet" (by design). For a `<=` cap it means unlimited. Proof: event `capacity` left empty; four bookings were all accepted. The validator accepts an optional cap column.
- **Why LOW:** in the tested shape only the event's own host writes `capacity`, so the host chooses "no cap" for their own event. No cross-user path was found. It still breaks the plain reading of the spec ("bookings <= capacity").
- **Remediation:** require the cap column (`required`, or a default), or compile a `<=` invariant as `not (agg <= coalesce(p.cap, 0))` (an empty cap allows nothing).

## Record only (no class A finding)

- **Unique with an empty key:** `unique (event, who)` with `event` optional. The same member inserted 4 bookings with `event = NULL` (NULLs are distinct). No rule counts those rows (the invariant follows `via`, and NULL is not counted), so "one per event" is not broken for any real event. If the validator requires unique columns (or the compiler emits `unique nulls not distinct`, PostgreSQL 15+), this closes too.
- **Odd `sub` claims:** `abc` and a leading space fail with a cast error (fail closed). Upper case and `{uuid}` normalise to the same uuid and act as that same user (Supabase signs `sub`, so a client cannot choose it).

## Audit of the author's "already fail-closed" list and the roster functions (by reading)

| Item | Result |
|---|---|
| Field list (`v_allowed` blocks `if c then`, final `is distinct from`) | fail closed: a NULL block adds no field. |
| Copy readability (`uid() is not null and not exists (...)`) | fail closed. |
| uid / created_at / initial-state checks | `is distinct from` throughout; fail closed. |
| `require()` | `if cond is not true` on both targets. A NULL argument to an action guard (e.g. `transfer` with `p_amt` NULL) is refused. |
| RLS expressions | NULL means no row. |
| `in_app` / `has_role` / `app_writable` / `is_serializable` / `is_creator` | `exists` / `current_setting` based. Dedicated `in_app` and `is_creator` can yield NULL only through `is_anonymous(NULL)`, and every caller uses `is not true` or RLS. |
| Limit trigger | `coalesce(who, true)`; the owner key is `coalesce(uid(), owner)`, never NULL for a client. |
| Shared roster: `enrol` cap and join-rate (`>= v_app.user_cap`, `>= v_app.join_rate`), `budget_fail` (`>= v_budget`), `throttle_take` (`v_failures < 5`) | the compared columns are `not null` with positive checks (`app_builder_apps.user_cap/fail_budget/join_rate`, `enrol_attempts.failures/level`). `admin_set_limits` uses `coalesce(p_x, x)`, so it cannot store NULL. |
| `code_valid` | `p_code is not null and ... exists (...)`; `expires_at is null or > now()` and `max_uses is null or uses < max_uses` mean "no expiry / no max", as documented. |
| `grant_role` / `revoke_role` | `v_by is null or p_user_id is null or not has_role(...)` → rejected; `grant_role_checked` treats a NULL max as "no max", as documented. |
| `set_status`, `decide`, `remove_member`, `leave` (shared) and `set_member_status`, `decide`, `forgive` (dedicated) | every gate is `exists` / `not exists` / `is null` / `is distinct from`, or uses fixed arrays. A NULL `p_approve` falls to the reject/delete branch. Dedicated `decide`: `not (is_creator or has_role(p, NULL))` with a missing approver role gives `not (false or false)`, so it rejects. |
| email domain join | `v_domain <> '' and (domains ? v_domain)`: a missing `domains` key makes it NULL, and `is not true` rejects. |

## Not checked
- Real PostgREST and hosted Supabase (R6-3 unchanged).
- The matrix, mutation and regression runs.
- `compare` checks between two optional columns, and `required_if`, at run time (read only: `required_if` is written NULL-safely).
- `where` filters on optional columns in invariants and derived views (same NULL mechanism as R12-1; not run separately).
- Group and block helpers with NULL arguments (read: `exists`-based).
- Dependency audit.

## Security checklist
- [x] No hardcoded secrets in scope
- [x] R11-1, R11-2, R11-3 closed on both targets
- [x] Roster functions: no three-valued-logic hole found
- [ ] Declared invariants and checks hold against empty values: R12-1 (and R12-2 LOW)
- [x] Cross-app and cross-user: no finding
- [ ] Dependencies audited: not run
