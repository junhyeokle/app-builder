# Data spec security review, round 4 (round-3 fixes), 2026-12-08

> **기록 문서 (2026-12-11 표시)** — 라운드 4 기록이다. 공격은 `generator/scripts/data-spec-r4-probe.js`에 들어가 있다.

Scope: working tree on fix/p0-audit-findings, round-3 fixes as described in data-spec-m1-report.md "Round 3 fixes". Code read: lib/data-spec/compile.js (copies, limit_log, lock_actor guard), action-validator.js (key rule), validate.js (serialize), mutants.js (same_oracle), matrix.js (refill seeds), apps-db/dedicated/base.sql (roster, wall, join, decide), the migration's budget_fail / decide.
Runs (local Docker harness only, zz-wall-* containers removed afterwards, foreground; no hosted DB, no .env, no paid calls, no code edits, no commit). Scripts and outputs are in the session scratchpad (/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad):
- review-spec-3/r3.js and n1.js re-run unchanged (r3-out.txt; the round-3 output is kept as r3-out.round3.txt);
- review-spec-4/r4.js (variations; r4-out.txt), r4b.js (bazaar ratings; r4b-out.txt), r4c.js (ledger; r4c-out.txt), m3b.js / m3c.js (key-rule evasions), eq.js (same_oracle list by fingerprint; eq-out.txt).

## Verdict: APPROVE WITH CONDITIONS

Every round-3 attack now fails exactly as scripted, and H2, M1, M5, L1 and L3 also hold against my variations. Nothing found lets one app reach another, and an end user cannot read another user's row through the client API. Four MEDIUM findings remain:
- M3 is only partly closed;
- the H1 guarantee does not cover elevated actions;
- `serialize` is optional with nothing forcing it (an exploit spec that the validator accepts is given below);
- 3 of the 15 `same_oracle` mutants I sampled are not equivalent.

These are conditions for the next round, not reasons to roll back.

## Round-3 findings

| # | Status | Evidence |
|---|---|---|
| H1 copy leak | CLOSED for client writes; OPEN through elevated actions (N-A) | r3 T3 now `source_not_readable`. Variation: re-pointing my own note to Alice's secret by UPDATE gives `source_not_readable`. Variation: an elevated action `attach(p_secret)` that only inserts the note copies Alice's PIN, and Bob reads `ALICE-PIN-1234` (r4 H1). |
| H2 dedicated join | CLOSED | r3 T4 gives `not_allowed`. All four join methods were tried in dedicated (club board): a stranger who did not join, an unconfirmed user and an anonymous user cannot insert (an anonymous user presenting `is_anonymous: false` is refused too, but my test user was also unconfirmed, so that case is not separated; base.sql:83 also reads auth.users), and read 0 rows. `anyone` admits only a confirmed account after joining; `invite_code` with a wrong code, `email_domain` with a foreign domain, and `approval` (pending) are refused. |
| M1 limit by delete | CLOSED | r3 T1b gives 0/20 cycles. `limit_log` select/insert and the `cnt_*` call are refused by permission for an authenticated user. A backdated `created_at` on insert is overwritten with now(). |
| M2 action race | CLOSED for the reported case, with a design gap (N-B) | r3 T2: 10 concurrent claim_bonus calls pay once (coins 10); spend_heart: 5 ok, the rest `no_hearts`, none lost (L3 closed). Two DIFFERENT actors (owner + staff, 8 parallel add_stamp on one order): shipped cafe (`serialize: 'app'`) stamps 1; the same spec without `serialize` validates and stamps 2. |
| M3 fake keys | PARTLY | The three round-3 bodies are refused. Still ACCEPTED: (1) `from m a, m b, m c, m d where a.id = b.id` (one key, two unconnected items: a cubic cross join); (2) a JOIN plus an unkeyed comma item; (3) `UPDATE ... FROM a, b` with one key; (4) a 4-way self-join `a.chat = b.chat = c.chat = d.chat` on a ref column (fan-out per chat to the 4th power) with refColumns as validate.js passes them. See N-C. |
| M4 unrun equivalents | PARTLY | same_oracle mutants are now run on the DB, and the 14 derived/refill mutants are killed (per report; the refill seeds are at 2.5 and 200 periods). The DB run executes only the oracle's own cells, though, so it cannot kill a mutant whose difference has no cell. Sample below: 3 of 15 are not equivalent (N-D). |
| M5 dedicated controls | CLOSED | suspend/unsuspend/remove (ban)/forgive/decide/members exist and are creator-gated (base.sql:244-320). Helpers are revoked from the API roles unless a line is `anyone`. verify_dedicated exists (it only detects drift; the creator is admin, as the report admits). |
| L1 decide vs ban | CLOSED | shared: decide checks `app_builder.bans`. Dedicated: a banned row is not `pending`, so decide refuses it (base.sql:300). |
| L2 code griefing | CLOSED as designed (code read: budget_fail counts at most 3 per account per hour, migration :499-504; r3 probe L2 check). Not varied. |
| L3 lost hearts | CLOSED | see M2. |

## Question 2: should the validator force `serialize: 'app'`?

Yes. It can be done statically, and the current state is unsafe for any spec the model writes. Exploit (r4 M2): the cafe spec with `serialize` omitted from `add_stamp` passes validateSpec. Owner and staff each call `add_stamp(order)` 4 times in parallel; 2 calls succeed and the customer gets 2 stamps for one pickup. Each caller holds only its own actor lock, and both read `stamped = false` before either writes. The five shipped specs are safe only because the implementer wrote `serialize: 'app'` on the one action that needs it. A generated spec has no such guarantee.

Rule (action-validator.js already holds the parse tree):
- Default to `'app'`.
- Accept `'actor'` (or no key) only if every INSERT/UPDATE/DELETE in the body is provably actor-scoped. Actor-scoped means one of: the target table's owner column is pinned by `AND owner = app_builder.uid()` in the WHERE; or it is an INSERT into a table whose owner is a uid column that the statement does not set.
- Otherwise reject `'actor'` with `serialize_app_required`.

The cost is throughput per app: at most 20 users in shared, and acceptable in dedicated. Note that lock_actor orders action calls only. A direct table write through the API is never serialised against an action, so an action's read-then-write must not depend on rows the client can still write directly (N-E is an instance).

## New findings

### N-A MEDIUM: an elevated action copies from rows the caller cannot read
- Location: compile.js:203-206 (`copySql`) and :326. The readability check is `exists (select ... from source)` evaluated as current_user. Inside an elevated (SECURITY DEFINER) action current_user is the app owner role, which RLS does not restrict.
- Attack (run): spec `lbx` (secrets readable by owner only; `notes.pin` copied from `secrets.pin`) with the elevated action `attach(p_secret ref)`, whose body is only `insert into lbx__notes (secret_id) values (p_secret)`. Bob calls `attach(<alice secret id>)` and then reads `ALICE-PIN-1234` from his own note. The body never selects the PIN, so neither the reviewer nor the model would see the leak in it.
- Fix: in trg_bi/trg_bu, check the source against the source table's read rule compiled for `app_builder.uid()` (the same `whichSql` the read policies use), not against RLS for current_user:
```sql
if not exists (select 1 from public."P__secrets" s where s."id" = new."secret_id" and (s."who" = app_builder.uid())) then
  raise exception using errcode = 'P0001', message = 'source_not_readable';
end if;
```
  Or the validator could refuse elevated actions that write a table which has a copy column whose `via` comes from an argument.

### N-B MEDIUM: `serialize` is optional; a validated spec double-spends shared state
See Question 2 (r4 M2: 2 stamps for one pickup). Location: validate.js:474 and compile.js:440.

### N-C MEDIUM: the M3 key rule checks that one key exists, not that every range item is connected
- Location: action-validator.js:126-131 (`hasKey` = any conjunct is a key) and :119 (a ref column on either side is a key, including ref = ref).
- Attack (validator, m3b/m3c): `select count(*) from m a, m b, m c, m d where a.id = b.id` is accepted (n^3). `... join m b on a.chat = b.chat join m c on b.chat = c.chat join m d on c.chat = d.chat` is accepted (k^4 per chat; a 1,000-message chat gives 10^12 rows). Only the statement timeout bounds it.
- Fix: build a graph of range items with an edge for each key conjunct, and require it to be connected (n-1 edges spanning all items). Count only `id = <ref of that table>` (or `ref = id`) as a key. `ref = ref` is many-to-many and is not a key.

### N-D MEDIUM: same_oracle still hides non-equivalent mutants
My sample of 15 from the current fingerprint list (eq-out.txt), with a verdict for each:

| mutant | verdict |
|---|---|
| arcade verb_plus[wallet#0:update] | equivalent (only `nickname` is client-writable, the same as line 1) |
| arcade fields_widen[wallet#1] | equivalent (same reason) |
| arcade verb_plus[scores#2:create] | equivalent (player pinned by trg_bi; the limit is unchanged) |
| arcade verb_plus[scores#3:read] | equivalent (a subset of "read all") |
| cafe trans_who_member[orders.status#0] | equivalent today (members have no UPDATE path on orders and no invoker action writes status); fragile |
| cafe fields_widen[orders#5] | equivalent (writable = status, reject_reason) |
| cafe verb_plus[order_items#8:read] | equivalent (a subset of line 7) |
| bazaar verb_plus[listings#1:update] | equivalent (writable = title, price, status, as in line 3) |
| bazaar which_all[listings#2:root] | equivalent (seller pinned) |
| bazaar drop_child[ratings#13:root.0] | equivalent (rater pinned) |
| **bazaar verb_plus[ratings#13:update]** | **NOT equivalent: run (r4b), the rater rewrites their score 1 -> 5 after the deal; the shipped spec refuses (permission denied)** |
| **bazaar verb_plus[ratings#13:delete]** | **NOT equivalent (read: the rater could delete their rating; no delete line exists). Not run** |
| **ledger drop_child[entries#7:and.2.which.1]** | **NOT equivalent: run (r4c), the owner of a private account can no longer write or read its entries (RLS refusal; 0 rows)** |
| ledger verb_plus[book_members#4:delete] | equivalent (line 5 already allows the book owner to delete) |
| ledger verb_plus[books#1:update] | equivalent (title only, as in line 2) |

Why the DB run does not help: runOne runs the plan of the ORIGINAL spec (mutants.js runOne(original, sql)). A mutant whose difference no oracle cell covers produces no mismatch, by construction. Fix: for same_oracle mutants, build the plan from the MUTATED spec as well and run both plans. Add cells for "verb not granted" on every table and verb (update/delete of own rows where no line grants it), and seeds for each `or` branch (a private account owned by the actor). Report same_oracle as "unobservable", as the report now does, and do not count it as covered.

### N-E MEDIUM (spec, worked example): cafe `confirm_order` total can be undercut
- Location: specs/cafe.js `confirm_order`; the order_items create rule (status '접수').
- Attack (run, r4 M2b): the customer adds 1 latte, calls `confirm_order` (total 5000), then inserts 20 more lattes. The insert is still allowed because confirm does not change the status. Stored total is 5000 but 105,000 is owed. `daily_sales` sums `total`. No lock helps, because the second write goes through the table API.
- Fix (spec): `confirm_order` moves the order to a confirmed status that closes the item-create rule, or the total is a derived view over the items. Generator lesson: an action that stores a value computed from rows the client can still change should be flagged by the validator. A cheap rule: warn when an elevated action UPDATEs a column computed from a table the caller can still INSERT into under the same parent.

### N-F LOW: bazaar ratings accept a third-party ratee
- Location: specs/bazaar.js line 13 (`ratee` is client-written; the rule constrains only rater and the chat).
- Attack (run, r4b): a sock account finishes a chat with an accomplice and rates `ratee = victim` (who is not in the chat). The insert is accepted. Impact is limited: manner_score is a security_invoker view over ratings readable only by chat participants, so a third member sees nothing (also true for honest ratings, so the "manner score" is never public). Fix: copy `ratee` server-side (the other participant) or add a compare check `ratee in (chat.seller, chat.buyer)`.

### N-G LOW: dedicated approval queue and attempts table are unbounded
- Location: base.sql:219-221 (every confirmed account adds a `pending` row; no cap, no rate limit) and :234-236 (`app_builder_app_attempts` grows by one row per wrong proof, never pruned; the shared migration prunes after 7 days, :507).
- Attack (run): 30 accounts gave 31 pending rows, all listed to the creator. Fix: cap pending per app (the shared migration uses 100) and prune attempts older than 7 days.

### Also noted (not findings)
- `limit_log` is append-only and never pruned (one row per limited insert): plan a retention by `per`.
- An INSERT ... ON CONFLICT DO NOTHING that ends in no row still records a limit slot (trg_lim fires before the conflict). Only the caller's own slot is affected.

## Question 4: new surface added by the fixes
- limit_log: not readable or writable, and the helpers are not executable by authenticated (run). It can only be filled through the caller's own limited inserts.
- dedicated roster/wall: holds against every join method and actor class I tried (H2 above). Abuse is limited to N-G.
- per-account failure budget (shared): code read only; one account cannot spend more than 3 of the app's 50 per hour.
- SECURITY INVOKER copies: safe for client writes, unsafe in elevated actions (N-A). Bazaar `chats.seller` is now copied only from listings the buyer can see, which is consistent with the chat create rule.

## Not checked
- The 31 mutation slices and the single-process M2 run (implementer reports 0 survivors).
- ratings#13 delete was not run (verdict by reading). I did not check whether all 56 of the implementer's same_oracle list match my 63-entry fingerprint list (the difference should be the ones the DB run killed).
- L2 was not varied.
- Real Supabase semantics (is_anonymous claim, email_confirmed_at, exposed schemas, request.jwt.claims) were not checked, as in rounds 2 and 3.
