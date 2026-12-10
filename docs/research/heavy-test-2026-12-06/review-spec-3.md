# Data spec security review, round 3 (round-2 fixes + M2), 2026-12-07

> **기록 문서 (2026-12-11 표시)** — 라운드 3 기록이다. 공격은 `generator/scripts/data-spec-r3-probe.js`에 들어가 있다.

Scope: uncommitted working tree on fix/p0-audit-findings (changes since f92f763). Code read: generator/lib/data-spec/{compile,validate,action-validator,apply,mutants,matrix-run,test-env}.js, specs/{arcade,cafe,bazaar,ledger}.js, apps-db/migrations/2026-12-07_app_data_v2.sql (enrol, remove/forgive/decide, invite codes), apps-db/dedicated/base.sql.
Runs (local Docker harness only, containers zz-wall-*, removed afterwards; no hosted DB, no .env, no model calls, no code edits):
- `node scripts/app-data-regression.js`: 312/312.
- My probe `scratchpad/review-spec-3/r3.js` (output r3-out.txt): limits, action races, copy columns, dedicated membership.
- `scratchpad/review-spec-3/n1.js`: new cost evasions against the action allow-list.
- `scratchpad/review-spec-3/eq.js`: which spec mutants are labelled `same_oracle` (pure JS, the fingerprint the runner uses).
(scratchpad = /private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad)

## Verdict: REJECT M2 as it stands (round-2 fixes: approve with conditions)

Two HIGH findings break guarantees the spec states, and any end user can trigger them: a copied column reads another user's private row, and the dedicated target drops the join rule. Neither fails a check today, because the matrix oracle shares the compiler's model of copies, limits and membership. "All scored mutants killed" is also overstated: 14 behaviour-changing derived-value mutants are labelled equivalent without being run.

## Round-2 findings

| # | Status | Evidence |
|---|---|---|
| N1 action cost | PARTLY | Every WITH RECURSIVE position I tried is refused (also inside an UPDATE sublink and an INSERT CTE). The "cost bounded by shape" claim does not hold: see M3. |
| N2 content verification | CLOSED in shared (per report and regression; my M1-M14 not re-run). There is no content verification at all in dedicated (see M5). |
| N3 code oracle | CLOSED. budget_ok runs before the proof (migration 2026-12-07_app_data_v2.sql:678, :684); codes are 12 of 31 symbols. Residual griefing: L2. |
| N4 removal is not a ban | CLOSED for the same account (bans checked in enrol, :647). Gap: L1 (approval path). |
| N5 cap fill | MITIGATED as designed (confirmed address :624, join_rate :708-710). Disposable confirmed addresses still work, only slower. |

## HIGH

### H1. A copied column reads any row of the source table, so a member reads another member's private data
- Location: generator/lib/data-spec/compile.js:194-199 (`cpy_*` is `security definer`, no read rule, granted to authenticated). Trigger use is at :303 and :340-341. validate.js:179-190 accepts a copy whose source the creator cannot read.
- Attack (run, r3-out.txt T3). Spec `cpy`: `secrets` is readable by its owner only; `notes.pin` is copied from `secrets.pin` via `secret_id`. Bob counts 0 rows in secrets. He then runs `insert into cpy__notes (secret_id) values (<alice's secret id>) returning pin` and gets `ALICE-PIN-1234`. Row ids also leak through other tables (FK columns, chats, logs), and the definer helper skips the wall too.
- Fix: run the copy with the caller's rights, so the source row must be readable, and refuse when it is not:
```sql
-- GOOD: cpy_* as SECURITY INVOKER (RLS of the source applies); the trigger refuses a missing source
create function "P"."cpy_menu_1"(pid uuid) returns int8 language sql stable security invoker set search_path = pg_catalog, pg_temp
begin atomic select x."price" from public."P__menu" x where x."id" = pid; end;
-- in trg_bi: if new.unit_price is null and new.menu_id is not null then raise exception using errcode='P0001', message='source_not_readable'; end if;
```
  Or, in validate.js, require that every create line of the copying table includes `parent: <from.table> via <via>` with a rule at least as strict as that table's read rule. Add a matrix cell "create with a via pointing at a row the actor cannot read".

### H2. The dedicated target drops the join rule; anonymous and unconfirmed sign-ins become full members
- Location: compile.js:208-220 (configure_app and join are emitted for shared only). apps-db/dedicated/base.sql:38-40 (`in_app` = `uid() is not null`). Every `member` policy is `to authenticated` with no further gate.
- Attack (run, T4): arcade compiled for dedicated (spec join `invite_code`). An anonymous user with an unconfirmed email (`is_anonymous: true` token) calls `start_game` and `claim_bonus` (both succeed) and reads the scoreboard. In shared, the same user gets `anonymous` / `unconfirmed` at enrolment. An invite-only club handed over to the creator's project is readable by anyone who signs up. Supabase allows signup by default, and anonymous sign-in is one toggle away.
- Fix: until dedicated has a roster, compile() should refuse `target: 'dedicated'` for any join method other than `anyone`. In base.sql, refuse anonymous callers in every case:
```sql
create or replace function app_builder.in_app(p text) returns bool language sql stable set search_path = pg_catalog, pg_temp
return app_builder.uid() is not null
   and coalesce((app_builder.claims() ->> 'is_anonymous')::bool, false) is false
   and exists (select 1 from public.app_builder_members m where m.app_prefix = p and m.user_id = app_builder.uid() and m.status = 'active');
```
  Member policies in dedicated then need `(select app_builder.in_app('P'))` added, either as a restrictive policy or as the same wall without the app claim. The hand-over guide should also say to turn off "allow new users to sign up" for invite or approval apps.

## MEDIUM

### M1. A per-person limit counts the rows that exist now, not the rows created, so delete-and-recreate bypasses it
- Location: compile.js:200-201 (`cnt_*` counts current rows) and :310-314. validate.js:399-416 allows a limit on a table where the owner may delete.
- Attack (run, T1): arcade `scores` has limit 5/day, and the player may delete their own scores. 20 out of 20 delete-then-insert cycles succeeded in one minute. This is the "cheat-proof" spec. (The limit race itself holds: 10 concurrent inserts, 5 accepted, T2c.)
- Fix: count creations in an append-only per-app table the client cannot touch, e.g. `P.limit_log(owner, table, at)` inserted by trg_bi and counted by cnt_*. Alternatively, validate.js refuses a limit on a table that has a delete line for the owner.

### M2. Check-then-act action bodies race, and the allow-list forbids the lock that would fix them
- Location: specs/arcade.js `claim_bonus`; action-validator.js:184 (`FOR UPDATE / FOR SHARE locking is not allowed`).
- Attack (run, T2): 10 concurrent `claim_bonus` calls give 7 successes, so coins = 70 instead of 10. The require() reads the old row, and the UPDATE re-checks only `player = uid`. Every "once per X" or "if balance >= n" action written this way has the same flaw. The scenarios run calls one after another, so none of them catches it.
- Fix: allow `FOR UPDATE` on the app's own tables in the allow-list, or require the condition inside the UPDATE's WHERE and check that a row was changed:
```sql
begin atomic
  with u as (update public.arcade__wallet set coins = coins + 10, bonus_at = now()
              where player = app_builder.uid() and (bonus_at is null or extract(epoch from now() - bonus_at) >= 86400) returning 1)
  select app_builder.require(exists (select 1 from u), 'bonus_not_ready');
end
```
  Also add a concurrent-call scenario for every action that reads before it writes. (Related LOW: concurrent `spend_heart` loses hearts. Another transaction's `hearts_at` can be later than this one's `now()`, so floor() goes to -1 and the check constraint refuses.)

### M3. The N1 cost bound is evaded by fake key equalities
- Location: action-validator.js:115-121 (`isEq`/`hasKey` accepts any `col = col`).
- Attack (run, n1-out.txt): all three bodies are ACCEPTED:
  - `from t a, t b, t c, t d where a.id = a.id` (a 4-way cross join);
  - joins on `a.level = b.level` (a low-cardinality key gives near-cross-join output);
  - nested EXISTS with the same trick, under the 8-relation cap.
  Cost is then bounded only by the statement timeout. In the shared database that timeout is on everyone's CPU.
- Fix: a key must compare columns of two different range aliases, and one side must be `id` or a `ref` column of the other:
```js
const isKey = (e, aliases) => isEq(e) && refAlias(e.A_Expr.lexpr) !== refAlias(e.A_Expr.rexpr)
  && (isIdOrRef(e.A_Expr.lexpr) || isIdOrRef(e.A_Expr.rexpr));
```

### M4. The mutation score counts unobservable mutants as "proved equivalent"
- Location: mutants.js:279 and :295 (`same_oracle` is decided by the oracle's own fingerprint; the mutant is never run).
- Evidence (eq-out.txt): these behaviour-changing mutants are labelled `same_oracle`:
  - arcade: `refill_max_minus/plus`, `refill_every`, `refill_every_slow`, `refill_every_unit` (hearts refill speed and cap), `derived_kind[best_score:sum|avg|min]`;
  - bazaar: `manner_score` avg -> sum/min/max;
  - ledger: `balance` sum -> avg/min/max.

  That is 14 survivors relabelled. The seed has one row per group and no elapsed time, so the oracle cannot tell them apart. Most other `same_oracle` entries I sampled look genuinely equivalent: verb added where another line already covers it, a fields widen where the only writable column is already listed, a drop of `own` where trg_bi pins the owner. `drop_child[entries#7:and.2.which.1]` (ledger) was not checked. More generally, the oracle shares the compiler's model of limits, copies and membership, so it cannot find H1, H2 or M1 by construction. `layered` and `redundant_half` are equivalent only while content verification exists, and dedicated has none (M5).
- Fix: run `same_oracle` mutants anyway, and treat them as equivalent only if the DB also shows no difference. Seed at least two rows per derived group, and a row with `at` in the past for refill. Score derived mutants separately. Describe `same_oracle` as "not observable by this matrix", not "proved".

### M5. The dedicated target has no ban, no remove, no suspend and no content verification; its helpers are definer RPCs waiting to be exposed
- Location: base.sql (no roster); compile.js:411 (assert_function is emitted for shared only), :442-447 (no set_expected or snapshot). compile.js:219 grants schema usage to anon/authenticated, and helpers are granted at :424.
- Impact: a creator cannot remove an abusive member except by deleting the auth user. A drifted policy or trigger is not detected after hand-over. If the creator adds schema `P` to "Exposed schemas" (one click in the Supabase dashboard), `cpy_*` (any column of any row by id), `blk_*`, `mem_*` and `cnt_*` become callable definer RPCs.
- Fix: ship the roster plus a ban in base.sql (H2). Run `verify_app` / snapshot from the platform against the dedicated project through the Management API after each apply. Grant helper EXECUTE only to the owner role, and call helpers from policies through a definer wrapper, or keep them invoker where possible (H1).

## LOW

- L1. `app_builder_decide` (migration :862-891) does not check `app_builder.bans`. The creator bans a user who has a pending request; another approverRole holder then approves it, and the banned user is in. Fix: add `and not exists (select 1 from app_builder.bans b where b.app_prefix = p_prefix and b.user_id = p_user_id)` to the guard.
- L2. Invite-code griefing. 10 confirmed accounts x 5 failures spend the 50-failure budget, which blocks every honest invite join for 15 min (rising to 2 h) and can be repeated. Rotation lifts it, but only the creator can rotate. Consider per-account weighting, or not counting failures from accounts that are already throttled.
- L3. Concurrent `spend_heart` loses hearts (M2 note). The user is harmed; this is not a cheat.

## Q3: dedicated vs shared, other than the wall
Weaker: the join rule, anonymous users and unconfirmed users (H2); ban/remove/suspend and content verification (M5). There is also no write freeze. That is intentional, but it means a creator cannot stop writes during a migration. Same as shared: policies, triggers, helpers, views and grants. The probe's catalogue comparison checks this, and I did not find a difference in compile.js.

## Not checked
- I did not run the M2 mutation slices or the single-process M2 probe (hours). I sampled equivalence by fingerprint only (eq.js). `drop_child[entries#7...]` was not examined.
- I did not re-run my round-2 M1-M14 against the new snapshot verify_app (taken from the report and the regression).
- Groups and two-way blocks (bazaar), the `security_invoker` views and transitions were checked by reading the code and the matrix design, not attacked with my own probes. I found no bypass by reading: governed columns are reset on insert, and transitions are checked after the field guard in trg_bu.
- Real Supabase behaviour: `is_anonymous` and `email_confirmed_at` semantics, PostgREST exposed schemas, and `request.jwt.claims`.
