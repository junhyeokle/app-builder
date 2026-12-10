# Security review, data spec round 13 (class A only: R12 fixes, empty/extreme values, and an overall class-A statement)

> **기록 문서 (2026-12-11 표시)** — 데이터 양식 보안 검토 라운드 기록이다. 지적 사항은 다음 라운드 문서에서 다뤘다. 개별 항목의 현재 상태는 확인 안 됨.

Date: 2026-12-09. Reviewer: security-reviewer (independent of the fix author).
Scope: `generator/lib/data-spec/validate.js` (`check_column_optional`, `invariant_input_optional`), `generator/lib/data-spec/compile.js` (`tableChecks` lines 96-108, `columnDdl`, invariant check function lines ~436-452). Shared and dedicated.
Method: local Docker harness only (throwaway `zz-wall-*` containers removed after each run; `contract-xray-db-1` untouched), foreground, no hosted DB, no paid calls, no `.env`, no source edits.

Scripts and output:
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-13/r13.js` + `r13-out.txt` (first run; its "paid cap" and "free to paid" lines are invalid because of the required_if issue below)
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-13/r13b.js` + `r13b-out.txt` (corrected cap test, plus numeric NaN/Infinity without an invariant)

## Verdict (class A)

**REJECT, 1 finding: R13-1 MEDIUM** (`numeric` columns accept NaN and Infinity; a declared `not_negative`, min-only `range` or `>=` compare check passes them, because PostgreSQL orders NaN above every number). One LOW: R13-2, an existence oracle through unique keys. R12-1 and R12-2 are **closed** on both targets.

## R12-1, R12-2: closed (shared and dedicated)

| Check | Result |
|---|---|
| Validator: cafe with optional `qty`; optional cap column; optional `where` field; optional compare column | refused (`check_column_optional`, `invariant_input_optional`) |
| Compiled DDL of every check or invariant input column | `NOT NULL` |
| `compare end_on >= start_on` with end before start | refused (check constraint) |
| `qty = 0` against `range 1..5`; negative price against `not_negative` | refused |
| Enum value with a trailing space (`'paid '`) | refused (enum check) |
| `where` filter: cap 2 on `kind = 'paid'` | 2 paid accepted, the 3rd refused (`invariant_violated`); free items are not capped (by declaration) |
| Update a free item to paid while the cap is full | `invariant_violated` |
| Sum invariant (`budget 100`) with price NaN, Infinity or 1e300, on insert and on update | `invariant_violated` (fail closed) |
| `-0` | accepted (equal to 0) |

**Functional regression, not security:** a `required_if` target column (`note`, required only when `kind = 'free'`) is now compiled `NOT NULL`, so a `paid` item without a note is refused too. This fails closed, but `required_if` no longer means "required if". The author's list says only the `when` column is forced; the compiler forces the target as well.

## R13-1. NaN and Infinity pass declared numeric checks (MEDIUM, class A)

- **Category:** A04 (a declared rule defeated by an extreme value through the plain table API).
- **Location:** `TYPE_SQL.numeric = pg_catalog.numeric` (accepts `'NaN'`, `'Infinity'`, `'-Infinity'`); `tableChecks` `not_negative` is `coalesce(col >= 0, false)`, `range` with only `min` is `col >= min`, and a `compare col >= x` check has the same form.
- **Proof (shared, `r13b`):** with no sum invariant, a member inserts `price = 'NaN'` and `price = 'Infinity'` past `not_negative`: both **accepted** (`-Infinity` refused). `sum(price)` over the table is then `NaN`.
- **Why it matters (class A part):** the declared check is meant to keep the value a real non-negative number. Once a NaN is stored:
  - every later `>=` / `>` comparison with it is true, including action guards such as `require(balance >= p_cost)`;
  - every aggregate over the column (derived `sum`/`avg` views, `=` invariants) becomes NaN for every member who reads it. A shared or group total can be poisoned by one member.

  `money` and `int` columns are not affected (integer types have no NaN). A `<=` invariant on a NaN sum fails closed (shown above).
- **Remediation:** compile `numeric` columns with a finiteness check whatever else the spec declares:
  ```sql
  -- BAD
  "price" pg_catalog.numeric not null,
  constraint "x__items_chk1" check (coalesce("price" >= 0, false))
  -- GOOD
  "price" pg_catalog.numeric not null check ("price" <> 'NaN'::numeric and "price" <> 'Infinity'::numeric and "price" <> '-Infinity'::numeric),
  constraint "x__items_chk1" check (coalesce("price" >= 0, false))
  ```
  The same check is needed on `numeric` action arguments (prepend `require(p_x <> 'NaN' and p_x not in ('Infinity','-Infinity'), 'bad_number')` for every numeric argument). Without it, `require(p_amt > 0)` accepts NaN; that part is class B, but the compiler can close it for free.

## R13-2. A unique key on a private table is an existence oracle (LOW, class A: one bit of cross-user read)

- **Proof (both targets):** `profiles` is readable only by its owner, with `unique (nick)`. Member B reads 0 rows for `nick = 'alice'`, then inserts `nick = 'alice'`: `duplicate key value violates unique constraint`. With `on conflict (nick) do nothing` the answer is silent (`rows=0`). `do update` is refused (`permission denied`), and Alice's row is unchanged.
- **Why LOW:** it reveals only whether a value exists, not who owns it or anything else in the row. That is normal for usernames. It matters for unique keys on private data (phone numbers, e-mail, student id): any member can test whether a given value is registered.
- **Remediation:** have the validator warn about, or refuse, a unique key on a non-uid column of a table whose read lines are narrower than "every member", unless the spec marks it as public by intent. Alternatively scope the key per owner (`unique (who, phone)`).
- A foreign-key target the caller cannot read gives `new row violates row-level security policy` (B inserting into A's cart), so it reveals nothing beyond the guessed uuid.

## Same-family pass (empty, zero, negative, extreme, unexpected type)

| Shape | Class | Result |
|---|---|---|
| Zero or negative quantity/price where **no** check is declared and an invariant or action relies on the sign | **B** | No declared rule says the sign. `total = sum(qty * price)` still holds with negative lines. The validator could demand `not_negative` on every `sum`/`times` input; that is a spec-logic rule, the same kind as B1-B6. |
| Integer overflow | A, no finding | `int4 * int8` and `int8` arithmetic raise an error on overflow, which fails closed. `sum(int8)` returns `numeric`, so there is no wrap-around. A member who stores huge values in their own children can make the parent's invariant check error, but only on their own parent (an error, not a bypass). |
| Numeric precision | A, no finding | `numeric` is exact. `geo` uses `float8` but is not an invariant or check input. |
| Very large counts | no finding | `count()` is `int8`, compared against `int4`/`numeric`. |
| Empty string / whitespace in state or key columns | A for state: closed. B for keys. | Enum check refuses `'paid '` and `''`. A text unique key treats `'bob'` and `'bob '` as different values (literal uniqueness). |
| Arrays / json columns | n/a | the spec language has none (`TYPE_SQL`). |
| Defaults that satisfy a check trivially | no finding | a default outside a check makes every client insert fail (fails closed); a default inside is the declared value. |
| Unexpected types from the client | no finding | PostgREST casts to the column type, and a bad cast is an error. Odd `sub` values were covered in round 12. |

## Overall class-A statement

Class-A families attacked from round 2 to round 13, each with fixes verified on the local harness:
1. App wall / cross-app isolation (registry, owned names, restrictive wall, roster, tripwire).
2. Row-level access lines (own, parent, group, block, participant), copy leaks, re-pointing.
3. Server-set columns (uid, created_at, copy, action_only, initial state).
4. Declared rules: transitions, limits, invariants, checks, unique.
5. Concurrency (serializable everywhere, fail-closed policies, deferred invariants).
6. Elevated-action exemptions (owner-role skips, the `by` marker).
7. Three-valued logic and empty values (NULL in checks, invariants, scope, roster).
8. This round: numeric domain (NaN/Infinity/overflow) and error side channels (unique, upsert, FK oracles).

Families I have **not** attacked, and why:
- **Cross-user interference without a read or write**: a member's child row with `onDelete: restrict` blocks the parent owner's delete; filling a shared cap; squatting a unique value. These are availability effects the spec declares. Not exercised.
- **Features not compiled yet** (`automations`, `schedules`, `realtime`, `files` throw `not_compiled_yet`). Each will be a new surface: Realtime authorises through RLS on replication, Storage has its own policies, schedules run without an acting member (the uid()-null exemption).
- **Resource exhaustion** (row counts per member outside declared limits, very long text where no `max` is declared). Not a class-A rule bypass. Not exercised.

With those exceptions I consider class A exhausted **to the extent a local-harness review can show**. Only a hosted-project test can settle the following, because the harness emulates them:
- Whether hosted PostgREST applies the role's `default_transaction_isolation`. If it does not, every write fails closed (R6-2 health check).
- How PostgREST retries 40001, and the request timeout (R6-3).
- That headers, `Prefer`, bulk RPC (`params=multiple-objects`, if the deployed version has it) and legacy per-claim GUCs never reach `app_builder.*` settings, and that one request is one function call (R10/R11 marker reasoning).
- The real Supabase JWT claim set (`sub`, `is_anonymous`, `email_confirmed_at`, the custom `app` claim) and auth hooks.
- The Supavisor pooler in transaction mode with `set_config(..., true)`.
- Statement timeouts and `max_rows`.
- How much of the error detail PostgREST returns to the client (affects R13-2 and every refusal message).
- `service_role` usage by the platform server.

## Not checked
- Hosted Supabase and real PostgREST (list above).
- The matrix, mutation and regression runs.
- Derived-view leakage with data present (the owner-only `daily_sales` returned 0 rows to a customer and permission denied to anon, but no sales existed).
- The cross-user interference shapes listed above.
- Dependency audit.

## Security checklist
- [x] No hardcoded secrets in scope
- [x] R12-1 / R12-2 closed on both targets; compare, required_if and `where` exercised at run time
- [ ] Declared numeric checks hold against NaN/Infinity: R13-1
- [ ] No cross-user read: R13-2 (existence bit via unique keys, LOW)
- [x] Cross-app: no finding
- [ ] Dependencies audited: not run
