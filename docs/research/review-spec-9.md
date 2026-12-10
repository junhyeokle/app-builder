# Security review, data spec round 9 (class A only: R8-A1 and owner-role skips)

> **기록 문서 (2026-12-11 표시)** — 데이터 양식 보안 검토 라운드 기록이다. 지적 사항은 다음 라운드 문서에서 다뤘다. 개별 항목의 현재 상태는 확인 안 됨.

Date: 2026-12-09. Reviewer: security-reviewer (independent of the fix author).
Scope: `generator/lib/data-spec/compile.js` (BI/BU templates at lines 328-404, invariant triggers 407-438), `generator/lib/data-spec/validate.js` (`copy_column_written`, line 562), `generator/lib/data-spec/action-validator.js` (B3 alias scoping), both targets.
Method: local Docker harness only (throwaway `zz-wall-*` containers removed after each run; `contract-xray-db-1` untouched), foreground, no hosted DB, no paid calls, no `.env`, no source edits. Author's rule table treated as a claim.
Class B (B1, B2, B4, B5, B6) not re-reported, per instruction.

Scripts and output:
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-9/r9.js` + `r9-out.txt`
- `/private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/review-spec-8/r8c.js` (B3 re-run)

## Verdict (class A)

**REJECT: 3 class A findings.** R8-A1 is **closed**. The new findings come from the owner-role skips. Each lets a member, through an action that validates, break a rule the spec declares, and the action's `who`/guard does not account for it.

| ID | Severity | Declared rule broken | Skip that allows it |
|---|---|---|---|
| R9-1 | HIGH | `serverSet: uid` (the row's owner is the caller): a member creates rows in another member's name and uses up that member's limit (cross-user write) | uid reset on insert skipped for the owner role (`compile.js:335`, `coalesce(new.owner, uid())`) |
| R9-2 | MEDIUM | `transitions` (who may move a state, and from where) | transitions skipped for the owner role (`compile.js:396`, early return before `trans`) |
| R9-3 | MEDIUM | `limits` (max N per period per owner) | created_at forcing skipped for the owner role (`compile.js:331`); the limit records `new.created_at` (`compile.js:349`) |

Cross-app: no finding. Concurrency: unchanged (serial policies and guards hold; r9 `verify_app` clean on every app).

## 1. R8-A1: closed (shared and dedicated)

Cafe with its invariant kept, plus `change_item`, `upsert_item` and an owner-only `reprice_and_move` action:

| Path | Shared | Dedicated |
|---|---|---|
| INSERT as owner role with `unit_price = 0` (latte) | 5000 (overwritten) | 5000 |
| UPDATE via `change_item` water -> latte (the r8b exploit) | unit_price 5000 | 5000 |
| Raw owner-role `update ... set unit_price = 0` (validator bypassed) | stays 5000 (refreshed because the copy column changed) | 5000 |
| ON CONFLICT DO UPDATE re-points latte -> cake | 7000 | 7000 |
| One statement: CTE reprices water to 9999 and moves the item onto it | 9999 (the copy reads the source as written in the same statement) | 9999 |
| `confirm_order` afterwards | 234980 = 7x5000 + 20x9999 (invariant holds on correct prices) | same |
| Action re-points a copy's via to another user's row (lockbox note -> Alice's secret) | `source_not_readable`, pin unchanged | same |
| Copy-of-copy middle row re-pointed (bazaar `move_chat`) | `chats.seller` refreshed to the new listing's seller | same |
| Validator: action assigns a copy column | `copy_column_written` | n/a |

B3 (alias named like the target) is also fixed: `alias cfz__orders` now resolves to `order_items.unit_price` and is refused like alias `x`.

Record only, not a finding: copies are snapshots taken when the via changes. `ratings.ratee` (a copy of `chats.seller`) does not follow when the chat is later re-pointed. This matches how a copy already behaves when its source row changes. I did not create a rating to observe this directly.

## 2. Owner-role (elevated action) skips, checked independently

What the compiled triggers do for `current_user = app_<app>_owner`:

| Rule | BI | BU | Deferred / other | Author's table |
|---|---|---|---|---|
| copy | enforced (BI always copies) | enforced (owner branch) | – | matches |
| now / now_on_update | enforced | enforced | – | matches |
| limits (`trg_lim`, definer, who-based) | runs for the owner role too | – | – | matches, but see R9-3: it trusts `new.created_at` |
| checks, required, unique, FK | DB constraints | DB constraints | – | matches |
| invariants | – | – | deferred definer triggers, no owner branch | matches |
| serial policies | do not apply (owner bypasses RLS) | – | action guard asserts `is_serializable` | matches (the guard covers it) |
| field list (`v_allowed`) | – | skipped | – | on purpose |
| transitions | default state reset skipped | skipped | – | on purpose -> **R9-2** |
| uid reset | `coalesce(new.x, uid())` | (uid columns are not in `writable`, but the owner branch returns before the field check) | – | on purpose -> **R9-1** |
| action_only reset | skipped | – | – | on purpose; no declared rule broken (what an action writes there is class B) |
| created_at forcing | skipped | (owner may also update created_at) | – | on purpose -> **R9-3** |
| **access lines (RLS)** | skipped (owner bypasses RLS) | skipped | – | **not in the author's table.** This is what "elevated" means, so it is not counted as a finding. The action guard has to restate any member rule it relies on, and that is class B. |
| BD trigger | none exists | – | – | – |

### R9-1. A uid column filled from an argument: rows in another member's name (HIGH)
- **Category:** A01 Broken Access Control (cross-user write), class A.
- **Location:** `compile.js:335` (`if owner then new.x := coalesce(new.x, app_builder.uid())`); the validator accepts a `user` argument assigned to a `serverSet: uid` column.
- **Proof (r9, both targets):** bazaar plus `post_as(p_title, p_user)`, which inserts a listing with `seller = p_user`, `who: member`, VALID. Member s1 calls it 3 times with s2's id: 3 listings with `seller = s2`. Then s2's own first listing of the day is refused: `limit_reached`. s1 published in s2's name and used up s2's quota. RLS no longer stops s1 from acting as s2 once the row is s2's.
- **Why A:** the spec declares that seller is the caller. The action's `who: member` says nothing about acting for others.
- **Remediation:** in the validator, refuse an action that assigns a `serverSet: uid` column from anything other than `app_builder.uid()` or a bare column of a row the statement reads. `add_stamp` (`o.customer`) stays valid. A row that the argument itself selects stays class B (guard logic).
  ```js
  // validate.js, next to copy_column_written
  an.flows.forEach((f) => { const c = colOf(f.dst.table, f.dst.column);
    if (c && isObj(c.serverSet) && c.serverSet.kind === 'uid' && f.srcs.length === 0 && !isUidCall(f))   // value built from arguments/literals only
      err(`${p}.body`, 'uid_column_from_argument', `the action sets ${key(f.dst)} (the row's owner) from an argument: use app_builder.uid() or a column of a row it reads`); });
  ```
  (`f.srcs` is empty for an argument, a literal and for `app_builder.uid()`. The check has to tell `uid()` apart from arguments; `analyseWrites` can return a flag for it.)

### R9-2. Transitions not applied to action writes: a member jumps states (MEDIUM)
- **Category:** A01 / A04, class A.
- **Location:** `compile.js:396`: the owner branch returns before the `trans` checks. The validator accepts an action that sets a governed column from an argument.
- **Proof (both targets):** cafe plus `set_status(p_order, p_status)`, `who: member`, guard `customer = uid()`, VALID. A customer moves their own order 접수 -> 픽업 (picked up). The spec only allows 준비완료 -> 픽업, and only for owner/staff. Stamps (`add_stamp`) and `daily_sales` (sum of 픽업 orders) both read this state.
- **Remediation (either):**
  - Validator: an action may assign a governed column only a literal that is the `to` of a declared transition. The statement's WHERE must pin `old` to that transition's `from`.
  - Runtime: in the owner branch, refuse an `(old, new)` pair that matches no declared transition, ignoring `who` (the action's `who` is its permission).
  ```sql
  if current_user = 'app_x_owner'::name then
    if new.status is distinct from old.status and not ((old.status, new.status) in (('확정','만드는중'), ('접수','거절'), ...)) then
      raise exception using errcode = 'P0001', message = 'transition_not_allowed';
    end if;
    ...
  ```
  Note: cafe `confirm_order` (접수 -> 확정) is not a declared transition today. The runtime option would need the spec to declare it, for example with who `nobody`/actions only.

### R9-3. The limit counts a created_at the action chose: unlimited posts (MEDIUM)
- **Category:** A04, class A (a declared limit is bypassed).
- **Location:** `compile.js:331` (owner keeps its own created_at) and `compile.js:349` (`count(... at >= now() - 1 day)` then `record(new.owner, new.created_at)`).
- **Proof (both targets):** bazaar (limit 3/day) plus `post_backdated(p_title)`, which inserts with `created_at = now() - make_interval(0,0,0,2)`, `who: member`, VALID. A fresh member calls it 6 times (all accepted; the log records times 2 days old), then 3 direct inserts are accepted and the 4th is refused. That makes 9 listings in one day. `post_dated(p_title, p_at)` with a client timestamp also validates. A plausible real version is a "backdate entry" or "import" action in a diary or ledger app.
- **Remediation:** the log time must not come from the row.
  ```sql
  -- BAD
  perform x.rec_listings(new.seller, new.created_at);
  -- GOOD
  perform x.rec_listings(new.seller, pg_catalog.now());
  ```
  In addition, consider forcing `created_at := now()` on insert for the owner role too, or refusing `created_at` in action writes. Ordering and every "since" rule rely on it.

## Not checked
- Real PostgREST and hosted Supabase (R6-3 unchanged).
- Matrix and mutation runs (not re-run); `verify_app` checked only on the r9 apps.
- The `ratings.ratee` copy-of-copy behaviour after a re-point (the rating row itself was not created).
- Group/block (`member`/`notBlocked`) rules under elevated actions, beyond the general RLS note.
- Non-elevated (invoker) actions: these run under RLS and the client branch, so they were not attacked again.
- Dependency audit.

## Security checklist
- [x] No hardcoded secrets in scope
- [ ] Declared server rules enforced on every write path: R9-1, R9-2, R9-3
- [x] Copy columns (R8-A1) enforced on INSERT, UPDATE, ON CONFLICT, CTE, re-point, both targets
- [ ] Cross-user write: R9-1
- [x] Cross-app: no finding
- [x] Concurrency: serial policies and guards hold
- [ ] Dependencies audited: not run
