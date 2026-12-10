# Data spec security review, round 7 (R6-1 default-deny, R6-2 is_serializable), 2026-12-09

> **기록 문서 (2026-12-11 표시)** — 데이터 양식 보안 검토 라운드 기록이다. 지적 사항은 다음 라운드 문서에서 다뤘다. 개별 항목의 현재 상태는 확인 안 됨.

## Verdict: REJECT (narrow)

Against the exit criteria:
- Cross-app access: 0 found.
- Cross-user read/write: 0 found.
- Rule bypass by client tampering: 1 open (R7-1).

R6-1's exact shape (INSERT ... SELECT from an aggregating sub-select or CTE) is now refused, and R6-2 fails closed wherever a rule depends on isolation. But the default-deny allow-list still lets a calculated total be rebuilt from steps that are each "plain". A running total kept by an action goes stale as soon as the client writes the child table directly. This is the same bypass class as R5-1 and R6-1. The fix is a narrow change to `plain()`. With it in place, and the hosted-project conditions (R6-2 health check, R6-3 request timeout) confirmed, I would approve.

Scope: working tree on top of f921d27: action-validator.js `computedColumns` / `plain` / `PLAIN_FUNCS`, validate.js invariant rules, compile.js guard / limit / invariant triggers with `is_serializable()`, migration and dedicated base `is_serializable()`.
Method: local Docker harness only (test-env bootEnv, throwaway zz-wall-* containers, all removed; contract-xray-db-1 not touched). Foreground; no hosted DB, no .env, no paid calls, no source edits, no external docs.
Scripts and outputs (session scratchpad /private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad):
- review-spec-6/r6.js re-run unchanged (r6-out.txt; the round-6 output is kept as r6-out.round6.txt);
- review-spec-7/r7.js (r7-out.txt): allow-list attacks;
- review-spec-7/r7b.js (r7b-out.txt): READ COMMITTED write paths.

## Round-6 findings

| # | Status | Evidence |
|---|---|---|
| R6-1 INSERT ... SELECT from a sub-select / CTE | CLOSED for that shape, NOT CLOSED as a class (R7-1) | r6 "4th shape": `computed_value_unguarded`, computedColumns = `[payments.amount]`. A sub-select hidden in CASE, in COALESCE or in a VALUES row is flagged (`computed_value_needs_invariant`). A DELETE ... RETURNING feeding an UPDATE was refused (by the join rule). LATERAL and set-returning functions are refused by the body allow-list (unchanged). |
| R6-2 isolation dependence | CLOSED for actions, limits and invariants; residual R7-3 | At READ COMMITTED: the arcade limit gives 0 of 10 accepted (it was 10 in round 6). A cafe action gives `not_serializable`, and a cafe order insert (invariant table) gives `not_serializable` at commit. The R5-1 race and the R5-2 event race stay closed through the PostgREST emulation (0 mismatches; 3 of 12 seats). |
| R6-3 unlimited retries | Hosted-project condition (unchanged, as agreed) | |

## Findings

### R7-1 HIGH: a running total built from "plain" steps is not flagged, and goes stale when the client writes the child table directly
- Location: action-validator.js `plain()`. These are all treated as plain:
  - a column of the target row (`sc.own`), and arithmetic over it plus arguments (`A_Expr`);
  - a bare column of one row from `UPDATE ... FROM` or a CTE;
  - any column from RETURNING (`anyOwn`).
- Each step is therefore plain, while their composition is an aggregate.
- Reproduction (r7 "step"): spec `cfs` is cafe without the invariant and without confirm_order, plus `orders.last_price` (action_only) and an elevated `add_item(p_order, p_menu, p_qty)`:
```sql
begin atomic
  select app_builder.require(exists (select 1 from public.cfs__orders x where x.id = p_order and x.customer = app_builder.uid() and x.status = '접수'), 'not_your_order');
  with ni as (insert into public.cfs__order_items (order_id, menu_id, qty) values (p_order, p_menu, p_qty) returning order_id, unit_price)
  update public.cfs__orders o set last_price = ni.unit_price from ni where o.id = ni.order_id;   -- bare copy: "plain"
  update public.cfs__orders set total = coalesce(total, 0) + last_price * p_qty where id = p_order;  -- own column arithmetic: "plain"
end
```
  - validateSpec gives VALID; no invariant is demanded.
  - `add_item(order, latte, 1)` gives total 5,000 = owed 5,000.
  - The customer then inserts 20 lattes directly through the table API (the shipped item-create line allows it while the order is `접수`). Result: total 5,000, owed 105,000.
- Why it matters: the platform's claim is that a calculated stored value either has an invariant or is refused. Here the stored total is a sum of child rows by construction, nothing checks it, and any member can break it with a plain table write.
- Fix: in `plain()`, arithmetic, CASE, COALESCE, LEAST/GREATEST or a function over a STORED column is calculated. That covers the target's own columns (`total = total + x`, `last_price * p_qty`) as well as FROM/CTE/RETURNING columns. Only bare copies, arguments, literals, uid(), now() and gen_random_uuid() stay plain, plus arithmetic over arguments and literals only.
```js
// GOOD (sketch): carry a "stored" flag; A_Expr / CaseExpr / CoalesceExpr / MinMaxExpr / FuncCall over anything stored -> not plain
case 'A_Expr': return !readsStoredColumn(e, sc) && (v.lexpr === undefined || plain(v.lexpr, sc, depth + 1)) && plain(v.rexpr, sc, depth + 1);
```
  `own_col_running_sum` (`total = coalesce(total, 0) + p_qty * 5000`) is VALID today and would become calculated under this rule, which is the intended outcome. If the author wants such counters, require an invariant, or a `limits`-style declared counter compiled by the platform.

### R7-2 MEDIUM (trust boundary): an action_only column can be filled from a column the client writes freely
- Reproduction (r7 "quote"): spec `cfq` adds a client-writable table `quotes(who uid, order_id ref orders, amount money)` and an elevated `checkout(p_quote)`:
```sql
update public.cfq__orders o set total = q.amount, status = '확정' from public.cfq__quotes q where q.id = p_quote and o.id = q.order_id and q.who = app_builder.uid();
```
  - validateSpec gives VALID (a bare copy of one row is "plain").
  - The customer orders 20 lattes, inserts a quote with amount 1 and calls checkout: status `확정`, total 1, owed 100,000.
- The action's text says what it does, so this is the spec's own logic rather than a platform bypass. But `action_only` ("only the server sets it") is silently filled with a client-chosen number, and a generated spec will contain this pattern without anyone noticing.
- Fix: a lint (or a refusal) when an action writes an `action_only`, `copy` or invariant column from a column that some access line lets a non-role member create or update. The message should name the source column, so the creator decides consciously.

### R7-3 LOW (conditional): plain client writes have no serializable assertion
- r7b, a request at READ COMMITTED (a path without the role setting): bazaar `blocks` insert ok; `chats` insert under a parent-state rule (listing `판매중`) ok; listing status transition ok; SELECT ok. Only tables with a limit or an invariant, and actions, refuse with `not_serializable`.
- A client reaches READ COMMITTED only if the PostgREST role setting is not applied (the R6-2 hosted health-check condition). If that ever fails, parent-state rules without an invariant race again (the R5-1 pattern for chats vs. a listing being sold).
- Fix: make the fail-closed uniform, for example a restrictive `app_builder_serial` policy `FOR INSERT, UPDATE, DELETE ... WITH CHECK ((select app_builder.is_serializable()))` on every app table (cheap; the wall already runs per statement).

### Checked, no finding
- `is_serializable()` reads `transaction_isolation`, which no client can set: there is no SQL path, and the action allow-list has no SET. A session that really is serializable passes, as it should.
- Aggregates or sub-links behind CASE, COALESCE, casts, VALUES and nested CTEs are flagged. `update ... returning` feeding a no-op update is accepted and harmless.
- R5-1 (race and shapes), R5-2 and the limit all remain closed through the emulation (r6 re-run).

## Not checked
- A real PostgREST / hosted Supabase (R6-2 health check, R6-3 timeout): conditions, unchanged.
- `PLAIN_FUNCS` member by member. I read the start of the list (now, gen_random_uuid, date_trunc, extract, date_part, make_interval, abs, round, floor, ceil...); all are scalar, but I did not exhaust it.
- The mutation slices and the author's probes.
- Dedicated-target variants of R7-1 / R7-2. The validator is target-independent, so the same result is expected.
