# Security review, data spec round 8 (R7-1, R7-2, R7-3 fixes)

> **기록 문서 (2026-12-11 표시)** — 데이터 양식 보안 검토 라운드 기록이다. 지적 사항은 다음 라운드 문서에서 다뤘다. 개별 항목의 현재 상태는 확인 안 됨.

Date: 2026-12-09. Reviewer: security-reviewer (independent of the fix author).
Scope: `generator/lib/data-spec/action-validator.js` (`analyseWrites`, `plain`, `refs`/`resolveRef`), `generator/lib/data-spec/validate.js` (foreign-fed and client-writable-fed fixed points, `= aggregate` exemption), `generator/lib/data-spec/compile.js` (`app_builder_serial_i/_u/_d`, BI/BU trigger templates), `verify_app` in `generator/apps-db/migrations/2026-12-07_app_data_v2.sql`, dedicated target `generator/apps-db/dedicated/base.sql`.
Method: local Docker harness only (throwaway `zz-wall-*` containers, removed after each run; `contract-xray-db-1` untouched), foreground runs, no hosted DB, no paid calls, no `.env` reads, no source edits. The author's claims were treated as claims; the author's probes were not used as evidence.

Scripts and raw output (scratchpad):
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-7/r7.js`, `r7b.js` (round-7 attacks re-run unchanged; old outputs kept as `*.round7.txt`)
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-8/r8.js` + `r8-out.txt` (taint probes, copy-column attacks, `= aggregate` exemption, serial policies on both targets)
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-8/r8b.js` + `r8b-out.txt` (shipped cafe spec plus one "change item" action)
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-8/r8c.js` + `r8c-out.txt` (FROM alias equal to the target's table name)

## Verdict

| Class | Verdict |
|---|---|
| **A, platform structure** (cross-app, cross-user, concurrency, a declared rule bypassed) | **REJECT, 1 finding: R8-A1 HIGH** (a declared `copy` column goes stale or takes any value when an action writes the row, because the update trigger returns early for the owner role). Cross-app: 0 found. Cross-user: 0 found. Concurrency: R7-3 closed. |
| **B, spec logic** (validates, but the action's own logic lets the client pick the number; no declared rule covers it) | 6 shapes, B1–B6 below. B1–B3 and B6 a validator can still catch; B4 and B5 need platform-written totals. |

Status of the round-7 findings:

| Finding | Status | Evidence |
|---|---|---|
| R7-1 (running total from "plain" steps) | **Partly closed.** The exact shape and every variant routed through an action-written column are refused. Not closed for a foreign value carried by a `copy` column (B1) or a FROM alias named like the target table (B3). By the owner's line this family is class B. | r7.js: `step-by-step add_item spec: invalid: computed_value_needs_invariant`; r8 T1; r8c |
| R7-2 (action_only filled from a client-writable column) | **Partly closed.** Exact shape, two hops, CASE condition refused. Not closed through a `copy` column (B2), the `= aggregate` exemption (B4 note), or a WHERE condition (B5). Class B. | r7.js: `server_value_from_client_column`; r8 probes, T2, T3 |
| R7-3 (plain client writes not checked for SERIALIZABLE) | **Closed.** Every app table has the three restrictive policies on both targets; inserts at READ COMMITTED and REPEATABLE READ are refused; `verify_app` passes on a correct app and checks the policy text. | r8 `R7-3 ...` lines; r7b |

## Class A findings

### R8-A1. A declared `copy` column is not enforced when an action updates the row (HIGH)

- **Category:** A04 Insecure Design / A01 (a declared server rule bypassed), class A.
- **Location:** `generator/lib/data-spec/compile.js:389` (BU body starts with `if current_user = owner role then return new;`), copy refresh at `compile.js:386-387` placed after that return. Elevated actions run as the owner role.
- **Exploitability:** remote, any signed-in member of an app whose spec has a `copy` column and any validated action that updates the copy's `via` column (or the copy column itself). The validator accepts both (`spec copyDirect: VALID`, `spec copyVia: VALID`, `spec cafe + change_item: VALID`).
- **Blast radius:** the price (or any copied value) of a row is whatever it was before the change, or whatever argument the action passes. The `= aggregate` invariant still passes because it sums the stale copy.
- **Proof (r8b, the shipped cafe spec with its invariant intact, plus one action):**
  ```
  change_item(p_item, p_menu): require own item on a '접수' order; update order_items set menu_id = p_menu where id = p_item;
  20 waters (price 1) -> change_item to latte (price 5000) -> confirm_order
  {"confirm":{"cfc__confirm_order":"20"},"row":{"status":"확정","total":"20","qty":20,"unit_price":"1","name":"latte","price":"5000"}}
  ```
  20 lattes for 20 won. The same change through the table API is refused (`permission denied`), so only the action path is open.
  r8 T4: an action `update orders set pick_price = p_price` stores 0 while the copy source is 1; an action that changes `pick` keeps the old price (1 for a 5000 item).
- **Why class A:** the spec declares "unit_price is a copy of menu.price through menu_id"; the stored row violates that declaration. No client tampering with the platform is needed beyond calling a validated action.
- **Remediation:** the copy rule belongs to the row, not to the writer. Run copy refresh for every writer, and refuse actions that write a copy column.
  ```sql
  -- BAD (compiled BU, today)
  begin
    if current_user = 'app_x_owner'::name then
      return new;               -- copy refresh below never runs for actions
    end if;
    ...
    if new.menu_id is distinct from old.menu_id then new.unit_price := x.cpy_order_items_unit_price(new.menu_id); end if;
    return new;
  end
  -- GOOD
  begin
    -- copy columns: always derived from the via column, whoever writes
    if new.menu_id is distinct from old.menu_id or new.unit_price is distinct from old.unit_price then
      new.unit_price := case when new.menu_id is null then null else x.cpy_order_items_unit_price(new.menu_id) end;
    end if;
    if current_user = 'app_x_owner'::name then
      return new;
    end if;
    ...
  end
  ```
  In `compile.js`, emit the copy statements before the owner early return and for every copy column (not only those whose `via` is client-writable); in `validate.js`, reject an action that assigns a `copy` column (error such as `copy_column_written`). The matrix should add a cell "owner-role update of via, copy column equals source afterwards".

### Other class A checks (no finding)

- **R7-3 policies, every table, both targets.** Shared `cfq` (5 tables) and dedicated `dcf` (4 tables) each carry `app_builder_serial_d/_i/_u`. Insert at READ COMMITTED (dedicated, shared) and REPEATABLE READ (shared) refused with `app_builder_serial_i`; serializable insert succeeds. `verify_app('cfq')` returns no problems. The app schema (`cfq`) exposes no relation to `authenticated`.
- **SECURITY DEFINER paths.** Elevated actions bypass RLS as the owner, but their guard still calls `require(is_serializable())` (r7: `action: not_serializable`). Invariant and limit triggers assert it too. No path found that writes app data at a lower isolation level.
- **Silent zero-row update/delete.** At a lower level an UPDATE/DELETE filtered by the restrictive USING matches 0 rows and reports success (r7b: `RC: listing status transition ... {"ok":true,"n":0}`). This fails closed (nothing is written). It only matters if hosted PostgREST does not apply the role's `default_transaction_isolation`; then every update would be a silent no-op. Record only (LOW): the hosted health check from R6-2 should include one update that must report 1 row.
- **verify_app text check.** It accepts any policy whose expression contains the substring `app_builder.is_serializable()`, so `(is_serializable() or true)` would pass. The policies are compiler-emitted, not attacker-controlled, so this is drift detection only. Record only.
- **Cross-app / cross-user.** No new runtime surface this round besides the serial policies; none of the attacks crossed an app or read another user's rows.

## Class B findings (spec logic the validator did not demand a rule for)

The owner's line: these validate, every declared rule holds, but the stored number is the client's choice or drifts from the rows it summarises.

| ID | Shape | Proof | Can a validator catch it? |
|---|---|---|---|
| B1 | **Foreign value through a `copy` column** (R7-1 variant). `orders.pick_price` copies `menu.price`; `total = coalesce(total,0) + pick_price * p_qty` is "own column" arithmetic. The fixed point is seeded only from action flows; trigger-written copy columns are never foreign-fed. | r8 T1: add_item(1) then 20 lattes inserted directly: `total 5000, owed 105000` | **Yes.** Seed foreign-fed with every `copy` column (its value comes from another table by definition). |
| B2 | **Client value through a `copy` column** (R7-2 variant). `orders.quote_amount` copies member-written `quotes.amount`; `checkout` sets `total = quote_amount`. `cwDirect` returns false for any column with `serverSet` (`validate.js:524`), so the copy hides the source. | r8 T2: client quote 1, 20 lattes: `total 1, owed 100000` | **Yes.** Treat a copy column as client-writable-fed when its source column is member-writable or client-writable-fed. |
| B3 | **FROM alias equal to the target table's name.** `update public.cfz__orders o set last_price = cfz__orders.unit_price from public.cfz__order_items cfz__orders ...` resolves to `orders.unit_price` (own) instead of `order_items.unit_price`; the next step's running total validates. Same alias `x`: refused. `resolveRef`/`plain` test `q === sc.own.rel` before the FROM map (`action-validator.js:419`, `:475`); in PostgreSQL an aliased target's relation name is out of scope. | r8c: `alias cfz__orders: VALID`, `alias x: computed_value_needs_invariant` | **Yes.** When the target has an alias, ignore `own.rel`; check FROM aliases first; or refuse any alias equal to a spec table name. |
| B4 | **`= aggregate` invariant over a member-written summand.** cafe with `order_items.unit_price` member-written instead of `copy`; the invariant and confirm_order validate, and the exemption also skips R7-2 for `total`. | r8 T3: 20 lattes at 1 each, `total 20 = owed 20`, invariant satisfied | **Yes.** Require every column an `= aggregate` (sum, times, where) reads to be non-member-writable (action_only, copy from a non-member-writable source), or drop the exemption when it does. |
| B5 | **Foreign or client value through a WHERE/EXISTS condition** (implicit flow). `total = coalesce(total,0) + p_qty * 5000 where ... exists (menu price = 5000)`; `total = 100000 where exists (quote amount >= 100000)`. Only value expressions are traced. | r8 probes `where_ladder: VALID`, `r72_where_selects_literal: VALID` | **Only crudely.** Refusing any foreign/member-writable column in the WHERE of a statement that writes a server-only number would also refuse normal guards. Practical answer: platform-written totals (below). |
| B6 | **Arguments as the number** (`total = p_qty`, `total = total + p_qty * 5000`), and any running total on a parent whose child rows members may insert directly. Accepted by design (author's measurement: refusing literals/arguments over own columns would refuse cafe `add_stamp`, arcade `claim_bonus`, `spend_heart`, `spend_coins`). | r8 `r72_argument: VALID`; r7 `own_col_running_sum: VALID` | **Partly.** A structural rule is cheap and keeps the four counters: if an action inserts into child table C (ref to P) and updates a number column of P in the same body, and members can create C rows directly, demand the `= aggregate` invariant. "The client chooses the amount" (p_amount into a balance) is intent, not structure: only a platform-written part can settle it. |

Resolution checks that held (no finding): CASE condition traced (`r72_case_condition` refused), two hops through an internal column (`r72_two_hops` refused), CTE with renamed columns resolved to `menu.price`, DELETE ... RETURNING resolved to `order_items.unit_price`, VALUES-in-FROM / UNION / ORDER BY ... LIMIT sources marked unknown (conservative), ON CONFLICT `excluded.*` reached through the fixed point. Same-table other-row copies (`o2.total` into `o.last_price`) are recorded as "own table" and not foreign; the probe was blocked by `cross_join_not_allowed`, so record only.

### Where the line can sit (owner's decision)

- A validator can reasonably keep closing B1–B4 and the structural half of B6: they are mechanical (copy columns as sources, alias scoping, invariant inputs, "insert child + bump parent").
- B5 and the intent half of B6 cannot be closed by reading SQL: the number is legitimately an argument or a guarded constant in one app and a fraud in another. Taking the calculation away from the model closes them: a platform-written `total`/`balance` part (the spec says "orders.total = sum(order_items.qty * unit_price), frozen when status leaves 접수"; "wallets.balance = sum(ledger.amount)" with ledger rows only written by declared platform moves), compiled by the platform, with the model only choosing which part to use. Then action bodies never write money columns, and the validator rule becomes "an action may not write a column owned by a platform part" — a simple, complete check.

## Not checked

- Real PostgREST and hosted Supabase (whether `default_transaction_isolation` is applied to impersonated roles, request timeouts, 40001 retry count; R6-3 unchanged and not retested).
- Full mutation slices and the matrix regression (not re-run this round).
- `PLAIN_FUNCS` exhaustively; `limit_log` privileges in an app that has limits (cafe has none; earlier rounds covered it).
- Dedicated variants of R8-A1 and B1–B4 (the compiler templates are shared; not run).
- Elevated actions reading other users' rows into the caller's row (by design per earlier rounds; not re-examined).

## Security checklist

- [x] No hardcoded secrets in the reviewed code (unchanged since round 7; no `.env` read)
- [ ] All inputs validated: R8-A1 (copy rule not enforced on action updates), B1–B4 validator gaps
- [x] Injection: action bodies pass the libpg-query allow-list; no new string building
- [x] Cross-app and cross-user isolation: no break found
- [x] Concurrency: R7-3 closed on both targets
- [ ] Dependencies audited: not run this round (no dependency change in scope)
