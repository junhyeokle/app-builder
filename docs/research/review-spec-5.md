# Data spec security review, round 5 (round-4 fixes N-A..N-G), 2026-12-09

> **기록 문서 (2026-12-11 표시)** — 데이터 양식 보안 검토 라운드 기록이다. 지적 사항은 다음 라운드 문서에서 다뤘다. 개별 항목의 현재 상태는 확인 안 됨. 서버 동작(actions)은 지금 모델이 쓰지 못하게 닫혀 있다.

## Verdict: REJECT (against the stated exit criteria)

Exit criteria: 0 cross-app access, 0 cross-user read/write, 0 rule bypass by client tampering.
- Cross-app access: none found.
- Cross-user read/write: none found. N-A is closed, and the elevated-action copy leak is refused.
- Rule bypass: two, both reproduced on the local harness.
  - **R5-1 HIGH.** On the shipped cafe spec, a customer who fires item inserts in parallel with `confirm_order` gets 221 lattes for a stored total of one. This happened in 8 of 8 trials. Two other body/spec shapes the validator accepts give the same undercut without any race.
  - **R5-2 HIGH.** The new automatic lock choice picks the per-actor lock for a body that reads shared state and then writes the caller's own row. 12 users joining a 3-seat event concurrently got 8 registrations.

Both are rule bypasses, so the criteria are not met. Everything else is closed or record-only.

Scope: working tree on top of f921d27 (`git diff HEAD -- generator/lib/data-spec generator/apps-db`): compile.js (readableBy/copySql, auto lock), action-validator.js (keyEdge/connectivity, actorScopedWrites, unfrozenDerived), validate.js, mutants.js, matrix.js, specs cafe/bazaar, apps-db/dedicated/base.sql. I did not use data-spec-r4-probe.js as evidence.
Method: local Docker harness only (test-env bootEnv, throwaway zz-wall-* containers, all removed; contract-xray-db-1 not touched). Foreground runs; no hosted DB, no .env, no paid calls, no source edits.
Scripts and outputs (session scratchpad /private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad):
- review-spec-4/r4.js, r4b.js, r4c.js, m3b.js, m3c.js re-run unchanged (round-4 outputs kept as *.round4.txt);
- review-spec-5/r5.js (new attacks; r5-out.txt) and eq.js (same_oracle fingerprint list; eq-out.txt).

## Status of N-A..N-G

| # | Status | Evidence |
|---|---|---|
| N-A copy via elevated action | CLOSED | The round-4 `attach(p_secret)` call is now refused with `source_not_readable`, and Bob reads no PIN. Re-pointing his own note by UPDATE is refused. The check evaluates the source table's read lines for `app_builder.uid()` (compile.js readableBy/copySql). An elevated UPDATE that re-points `via` skips trg_bu (owner role returns early), so the copy goes stale but nothing is leaked. |
| N-B serialisation | NOT CLOSED | The serialize-less cafe `add_stamp` now gets the app lock (1 stamp for 8 parallel calls). But actorScopedWrites (action-validator.js, new function) looks only at WRITES. A body that reads shared rows and writes only the caller's own row gets the per-actor lock and races: R5-2. |
| N-C join connectivity | CLOSED for base tables; record-only gap | All seven round-4 shapes are now rejected (connected graph; `ref = ref` is not a key). Still accepted: sub-selects that rename a non-key column to `id` (`(select x.chat as id ...) b, (select y.chat as id ...) c where b.id = c.id`, and a 4-way version on `sender`). Correlated nested scalar sub-queries are also accepted. Bounded by statement_timeout, so record only. Fix: a key column must resolve to a base-table `id` or ref column; a RangeSubselect output never counts as a key. |
| N-D same_oracle | PARTLY | My three round-4 counter-examples are no longer same_oracle: ratings#13 update is now distinguished by the oracle, and ledger entries#7 is gone from the list. The new bazaar ratings#13 entries I checked are equivalent (the rater is pinned; with `ratee` copied from the seller, a seller rating fails the `rater <> ratee` check). The cafe `trans_who_member` entries are equivalent while members have no UPDATE path on orders. The mechanism is unchanged: mutants.js still runs a same_oracle mutant only through the ORIGINAL spec's cells, so the next blind spot will again be invisible. LOW. |
| N-E derived total undercut | NOT CLOSED | `derived_value_not_frozen` catches only `UPDATE ... SET col = (sublink reading the child table)` combined with child CREATE lines. It is bypassed by a CTE, by UPDATE ... FROM, and by a child UPDATE line, and the shipped fix races. All of these are R5-1. |
| N-F third-party ratee | CLOSED | `ratee` is now copied from `chats.seller`. A buyer who names the victim as ratee gets the seller stored. The buyer's `update chats set listing = <victim listing>` returned no error, but the chats update line is USING `seller = $me` with fields `done` only, so no row should change. I did not check the row count. |
| N-G dedicated queue | CLOSED | Pending is capped at 100 per app (base.sql approval branch) and attempts older than 7 days are pruned. Residual LOW: 100 confirmed throwaway accounts fill the queue (`queue_full`) until the creator declines them. |

## Findings

### R5-1 HIGH: an order's stored total can still be undercut (race on the shipped spec; three validator bypass shapes)
Category: business-rule bypass by a client (A04 insecure design / race condition). Exploitable by any member of the cafe app.

1. Race on the shipped cafe (r5 "N-E race"):
   - The customer creates an order and adds 1 latte (5,000).
   - Then, at the same moment, they call `cafe__confirm_order(order)` on one connection and `insert into cafe__order_items (order_id, menu_id, qty) values (order, latte, 20)` on 11 others.
   - Result in 8 of 8 trials: status `확정`, total 5,000, owed 1,105,000 (9 or 11 inserts accepted).
   - Why: each insert's RLS check calls `chk_orders_*`, which reads the order as of the insert's own snapshot (`status = '접수'`, since confirm has not committed). confirm's `sum()` reads as of its own snapshot, which does not contain the inserts. The FK check takes KEY SHARE on the order, and confirm's `FOR NO KEY UPDATE` does not conflict with it, so nothing serialises the two. lock_actor does not help either: the inserts are table writes, not action calls.
2. CTE shape, accepted by validateSpec (r5 "N-E cte_total_no_freeze": VALID): `with s as (select sum(i.qty * i.unit_price) t from items i where i.order_id = p_order) update orders set total = (select s.t from s) where id = p_order;`. No status change, so the round-4 attack (add items after confirm) works again. `rangeTables` sees only the CTE name `s`, not `items`.
3. UPDATE ... FROM shape, accepted: `update orders o set total = s.t from (select order_id, sum(...) t from items group by order_id) s where o.id = s.order_id and o.id = p_order;`. The SET value contains no SubLink, so it is never checked.
4. A child UPDATE line, accepted: cafe plus `member update order_items (parent orders own) fields qty`. confirm, then `update order_items set qty = 20` gives total 5,000 and owed 100,000 (r5 "cafe+qty-update"). unfrozenDerived checks only child CREATE lines.

Fix:
```sql
-- in the CHILD's trg_bi / trg_bu (compiled from every parent rule that pins a parent field to a value):
-- lock the parent row and re-check the pinned state on the LATEST version (FOR SHARE waits for confirm's
-- row lock, and the WHERE is re-evaluated on the committed row).
if not exists (select 1 from public."cafe__orders" p
                where p."id" = new."order_id" and p."status" = '접수' for share) then
  raise exception using errcode = 'P0001', message = 'parent_closed';
end if;
```
In unfrozenDerived:
- resolve CTEs and RangeSubselects to their base tables;
- treat `UPDATE ... FROM` and `INSERT ... SELECT` like SET sub-links;
- require the same state pin on the child's UPDATE and DELETE lines, not only on CREATE.

### R5-2 HIGH: the automatic per-actor lock lets different users race a shared invariant
Category: race condition, rule bypass (A04). Exploitable by any member, with any spec where an action checks shared rows and inserts the caller's own row. Capacity, stock, "first N", one-per-slot and quota patterns all have this shape.

Reproduction (r5 "N-B"):
- Spec `evt` (validates). `events(capacity)`; `regs(owner who uid, event ref)`.
- Elevated action `join_event(p_event)`:
```sql
begin atomic
  select app_builder.require((select count(*) from public.evt__regs r where r.event = p_event)
                             < (select e.capacity from public.evt__events e where e.id = p_event), 'event_full');
  insert into public.evt__regs (event) values (p_event);
end
```
- `actorScopedWrites` returns true because the only write is an INSERT that pins the owner, so the compiled guard takes `lock_actor('evt', 'actor')`.
- 12 different users call it at once on an event with capacity 3: 8 succeed, 8 rows are stored, and the rest get `event_full`.

Fix: the per-actor lock is safe only if the body also READS nothing but the caller's own rows. In actorScopedWrites, also walk every RangeVar outside the write targets: any app table read whose statement has no top-level `owner = app_builder.uid()` conjunct makes the body not actor-scoped, so it gets the app lock.
```js
// GOOD (sketch): in visit(), for SelectStmt / SubLink range tables of app tables:
if (k === 'RangeVar' && byName.has(v.relname) && !readPinnedToCaller(parentStmt, v)) ok = false;
```
Default to `'app'` whenever in doubt, which the current code already does for writes.

### R5-3 LOW: same_oracle is still judged only on the original spec's cells
mutants.js runOne(original, sql) is unchanged (the only diff is a `DATA_SPEC_MUTANT` filter). See N-D. Fix: for a fingerprint-equal mutant, build the plan from the mutated spec too and run both plans.

### R5-4 LOW: dedicated approval queue can be filled
100 confirmed accounts fill the cap. Honest joiners get `queue_full` until the creator declines the requests. Consider a per-domain or age limit on accounts, or let the creator clear the queue in bulk.

### Record only (slow queries bounded by statement_timeout)
- Renamed-`id` sub-selects bypass the connectivity rule (many-to-many on `chat` or `sender`).
- Correlated nested scalar sub-queries (n^3).
- An action with the app-wide lock serialises every call of the app. One member calling a slow app-locked action repeatedly delays every other action call, up to the timeout each time.

## Exit criteria
- Cross-app access: 0 found. The wall, roster and dedicated roster held in all re-runs, including H2 across four join methods.
- Cross-user read/write: 0 found. N-A and the round-4 copy variations are refused; limit_log and helpers are unreachable.
- Rule bypass by client tampering: 2 open (R5-1, R5-2). **Not met.**

## Not checked
- The full mutation slices and data-spec-r4-probe.js (by request, not used as evidence).
- The N-F re-point row count (reasoned from the policy, not measured).
- Real Supabase semantics (anonymous claim, email confirmation, exposed schemas).
- Whether a FOR SHARE parent lock in triggers interacts badly with the advisory locks (a deadlock risk to test with the fix).
