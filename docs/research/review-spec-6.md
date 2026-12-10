# Data spec security review, round 6 (SERIALIZABLE + declared invariants), 2026-12-09

> **기록 문서 (2026-12-11 표시)** — 데이터 양식 보안 검토 라운드 기록이다. 지적 사항은 다음 라운드 문서에서 다뤘다. 개별 항목의 현재 상태는 확인 안 됨.

## Verdict: REJECT (narrow)

Against the exit criteria:
- Cross-app access: 0 found.
- Cross-user read/write: 0 found.
- Rule bypass by client tampering: 1 open.

R5-1 (the race and all three non-race shapes) and R5-2 are closed on the local harness. The remaining bypass is a gap in the new validator rule, R6-1. An action may store a total computed from child rows into ANOTHER table through `INSERT ... SELECT` from a sub-select or CTE; this is not flagged, and no invariant can express it. The customer then adds items after paying. The fix is small. With R6-1 fixed and the real-PostgREST items in R6-2 / R6-3 confirmed on a hosted project, I would approve.

Scope: working tree on top of f921d27 (`git diff HEAD -- generator/`):
- migration and dedicated/base.sql (role isolation, lock_actor removed, verify isolation check);
- harness.js (role-setting emulation, 40001 retry);
- compile.js (invariants, deferred constraint triggers, limit without advisory lock, guard without lock);
- validate.js / action-validator.js (`invariants`, `computedColumns`, `computed_value_needs_invariant`);
- specs/cafe.js.

I did not use data-spec-concurrency-probe.js as evidence.
Method: local Docker harness only (test-env bootEnv, throwaway zz-wall-* containers, all removed; contract-xray-db-1 not touched). Foreground; no hosted DB, no .env, no paid calls, no source edits.
Scripts and outputs (session scratchpad /private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad):
- review-spec-6/r6.js (r6-out.txt): the main attacks;
- review-spec-6/r6b.js (r6b-out.txt): cross-app retry pressure;
- review-spec-5/r5.js re-run until it stopped on the removed `actorScopedWrites`. Its validator lines are in the console only; the results are superseded by r6.js.

## Round-5 findings

| # | Status | Evidence (r6-out.txt) |
|---|---|---|
| R5-1 race (shipped cafe) | CLOSED (harness) | 8 trials of `confirm_order` racing 11 concurrent item inserts gave 0 mismatches (58 retries). In each trial either all inserts serialised before the confirm (total 1,105,000 = owed) or none got in (5,000 = 5,000). |
| R5-1 CTE shape | CLOSED | Validates, because the column is covered by the `total_matches` invariant. confirm, then adding 20 items, gives `invariant_violated`; the stored state stays 5,000 = 5,000. |
| R5-1 UPDATE ... FROM shape | CLOSED | Same: `invariant_violated`. |
| R5-1 child UPDATE line (qty) | CLOSED | confirm, then `update order_items set qty = 20`, gives `invariant_violated`. |
| R5-1 fourth shape | NOT CLOSED | R6-1. |
| R5-2 shared-state race | CLOSED (harness) | The round-5 event spec without any invariant: 12 users joining a 3-seat event concurrently gave 3 registrations (30 retries). With a declared `count(regs) <= capacity` invariant: 3 (21 retries). |

## Findings

### R6-1 HIGH (rule bypass, spec-dependent): a total computed into another table is not flagged and cannot be guarded
- Location: action-validator.js `computedColumns`. In the INSERT branch only an aggregate, a sub-link or GROUP BY in the select list counts. A select item that is a plain column of a FROM sub-select or CTE does not. validate.js `computed_value_needs_invariant` runs on that result, and `derived_value_not_frozen` looks only at UPDATE.
- Reproduction (r6 "4th shape"): spec `cfp` = cafe plus a `payments(payer uid, order_ref ref orders, amount money action_only)` table and an elevated action `pay(p_order)`:
```sql
insert into public.cfp__payments (order_ref, amount)
select p_order, x.t from (select coalesce(sum(i.qty * i.unit_price), 0) as t from public.cfp__order_items i where i.order_id = p_order) x;
```
  - validateSpec: VALID; computedColumns returns `[]`.
  - The customer adds 1 latte, calls `pay` (amount 5,000), then inserts 20 more lattes: accepted. The payment says 5,000 while 105,000 is owed.
  - The same happens with `with s as (select sum(...) t ...) insert ... select p_order, s.t from s`.
  - The invariant grammar cannot express it, because `of.via` must point at the table that holds the column (`payments`), and order_items points at `orders`.
- Fix: treat any INSERT/UPDATE value that is (or reads) a column of a RangeSubselect or CTE whose query aggregates, groups or sub-links as computed. Then, for a computed column the invariant language cannot cover, either refuse the spec (`computed_value_unguarded`) or require the freeze rule (`derived_value_not_frozen`) for INSERT as well as UPDATE.
```js
// GOOD (sketch): resolve select-list ColumnRefs through FROM/CTE aliases
const computedSource = (alias) => subqueryOf(alias) && (hasAggregate(subqueryOf(alias)) || isGrouped(subqueryOf(alias)) || hasSublink(subqueryOf(alias)));
items.forEach((val, i) => { if (grouped || hasAggregate(val) || hasSublink(val) || refsAlias(val).some(computedSource)) add(t.name, names[i] ?? '*'); });
```

### R6-2 MEDIUM (condition): every concurrency guarantee now rests on one PostgREST behaviour
- r6 "isolation": a request through the harness's PostgREST emulation runs `serializable`. The same role reached the plain way (`authenticator` then `SET ROLE authenticated`) runs `read committed`, because PostgreSQL applies `ALTER ROLE ... SET` only at login, never on SET ROLE.
- r6 "limit": the arcade 5/day limit with 4 used. 10 concurrent inserts through the emulation give 1 accepted. The same 10 at READ COMMITTED give 10 accepted (14 rows). The limit, the R5-2 class and the action read-then-write checks therefore hold only on a path that applies the impersonated role's setting.
- The author records a test against PostgREST v12.2.12 in a container (data-spec-m1-report.md, Round 5/6 notes). I did not reproduce it, and the hosted Supabase PostgREST version and config-reload behaviour are unverified.
- Paths that never get the setting: service_role, the platform admin connection, future automations or relays, and a creator's own SQL in a dedicated project. `verify_app` / `verify_dedicated` check only that the role setting exists, not that requests actually run serializable.
- Fix / conditions:
  - Confirm on a hosted project that a PostgREST request as `authenticated` reports `current_setting('transaction_isolation') = 'serializable'`. Keep that as a deployment check: for example, a health RPC that returns it, called after every config reload.
  - Keep the invariants as the commit-time backstop. They also fire for non-PostgREST roles.
  - Add a backstop for limits that does not depend on isolation: a unique `(owner, tbl, slot)` row in `limit_log` with slot = 1..max per window. Alternatively, restore the advisory lock in the definer trigger; it costs nothing under SERIALIZABLE.

### R6-3 MEDIUM (availability, not bounded by statement_timeout): 40001 retries are unlimited
- Each retry is a new transaction, so `statement_timeout` (8 s on authenticator, per pg_db_role_setting) bounds one attempt, not the loop. The author's own experiment found PostgREST retrying an always-failing function until the client gave up. The harness caps at 200.
- Measured here: max 2 retries per request in my runs; the author's load runs measured up to 11.
- I did not demonstrate deliberate starvation, where one member keeps a hot row conflicting so another member's request retries for ever. The mechanism allows it, and each retrying request holds a PostgREST pool connection.
- Fix: a request timeout in front of PostgREST (gateway or Edge), plus an app-level cap. Treat this as an availability item, not record-only, because nothing in the database bounds it.

### R6-4 LOW (record only): renamed-`id` sub-selects still pass the connectivity rule
Unchanged from round 5 (R5 record-only). Slow-query only.

### Checked, no finding
- Deferred triggers: no client path reaches `SET CONSTRAINTS`, `session_replication_role` or ALTER TABLE (no SQL path; the action allow-list has no SET). The triggers watch via / sum / times / where columns and DELETE on the child, and the invariant column on the parent. Re-pointing and deleting children are covered. The check function is SECURITY DEFINER and reads all rows, and it takes SIRead locks under SERIALIZABLE (the race result confirms the conflict is detected).
- Invariant semantics in cafe: a NULL total is unchecked by design (`action_only`, so clients cannot null it). `qty * unit_price` is int4 * int8, so overflow raises, never wraps. `unit_price` is a copy of a required column (never NULL for a client insert).
- Cross-app effect of the role-wide setting (r6b): 200 writes in app B, alone and during a 40-account enrolment storm in app A, gave 0 retries in both runs. Limit: the enrol RPCs in that run went over one connection, so the storm was not fully parallel.
- GET is read-only and cannot write. RPC over GET of a volatile function is refused (PostgREST behaviour, not re-tested).

## Record only
- Dedicated: the role-wide setting changes the isolation of the creator's other tables too (author noted).
- Retries re-run the whole transaction. Any future outside effect (push, storage, e-mail) must go through an outbox written in the transaction and sent after commit.

## Not checked
- A real PostgREST (any version) and a hosted Supabase project: I relied on the harness emulation, and the author's v12.2.12 test was not re-run by me. My web-docs lookup through a helper agent did not return a readable report, so I state no doc facts.
- Deliberate retry starvation (R6-3) and pool exhaustion.
- The mutation slices and data-spec-concurrency-probe.js (by request).
- Invariants with `where` and with `value` (constant) forms beyond reading the compiled SQL.
