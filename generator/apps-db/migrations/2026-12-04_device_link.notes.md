# 2026-12-04_device_link — threat table, assumptions, manual tests

Companion to `2026-12-04_device_link.sql`. Design: `docs/research/device-link-design.md`.
Status: **written, not applied, not executed anywhere.** No Postgres was available when it
was written, so the syntax has only been read, not parsed — run it first on a throwaway
Supabase project. Revised after the 2026-12-04 security review (H1, M1–M3, L2, L3, L6 applied;
L1, L4, L5 documented below).

## What the SQL guard actually reserves

`generator/lib/sql-guard.js` does **not** reserve the `app_builder_` prefix for tables or
functions. It reserves it only for **policy names** (`RESERVED_POLICY_PREFIX`, line ~592,
used for the generator's own scratch policy). What keeps model-written SQL away from these
objects is different:

- every statement must target a table named `<project prefix>__…` (`assertSafeGeneratedSql`,
  ~line 881). `app_builder_devices` contains no `__`, so no project prefix can ever match it;
- only `create table` / `enable rls` / `add column` / `create policy` / `create index` are
  allowed — no functions, grants, views, publication changes;
- foreign keys may point only at the project's own tables or `auth.users`; policy subqueries
  only at the project's own parent tables.

### Guard follow-up (not changed here)

Every table also defines a composite **row type** with its own name, and the guard checks type
names only for `__`. So model SQL like `create table proj_x__t (…, d app_builder_devices)` or
`alter table proj_x__t add column d app_builder_devices` passes the guard. No data leaks (the
column holds whatever the app user writes into it), but it creates a dependency: this file's
rollback then fails with 2BP01 (or, with CASCADE, drops the app's column), and later
`alter table … alter column … type` on these tables fails. Fix in the guard: in
`identifierViolation`, reject any non-policy-name identifier starting with `app_builder_`
("reserved for the platform"). Before any rollback, check:

```sql
select attrelid::regclass, attname from pg_attribute
 where atttypid in ('public.app_builder_devices'::regtype, 'public.app_builder_device_state'::regtype,
                    'public.app_builder_device_viewers'::regtype, 'public.app_builder_device_claim_attempts'::regtype)
   and not attisdropped;
```

Also: a slug like `app-builder-devices` is valid (`generator/lib/slug.js`), giving tables like
`app_builder_devices__x` — different names, harmless, but confusing. Consider rejecting slugs
starting with `app-builder`.

## Threat table (after the migration)

Roles: **anon** = request with only the public anon key (the same for every generated app).
**auth** = any signed-in user, including a free anonymous sign-in. **viewer** = an auth user
with a row in `app_builder_device_viewers` for that device. **key holder** = whoever has a
device key — which includes **anyone**, because anyone can sign up on the platform and provision
a device of their own. Per-device limits are therefore cost controls, not a trust boundary.

| # | Attempt | anon | auth (not viewer) | viewer | Why / bound |
|---|---|---|---|---|---|
| 1 | Read `app_builder_devices` (any column, incl. `key_hash`, `claim_code_hash`) | no | no | no | No privilege at all (revoke all, no grant, no policy). Not even a filtered read. |
| 2 | Read another device's state (REST/GraphQL select) | no (no privilege) | no (0 rows) | only own devices | SELECT granted to authenticated only; policy requires a viewer row with `user_id = auth.uid()`. |
| 3 | Subscribe via Realtime to another device's state | no (no SELECT privilege → subscription error) | no INSERT/UPDATE events | own devices only | Realtime applies SELECT privilege + RLS per subscriber. **Accepted exception:** DELETE events are not RLS-filtered — any auth subscriber of the table sees the primary key (`device_id`) of deleted state rows. Only when the platform deletes a device; a device id authorises nothing. Real fix (before many devices exist; changes `device.ts`): Realtime Broadcast on private channels — an AFTER INSERT/UPDATE trigger calling `realtime.broadcast_changes` to topic `device:<id>`, an RLS policy on `realtime.messages` checking `app_builder_device_viewers`, and removing the table from `supabase_realtime`. That also removes the per-subscriber RLS cost. |
| 4 | Read who else views a device | no | no | no — only own viewer rows | Policy `user_id = auth.uid()`. |
| 5 | Insert/update/delete any of the 4 tables directly | no | no | no | Privileges revoked **and** no write policy (two independent locks). Writes only via the three functions (push, claim, forget). |
| 6 | Write state of a device (own or another app's) | only with that device's key | same | same | `push` selects the device solely by `sha256(key)`. 256-bit keys: guessing is infeasible. `app_slug` plays no role, so "another app" is no different from "another device". |
| 7 | Brute-force a claim code | — (claim not executable by anon) | see "Row 7 in numbers" | — | 32-symbol alphabet, **13 symbols** → N = 32^13 = 2^65 ≈ 3.69 × 10^19. Expiry is mandatory (CHECK; platform issues ≤ 24 h). Throttle: 5 failures / 10 min / user. Viewer cap 20 bounds what one hit or leak can fan out to. |
| 8 | Enumerate devices | no | no | sees only own device ids | No read on `devices`; claim answers only ok/rejected (`device_full` only with a correct code); push answers identically for unknown, revoked and malformed keys. Function **names** are public (PostgREST OpenAPI); not a secret. |
| 9 | Exhaust the DB pushing with invalid keys | yes, possible | yes | yes | Cannot be throttled per device (there is no device). Each call: step-1 payload check (`jsonb_typeof`, `pg_column_size` — no text conversion), then one sha256 + one unique-index probe; **no write, no lock, no WAL**. Bounded only by what bounds any anon REST request: gateway/plan limits, PostgREST pool size, the anon role's `statement_timeout`. No worse than an anon `select` flood. If abused: per-IP edge rate limit on `/rest/v1/rpc/app_builder_device_push`. |
| 10 | Flood / tie up connections with a valid key (anyone can have one) | — | — | — | Lookup is lock-free; the row is then locked `FOR NO KEY UPDATE SKIP LOCKED`, so concurrent pushes are refused (`rate_limited`) instead of queuing pool connections; `lock_timeout = 2s` covers any other wait. ≤ 4 counted pushes/s, ≤ 200,000/UTC day, invalid payloads counted too. Locking a row does stamp it (xmax) and write a WAL lock record — only for valid keys. Worst case per device ≈ 200,000 × 2 KB ≈ 400 MB/day of payload, plus device-row updates, full-page images and Realtime egress × subscribers (≤ 20). **Platform follow-up:** cap devices per platform user in provisioning. |
| 11 | Unauthenticated CPU/memory amplification via payload | — | — | — | Before the key: only `jsonb_typeof` and `pg_column_size(p_payload) ≤ 16384` (binary size, no text output). The bound is 16384, not 4096, because a legitimate ≤ 2048-byte text payload of many small numbers is ~4× larger in jsonb binary form. Raising it keeps M1 closed: without a valid key nothing past the key check runs; with a valid key the jsonpath check rejects every number outside 1e-15 ≤ \|x\| ≤ 1e15 (whose text form can be ~125× to ~16,000× its input: `1e1000`) **before** `p_payload::text` runs, and an in-range numeric prints at most ~2 text bytes per stored byte. Worst remaining case: strings of control characters (1 byte stored, 6-byte `\u` escape printed) → ≤ ~100 KB of text, once per counted push, ≤ 4/s per device. Then the exact 2048-byte text bound. The request body itself is parsed by PostgREST before the function runs — bounded only by the gateway body limit (unverified). |
| 12 | Oversized payload / deep nesting | — | — | — | > 16384 bytes binary or > 2048 bytes text, or non-object → `invalid_payload`. Deep nesting within those bounds is accepted (Postgres's jsonb parser has a stack-depth guard and errors cleanly beyond it); rendering it is the app's concern. Numbers > 1e15 in magnitude (e.g. big integer ids) are rejected by design — devices must send them as strings. |
| 13 | Abuse SECURITY DEFINER via `search_path` | — | — | — | `set search_path = ''`; every relation, function **and type** schema-qualified (the temp schema is still searched first for relation/type names). No dynamic SQL; arguments used only as values. anon/auth cannot create temp objects anyway (no SQL path through PostgREST). |
| 14 | Abuse argument types / overloads | — | — | — | Signatures `(text, jsonb)` and `(text)`; no other overloads (model SQL cannot create functions). Over-long `p_key` (> 128) / `p_code` (> 64) rejected before hashing/regex. |
| 15 | Learn which push check failed without a valid key | — | — | — | Without a valid key the only answers are `invalid_payload` from step 1 (independent of the key) or `rejected`. `rate_limited` and step-4 `invalid_payload` require a valid, unrevoked key. No message contains an argument. |
| 16 | Use a correct code after hitting the throttle / reset the throttle with a known code | — | no | — | 6th attempt in a window is refused before the code is examined; successes neither count nor reset failures. Parallel claims by one user: `SKIP LOCKED` → `rate_limited`. |
| 17 | Keep access after the owner's "disconnect all" | — | no (if the platform follows the sequence below) | — | Claim reads the device row `FOR KEY SHARE`; the platform's transaction takes `FOR UPDATE`, rotates the code and deletes viewers. Either the claim waits and then sees the new hash (no match), or the platform waits for the claim and then deletes the new viewer row. |
| 18 | Call claim with the bare anon key | no | — | — | EXECUTE granted to authenticated only; also returns `not_signed_in` if `auth.uid()` is null. |
| 19 | Use `app_builder_device_forget` to remove someone else's link, or to learn whether a device exists | no (not executable) | no | no | Deletes only `device_id = p_device_id and user_id = auth.uid()`. Always `{"ok":true}` for a signed-in caller, whether a row existed or not, and whether the device exists or not. Malformed uuids are refused by PostgREST's cast for every value alike. Not throttled: it can only shed the caller's own row (which discarding the anonymous session achieves anyway). |
| 20 | Keep reading a revoked device | — | — | no (if the platform follows the revoke sequence) | The revoke transaction deletes the state row and all viewer rows together with setting `revoked_at`. Realtime subscribers then get only the DELETE event (PK only, row 3). |

### Row 7 in numbers (claim-code guessing)

N = 32^13 ≈ 3.69 × 10^19. A guess hits one of D live codes with probability D / N. With
mandatory expiry ≤ 24 h, **D = codes issued in the last 24 hours**, not every device ever made.

Anonymous users are free, so the per-user throttle (720 guesses/user/day) is not the real bound;
Supabase's anonymous sign-in rate limit is — assumed **30 / hour / IP** (unverified; possibly per
IPv6 address, which would make one /64 effectively unlimited).

- Without user cleanup, users accumulate: after T days one IP has 720·T users, guessing
  518,400·T per day.
- **With the cleanup job below** (idle anonymous users deleted after 30 days —
  failed guessers are idle), users per IP cap at 21,600 (failed guessers are idle within days), so the guess rate caps at
  ≈ 1.56 × 10^7 per IP per day, permanently.

| Attacker | Guesses/day | D = 100 | D = 10,000 |
|---|---|---|---|
| 1 IP, steady state | 1.56 × 10^7 | 4.2 × 10^-11 hits/day | 4.2 × 10^-9 hits/day |
| 10^5 IPs (proxy pool), steady state | 1.56 × 10^12 | 4.2 × 10^-6 /day (~650 years per hit) | 4.2 × 10^-4 /day (~6.5 years per hit) |

For comparison, the first draft (10 symbols, no expiry, no cleanup) gave ~21 days to a hit with
1,000 IPs and 10,000 codes. A hit gives read access to one device's latest value (at most 20
viewers), until the owner rotates and disconnects.

Remaining levers if needed: CAPTCHA on anonymous sign-ins, a lower anonymous sign-in limit,
shorter code lifetimes, alerting on `failures >= 5` counts. A platform-wide failure cap was
**not** added: it would let one attacker lock out every legitimate claim.

## Platform obligations (for the provisioning engineer)

**Hash contract**

- `key_hash = sha256(convert_to(<key text exactly as the device sends it>, 'UTF8'))`.
  Key = 32 random bytes, encoded (hex = 64 chars, base64url = 43 chars); `push` accepts 16–128
  characters.
- `claim_code_hash = sha256(convert_to(<13 chars, uppercase, no spaces/hyphens>, 'UTF8'))`,
  alphabet `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`, from a CSPRNG with rejection-free sampling
  (32 symbols = exactly 5 bits per symbol). Unique among non-null codes.
- Whenever `claim_code_hash` is set, set `claim_code_expires_at` to at most `now() + 24 hours`
  (the CHECK only requires non-null; the 24 h cap is the platform's).

**Rotate code and disconnect all — one transaction, in this order**

```sql
begin;
-- 1. Take the row lock first. FOR UPDATE conflicts with the claim's FOR KEY SHARE and with
--    push's FOR NO KEY UPDATE, so in-flight claims finish (or wait) before we proceed.
select id from public.app_builder_devices where id = $1 for update;
-- 2. Replace (or clear) the code. Clearing: set both columns to null.
update public.app_builder_devices
   set claim_code_hash = $2, claim_code_expires_at = now() + interval '24 hours'
 where id = $1;
-- 3. Remove every viewer.
delete from public.app_builder_device_viewers where device_id = $1;
commit;
```

**Revoke a device — one transaction, in this order** (the provisioning code does this)

```sql
begin;
select id from public.app_builder_devices where id = $1 for update;
update public.app_builder_devices
   set revoked_at = now(), claim_code_hash = null, claim_code_expires_at = null
 where id = $1;
delete from public.app_builder_device_state where device_id = $1;
delete from public.app_builder_device_viewers where device_id = $1;
commit;
```

Setting `revoked_at` alone stops pushes and claims but leaves existing viewers reading the last
value; deleting state and viewers in the same transaction ends that. (Deleting the device row
instead cascades to both and is also fine.)

Deleting viewers without rotating the code is not a disconnect: anyone who knew the code
re-claims immediately. Rotating the code alone keeps existing viewers. Rotating the device
**key**: `update … set key_hash = $2 where id = $1` (old key stops working at commit).

**Other obligations**

- Project deletion must `delete from public.app_builder_devices where app_slug = $1` (cascades
  to viewers and state). Slugs can be reused; a leftover device would be adopted by the next
  project with that slug.
- Cap devices per platform user (each device can generate ~400 MB/day of traffic).
- `device.ts` maps unknown errors to `'unknown'`; it should learn `device_full` (and
  `not_signed_in`) to show a useful message.

## Follow-ups (not in this migration)

1. **Cleanup job** (scheduled, e.g. daily, as owner): delete **idle** anonymous users, *including
   those that hold viewer rows* — a phone that has not signed in for 30 days is not watching its
   device, and its viewer row would otherwise hold one of the 20 slots forever (a reinstalled app
   gets a new anonymous user and has to claim again anyway). The cascade removes their viewer and
   `app_builder_device_claim_attempts` rows. Scope it to users this feature created if other apps
   use anonymous sign-in for their own data:
   ```sql
   delete from auth.users u
    where u.is_anonymous
      and coalesce(u.last_sign_in_at, u.created_at) < now() - interval '30 days'
      and (exists (select 1 from public.app_builder_device_claim_attempts a where a.user_id = u.id)
           or exists (select 1 from public.app_builder_device_viewers v where v.user_id = u.id));
   ```
   Caveat to verify: whether an active anonymous session's token refresh updates
   `last_sign_in_at` (or which column tracks activity — `auth.sessions.updated_at`/`refreshed_at`
   may be the right signal); otherwise an app open every day could still be deleted after 30
   days and would have to re-enter the code. Plus an alert on the number of rows with
   `failures >= 5`. (Deleting from `auth.users` directly vs. the Auth admin API: verify which
   Supabase recommends for the project.)
2. Guard: reserve `app_builder_` identifiers in model SQL (see "Guard follow-up").
3. Realtime Broadcast on private channels (threat row 3).
4. `project_id uuid` next to `app_slug` if the platform ever needs device ownership to survive
   slug reuse without relying on the deletion path.

## Rollback

Same statements as the comment at the top of the `.sql` file. First run the row-type check from
"Guard follow-up" (any hit makes the drops fail with 2BP01). Dropping a table also removes it from
`supabase_realtime` and drops its policies, indexes, constraints and incoming foreign keys.

```sql
begin;
drop function if exists public.app_builder_device_forget(uuid);
drop function if exists public.app_builder_device_claim(text);
drop function if exists public.app_builder_device_push(text, jsonb);
drop table if exists public.app_builder_device_claim_attempts;
drop table if exists public.app_builder_device_state;
drop table if exists public.app_builder_device_viewers;
drop table if exists public.app_builder_devices;
commit;
```

## Assumptions that could not be verified without a database

1. **Postgres ≥ 15** on the apps project. `sha256(bytea)` built in from PG 11,
   `gen_random_uuid()` from PG 13, jsonpath from PG 12. No pgcrypto.
2. **Role names** `anon`, `authenticated`, `service_role`; anonymous sign-in users get the
   `authenticated` role. Supabase default privileges grant ALL on new public tables and
   EXECUTE on new public functions to anon/authenticated (hence the explicit revokes).
3. **Migration role owns the tables, functions and the `supabase_realtime` publication**
   (normally `postgres`), so the definer functions bypass RLS as owner and `alter publication`
   is permitted. RLS is deliberately not forced.
4. **`auth.uid()` inside a SECURITY DEFINER function** returns the caller: it reads the
   per-request `request.jwt.claims` setting PostgREST sets, not `current_user`.
5. **Publication name** `supabase_realtime`, not FOR ALL TABLES (the DO block reports either
   case instead of failing).
6. **Realtime postgres_changes** enforces SELECT privilege + RLS per subscriber for
   INSERT/UPDATE, not for DELETE, and sends only the PK of the old row on RLS tables.
7. **PostgREST exposes `public`** and exposes a function to exactly the roles with EXECUTE.
   GET on a volatile RPC runs in a read-only transaction; it should fail at the first locking
   read or write for a valid key, and answer normally for an invalid one (no oracle). Device
   code must POST anyway — a GET puts the key into access logs.
8. **Anonymous sign-in** is enabled in the apps project's Auth settings, its rate limit is
   ~30/hour/IP, and whether it counts per IPv6 address or per prefix.
9. **Gateway request-body size limit** (bounds what PostgREST parses before step 1).
10. **Numeric exponent limit** in jsonb input on the target version (sets the amplification
    factor the step-4 number check removes: ~125× to ~16,000×).
11. `lock_timeout` set via the function's `SET` clause applies to all lock waits inside it
    (row locks and the unique-index wait in `insert … on conflict`); `statement_timeout` for
    anon/authenticated (~3 s / ~8 s) applies to RPCs through PostgREST.
12. Under READ COMMITTED, `SELECT … FOR KEY SHARE` that waits on a concurrent `FOR UPDATE`
    re-evaluates its WHERE clause against the committed new row version (EvalPlanQual).

## Manual test script (after applying; placeholders only)

Run the psql parts as the owner (SQL editor or `psql` as `postgres`) on a **test** project.
`<TEST_KEY>` is a made-up 64-hex-char string. `<USER_A>`, `<USER_B>` are ids of anonymous users
created through the API (section D). Test code: `ABCDEFGH23456` (13 symbols).

### A. Catalog checks (rows 1, 5, 13, 14, 18)

```sql
-- privileges: expect only SELECT for authenticated on viewers and state
select table_name, grantee, privilege_type
  from information_schema.role_table_grants
 where table_schema = 'public' and table_name like 'app_builder_device%'
   and grantee in ('anon', 'authenticated', 'PUBLIC')
 order by 1, 2, 3;

select relname, relrowsecurity, relforcerowsecurity, relreplident
  from pg_class where relname like 'app_builder_device%' and relkind = 'r';
-- expect relrowsecurity = t, relforcerowsecurity = f, relreplident = 'd'

select proname, prosecdef, proconfig, pg_get_function_identity_arguments(oid), proacl
  from pg_proc where proname like 'app_builder_device_%';
-- expect 3 rows (push, claim, forget), prosecdef = t, proconfig = {search_path="",lock_timeout=2s}

select has_function_privilege('anon', 'public.app_builder_device_push(text, jsonb)', 'execute')  as anon_push,   -- t
       has_function_privilege('anon', 'public.app_builder_device_claim(text)', 'execute')        as anon_claim,  -- f
       has_function_privilege('authenticated', 'public.app_builder_device_claim(text)', 'execute') as auth_claim, -- t
       has_function_privilege('anon', 'public.app_builder_device_forget(uuid)', 'execute')       as anon_forget, -- f
       has_function_privilege('authenticated', 'public.app_builder_device_forget(uuid)', 'execute') as auth_forget; -- t

select * from pg_publication_tables where pubname = 'supabase_realtime' and tablename like 'app_builder%';
-- expect exactly one row: app_builder_device_state

-- re-run the whole migration file: must succeed with no changes (idempotency)
```

### B. Fixture and constraint (as owner)

```sql
-- a code without an expiry must be refused
insert into public.app_builder_devices (app_slug, key_hash, claim_code_hash)
values ('test-app', sha256('x'::bytea), sha256(convert_to('ABCDEFGH23456', 'UTF8')));
-- ERROR violates check constraint "app_builder_devices_code_expires"

insert into public.app_builder_devices (app_slug, label, key_hash, claim_code_hash, claim_code_expires_at)
values ('test-app', 'test',
        sha256(convert_to('<TEST_KEY>', 'UTF8')),
        sha256(convert_to('ABCDEFGH23456', 'UTF8')),
        now() + interval '24 hours')
returning id;   -- note as <DEVICE_ID>
```

### C. Role simulation in psql

Each block in its own transaction so `set local` resets.

```sql
-- anon: everything denied except push (rows 1, 2, 18)
begin; set local role anon;
select * from public.app_builder_devices;              -- ERROR permission denied
select * from public.app_builder_device_state;         -- ERROR permission denied
select public.app_builder_device_claim('ABCDEFGH23456'); -- ERROR permission denied for function
rollback;

-- push ordering (rows 11, 12, 15)
begin; set local role anon;
select public.app_builder_device_push('<TEST_KEY>', '[1,2]');                          -- invalid_payload (step 1)
select public.app_builder_device_push('wrong-key-wrong-key', '[1,2]');                  -- invalid_payload (step 1, key-independent)
select public.app_builder_device_push('wrong-key-wrong-key', jsonb_build_object('x', repeat('a', 20000))); -- invalid_payload (step 1, >16384)
select public.app_builder_device_push('wrong-key-wrong-key', jsonb_build_object('x', repeat('a', 3000))); -- rejected (passes step 1, key fails)
select public.app_builder_device_push('wrong-key-wrong-key', '{"a":1e300}');            -- rejected (number check is after the key)
select public.app_builder_device_push('short', '{"s":"normal"}');                       -- rejected
commit;
-- wait > 1 s between the following blocks so per-second counts start fresh
begin; set local role anon;
select public.app_builder_device_push('<TEST_KEY>', jsonb_build_object('x', repeat('a', 3000))); -- invalid_payload (step 4, >2048 text)
rollback;
begin; set local role anon;
select public.app_builder_device_push('<TEST_KEY>', '{"a":1e300}');                     -- invalid_payload (step 4, number)
rollback;
begin; set local role anon;
select public.app_builder_device_push('<TEST_KEY>', '{"s":"normal","c":0.969}');        -- ok
commit;

-- many small numbers: <= 2048 bytes of text but > 4096 bytes binary -> must be accepted
-- (check sizes first: expect octet_length <= 2048 and pg_column_size > 4096)
select octet_length(p::text), pg_column_size(p)
  from (select jsonb_build_object('a', (select jsonb_agg(1) from generate_series(1, 600))) as p) x;
begin; set local role anon;
select public.app_builder_device_push('<TEST_KEY>', jsonb_build_object('a', (select jsonb_agg(1) from generate_series(1, 600)))); -- ok
commit;

-- per-second limit: one statement, six calls in one second -> 4x ok, then rate_limited
-- (if a second boundary falls mid-run, rerun)
select public.app_builder_device_push('<TEST_KEY>', '{"n":1}') from generate_series(1, 6);

-- invalid payloads count: 4 invalid then 1 valid in one second -> last is rate_limited
select public.app_builder_device_push('<TEST_KEY>', p)
  from (values ('{"a":1e300}'::jsonb), ('{"a":1e300}'), ('{"a":1e300}'), ('{"a":1e300}'), ('{"ok":1}')) v(p);

-- daily limit
update public.app_builder_devices set push_day = (now() at time zone 'UTC')::date, push_day_count = 200000
 where id = '<DEVICE_ID>';
begin; set local role anon; select public.app_builder_device_push('<TEST_KEY>', '{"n":2}'); rollback; -- rate_limited

-- revoked device -> rejected; then restore
update public.app_builder_devices set revoked_at = now() where id = '<DEVICE_ID>';
begin; set local role anon; select public.app_builder_device_push('<TEST_KEY>', '{"n":3}'); rollback; -- rejected
update public.app_builder_devices set revoked_at = null, push_day_count = 0 where id = '<DEVICE_ID>';

-- user A: 5 wrong guesses, then the RIGHT code is refused (rows 7, 16)
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"<USER_A>","role":"authenticated"}';
select public.app_builder_device_claim('2222222222222') from generate_series(1, 5);  -- 5x rejected
select public.app_builder_device_claim('abcd-efgh 2345-6');                            -- rate_limited
select public.app_builder_device_claim('ABCDEFGH23');                                  -- (old 10-symbol form) also rate_limited now
select count(*) from public.app_builder_device_state;                                  -- 0
select * from public.app_builder_devices;                                              -- ERROR permission denied
insert into public.app_builder_device_viewers values ('<DEVICE_ID>', '<USER_A>');      -- ERROR permission denied
commit;

-- user B: normalised code works, idempotent, then sees the state (rows 2, 4, 5)
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"<USER_B>","role":"authenticated"}';
select public.app_builder_device_claim('abcd-efgh 2345-6'); -- ok, device_id = <DEVICE_ID>
select public.app_builder_device_claim('ABCDEFGH23456');    -- ok again, no duplicate row
select * from public.app_builder_device_state;              -- 1 row
select * from public.app_builder_device_viewers;            -- 1 row, user_id = <USER_B>
update public.app_builder_device_state set payload = '{}';  -- ERROR permission denied
commit;

-- forget (row 19): user A (not a viewer) forgets -> ok, B's row untouched; B forgets -> ok, row gone;
-- a random uuid -> ok; no session -> not_signed_in; anon -> permission denied
begin; set local role authenticated;
set local request.jwt.claims = '{"sub":"<USER_A>","role":"authenticated"}';
select public.app_builder_device_forget('<DEVICE_ID>');                     -- {"ok":true}
select public.app_builder_device_forget(gen_random_uuid());                 -- {"ok":true}
commit;
select count(*) from public.app_builder_device_viewers where device_id = '<DEVICE_ID>';  -- still 1 (B)
begin; set local role authenticated;
set local request.jwt.claims = '{"sub":"<USER_B>","role":"authenticated"}';
select public.app_builder_device_forget('<DEVICE_ID>');                     -- {"ok":true}
select count(*) from public.app_builder_device_state;                       -- 0 (no longer a viewer)
select public.app_builder_device_forget('<DEVICE_ID>');                     -- {"ok":true} again
rollback;   -- keep B as a viewer for the tests below
begin; set local role authenticated; set local request.jwt.claims = '{}';
select public.app_builder_device_forget('<DEVICE_ID>');                     -- not_signed_in
rollback;
begin; set local role anon; select public.app_builder_device_forget('<DEVICE_ID>'); rollback; -- ERROR permission denied

-- expired code -> rejected (as owner, expire it; then claim as a fresh user <USER_C>)
update public.app_builder_devices set claim_code_expires_at = now() - interval '1 second' where id = '<DEVICE_ID>';
begin; set local role authenticated;
set local request.jwt.claims = '{"sub":"<USER_C>","role":"authenticated"}';
select public.app_builder_device_claim('ABCDEFGH23456');    -- rejected
rollback;
update public.app_builder_devices set claim_code_expires_at = now() + interval '24 hours' where id = '<DEVICE_ID>';

-- no session
begin; set local role authenticated; set local request.jwt.claims = '{}';
select public.app_builder_device_claim('ABCDEFGH23456');    -- not_signed_in
rollback;

-- throttle window reset (as owner): age user A's window, then A may try again
update public.app_builder_device_claim_attempts set window_started_at = now() - interval '11 minutes'
 where user_id = '<USER_A>';
```

**Viewer cap (rows 7, 19):** create 21 anonymous users (section D, loop), claim the code with each
(curl or `set local request.jwt.claims` per user). Users 1–20 → ok (B counts as one), the
21st → `device_full`; re-claiming by an existing viewer → still ok. Then one viewer calls
`app_builder_device_forget('<DEVICE_ID>')` and the 21st user's claim → ok.

**Revoke (row 20):** run the revoke sequence from "Platform obligations" as owner, then: push with
`<TEST_KEY>` → `rejected`; claim → `rejected`; `select count(*)` from state and viewers for the
device → 0 and 0; a Realtime subscriber (section D) receives one DELETE (PK only) and nothing after.

**Concurrency (rows 10, 16, 17)** — two psql sessions, S1 and S2:

```sql
-- push skips a locked row instead of waiting
-- S1 (owner):  begin; select id from public.app_builder_devices where id = '<DEVICE_ID>' for no key update;
-- S2 (anon):   select public.app_builder_device_push('<TEST_KEY>', '{"n":4}');   -- rate_limited, immediately
-- S1:          rollback;

-- parallel claims by one user
-- S1 (as <USER_A>, authenticated): begin; select ... from public.app_builder_device_claim_attempts where user_id = '<USER_A>' for update;  (as owner)
-- S2 (as <USER_A>): select public.app_builder_device_claim('ABCDEFGH23456');      -- rate_limited, immediately
-- S1: rollback;

-- claim vs rotate-and-disconnect
-- S1 (owner): begin; select id from public.app_builder_devices where id = '<DEVICE_ID>' for update;
--             update public.app_builder_devices set claim_code_hash = sha256(convert_to('ZZZZZZZZZZZZZ','UTF8')),
--                    claim_code_expires_at = now() + interval '24 hours' where id = '<DEVICE_ID>';
--             delete from public.app_builder_device_viewers where device_id = '<DEVICE_ID>';
-- S2 (as a fresh user, authenticated): select public.app_builder_device_claim('ABCDEFGH23456');  -- blocks
-- S1 within 2 s: commit;
-- S2: returns rejected (old code no longer matches). If S1 waits > 2 s, S2 gets a lock_timeout
--     error instead — also no access. Then: select count(*) from app_builder_device_viewers
--     where device_id = '<DEVICE_ID>'  -> 0.
-- Reverse order: S2 claims first inside an open transaction (begin; select claim(...);), S1's
-- FOR UPDATE blocks; S2 commit; S1 continues and its delete removes S2's viewer row -> 0.

-- push and claim do not block each other
-- S1 (owner): begin; select id from public.app_builder_devices where id = '<DEVICE_ID>' for key share;
-- S2 (anon):  push with <TEST_KEY>  -> ok (not rate_limited)
-- S1: rollback;
```

### D. Over the real API (rows 2, 3, 5, 9, 11) — shapes only

```sh
# placeholders: $APPS_URL (https://<ref>.supabase.co), $ANON_KEY, $TEST_KEY
# With legacy JWT anon keys send it as both apikey and Bearer; new publishable keys go only in apikey.

# anonymous sign-in -> access_token for a fresh user (repeat per user)
curl -sS -X POST "$APPS_URL/auth/v1/signup" -H "apikey: $ANON_KEY" -H "Content-Type: application/json" -d '{}'

# device push
curl -sS -X POST "$APPS_URL/rest/v1/rpc/app_builder_device_push" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ANON_KEY" -H "Content-Type: application/json" \
  -d '{"p_key":"'"$TEST_KEY"'","p_payload":{"status":"normal","confidence":0.97}}'
# -> {"ok":true}; wrong key -> {"ok":false,"error":"rejected"}

# claim as a user
curl -sS -X POST "$APPS_URL/rest/v1/rpc/app_builder_device_claim" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $USER_TOKEN" -H "Content-Type: application/json" \
  -d '{"p_code":"ABCD-EFGH-2345-6"}'

# forget (own viewer row only; always {"ok":true} when signed in)
curl -sS -X POST "$APPS_URL/rest/v1/rpc/app_builder_device_forget" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $USER_TOKEN" -H "Content-Type: application/json" \
  -d '{"p_device_id":"<DEVICE_ID>"}'

# direct table access must fail / be empty
curl -sS "$APPS_URL/rest/v1/app_builder_devices?select=*" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $USER_TOKEN"        # permission denied
curl -sS "$APPS_URL/rest/v1/app_builder_device_state?select=*" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $NONVIEWER_TOKEN" # []
curl -sS -X POST "$APPS_URL/rest/v1/app_builder_device_state" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $USER_TOKEN" \
  -H "Content-Type: application/json" -d '{"device_id":"<DEVICE_ID>","payload":{},"updated_at":"2026-01-01T00:00:00Z"}'           # permission denied

# GET on the RPC: a valid key must not write (read-only transaction error); an invalid key answers "rejected"
curl -sS "$APPS_URL/rest/v1/rpc/app_builder_device_push?p_key=<placeholder>&p_payload=%7B%7D" -H "apikey: $ANON_KEY"
```

Realtime (row 3): run two supabase-js clients, one signed in as the viewer (user B), one as a
non-viewer (user A), each subscribing to
`postgres_changes { event: '*', schema: 'public', table: 'app_builder_device_state', filter: 'device_id=eq.<DEVICE_ID>' }`;
then push with curl. Expect: B receives UPDATE with the payload; A receives nothing. Repeat
A **without** the filter — still nothing. A client using only the anon key (no session) should
get a subscription error. Then delete the device as owner and confirm the DELETE event (PK
only) reaches A — the one documented, accepted leak.
