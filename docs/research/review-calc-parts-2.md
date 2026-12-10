# Security review, calculation parts design, round 2 (document only)

> **기록 문서 (2026-12-11 표시)** — 계산 부품 설계(`calc-parts-design.md`) 보안 검토 기록이다. 그 설계는 아직 구현되지 않았다.

Date: 2026-12-10. Reviewer: security-reviewer (independent of the planner).
Scope: the revised `docs/research/calc-parts-design.md` (2차 개정, 642 lines), read against `generator/lib/data-spec/compile.js`, `validate.js`, `action-validator.js`, `names.js`, `generator/apps-db/migrations/2026-12-07_app_data_v2.sql`, `generator/apps-db/dedicated/base.sql`.
Method: reasoning only. Nothing was run. Claims that need running are marked **needs a harness test** (section 6).
Classes as before: A = platform structure (cross-app, cross-user, concurrency, a declared rule bypassed). B = spec logic.

## Verdict

| Part | Round 1 | Round 2 |
|---|---|---|
| cap | sound with changes | **Sound.** Ready to implement |
| total | sound with changes | **Sound with changes** (N2 lock mode; R2 the `where` rejection is not accepted) |
| balance | move contract redesign | **Sound with changes** (N1, N3, N2, N6, N5) |
| stock | redesign | **Sound with changes** (N4, N2, N7) |
| refill (new) | – | **Sound with changes** (N8) |

**Overall:** the architecture is now right. The structural problems of round 1 (definer placement, holder ownership, stock from order state, source rows) are answered with the right shapes. Six items remain, and all of them are edits to the document, not new structure:
- **N1:** a member-callable `+` move with a source row but no `once`, or with a source row the member can make themselves, still mints.
- **N2:** the FOR KEY SHARE → FOR UPDATE lock upgrade makes the documented sequence deadlock under exactly the parallel tests listed.
- **N3:** the "member write path" definition makes `running_number_needs_part` and `server_number_from_argument` never fire on member actions.
- **N4:** stock can now be drained by deleting accounts.
- **R2:** the total `where` rejection.
- **N5:** the elevation requirement makes the model elevate more actions than it needs to.

Recommendation: one short design edit for these, then implement behind the harness in the doc's order (cap first). Cap and the validator fixes in 4-2 can start now. A full third review round is not needed. A focused check of the edited sections is.

Separately (section 4): the current compiled code blocks account deletion whenever the deletion does not run SERIALIZABLE and cascades into a child table of an invariant. It **fails closed, so it is not a class-A hole** in what passed in round 14. It is a reachable availability and compliance defect that round 14 did not cover, and it needs a fix independent of the parts.

## 1. Round-1 findings: status

| Finding | Status | Note |
|---|---|---|
| H1 move ref from the action | **Partly closed** | Random refs, other people's rows and wrong-state rows are now refused. Not closed: a ref without `once`, a member-creatable source row, and the `fromRef` column's own write path (N1) |
| H2 holder owner reassign | **Closed** | A definer trigger for every writer, plus `part_holder_owner_written`. Add: the holder owner column must be `userOnDelete: cascade`. With `set_null`, account deletion hits `holder_owner_fixed` and is refused (L-a) |
| H3 stock resurrection | **Closed** for that direction. **New problem in the opposite direction** (N4: drain) | |
| M1 deadlocks | **Partly closed** | Sorted statement-level touches fix ordering within one statement. The documented "insert ledger row, then `for update`" order deadlocks deterministically (N2). Multi-statement and cross-table orders remain (N2.3) |
| M2 placement and privileges | **Closed** | Name order holds (section 2-A). Guard as owner role, helpers granted to no API role |
| M3 price written by member actions | **Closed for price.** **Not closed for total `where`** (R2) | |
| M4 running-number bypass | **Partly closed** | The fixed point and the removal of the time_refill exemption are right. The scope definition makes the rule vacuous for member actions (N3) |
| M5 same-table purchase | **Closed** | The two-action split is disclosed |
| M6 holder:'arg' | **Closed** | |
| M7 migration resets balances | **Closed with conditions** | Idempotency, an app freeze during migration, orders already in hold, and member-tampered old values (N7) |
| M8 remaining seats | **Closed** | A definer helper with a read check, disclosed to members |
| M9 guard and marker | **Closed.** **New side effect** (N5) | |
| M10 actor cascade, limit subject | **Closed** | |
| L1 | **Closed** | One note: column-level SELECT makes PostgREST `select=*` on the ledger fail with "permission denied for column". Clients must list columns. Decide whether to hide the columns through a view instead (L-b) |

## 2. New findings, ranked

### N1 (HIGH, class A for balances). A member-callable `+` move is still unbounded in two shapes
Doc `:384` `member_move_unbounded` fires only when a member-callable `+` move has "neither `ref` nor `limit`". A `ref` alone is not a bound:
1. **A ref without `once`.** Move `refund +, fromRef orders.total, ref {table: orders, user: customer, in: ['거절']}, by [request_refund]`, no `once`. The source-row check passes every time for the same rejected order, so the member calls it 1,000 times and receives the order total 1,000 times. The doc's own example refund (`:308-324`) shows no `once` either.
2. **A source row the member makes themselves.** Move `checkin_reward +100, once, ref {table: checkins, user: member_id}` with no `in`, or with `in` states the member can reach. If the member can create `checkins` rows (the usual case), they create 1,000 rows and get 1,000 rewards. The `once` index sees 1,000 different refs. The same applies when `ref.user` is a plain `user` column the member writes (for example `recipient`), because then any row "belongs" to whoever the member names.
3. **`fromRef` column.** Round 1 had a write-path rule for `copy` amount sources. The revision dropped it: `4-1` has no rule for `fromRef`. If `orders.total` were a plain column that members or member actions write, the refund amount would be the client's number.

Fix (validator, all errors):
- A member-callable `+` move needs a `limit`, or `once` with a source row whose existence and allowed state are both out of member reach. That means: `ref.user` is a `serverSet uid` column without `forOthers`; `ref.in` is required; every transition into an `ref.in` state is role-only or `by` a role-only action; the source table has no member create line that can start in an `ref.in` state.
- `fromRef` must be a part column, or a column with no member write path, plus `not_negative`.
- Otherwise: "this reward trusts what the user creates" is disclosed, and a `limit` is mandatory.

### N2 (MEDIUM-HIGH, availability; every concurrency test in 6-1 depends on it). Lock upgrade from FOR KEY SHARE to FOR UPDATE deadlocks
The documented order is "insert the ledger/child row, then `select … for update` on the parent, then touch". This is the move function (`:316-323`), the transition move trigger (`:347-351`), the stock status trigger (`:403-405`), and the child touch (`:155-159`). Inserting a row with a foreign key makes the RI check take **FOR KEY SHARE** on the referenced parent/holder/product row. Two concurrent transactions both hold KEY SHARE (compatible). Then both ask for **FOR UPDATE**, which conflicts with KEY SHARE. Each waits for the other, and after `deadlock_timeout` one gets `40P01`.
Scenario: T12 (10 parallel redeems at balance 25), T5 (50 parallel confirmations) and T16 (the last unit) will produce `40P01` and not the expected `40001`/`balance_below_floor`/`out_of_stock`. Two devices of one customer adding items to the same cart at the same moment do the same.
Fix:
1. Lock **before** writing the referencing rows.
2. Lock with **`FOR NO KEY UPDATE`**, not `FOR UPDATE`. A plain non-key `UPDATE` takes NO KEY UPDATE, which does not conflict with KEY SHARE. The touch itself never needs FOR UPDATE.
3. Sorted locking fixes order only within one statement. Model-written actions with several statements (a move on holder H, then `update orders …` → stamp trigger on H′; another transaction in the opposite order) and cross-table chains (order → holders vs holder → order) can still deadlock. `40P01` rolls back the whole transaction exactly like `40001`. So let the platform's client layer (`db.ts`) retry `40P01` the same way as `40001`, rather than only mapping it to `busy`, and add this to hosted check 10.
- `ORDER BY … FOR NO KEY UPDATE` locks rows in output order (LockRows sits above Sort). Correct as written, apart from the lock strength.

### N3 (HIGH for the validator claim). The new "member write path" definition switches off the rules that use it
Doc `:358-363` defines a member write path to include (ii): "any flow from an action whose `who` includes member". `running_number_needs_part` (`:389`) applies to "numeric column X **with no member write path**", and so does `server_number_from_argument` (`:390`). But `coins` in `claim_bonus` (`who: member`, `coins = coins + 10`) has a member write path by (ii). So the rule's scope excludes exactly B1 (`total = total + …`) and B6 (`coins + p_amount`). As written, both rules never fire on a member action, and the B1/B6 "closed" rows in section 5 are not true.
Fix: two terms.
- **client-writable** = (i) + (iii), the table API and copies of it. That is the scope of `running_number_needs_part` and `server_number_from_argument` (a column the client writes directly is client-trusted anyway).
- **member-reachable** = (i) + (ii) + (iii). That is the scope for "a part input must have none" (`part_price_not_copied`, `fromRef`, total `where`).
Also make two things explicit:
- The fixed point runs across **all** actions of the spec, the same as `foreignFed` (`validate.js:540`). That is the only way to catch "action A sets tmp = coins + 1, action B sets coins = tmp".
- An `unknown` source counts as self-reading (default deny).

### N4 (MEDIUM, class A for stock: a declared number made wrong by members). Stock can be drained with throw-away accounts
Doc `:415-419` accepts that an order deleted while holding keeps its `take`. In the cafe shape, the member drives confirmation (`confirm_order`, `who: member`). Scenario:
1. Sign up.
2. Order 20 of the best-selling item and confirm (`take −20`).
3. Delete the account. The order cascades away and no `give_back` is written.
Repeat until the product shows sold out. Nothing was paid, the owner sees phantom sales, and only the owner can fix it, by hand. That is cheap, repeatable denial of sales against any shop with `join: anyone`.
Fix: split the hold states into **pending** and **done**. Declare `done` (for example `픽업`). On order deletion, a statement-level `AFTER DELETE … REFERENCING OLD TABLE` trigger on the orders table writes `give_back` for every item whose order was in a pending hold state and whose take has no give_back. Orders in `done` give nothing back, which keeps the H3 fix. Compute `give_back` as `−take.amount`, looked up by item, and only when a take exists. Never compute it from the current qty. That also handles orders that were in hold before migration (N7).

### N5 (MEDIUM). "Actions that call a move must be elevated" widens what model-written actions can do
`move_call_needs_elevated` (`:381`). An elevated action is SECURITY DEFINER as `app_P_owner` and bypasses RLS for **every** statement in its body. A model writing "use a coupon on my order" as an invoker action would be limited by the order policies, which keep it to own orders and open orders. Once the move forces elevation, the same `update orders …` runs without RLS, and only the model's own `where` clauses protect other customers' orders. The requirement trades a privilege on one function for a privilege on the whole body.
Fix (either of these):
- (a) Keep invoker actions able to call moves: grant EXECUTE on each move function to `authenticated`, and rely on the app-qualified marker + `in_app` + the declared checks. This is safe because the marker cannot be set by a client (hosted check 3) and schema P is not exposed (hosted check 9).
- (b) Keep the requirement, but have the validator refuse any other write in an elevated move-calling action unless the write is to a table whose access lines would allow it for the caller (the R10-1 row-scope idea).
I recommend (a).

### N6 (MEDIUM, functional, creator-visible). `once` on a transition move raises inside the status change
A transition-bound `once` move hits the partial unique index when a declared transition re-enters `to` (for example 픽업 → 준비완료 → 픽업 if the spec allows a correction). The `23505` is raised inside the statement-level trigger, so the **staff member's status change fails** with `already_done`. For transition moves, use `insert … on conflict do nothing`. A second entry silently gives nothing, which is what `once` means there. Keep the error for `by` moves.

### N7 (MEDIUM). Migration (7-1) edge cases
1. **Replay.** "One `opening` per holder whose old value ≠ 0" is not idempotent if migration is re-run or the D-section diff fires twice. Add `unique (holder) where move = 'opening'` (and the same per product for stock), and run step 2 only for the "plain → part" diff.
2. **Concurrent writes.** Run the migration with the app frozen (`app_writable = false`) or in the same SERIALIZABLE transaction with retry. Otherwise a member write between "read old value" and "install triggers" is lost or doubled.
3. **Orders already in hold** when stock becomes a part have no `take`. Later release must not `give_back` (N4 fix: give back only against an existing take).
4. **Tampered old values are carried over.** The column being migrated is often the one members could tamper with (that is why it is being moved). A member who set their own points to 10⁹ before the migration has that amount turned into a platform-backed `opening` balance. Show the creator the carried-over totals and outliers before committing, and offer "carry over" or "start from 0" (owner question 3).
5. **Who triggers it.** Only the platform pipeline, by the platform admin connection. `opening` is not reachable from any move function. Correct as written.

### N8 (MEDIUM-LOW). refill `use(p_n)`
- `p_n` must be `require(p_n between 1 and max)` (null refused). A negative `p_n` adds hearts. Today only the column's `range` check stops that, and that check is a spec choice, not a guarantee of the part.
- Clock: `now()` is the server's transaction start time, so clients cannot influence it. Elapsed time is cast to int4 after `floor(epoch / every)`. Overflow needs about 68 years at `every = 1 second`, so it is not a concern. A NULL `at` (a row created by a client insert) falls back to `stored` through `coalesce`. Correct.
- The part's `trg_prt_*_bi` should set `stored := max, at := now()` on insert for every writer (the doc does not say what the BI sets). Otherwise a member-created wallet starts from whatever default the model chose.
- `at := now()` on use throws away partial refill progress. That is the same as today's `spend_heart`, so no visible change.

### R2 (MEDIUM, rejection not accepted). Total `where` with `freeze`
The planner allows a member write path on the total's `where` field when `freeze` exists, "because changes are only possible while the cart is open". The member-chosen value survives the freeze. Scenario: `where: {field: 'included', equals: true}`. The customer sets `included = false` on the 30,000-won item, confirms, and the total excludes it. The item row is still in the order, so the kitchen sees it and makes it. Freeze makes the wrong total permanent rather than preventing it. This is B4 in a different place. **Keep `part_where_member_written` with or without freeze**, or require the `where` field to be a governed state column driven only by roles.

### Cap `where` rejection: accepted
A member moving their own booking out of a counted state only frees a seat. Moving into a counted state is re-checked at commit, because the `where` field is watched (`compile.js:473-475`). One class-B remainder for the sheet: if the `where` field is member-writable without a transition, a member can move themselves from waitlist to confirmed and jump the queue. The cap holds; who gets the seat is spec logic. Disclose it, or require a transition on that field when the cap's `where` uses `in`.

### Lower items
- **L-a:** holder owner with `userOnDelete: set_null` → `holder_owner_fixed` blocks account deletion. Validator: a holder owner must be `cascade`.
- **L-b:** column-level SELECT on `actor`/`action` breaks `select=*` from PostgREST. Either expose the ledger through a view without those columns, or tell the client generator to list columns.
- **L-c:** a platform-side INSERT of an order directly in a hold state (uid null, `compile.js:363` allows it) writes no `take`, because the status trigger is AFTER UPDATE only. Refuse that in the part trigger, or add AFTER INSERT handling.
- **L-d:** `transfer` plus per-recipient limits: many accounts farm a limited `+` move and transfer to one main account. Sum 0 per transfer, so this is not a platform hole. Disclose "rewards per person can be collected by several accounts and sent to one".
- **L-e:** with transition tables, an FK cascade fires the child's statement-level trigger once per deleted parent row (the RI action is a row-level trigger). This is correct, only slower on large deletions. Record only.

## 3. Attacks on what is new (point 2 of the request)

**A. Trigger order by name.** PostgreSQL fires triggers of the same timing, event and level in name order (byte order). `trg_bi < trg_bu < trg_lim < trg_prt_*` holds, and the names are compiler-made, not spec text. The part name only follows the `trg_prt_` prefix, so ordering among parts on one table is the only spec-influenced order, and no part depends on another on the same table (`part_overlap`, `part_cycle`). Robust, on two conditions:
1. `verify_app` already pins the exact trigger name set (`expected.triggers`), so a renamed trigger is a drift.
2. Add a compile-time assertion that every `trg_prt_*` sorts after `trg_bu`/`trg_lim`, plus a mutant that renames one to sort first (`part_trigger_before_bu`), which must be killed by "an owner-role write of total = 1 does not stick" and "a client edit of another column does not fail".
The BEFORE chain is correct: the client branch of `trg_bu` sees part column = old (passes), then `trg_prt` recomputes. The owner early return in `trg_bu` no longer matters, because `trg_prt` is a separate trigger.

**B. Statement-level triggers with transition tables.**
- Bulk inserts: one touch per distinct parent. Good.
- Cascade: once per RI execution (L-e).
- A data-modifying CTE in a model action (`with o as (insert into orders …) insert into order_items …`): whether the BEFORE ROW guard sees the sibling's parent row is uncertain. The guard's INSERT branch raises `parent_missing` when it cannot see it, so this fails closed. Functional only. **Needs a harness test** (T22).
- Column-list restriction (check 13): correct to assume.

**C. Id-ordered locking.** Correct within one statement, wrong lock strength and wrong place (N2). Advisory locks are not needed and would serialise unrelated rows. Under SERIALIZABLE, a row lock on a row changed by a concurrent committed transaction after the snapshot gives `40001` at the lock, which is retried. That is the intended conversion.

**D. Source-row check, TOCTOU.** The check and the insert are in one SERIALIZABLE transaction. A concurrent change of the source row's state gives at most one read-write edge. Either a serial order exists (credit before the state change, which is legitimate) or SSI aborts. No TOCTOU beyond N1. When the mover is a role (`holder: 'arg'`), the check `r.<user> = holder owner` ties the source row to the recipient, which is correct. The remaining question is whether the member can create or steer the source row (N1.2).

**E. "Actions must be elevated":** N5.

**F. Stock ledger without foreign keys.**
- Orphans are intended.
- Double take is prevented by the state machine plus `unique (kind, item)`.
- Give_back without take: possible for orders in hold at migration and for platform-side inserts in hold (N4 fix, L-c).
- An order deleted while holding: N4.
- Product deletion cascades the ledger, which is correct.

**G. Opening migration:** N7. **H. refill:** N8. **I. Flow-based rule:** N3.

## 4. Account deletion under the CURRENT code (point 4)

**What the current code does:**
- `anon` and `authenticated` are set to serializable (`dedicated/base.sql:406-407`). No other role is: not `service_role`, not `supabase_auth_admin`, not `postgres`.
- Every compiled invariant gets a child-side **deferred constraint trigger** on `insert or update of … or delete`. Its first statement is `if not app_builder.is_serializable() then raise … 'not_serializable'` (`compile.js:475-476`).
- App tables reference `auth.users` with `on delete cascade` by default (`compile.js:95`).
- RI cascade actions bypass RLS, so the `app_builder_serial_d` policy does not apply to them. The deferred trigger does fire.

**How it is reached:**
1. A cafe customer with any order deletes their account. That can be the platform's or the app's account deletion, the Supabase dashboard "Delete user", the GoTrue admin API `deleteUser`, or GoTrue's own cleanup of anonymous users.
2. GoTrue runs `delete from auth.users` as `supabase_auth_admin` at the database default isolation (READ COMMITTED).
3. The cascade goes auth.users → `cafe__orders` → `cafe__order_items`. Each item delete queues `trg_inv_total_matches_c`.
4. At commit, `is_serializable()` is false, the trigger raises `not_serializable`, and **the whole account deletion is rolled back**.
The same happens for any app with a cap invariant whose children carry a user column (bookings). In the shared database, one such row in **any** app blocks the user's deletion everywhere. The pipeline's admin connection is serializable (`dedicated/base.sql:123`), so platform-run deletions on that connection are not affected. Everything that goes through GoTrue is.

**Is it a hole in round 14?** **No class-A hole.** It fails closed: nothing is written at the lower isolation, and no rule is bypassed. Cascades only delete or null rows. A cascade at READ COMMITTED that bypassed some other check (limits, transitions, unique) cannot increase anything. It is a **reachable availability and compliance defect** (a user cannot delete their account: right to erasure, App Store account-deletion rule). Round 14 tested API-role paths only, so this was outside it. It should have been listed with the hosted checks. I record it now as **R14-cond-9 (MEDIUM)**.

**Fix (independent of parts):**
1. Primary: route every account deletion through a platform function on the serializable admin connection. In one SERIALIZABLE transaction with `40001` retry, `delete from auth.users where id = $1`. The cascades then run SERIALIZABLE and every check stays active. Disable or avoid GoTrue's direct deletion paths for app users (dashboard use is an operator procedure: use the platform function). If GoTrue must do the delete, first delete the user's app rows in a serializable transaction, then call GoTrue, and retry the pair when a race left new rows.
2. Belt: in the child-side invariant trigger, on `DELETE`, return before the serializable check when the parent row no longer exists for the owner role (nothing to check). For `<=` invariants whose aggregate is `count` or a `not_negative` sum, a delete can only lower the left side, so it may also return early on DELETE. **Do not** skip for `=` invariants (or the part strict invariants) while the parent still exists.
3. Hosted check 12 (already in the doc) must confirm which role and isolation GoTrue uses and that `alter role supabase_auth_admin` is not required.
4. **Needs a harness test** (T20 extended): delete an auth user at READ COMMITTED with rows in a cafe order, a cap booking, and a balance holder. Expect: refused today, allowed after fix 1 (and after fix 2 for the cap and the parent-gone cases), with totals and counts still consistent.

## 5. Owner questions (new or changed)
1. Accounts deleted while an order is confirmed but not picked up: give the stock back (recommended, needs `pending`/`done` states), or keep it taken?
2. Account deletion path: may the platform delete app users only through its own serializable function (recommended), with dashboard deletion treated as an operator action?
3. Carrying values into a new part: always carry, always reset, or let the creator choose after seeing the totals (recommended)?
4. Rewards based on rows members create (check-ins, posts): allow with a mandatory per-day limit and a sheet notice (recommended), or refuse?
5. Waitlist-to-confirmed moves on capped bookings: role-only (recommended), or members may move themselves?

## 6. Harness tests mandatory before any claim of safety
The doc's T1-T20 stay. Corrections and additions:
- **T1 (extended):** the same valid ref twice on a move without `once` is refused at validation. 100 member-created source rows on a `once` move without `limit` are refused at validation. A `fromRef` from a member-written column is refused.
- **T5/T12/T16 (as acceptance for N2):** 0 `40P01` across 200 rounds of parallel redeems, parallel same-product confirmations and parallel same-cart item inserts. The final state equals the serial result.
- **T8 (extended for N3):** `claim_bonus`-style `coins = coins + 10` and `spend_coins`-style `coins - p_cost` in `who: member` actions give `running_number_needs_part` / `server_number_from_argument`. The two-action relay (tmp) is caught.
- **T20 (extended, section 4):** non-serializable account deletion, current code and fixed code.
- **T21 (N4):** sign up, order, confirm, delete the account. Stock is restored for a pending hold and not restored for `done`. 50 rounds.
- **T22 (B):** a CTE inserting an order and its items in one statement is refused or works consistently. Never a wrong total.
- **T23 (N6):** a transition re-entering a `once` move's `to` state succeeds, with no second credit.
- **T24 (N7):** run the migration twice: one opening per holder. A member write during migration is lost by neither path (40001 or frozen). Orders in hold at migration give back nothing on release.
- **T25 (N8):** `use(-3)`, `use(0)`, `use(null)`, `use(max+1)` are all refused. A member-created wallet starts at max.
- **T26 (A):** the mutant `part_trigger_before_bu` (renamed to sort first) is killed.
- **T27 (R2):** a member-writable total `where` field with freeze is refused at validation.

## 7. Not checked
Nothing was run (no harness, no Docker, no hosted project). The lock-mode behaviour (N2), the CTE visibility (T22), GoTrue's isolation and role (section 4) and the RI cascade visibility (check 14) are expectations from PostgreSQL semantics, not observations. No dependency audit (no new dependencies). The generator prompt and rules-measure were not reviewed.
