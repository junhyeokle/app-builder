# Security review, data spec round 14 (class A only: R13 fixes and cross-user interference)

> **기록 문서 (2026-12-11 표시)** — 데이터 양식 보안 검토의 마지막 라운드 기록이다. 그 뒤 새 검토는 없다. 개별 항목의 현재 상태는 확인 안 됨.

Date: 2026-12-09. Reviewer: security-reviewer (independent of the fix author).
Scope: `generator/lib/data-spec/compile.js` (`finiteCond` at line 41, column checks at line 92, the action-prologue argument checks at line 534, `required_if`), `generator/lib/data-spec/validate.js` (`unique_existence_oracle` warning). Shared and dedicated.
Method: local Docker harness only (throwaway `zz-wall-*` containers removed after the run; `contract-xray-db-1` untouched), foreground, no hosted DB, no paid calls, no `.env`, no source edits.

Script and output:
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-14/r14.js` + `r14-out.txt`

## Verdict (class A)

**PASS: 0 class-A findings on the local harness.** R13-1 is closed on both targets, the R13-2 warning fires, and the required_if regression is fixed. The interference family produced no class-A finding: every shape I could build is behaviour the spec declares. Three shapes a creator would likely be surprised by are listed for the spec sheet. Conditions that remain open are listed at the end.

## 1. R13-1 closed (shared and dedicated)

| Input | Result (both targets) |
|---|---|
| Table API insert of price `'nan'`, `' NaN '`, `'Infinity'`, `'inf'`, `'-inf'` | refused (`price_check`) |
| Table API update of price to `NaN` or `infinity` | refused |
| date `'infinity'`, timestamp `'-infinity'` | refused (`due_check`, `at_check`) |
| geo lat `NaN`, geo lng `Infinity` | refused (`between` checks) |
| Action with a numeric argument `NaN`; date/timestamp arguments `infinity` / `-infinity` | `bad_value` (prologue) |
| Action casting a **text** argument to numeric (`p_s::numeric` with `'NaN'`) | refused by the column check (the backstop works for values the prologue cannot see) |
| `1e400` (table API and action argument) | accepted: a finite numeric, so correct |
| Non-finite values stored after all attempts | 0 |

Copy and derived columns cannot receive a non-finite value another way. A copy takes its value from a source column that carries the same check. A derived view is computed from stored, checked values. A column check applies to every writer, the owner role included.

**required_if, both directions:** `free` without a note is refused; `paid` without a note is accepted; changing `paid` to `free` without a note is refused.

**R13-2 warning:** `unique_existence_oracle` appears when the `handles` table is private, and does not appear when it is readable by all members.

## 2. Cross-user interference (neither a read nor a write)

Spec `social`:
- posts, with comments that reference a post `onDelete: restrict`;
- a cap of `count(comments) <= posts.cap` (2);
- unique handles;
- an elevated action `scan()` that reads the whole posts table and then inserts one row.

| Shape | Result | Class | Reasoning |
|---|---|---|---|
| I1 Restrict children block a delete: B comments on A's post; A deletes their own post | refused (foreign key) | **not A** (declared design) | The spec declares both "the author deletes own post" and `restrict` on comments that anyone may create. PostgreSQL enforces the declared FK. No declared "who may affect what" rule is broken; the two declarations conflict. |
| I2 Someone else's cap filled: B and C fill A's post to the cap; A cannot comment on their own post | `invariant_violated` | **not A** | The cap is declared on all comments of the post, and anyone may comment. |
| I3 Unique squatting: B takes handle `alice` first; A is refused | duplicate key | **not A** | Declared first-come uniqueness across members. |
| I4 Making another member's action or insert fail through rows they do not own | covered by I2 (cap) | not A | Limits count per caller (`coalesce(uid(), owner)`, rounds 9-10), so nobody can use up someone else's limit. Invariants can be tripped only by rows the access lines let the other member create. |
| I5 Serializable contention on purpose: victim V inserts 40 own posts while attacker X runs `scan()` in a loop on two connections | victim: 0 failures, slowest request 4 ms (baseline 8 ms). Total 25 retries, all on the attacker's own two connections (they conflict with each other); max 7 retries for one request; 0 gave up | **not A; record only, bounded locally** | Bounded on the harness by its 200-retry cap and by the victim's own short transactions. A victim action that reads and writes the same table an attacker scans could be forced to retry. That is bounded by the retry cap and the statement timeout, and hosted behaviour is R6-3. |

**Shapes a creator is most likely to be surprised by** (suggested for the generated app spec sheet):
1. **"Others can stop you from deleting your own thing."** A `restrict` reference from rows other members may create (comments, bookings, replies) blocks the owner's delete. Suggest `cascade` or `set_null`, or say it plainly.
2. **"A shared cap counts everyone, including you."** When anyone may add rows under your parent, others can fill your post, event or room to its cap, and then you cannot add your own.
3. **"Unique values are first come, across all members, and reveal existence."** Anyone can take a handle or name first. On a private table, trying a value reveals whether someone already has it (now flagged by `unique_existence_oracle`).

## 3. Remaining conditions (class A pass is conditional on these)

**Must be verified on a hosted Supabase project before any real use:**
1. PostgREST applies the role's `default_transaction_isolation = serializable` to impersonated roles (otherwise every write fails closed: R6-2 health check, including one update that must report 1 row).
2. PostgREST's 40001 retry count and the request/statement timeouts (R6-3; the harness emulates 200 retries).
3. No PostgREST input (headers, cookies, `Prefer`, bulk RPC / `params=multiple-objects`, legacy per-claim settings) can set an `app_builder.*` setting, and one request runs one function (the `by` marker, R10/R11).
4. The real JWT claim set: `sub`, `is_anonymous`, email confirmation, the custom `app` claim, and any auth hook that adds claims.
5. The Supavisor pooler in transaction mode keeps `set_config(..., true)` transaction-local.
6. What error detail PostgREST returns to clients (refusal messages, the unique oracle).
7. Where and how the platform server uses `service_role`. It bypasses RLS, and `uid()` is null for it (the platform-side exemption).
8. `verify_app` / `verify_dedicated` on the hosted schema (owner roles, grants, extensions present on Supabase but absent in the stand-in).

**What the long mutation run still has to confirm:**
1. Every compiled rule added since round 8 has a killing mutant: copy refresh for the owner role, uid-column refusal, created_at forcing, the transition check in both branches with `closed()`, the `by` marker term, the row-scope term, `finiteCond` checks and prologue, the NOT NULL forcing, coalesce'd checks, and invariant empty-input / empty-cap violations.
2. No `same_oracle` mutant among those families hides a real gap (rounds 3-4 note: same_oracle is judged on the original spec's cells only).
3. The full regression suite (all four suites) passes on the final code.

## Not checked
- Hosted Supabase and real PostgREST (list above).
- The mutation run and the full regression suite (not run this round).
- Contention against a victim **action** that reads and writes the scanned table (only a plain insert was measured).
- The features not compiled yet (automations, schedules, realtime, files).
- Resource exhaustion beyond declared limits.
- Dependency audit.

## Security checklist
- [x] No hardcoded secrets in scope
- [x] Non-finite numeric, date, timestamp and geo values refused on every write path tried, both targets
- [x] required_if correct in both directions
- [x] Interference family attacked; no declared rule broken
- [x] Cross-app and cross-user: no finding
- [ ] Hosted-project conditions: open (list above)
- [ ] Dependencies audited: not run
