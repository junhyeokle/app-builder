# Security review, calculation parts design, round 1 (document only)

> **기록 문서 (2026-12-11 표시)** — 계산 부품 설계(`calc-parts-design.md`) 보안 검토 기록이다. 그 설계는 아직 구현되지 않았다.

Date: 2026-12-10. Reviewer: security-reviewer (independent of the planner).
Scope: `docs/research/calc-parts-design.md` (no code exists), read against `generator/lib/data-spec/compile.js`, `validate.js`, `action-validator.js`, `specs/cafe.js`, `specs/arcade.js`, and `app_builder.require` in `apps-db/migrations/2026-12-07_app_data_v2.sql:380`.
Method: reasoning only. Nothing was run (no harness, no Docker, no scripts), as instructed. Anything that can only be settled by running is listed in section 5 as "needs a harness test".
Classes as in rounds 8-14: A = platform structure (cross-app, cross-user, concurrency, or a declared rule bypassed). B = spec logic. Here "declared rule" includes everything the parts promise ("the platform counts it; it never goes below 0; once per order").

## Verdict

| Part | Verdict |
|---|---|
| cap | **Sound with changes** (the remaining-seats view counts the wrong rows, M8) |
| total | **Sound with changes** (where the recompute and the child guard run, M2; part inputs written by actions, M3; touch ordering, M1) |
| balance | **Core sound, move contract needs a redesign** (H1, H2, M6, M9, M10) |
| stock | **Redesign**: the "stock is a function of order states" model is wrong whenever a held order disappears (H3), and it has no commit-time safety net |

The central mechanism (recompute in a BEFORE trigger for every writer, touch the parent so read-write becomes write-write, strict `=` invariant at commit) is sound under SERIALIZABLE. Even without the touch, SSI would catch the freeze race (T1 reads items and writes the order, T2 reads the order and writes an item: a read-write cycle). The touch only turns a probable SSI abort into a certain write-write abort. Every new trigger and function checks `is_serializable()`, so the design fails closed at lower isolation (the touch runs as the owner role and skips the `app_builder_serial_*` policies, so that check inside the triggers is what keeps it closed). What breaks is not the mechanism but the edges around it: which row a move may point at, who owns a holder row, what happens when rows are deleted by cascade, and the order in which several rows are touched.

## 1. Findings, ranked

### H1 (HIGH, class A). A `by` move takes its `ref` and its `copy` amount source from whatever the action passes in
Doc `:92-93`, `:211-225`. The move function signature is `(p_holder, p_ref)`; `once` is `unique (move, ref)`; `copy` reads `x.<column> where x.id = p_ref`, as definer. Nothing ties `p_ref` to a real row of a declared table, to the holder's user, or to a state.
Scenarios:
1. Repeat a once-only reward. Move `welcome +500, once, by [claim_welcome]`. The model-written action passes a client argument `p_ref` (the natural shape, since actions get ids from the client). The member calls it 1,000 times with fresh random uuids. The `once` index sees 1,000 different refs, and 500,000 points are created.
2. Steal a refund amount. Move `refund +, copy orders.total, once, by [request_refund]`. The member passes `p_ref` = another customer's 300,000-won order id (or their own order that is still open, or one already refunded under a different move name). The definer `copy` reads a row the caller cannot read (a cross-user read of the amount), and the credit lands in the caller's holder. `once` stops only a second refund of the same order. It does not stop the first refund of someone else's order.
The validator rules in 4-1 constrain `amount: 'arg'` only. They say nothing about `p_ref`. This breaks the declared rules "once per source row" and "amount comes from the source row", and it reads another user's data. That is class A.
Fix: make `ref` part of the declaration and check it inside the platform-written function, not in the model's body:
```sql
-- move declaration gains: ref: { table: 'orders', user: 'customer', in: ['픽업'] }  (required for once and for copy)
-- moves table: "ref" pg_catalog.uuid references public."P__orders"(id) on delete restrict   (or set null, plus once kept in a separate log)
select app_builder.require(exists (select 1 from public."P__orders" r
  where r.id = p_ref and r.customer = (select h.customer from public."P__stamps" h where h.id = p_holder)
    and r.status operator(pg_catalog.=) any (array['픽업'])), 'bad_ref');
```
For a `by` move with no source row, forbid `once` and use `limit`.

### H2 (HIGH, class A for parts). The balance follows the holder row, and the holder's owner column can be reassigned by an action
Doc `:234` requires the holder's owner column to be `serverSet uid` + `forOthers`. Under `forOthers`, the BU owner branch does not check changes to that column (`compile.js:394` skips forOthers columns), and the validator accepts any bare copy from a row the statement reads (`validate.js:581`).
Scenario (cafe after migration): an elevated member action, written by the model, does
`update P__stamps s set customer = o.customer from P__orders o where o.id = p_order and s.id = p_card`.
It passes `uid_column_not_caller`. A member passes their own order and the victim's stamp card. The whole card, with its moves history (moves point at the holder id), now belongs to the attacker. One UPDATE moves the entire balance from one user to another. Before parts this was the class-B "forOthers victim choice". Parts make `forOthers` mandatory and promise that the platform owns the number, so it has to be closed here.
Fix: for a balance holder, the owner column is fixed after insert for every writer, as a row rule that runs before the owner early return:
```sql
if new."customer" is distinct from old."customer" then
  raise exception using errcode = 'P0001', message = 'holder_owner_fixed';
end if;
```
The validator should also refuse any action that assigns it (`part_holder_owner_written`). Auto-creation only needs `forOthers` on INSERT.

### H3 (HIGH, class A for stock). Stock comes back for goods already handed over whenever a held order is deleted, and nothing catches it
Doc `:253-264`. Stock = restocked − qty of orders in hold states, and the hold list includes the terminal state `픽업` (`:258`). The doc treats "order deleted, so stock returns" as intended (`:264`). But orders disappear in more ways than a delete line:
1. A customer orders the last unit, picks it up, and deletes their account. `orders.customer` is a `user` column, so it cascades (`compile.js:95`). The items cascade with it, the item AFTER DELETE touches the product, and stock goes from 0 to 1 for a unit that physically left the shop. Any member can repeat this. The cost is one throw-away account per unit.
2. If the spec has a member or role delete line on orders, the same happens without deleting the account.
3. The restock table's `actor` column (`:241`) is a user column with cascade. When a staff account is deleted, its restock rows vanish. Nothing touches the products and stock has no deferred net (`:265`), so the stored stock stays too high. Later, any touch of that product (a customer cancelling a confirmed order) recomputes a negative value and raises `out_of_stock`, so **cancellations fail**.
Fix (redesign): record consumption. When an order leaves the hold states into a terminal state (`픽업`), write `consumed` rows into the stock ledger. Then stock = Σ restock − Σ consumed − held-by-open-orders, and deleting a finished order changes nothing. Make every `actor` column `userOnDelete: set_null`, or store it without a foreign key. Add the deferred check the doc lists as risk 3 (`:474`).

### M1 (MEDIUM, concurrency/availability). Multi-row touches in no fixed order deadlock, and a deadlock is not a serialization failure
Doc `:168`, `:227`, `:261`. Each of these touches several rows in whatever order the statement happens to produce:
- `update menu set stock = stock where id in (select menu_id …)`: scan order, not id order.
- A bulk item insert (PostgREST array body) touches one product per item row.
- `transfer` touches the caller's holder and then the target's.
Two confirmations with products {A, B} and {B, A}, or transfers A→B and B→A at the same moment, give `40P01 deadlock_detected`. The harness retries only `40001` (`harness.js:115,151`). Whether hosted PostgREST retries anything is still unknown (R6-3). The user sees an error instead of a retry.
Fix: lock in id order before updating (`perform 1 from … where id = any(v_ids) order by id for update`, then update), or loop over sorted ids. Better: make the touches statement-level AFTER triggers with transition tables, touching each distinct parent once, sorted. That also removes N parent updates for an N-item bulk insert.

### M2 (MEDIUM). Where the recompute and the child guard run (privileges, RLS, ordering)
1. `trg_<t>_bu` is SECURITY INVOKER (`compile.js:435`). If the recompute is placed inside it, a client-driven update calls `P.prt_sum_*` / `prt_held_*`, which are definer helpers. That requires `grant execute … to authenticated`. The result is a definer function any member can call with any id: Σ of any order, held quantity of any product. Today the only thing stopping that is the unverified assumption that schema P is not reachable. Follow the M1 pattern (`compile.js:378-386`): put the recompute in its own SECURITY DEFINER BEFORE UPDATE trigger, and grant the helpers to no API role.
2. "BU front, before the owner early return, in the rowRules place" (`:147`) is ambiguous. `rowRules` sit inside the owner branch (`compile.js:432`). For client writes, the recompute must not run before the `field_not_allowed` comparison (`compile.js:433`). Otherwise a stored value that differs from the recomputed one makes every unrelated client update fail with `field_not_allowed`. A separate trigger, ordered by name after `trg_bu`, solves both problems.
3. The child guard (`:163`) is written as "refuse if parent exists and not open". If it runs as invoker, a parent hidden by RLS looks like a missing parent, and the guard passes (fail open). Example: a role may update items but has no read line on orders. For total, the strict `=` invariant still catches the result. For stock there is no net. Make the guard definer, and make "parent missing" mean "missing to the owner role" (the cascade case only).

### M3 (MEDIUM, B4/B6 not fully closed). `part_input_member_written` ignores member actions that write the price
Doc `:288`. The rule covers columns members write through the table API, plus copy and cwFed. It misses an elevated `who: member` action that writes the price from an argument:
`insert into P__order_items (order_id, menu_id, qty, unit_price) values (p_order, p_menu, p_qty, p_price)`
That is only possible when `unit_price` is a plain column (not copy). `server_number_from_argument` (`:296`) covers `action_only` columns only. The part then sums a price the client chose, so B4 and B6 are not closed for total inputs.
Fix: a part input (price, `copy` source, the total/cap `where` field) must have no member write path at all: no member table-API line, no flow from any action whose `who` includes member (from arguments, client columns or calculations). The simplest rule: `price` must be a `copy` from a column only roles write. Add the same requirement to the cap/total `where` field. Otherwise a member edits a flag on their item to drop an expensive line out of the total.

### M4 (MEDIUM, validator bypass). The `running_number_needs_part` gate has easy ways around it
Doc `:295`, `:324`.
1. The time_refill exemption is per column. A model can declare a dummy `time_refill` over `coins` (every 3650 days, max 10^9). `coins` becomes a "stored" column and `coins = coins + 10` passes again. Exempt only the exact refill shape (`least(max, stored + floor(...)) - k` written together with `at = now()`), or make refill a part.
2. The rule is described for UPDATE only. Running values also come from `insert … on conflict do update set c = t.c + excluded.c` (today's `add_stamp` shape, `cafe.js:89`), `insert … select max(c)+1`, a two-step through another column (`tmp = c + 1; c = tmp`), and `set c = (select x.c + 1 from t x where x.id = t.id)`. Self-reading must be the fixed point of the existing flow analysis, not a syntax match.
3. Only `action_only` columns are covered. A numeric column with no serverSet and no member write line, written by member actions, is not. This needs a harness or unit test (5, V3).

### M5 (MEDIUM, disclosure accuracy). `paid_amount_from_argument` looks only at "another table"
Doc `:297`. `update wallet set has_sword = true` on the holder table itself, in the same body as `coins_spend(p_amount)`, is a purchase at a price the client chose, and the rule misses it. Make it "any write other than the move itself". The two-action split (spend with an argument, then a second action that checks "some spend happened") cannot be caught. Disclose it as "a reward checked against a self-chosen spend trusts the user".

### M6 (MEDIUM, class A unless restricted). `holder: 'arg'` has no rule
Doc `:92`. Only `holder: 'caller'` is shown with a check. A `-` move with `holder: 'arg'`, called from a `who: member` action, lets any member drain any holder. A `+` move with `holder: 'arg'` from a member action lets a member mint into their own holder by passing its id. Rule: `holder: 'arg'` only when every `by` action is role-only. Member-to-member value moves go only through `transfer` (caller pays). Also reject a transfer whose two holders are the same row.

### M7 (MEDIUM, creator-visible). Existing balances reset to zero on migration
Doc `:411-413`. After migration, `stamp_count` / `coins` = Σ moves. An app that already has data has no moves, so the first touch recomputes 0, and the strict invariant fails at deploy for every non-zero row. Every customer loses their stamps and every player loses their coins. The design needs an "opening balance" move written once per holder at migration (`move = 'opening'`, platform-only), together with the same for `bonus_at` (`limit_log` seeded from it). Without that, players who claimed a bonus an hour before deploy can claim again.

### M8 (MEDIUM, wrong number). The remaining-seats view counts only the rows the viewer can see
Doc `:138`. A `security_invoker` view aggregates child rows through the child's RLS. A member who can read only their own bookings sees "remaining = cap − 1" while the class is full. The booking then fails with `full:<name>`, which is safe but misleading. Compute `val` in a definer helper per parent id, called only for parents the viewer can read. Tell the creator that this reveals the count of other people's bookings.

### M9 (MEDIUM). The marker and the move-function guard
1. The move function checks only the marker and the holder. Add `app_builder.in_app(P)` and `app_writable(P)`, as every action prologue does. A frozen app should not take moves, and the function is granted to `authenticated` (`:228`).
2. Qualify the marker with the app (`'P:use_coupon'`). Today the validator pins app-schema calls to the own app (`action-validator.js:206`), so a second app cannot reach these functions. But marker values are bare action names, the same in every app, so the guard rests entirely on the allow-list.
3. The stock `set` RPC gets the action prologue (`:245`). Its marker value must not be spellable as a spec action name (use a character spec names cannot contain), or a transition `by: ['stock_set']` would accept it.
4. `require(p_count >= 0)` and `require(p_amount > 0)` are fail-closed on NULL (`require` uses `cond is not true`). Good. Keep it that way.

### M10 (MEDIUM). Account deletion and moves
`moves.actor` is a user column (cascade). When staff who handled pickups delete their account, their transition-bound stamp moves are cascade-deleted. Nothing touches the holders, so the strict `=` invariant fails at commit and the **account deletion is refused**. That is a compliance problem. Deleting those moves would also be wrong, since customers would lose stamps. Same fix as H3: `actor` with `set null`, or no foreign key.
Also, a move `limit` counts against `uid()` (`:226`). For transition-bound moves that is the staff member, not the holder, so "10 stamps per day per customer" becomes "per staff member". Count against the holder's user.

### L1 (LOW)
- `set` to the current value inserts a restock row with amount 0, which violates `check (amount <> 0)`. Skip it when the difference is 0.
- `now_on_update` columns on a parent change on every touch, so "edited at" moves when an item is added. A creator would notice.
- A holder at a role-granted amount near the int8 maximum makes every touch of that holder overflow. That is role-only, so it stays the creator's choice.
- `freeze` `old.status in (...)` is not wrapped in `closed()`. It fails safe (else keeps old), but wrap it for consistency.
- Moves are readable by the holder's read lines, including `actor` and `ref`. On a public leaderboard holder, everyone sees who granted what, and the order ids. Say so on the sheet.
- Part graphs must be acyclic: the holder table must not also be the transition or stock source. This needs a validator rule. No recursion is possible in the current shapes, because touches set only the part column and the status triggers are `AFTER UPDATE OF status`.

## 2. Answers to the specific questions

1. Core mechanism under SERIALIZABLE: sound, with the conditions in M1 (deadlock order) and M2 (definer, placement). Recursion: none in the shapes described (L1, last item). Deferred vs immediate: the touches are immediate AFTER ROW and the net is deferred. That order is correct. Below SERIALIZABLE: fails closed, as long as every part trigger checks `is_serializable()` itself, because owner-role touches bypass the `serial_*` policies. Hot rows: record only (same class as R6-3), plus deadlocks (M1), which are not bounded by a statement timeout and are not 40001.
2. Per part: see the verdict table and H1-H3, M2-M8. Cascade question (`:167`): I expect the RI cascade query to run after the parent delete, with a command id that no longer sees the parent, so "parent missing, so pass" holds. But the same branch also lets a parent hidden by RLS pass (M2.3). Needs a harness test (T2).
3. Validator: M3, M4, M5 and M6 are ways to satisfy the rules and still be wrong. On strictness: `equality_invariant_retired` and `running_number_needs_part` turn counter caches (like_count, member_count, level, xp) into "use a part". `total` has no count form, so `member_count = count(...)` has nowhere to go. Point to a derived `count` view in the message, or add `count: true` to total. `part_input_unbounded` requiring a qty max is fine.
4. B1, B2: closed for part columns, and the seed fix in 4-2 closes the general case on paper (needs a test). B4: **not closed** until M3. B5: closed for part columns. The remainder (an action decides whether to fire a declared move based on a score the client wrote) is honestly disclosable. It hides no class-A hole, as long as H1 holds, meaning the action cannot also choose the ref or the amount. B6: closed for part columns only after M3, M6 and H1. The remainder (a member spends a self-chosen amount of their own balance) is honest and harms only the member, given `holder: 'caller'` checked in the function and `p_amount > 0`, but only if M5's same-table purchase is caught.
5. What weakens round 14: (a) new definer functions granted to `authenticated` in schema P (move functions, and the `prt_*` helpers if M2 is not followed). (b) `forOthers` becomes mandatory on holders (H2). (c) A new exposed RPC in `public` (`P__<name>_set`). (d) Owner-role touch writes, which bypass RLS on rows the client never named. Extra hosted-project checks to add to the eight: **9.** schema P is not in PostgREST's `db-schemas` or `db-extra-search-path`, and has no RPC path. **10.** How PostgREST answers `40P01` (retried or not) and `23505` from the once index (mapped to `already_done`). **11.** `verify_app` / `verify_dedicated` and `assert_function` know the new objects (moves and restock tables, move functions, the set RPC, the part triggers) and refuse a drift in any of them. **12.** Account deletion (Supabase `auth.users` delete) runs with SERIALIZABLE semantics, or the part triggers refuse it cleanly. Today an auth-admin delete may not run as the API roles, so `is_serializable()` may be false and the cascade would raise `not_serializable`. That would block account deletion outright. This needs a hosted check and an owner decision.
6. Migrations, creator-visible: (a) cafe: the total is shown live while the order is `접수` (today it is null until confirmed). (b) Stamps are added automatically at pickup. There is no button any more, staff cannot skip one, and the `stamped` column disappears from the sheet. (c) arcade `spend_coins`: the errors change from `not_enough_coins` / `bad_cost` to `balance_below_floor` / the `p_amount > 0` code. (d) `claim_bonus`: "24 h since the last bonus" becomes a rolling one-per-day limit, which is equivalent going forward, but the history is lost (M7). (e) Existing balances reset unless opening moves are written (M7). The hearts exemption changes nothing visible, but see M4.1.

## 3. Harness tests that must exist before any part is called safe

Each one runs on both targets with the PostgREST-style retry emulation, and its mutant (6-2) must die.
- T1 (H1): a `by` once move called twice with two random refs gives 1 move and then `bad_ref`. A `copy` move with another user's order id gives `bad_ref` and no credit.
- T2 (cascade, M2.3): delete a frozen order (owner role and cascade from `auth.users`). The items go, no `total_frozen`, and the totals/stock agree afterwards. A role with item-update but no order-read writes into a frozen order and gets `total_frozen`.
- T3 (H2): an action reassigns a holder's owner column and gets `holder_owner_fixed`. Same through the table API, through `on conflict do update`, and through `update … from`.
- T4 (H3): order → pickup → delete the customer account, and stock is unchanged. Restock by staff → delete the staff account, and stock is unchanged and later cancellations succeed.
- T5 (M1): 50 parallel confirmations over two products in opposite item orders, and parallel A→B / B→A transfers. 0 `40P01`, and final stock/balance equal the serial result.
- T6 (M2.1): with schema P reachable as `authenticated` (direct SQL), calling `prt_*` gives permission denied.
- T7 (M3, M6): a member action that writes `unit_price` from an argument, and a `-` move with `holder: 'arg'` from a member action, are both refused at validation.
- T8 (M4): a dummy time_refill over coins, `on conflict do update set c = t.c + …`, `max()+1`, and the two-step through another column all give `running_number_needs_part`.
- T9 (M7): migrate a populated arcade/cafe. Balances are unchanged, the invariant holds, and no bonus can be claimed twice across the deploy.
- T10 (M8): a member who sees only their own bookings reads the remaining-seats view, and the value is cap − all counted bookings.
- T11 (freeze race): confirm ‖ add item, 200 rounds. Either the item is in the total, or `total_frozen`. Never a mismatch, never a lost item.
- T12 (floor): 10 parallel redeems at a balance of 25 (10 each) give exactly 2 successes. Parallel `claim_bonus` gives exactly 1 per day.
- T13: an owner-role write `total = 1` / `coins = 999` / `stock = 999`, and a write while the app is frozen, give recomputed values / refused.
- T14 (M10): a staff account with transition moves is deleted. The deletion succeeds and no balance changes.
- T15: run `verify_app` / `verify_dedicated` after dropping or replacing each new object (move function body, part trigger, moves policy). Every case is detected.

## 4. Questions for the owner

1. When a customer deletes their account, what happens to their finished orders? Keep them anonymised (`set null`, so stock and sales stay true), or delete them (and then stock needs a consumption record, H3)?
2. Account deletion of staff who handled stamps/restocks: keep their moves with the actor blanked (recommended), or block the deletion?
3. Should migrating a live app carry existing balances over as an "opening balance" line visible in the history (recommended), or is a reset acceptable for apps that are not live yet?
4. Should a `by` move without a source row (welcome bonus, daily bonus) be limited only by `limit`, with `once` reserved for moves bound to a declared row (recommended)?
5. The remaining-seats number shows how many other people booked. Is that acceptable to show members by default?
6. (From the doc, unchanged) price at add-to-cart vs at confirm; reserve stock at confirm vs at cart; hearts exemption; self-chosen spend; full refunds only. My only addition: if self-chosen spend is allowed, the "same-table purchase" in M5 must still be refused.

## 5. Not checked

Nothing was executed. Every behavioural claim above is reasoning against the document and the current compiler. The PostgreSQL RI cascade visibility (T2) and the PostgREST handling of `40P01` / `23505` are expectations, not observations. No hosted project, no generator prompt, no golden files, no matrix/mutation run (a long mutation run was using the local database). Dependency audit not run (no new dependencies proposed).
