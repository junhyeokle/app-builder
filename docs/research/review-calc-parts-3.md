# Security review, calculation parts design, round 3 (focused check)

> **기록 문서 (2026-12-11 표시)** — 계산 부품 설계(`calc-parts-design.md`) 보안 검토 기록이다. 그 설계는 아직 구현되지 않았다.

Date: 2026-12-10. Reviewer: security-reviewer.
Scope: only the sections of `docs/research/calc-parts-design.md` (3차 개정, 865 lines) edited for N1-N8, R2, L-a, and the new section 14. Read against `generator/lib/data-spec/compile.js`, `action-validator.js:186-207`, `generator/apps-db/dedicated/base.sql`, `generator/apps-db/harness/harness.js:21-30`, `docs/research/data-spec-design.md:584,654,679`.
Method: reasoning only. Nothing was run.

## Verdict

**Ready to implement behind the harness: yes**, with three edits that can be made during implementation (they do not change any structure):
- **N9:** the action marker can stay set for a second API call in the same transaction through `pg_graphql`. Close that path, and test it, before the move functions are granted to `authenticated`.
- **N10:** "client-writable" and "member-reachable" must count `anyone` lines and `anyone` actions as well as `member`.
- **N11:** give the transition-move `on conflict do nothing` an explicit conflict target.

None of the three blocks steps 0-3 of section 14. N9 gates step 4.

## 1. Status of each item

| Item | Status | Note |
|---|---|---|
| N1 | **Closed** | `member_plus_needs_once`, the four conditions of `ref_member_reachable`, `fromref_member_reachable` and `member_plus_unbounded` together cover repeated refs, member-made source rows, member-steered `ref.user` and member-written amounts. Condition ④ is safe even without a create line: `compile.js:363` refuses a non-default state on any insert with an acting member, elevated actions included. Make "role only" in ③ explicit for `from: '*'` transitions and for `by` actions whose `who` is role-only |
| N2 | **Closed** | Platform functions lock first. Touches use `FOR NO KEY UPDATE`, which does not conflict with the FK's `FOR KEY SHARE`, so two inserters into one parent wait on each other and then get 40001, not a deadlock. The stock status trigger locks products before inserting `take` rows. One note: `db.ts` retries 40P01 three times. If hosted check 10 shows PostgREST does not retry 40001 either, `db.ts` must retry 40001 too, and three tries may be too few for a hot row (the harness allows 200). Measure that before choosing the number |
| N3 | **Closed**, subject to N10 | The split works: `claim_bonus` and `spend_coins` now hit the rules (table in 4-1). The fixed point runs over all actions, and `unknown` is treated as denied |
| N4 | **Closed** | Deleting a pending order gives back `−take.amount`, and only where a take exists. `done` orders give nothing back. Operational remainder (disclose): if staff hand over goods while the order is still pending and the account is then deleted, the stock comes back. Tell creators to mark orders done at hand-over |
| N5 | **Closed. It makes N9 matter** | |
| N6 | **Closed**, see N11 | Silence cannot hide a lost payout: the once index only conflicts when that move already has a row for that same source row (`ref` = row id), written in a committed or the same transaction. One edge: an account deletion cascades the holder and its moves away. If the user's row re-enters `to` later, a new holder is paid again. That is acceptable (the old balance was deleted too). Double take is impossible: `stock_states` (b) and (c) forbid re-entering a hold group, and stock keeps a raising unique key, not silence |
| N7 | **Closed** | Idempotent (unique opening), frozen app, one SERIALIZABLE transaction, the creator chooses after seeing totals and outliers, no take rows for orders that were held before migration |
| N8 | **Closed** | `p_n between 1 and max`, NULL refused, lock before reading, new rows start full |
| R2 | **Closed** | Applies with or without freeze. The only exception is a state column that only roles move |
| L-a | **Closed** | `holder_owner_not_cascade` |

## 2. What the edits newly expose

### N9 (MEDIUM, class A if reachable). The marker can outlive its action inside one transaction
Since N5, the move functions (and refill `use`) are executable by `authenticated`. The only thing separating "an action calls the move" from "a client calls the move" is the transaction-local marker `app_builder.action`. That marker is set by the action prologue and **never cleared**: it lasts until commit.
- **Forging it directly is not possible today.** A client cannot call `set_config`: PostgREST exposes `public` and `graphql_public` only (`harness.js:30`), and request headers become `request.*` settings only. Model bodies cannot call `set_config`: it is not in the allow-list (`action-validator.js:193-206`). Actions cannot call other `public` functions, and other apps' markers carry another prefix.
- **Leaving it set is possible if one API request can run two calls in one transaction.** `pg_graphql` does exactly that: one GraphQL request with several mutation fields runs inside one `graphql.resolve` call. Supabase enables it by default. The data-spec design still lists its exposure as unverified (`data-spec-design.md:584,654,679`).
- **Scenario:** a member sends one GraphQL request.
  1. The first mutation calls `claim_bonus`. The marker is now `P:claim_bonus`.
  2. The second mutation calls `P.coins_bonus()` directly. The marker matches, so the move runs without `claim_bonus`'s own checks. The declared `limit`, `once`, `ref` and `floor` still hold, so the damage is bounded by them. What is lost are the action's extra conditions (B5 "whether to fire", for example "only if score ≥ 1000").
  The same path also works for **today's** `by` transitions (`compile.js:401`): call `confirm_order` once, then update `status` through the table API in the same transaction. That needs an update line that includes `status`, which cafe does not have.
  This is the round-11/14 hosted condition "one request = one function", made concrete. It matters more now, because a granted function relies on it.
- **Fix:**
  1. Disable `pg_graphql` for app roles (drop the extension or `revoke usage on schema graphql, graphql_public from anon, authenticated`). Make `verify_app`/`verify_dedicated` report it if usage is still granted. Add it to hosted check 3 explicitly.
  2. Defence in depth: the compiler appends `select pg_catalog.set_config('app_builder.action', '', true)` as the last statement of every `returns void` action. For actions that return a value, have the move function also require that it is not the outermost call, or keep moves callable only from elevated actions (round-2 shape) until (1) is verified.
- **Test (T28):** as `authenticated`, in one transaction: call an action, then call its move directly, and change a `by`-governed state through the table API. Both must be refused once the fix is in, and the result must be recorded on the hosted project with `pg_graphql` in its shipped state.

### N10 (LOW-MEDIUM). `anyone` is missing from both definitions
4-1 defines client-writable (i) as "create/update lines whose `who` is `member`", and (ii) as "actions whose `who` contains `member`". A column written through an `anyone` line or an `anyone` action is at least as client-controlled. Leaving it out makes it "not member-reachable", so it could pass `part_price_not_copied` or `fromref_member_reachable` as a trusted part input. Fix: read `member` as "`member` or `anyone`" in both terms.

### N11 (LOW). Name the conflict target
`on conflict do nothing` without a target swallows a violation of any unique index on the moves table. Write `on conflict (move, ref) where move = '<name>' do nothing`. Then any other unexpected conflict still raises, and silence covers only "already paid for this row".

### The limit-plus-notice fallback (question 2c)
When the source row is within member reach (check-ins, posts), a `limit` bounds each account per period. That is the same bound as a daily bonus, so it is an acceptable bound for points. What the creator sees: the validator message "손님이 직접 만드는 기록으로 포인트를 주게 되어 있어요. 하루 몇 번인지 정해야 해요.", and on the sheet the notices in section 8.
Two things are missing from what the creator sees:
1. With `join: anyone`, the bound is per account, not per person.
2. If the same balance has a `transfer` move, those per-account amounts can be pooled into one account (L-d).
Show both in one sentence whenever a member-reachable reward and a transfer coexist ("여러 계정으로 받아 한 계정에 모을 수 있어요"). For balances that stand for money, owner question 3 should say this explicitly.

## 3. Is the restated B1-B6 table honest?
**Yes**, with two qualifications:
- Its rows are true only after section 14 step 5 switches the two rules on, which the table itself states ("명시한 시험이 통과해야 참").
- B2 and B4 depend on N10.
The remainders listed for B5 and B6 (deciding whether to fire a move, spending a self-chosen amount of one's own balance, role-chosen amounts, the two-action split, multi-account pooling) are the honest ones. None of them hides a class-A hole, given that N9 is closed. Without the N9 fix, "deciding whether to fire" can be skipped as well as gamed.

## 4. Is section 14's order safe?
Yes. No step merges a part before its gating tests, and real application is gated at step 8. Three additions:
1. **Step 4** grants the move functions to `authenticated`. Add T28 and the `pg_graphql` revoke (N9) to its gate, not only to step 8.
2. **Steps 3-5** must not be applied to an app that already has data until step 6 (migration) exists. Total's NOT NULL and the strict invariant would fail on existing rows, and balances would reset. Step 8 implies this, but say it in the table.
3. **Step 7** (stock) relies on step 0 being finished: its delete trigger must run SERIALIZABLE. That is already the order, so keep it.

## 5. Not checked
Nothing was run. Whether `pg_graphql` is enabled and how it batches mutations on the hosted apps project is expected Supabase behaviour, not observed. Only the edited sections were read. The unchanged parts of the design rely on the round-2 review.
