-- NOT APPLIED to any database. Apply by hand to the GENERATED-APPS Supabase
-- project (the one every generated app shares), not the platform project.
-- Review first: docs/research/device-link-design.md and
-- generator/apps-db/migrations/2026-12-04_device_link.notes.md (threat table,
-- unverified assumptions, manual test script). Revised after the security
-- review of 2026-12-04 (H1, M1-M3, L2, L3, L6). Safe to run more than once.
--
-- Purpose: "device link". A device (ESP32 etc.) pushes its latest value with a
-- per-device secret key; an app user signs in (Supabase anonymous sign-in),
-- types the device's connection code once, and from then on reads - and
-- receives over Realtime - only the latest value of the devices they claimed.
-- Only the latest value is stored; there is no history table.
--
-- Threat model in one line: anon and authenticated are reachable by anyone
-- holding the public anon key of ANY generated app, an anonymous sign-in
-- costs nothing, and anyone can sign up on the platform and get a valid
-- device key for a device of their own. So these roles get no direct write
-- on any table here, never see a key or code hash, and can read only rows
-- tied to auth.uid() through app_builder_device_viewers; per-device limits
-- are not a trust boundary. All writes go through the three SECURITY DEFINER
-- functions below, which touch only fixed, schema-qualified tables, use their
-- arguments only as values, and never wait long for a lock. Devices are
-- provisioned (key and code hashes written, codes reissued, viewers removed)
-- by the platform over a direct privileged connection; no provisioning
-- function exists on purpose.
--
-- Postgres version: assumes 15 or later (Supabase's current majors). Uses only
-- built-ins: sha256(bytea) (PG 11+), gen_random_uuid() (PG 13+), jsonpath
-- (PG 12+). No pgcrypto.
--
-- Hash contract shared with the platform's provisioning code:
--   key_hash        = sha256(convert_to(<device key exactly as the device
--                     sends it in p_key>, 'UTF8'))
--   claim_code_hash = sha256(convert_to(<the 13-character code, uppercase,
--                     no spaces or hyphens>, 'UTF8'))
--   Code alphabet (32 symbols, 5 bits each, 65 bits per code):
--     23456789ABCDEFGHJKLMNPQRSTUVWXYZ   (no 0, 1, I, O)
--   Every code MUST have an expiry (enforced by a CHECK); the platform issues
--   codes valid for at most 24 hours (a CHECK cannot use now(), so the 24 h
--   cap is the platform's job) and reissues on demand.
--
-- To undo (exact statements; dropping a table also removes it from the
-- supabase_realtime publication and drops its policies, indexes, constraints
-- and the foreign keys pointing at it). First make sure no generated app's
-- column uses one of these tables' row types (see the notes, "guard
-- follow-up"), or the drops fail with 2BP01:
--   begin;
--   drop function if exists public.app_builder_device_forget(uuid);
--   drop function if exists public.app_builder_device_claim(text);
--   drop function if exists public.app_builder_device_push(text, jsonb);
--   drop table if exists public.app_builder_device_claim_attempts;
--   drop table if exists public.app_builder_device_state;
--   drop table if exists public.app_builder_device_viewers;
--   drop table if exists public.app_builder_devices;
--   commit;

begin;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

-- One row per device. Holds secrets (as digests) and rate-limit counters, so
-- anon/authenticated get NO privilege on it at all - not even column-level
-- SELECT. Chosen over (a) column-level grants, because a later
-- "grant select on ... to authenticated" (or a Supabase default-privilege
-- re-grant) silently re-exposes every column including key_hash, and (b) a
-- security-barrier view, because a view runs with its owner's rights and
-- would need its own RLS-equivalent filter to stay safe. The app does not
-- need anything from this row: the device id comes from the claim result /
-- app_builder_device_viewers, and "last seen" is app_builder_device_state.
-- updated_at. If labels are ever needed in the app, return them from an RPC.
create table if not exists public.app_builder_devices (
  id uuid primary key default gen_random_uuid(),
  -- Which generated app the device belongs to. Platform bookkeeping only: the
  -- key, not the slug, decides which device a push writes to. A slug is not a
  -- permanent identity (a deleted project's slug can be reused), so the
  -- platform's project-deletion path MUST delete the project's device rows
  -- (which cascades to viewers and state); otherwise a new project with the
  -- same slug would see, and could reissue codes for, the old device. Same
  -- shape as generator/lib/slug.js.
  app_slug text not null
    check (char_length(app_slug) <= 40 and app_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  label text check (label is null or char_length(label) <= 100),
  -- sha256 of the device key. Keys are 32 random bytes from the platform's
  -- CSPRNG (256 bits of entropy), so an unsalted digest cannot be reversed by
  -- guessing; a salt or slow hash only matters for low-entropy secrets.
  -- Unique: one key identifies exactly one device.
  key_hash bytea not null unique check (octet_length(key_hash) = 32),
  -- sha256 of the normalised connection code (65 bits). Never readable by
  -- anon/authenticated; the online guessing bound is the claim throttle,
  -- the mandatory expiry and the code length. Null = no code issued
  -- (claiming disabled).
  claim_code_hash bytea check (claim_code_hash is null or octet_length(claim_code_hash) = 32),
  -- Required whenever a code exists (constraint below). Bounds the number of
  -- live codes an attacker can hit; see the notes for the arithmetic.
  claim_code_expires_at timestamptz,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  -- A revoked device's pushes and claims are rejected. The platform's revoke
  -- transaction also deletes the device's state row and viewer rows (see the
  -- notes), so nobody keeps reading the last value.
  revoked_at timestamptz,
  -- Rate limiting, maintained only by app_builder_device_push under a row
  -- lock: push attempts with a valid key counted in the calendar second of
  -- last_push_at, and on push_day (UTC). Attempts refused by the limit itself
  -- are not counted; attempts with an invalid payload are.
  last_push_at timestamptz,
  push_second_count integer not null default 0 check (push_second_count >= 0),
  push_day date,
  push_day_count integer not null default 0 check (push_day_count >= 0),
  constraint app_builder_devices_code_expires
    check (claim_code_hash is null or claim_code_expires_at is not null)
);

-- Two devices must not share a code: the claim would match one arbitrarily.
create unique index if not exists app_builder_devices_claim_code_hash_key
  on public.app_builder_devices (claim_code_hash)
  where claim_code_hash is not null;
create index if not exists app_builder_devices_app_slug_idx
  on public.app_builder_devices (app_slug);

-- Who may read which device. Rows are written only by
-- app_builder_device_claim (at most 20 per device); removed one at a time by
-- app_builder_device_forget (the caller's own row only), and all at once by
-- the platform's "rotate code and disconnect all" and revoke (sequences in
-- the notes). Both
-- foreign keys cascade: deleting a device or an (anonymous) user removes the
-- link.
create table if not exists public.app_builder_device_viewers (
  device_id uuid not null references public.app_builder_devices (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (device_id, user_id)
);
-- The select policy filters on user_id; the primary key leads with device_id.
create index if not exists app_builder_device_viewers_user_id_idx
  on public.app_builder_device_viewers (user_id);

-- The latest value of each device. updated_at is the SERVER time of the
-- accepted push (never a device-supplied time), which the app uses for
-- "no update for 15 s".
create table if not exists public.app_builder_device_state (
  device_id uuid primary key references public.app_builder_devices (id) on delete cascade,
  payload jsonb not null,
  updated_at timestamptz not null
);

-- Claim throttling, one row per user. A separate table because the throttle
-- is per caller, not per device (a guesser does not know which device it is
-- aiming at), and auth.users is Supabase's table, not ours. Fixed 10-minute
-- window starting at the first attempt after the previous window ended.
-- Rows go away with the user (cascade); stale anonymous users are to be
-- removed by a cleanup job (follow-up, see the notes).
create table if not exists public.app_builder_device_claim_attempts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  window_started_at timestamptz not null,
  failures integer not null default 0 check (failures >= 0)
);

-- Re-runs over an earlier draft: "create table if not exists" leaves an
-- existing table as it is, and plpgsql bodies are resolved only when called,
-- so a stale table would make the functions fail at call time instead of
-- here. Add the expiry constraint if it is missing (fails, as it should, if
-- an existing row has a code without an expiry), then insist on the columns
-- the functions use.
do $shape$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
     where conname = 'app_builder_devices_code_expires'
       and conrelid = 'public.app_builder_devices'::pg_catalog.regclass
  ) then
    alter table public.app_builder_devices
      add constraint app_builder_devices_code_expires
      check (claim_code_hash is null or claim_code_expires_at is not null);
  end if;

  if (select pg_catalog.count(*) from pg_catalog.pg_attribute
       where attrelid = 'public.app_builder_devices'::pg_catalog.regclass
         and attname in ('id', 'app_slug', 'key_hash', 'claim_code_hash', 'claim_code_expires_at',
                         'last_seen_at', 'revoked_at', 'last_push_at', 'push_second_count',
                         'push_day', 'push_day_count')
         and not attisdropped) <> 11
     or (select pg_catalog.count(*) from pg_catalog.pg_attribute
          where attrelid = 'public.app_builder_device_claim_attempts'::pg_catalog.regclass
            and attname in ('user_id', 'window_started_at', 'failures')
            and not attisdropped) <> 3
     or (select pg_catalog.count(*) from pg_catalog.pg_attribute
          where attrelid = 'public.app_builder_device_state'::pg_catalog.regclass
            and attname in ('device_id', 'payload', 'updated_at')
            and not attisdropped) <> 3
     or (select pg_catalog.count(*) from pg_catalog.pg_attribute
          where attrelid = 'public.app_builder_device_viewers'::pg_catalog.regclass
            and attname in ('device_id', 'user_id')
            and not attisdropped) <> 2 then
    raise exception 'app_builder_device* tables exist with an older shape; migrate them by hand';
  end if;
end;
$shape$;

-- ---------------------------------------------------------------------------
-- Row-level security and privileges
-- ---------------------------------------------------------------------------
-- RLS on every table. RLS is NOT forced: the SECURITY DEFINER functions
-- rely on running as the table owner, which bypasses RLS. ("force row level
-- security" would make them see nothing.)
alter table public.app_builder_devices enable row level security;
alter table public.app_builder_device_viewers enable row level security;
alter table public.app_builder_device_state enable row level security;
alter table public.app_builder_device_claim_attempts enable row level security;

-- Supabase's default privileges grant ALL on new public tables to anon and
-- authenticated. Revoke everything (PUBLIC too, explicitly), then grant back
-- only SELECT on the two tables an app reads. A table-level revoke also
-- removes any column-level grants. service_role is left as Supabase sets it
-- (it bypasses RLS and is a server-only secret); the platform provisions over
-- a direct connection as the owner.
revoke all on public.app_builder_devices from public, anon, authenticated;
revoke all on public.app_builder_device_viewers from public, anon, authenticated;
revoke all on public.app_builder_device_state from public, anon, authenticated;
revoke all on public.app_builder_device_claim_attempts from public, anon, authenticated;

-- authenticated only: anonymous sign-in users are role "authenticated" (with
-- is_anonymous in the JWT). The anon role (key without a session) has no
-- auth.uid(), so it could never match a policy; it gets no privilege, which
-- also makes a Realtime subscription with the bare anon key fail outright.
-- SELECT on app_builder_device_viewers is also needed because the
-- device_state policy's subquery runs with the caller's privileges.
grant select on public.app_builder_device_viewers to authenticated;
grant select on public.app_builder_device_state to authenticated;

-- No insert/update/delete policy anywhere: with RLS on, no policy = denied,
-- and the privileges are revoked as well (two independent locks).
-- app_builder_devices and app_builder_device_claim_attempts get no policy at
-- all.
drop policy if exists "viewer reads own links" on public.app_builder_device_viewers;
create policy "viewer reads own links" on public.app_builder_device_viewers
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "viewer reads device state" on public.app_builder_device_state;
create policy "viewer reads device state" on public.app_builder_device_state
  for select to authenticated
  using (
    exists (
      select 1
      from public.app_builder_device_viewers v
      where v.device_id = app_builder_device_state.device_id
        and v.user_id = (select auth.uid())
    )
  );

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------
-- Hardening common to all three (push, claim, forget):
--   - SECURITY DEFINER, owned by the migration role (the table owner), so they
--     can write tables the caller cannot.
--   - set search_path = '' and every relation, function and TYPE written as
--     schema.name. Types too, because with an empty search_path the session's
--     temporary schema is still searched first for relation and type names
--     (never for functions/operators); qualifying them removes that question.
--     Results are built with jsonb_build_object, not '...'::jsonb casts, for
--     the same reason.
--   - set lock_timeout = '2s': no call parks a PostgREST connection on a lock
--     for longer (most locks below are taken with SKIP LOCKED and never wait).
--     A timeout surfaces as a generic error that contains no argument.
--   - Arguments are used only as values (no dynamic SQL, no format()).
--   - They never raise with an argument in the message; every refusal is a
--     normal return, so counters written before it are committed.
--   - No catch-all EXCEPTION block: an unexpected error (e.g. a timeout)
--     surfaces as a generic PostgREST error that contains no argument.
--
-- Lock modes on an app_builder_devices row, and what conflicts:
--   push  : FOR NO KEY UPDATE SKIP LOCKED (one push per device at a time;
--           a concurrent one is refused, never queued)
--   claim : FOR KEY SHARE (also what the viewer insert's FK check takes)
--   platform "rotate code and disconnect all": FOR UPDATE
-- NO KEY UPDATE and KEY SHARE do not conflict, so pushes and claims never
-- block each other. FOR UPDATE conflicts with both, which is what closes the
-- claim-versus-disconnect race (M3).

-- Called by devices: POST /rest/v1/rpc/app_builder_device_push with the
-- public anon key and {"p_key": "...", "p_payload": {...}}.
--
-- Responses: {"ok":true} | {"ok":false,"error":"invalid_payload"} |
-- {"ok":false,"error":"rejected"} | {"ok":false,"error":"rate_limited"}.
--
-- Check order, so no response tells a caller WITHOUT a valid key anything
-- about key validity:
--   1. cheap payload bound (null, not an object, pg_column_size > 16384):
--      no text conversion, independent of the key -> "invalid_payload";
--   2. key format, lookup, revocation -> "rejected", identically;
--   3. per-device lock (busy -> "rate_limited") and rate limits
--      -> "rate_limited";
--   4. the remaining payload checks (numbers whose text form would explode,
--      exact 2048-byte text bound) -> "invalid_payload", counted against the
--      device's limits.
-- Steps 3 and 4 are reachable only with a valid, unrevoked key; its holder
-- learns that from {"ok":true} anyway. Without a valid key a caller can get
-- only "invalid_payload" from step 1 (same for every key) or "rejected".
--
-- Why step 4 is after the key: the exact bound needs p_payload::text, and
-- jsonb prints numbers in full positional form ({"a":1e1000} is 13 bytes in,
-- ~1,000+ bytes out). Doing that before the key check would let any anon
-- caller make the backend build large strings. Step 1's pg_column_size bound
-- caps the input; step 4 rejects the exploding numbers before printing.
--
-- Why step 1 allows 16384 binary bytes for a 2048-byte text limit: jsonb's
-- binary form is larger than its text for many small values (each value
-- carries a 4-byte entry header, numerics are padded), so a legitimate
-- 2048-byte payload of many small numbers is ~4x larger in binary and 4096
-- refused it. The larger bound keeps the M1 amplification closed because
-- (a) without a valid key nothing past step 2 runs, so step 1 is only
-- jsonb_typeof + pg_column_size (no text output), and (b) with a valid key the
-- jsonpath check rejects every number outside 1e-15 <= |x| <= 1e15 BEFORE
-- p_payload::text runs, and an in-range numeric prints at most ~2 text bytes
-- per stored byte. The largest text step 4 can build is therefore a small
-- multiple of 16384 (worst case: strings of control characters, stored as 1
-- byte and printed as a 6-byte \u escape, ~100 KB), once per counted push,
-- at most 4 per second per device.
--
-- Concurrency: the device id is found without a lock; the row is then locked
-- FOR NO KEY UPDATE SKIP LOCKED. A device never pushes concurrently, so a
-- second concurrent push is refused ("rate_limited") instead of queuing a
-- pool connection behind the first. The holder of the lock reads the latest
-- committed counters (a locking read sees the newest row version), so no two
-- pushes can both take the last slot of a second or a day. Time is
-- clock_timestamp() taken after the lock, not now() (transaction start), so
-- updated_at follows lock order. It is still server time. Pushes with unknown
-- or revoked keys lock nothing and write nothing.
create or replace function public.app_builder_device_push(p_key text, p_payload jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $fn$
declare
  v_device_id pg_catalog.uuid;
  v_last_push_at pg_catalog.timestamptz;
  v_second_count pg_catalog.int4;
  v_push_day pg_catalog.date;
  v_day_count pg_catalog.int4;
  v_now pg_catalog.timestamptz;
  v_today pg_catalog.date;
  v_valid pg_catalog.bool;
begin
  -- 1. Cheap payload bound: binary size of the jsonb value, no text output.
  if p_payload is null
     or pg_catalog.jsonb_typeof(p_payload) is distinct from 'object'
     or pg_catalog.pg_column_size(p_payload) > 16384 then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'invalid_payload');
  end if;

  -- 2. Key. Length bounds keep a junk argument from being hashed at all; a
  -- real key (32 bytes, encoded as hex or base64url) is 43-64 characters.
  if p_key is null
     or pg_catalog.length(p_key) < 16
     or pg_catalog.length(p_key) > 128 then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;

  select d.id
    into v_device_id
    from public.app_builder_devices d
   where d.key_hash = pg_catalog.sha256(pg_catalog.convert_to(p_key, 'UTF8'))
     and d.revoked_at is null;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;

  -- 3. One push per device at a time, then the limits: at most 4 counted
  -- pushes per calendar second and 200,000 per UTC day. "not found" here
  -- means another push holds the row, or the device was revoked a moment ago.
  select d.last_push_at, d.push_second_count, d.push_day, d.push_day_count
    into v_last_push_at, v_second_count, v_push_day, v_day_count
    from public.app_builder_devices d
   where d.id = v_device_id
     and d.revoked_at is null
     for no key update skip locked;
  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;

  v_now := pg_catalog.clock_timestamp();
  v_today := pg_catalog.timezone('UTC', v_now)::pg_catalog.date;

  -- Equality, not ">=": if the clock steps backwards the bucket simply
  -- restarts (harmless) instead of sticking until the clock catches up.
  if v_last_push_at is not null
     and pg_catalog.date_trunc('second', v_last_push_at) = pg_catalog.date_trunc('second', v_now) then
    v_second_count := v_second_count + 1;
  else
    v_second_count := 1;
  end if;

  if v_push_day is not distinct from v_today then
    v_day_count := v_day_count + 1;
  else
    v_day_count := 1;
  end if;

  if v_second_count > 4 or v_day_count > 200000 then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;

  -- 4. Remaining payload checks, only for a valid key and inside its limits.
  -- No number outside 1e-15 <= |x| <= 1e15 (or zero): their text form can be
  -- far longer than their input. Then the exact 2048-byte text bound. String
  -- escaping can also grow the text (a stored control character prints as a
  -- 6-byte \u escape), but at most ~6x of the 16384-byte bound from step 1.
  v_valid := not pg_catalog.jsonb_path_exists(
                   p_payload,
                   '$.** ? (@.type() == "number" && (@ > 1000000000000000 || @ < -1000000000000000 || (@ != 0 && @ < 0.000000000000001 && @ > -0.000000000000001)))')
             and pg_catalog.octet_length(p_payload::pg_catalog.text) <= 2048;

  -- The attempt counts against the limits whether or not the payload is
  -- valid, so a key holder cannot loop on invalid payloads for free.
  update public.app_builder_devices
     set last_push_at = v_now,
         push_second_count = v_second_count,
         push_day = v_today,
         push_day_count = v_day_count,
         last_seen_at = case when v_valid then v_now else last_seen_at end
   where id = v_device_id;

  if not v_valid then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'invalid_payload');
  end if;

  -- Accepted: overwrite the latest value.
  insert into public.app_builder_device_state (device_id, payload, updated_at)
  values (v_device_id, p_payload, v_now)
  on conflict (device_id) do update
    set payload = excluded.payload,
        updated_at = excluded.updated_at;

  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

-- Called by apps after (anonymous) sign-in:
-- POST /rest/v1/rpc/app_builder_device_claim with the user's access token and
-- {"p_code": "ABCD-EFGH-2345-6"} (any spacing/hyphens/case).
--
-- Responses: {"ok":true,"device_id":"<uuid>"} |
-- {"ok":false,"error":"not_signed_in"} | {"ok":false,"error":"rejected"} |
-- {"ok":false,"error":"rate_limited"} | {"ok":false,"error":"device_full"}.
--
-- Throttle: at most 5 FAILED attempts per user per 10-minute window; the 6th
-- attempt in the window is refused before the code is even looked at, so a
-- correct code does not help once the limit is hit. Successes do not count
-- (claiming several devices is legitimate) and do NOT reset the failure
-- count - otherwise anyone holding one valid code could interleave it to
-- reset the counter and keep guessing. Malformed and expired codes count as
-- failures. The per-user counter row is locked FOR UPDATE SKIP LOCKED: a
-- second concurrent claim by the same user is refused as "rate_limited"
-- (never queued), so parallel claims cannot overshoot the limit. This bounds
-- attempts per USER; anonymous users are free to create, so the real bound
-- is Supabase's anonymous sign-in rate limit plus code length and expiry
-- (see the notes).
--
-- Viewer cap: 20 viewers per device, so a leaked or guessed code cannot be
-- fanned out to thousands of subscribers. "device_full" is reachable only
-- with a correct code. Concurrent claims of one device can overshoot the cap
-- by a few (the count is not serialised); acceptable for a fan-out cap.
--
-- Revocation race (M3): the device row is read FOR KEY SHARE. If the
-- platform's "rotate code and disconnect all" transaction (FOR UPDATE, new
-- code, delete viewers; see the notes) holds the row, this waits (at most
-- lock_timeout) and then re-checks the code condition against the new row
-- version, so the old code no longer matches. If the claim got the lock
-- first, the platform's FOR UPDATE waits for it and then deletes the viewer
-- row the claim inserted.
create or replace function public.app_builder_device_claim(p_code text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid;
  v_now pg_catalog.timestamptz;
  v_window_started_at pg_catalog.timestamptz;
  v_failures pg_catalog.int4;
  v_code pg_catalog.text;
  v_device_id pg_catalog.uuid;
begin
  v_uid := auth.uid();
  if v_uid is null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'not_signed_in');
  end if;

  v_now := pg_catalog.clock_timestamp();

  insert into public.app_builder_device_claim_attempts (user_id, window_started_at, failures)
  values (v_uid, v_now, 0)
  on conflict (user_id) do nothing;

  select a.window_started_at, a.failures
    into v_window_started_at, v_failures
    from public.app_builder_device_claim_attempts a
   where a.user_id = v_uid
     for update skip locked;
  if not found then
    -- Another claim by this user is in progress.
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;

  v_now := pg_catalog.clock_timestamp();

  if v_window_started_at <= v_now - pg_catalog.make_interval(mins => 10) then
    v_window_started_at := v_now;
    v_failures := 0;
    update public.app_builder_device_claim_attempts
       set window_started_at = v_window_started_at, failures = 0
     where user_id = v_uid;
  end if;

  if v_failures >= 5 then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;

  -- Normalise: drop whitespace and hyphens, uppercase, then require exactly
  -- 13 symbols of the code alphabet. Overlong input is refused before any
  -- regex work.
  if p_code is not null and pg_catalog.length(p_code) <= 64 then
    v_code := pg_catalog.upper(pg_catalog.regexp_replace(p_code, '[[:space:]-]', '', 'g'));
    if v_code ~ '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{13}$' then
      select d.id
        into v_device_id
        from public.app_builder_devices d
       where d.claim_code_hash = pg_catalog.sha256(pg_catalog.convert_to(v_code, 'UTF8'))
         and d.revoked_at is null
         and d.claim_code_expires_at > v_now
         for key share;
    end if;
  end if;

  if v_device_id is null then
    update public.app_builder_device_claim_attempts
       set failures = v_failures + 1
     where user_id = v_uid;
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;

  if not exists (
       select 1 from public.app_builder_device_viewers v
        where v.device_id = v_device_id and v.user_id = v_uid)
     and (select pg_catalog.count(*) from public.app_builder_device_viewers v
           where v.device_id = v_device_id) >= 20 then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'device_full');
  end if;

  insert into public.app_builder_device_viewers (device_id, user_id)
  values (v_device_id, v_uid)
  on conflict (device_id, user_id) do nothing;

  return pg_catalog.jsonb_build_object('ok', true, 'device_id', v_device_id);
end;
$fn$;

-- Called by apps when they forget a device:
-- POST /rest/v1/rpc/app_builder_device_forget with the user's access token and
-- {"p_device_id": "<uuid>"}. Removes ONLY the caller's own viewer row for
-- that device, freeing one of the 20 viewer slots.
--
-- Responses: {"ok":true} | {"ok":false,"error":"not_signed_in"}.
--
-- {"ok":true} whether or not a row was deleted, so the function says nothing
-- about whether the device (or anyone else's link to it) exists; the caller
-- can only ever affect the row keyed by its own auth.uid(). Not throttled:
-- it can only delete the caller's own rows, which the caller could also
-- shed by discarding the anonymous session, and it answers identically
-- either way. A malformed uuid is refused by PostgREST's cast (22P02) before
-- the function runs, for every value alike. The delete locks only the
-- viewer row (no foreign-key check runs on the referencing side of a
-- delete), so it does not touch the device row's locks; lock_timeout bounds
-- the wait if the platform's disconnect transaction holds that viewer row.
create or replace function public.app_builder_device_forget(p_device_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid;
begin
  v_uid := auth.uid();
  if v_uid is null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'not_signed_in');
  end if;

  delete from public.app_builder_device_viewers v
   where v.device_id = p_device_id
     and v.user_id = v_uid;

  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

-- PostgreSQL grants EXECUTE on new functions to PUBLIC, and Supabase's
-- default privileges grant it to anon and authenticated. Revoke all three,
-- then grant only what each function needs. PostgREST exposes a function in
-- an exposed schema exactly to the roles that may execute it.
revoke all on function public.app_builder_device_push(text, jsonb) from public, anon, authenticated;
revoke all on function public.app_builder_device_claim(text) from public, anon, authenticated;
revoke all on function public.app_builder_device_forget(uuid) from public, anon, authenticated;
-- Devices call with the bare anon key; an authenticated caller gains nothing
-- extra (the key is what authorises the push).
grant execute on function public.app_builder_device_push(text, jsonb) to anon, authenticated;
-- Claiming needs a user to attach the viewer row to.
grant execute on function public.app_builder_device_claim(text) to authenticated;
-- Forgetting acts on the caller's own viewer row, so it needs a user too.
grant execute on function public.app_builder_device_forget(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Realtime
-- ---------------------------------------------------------------------------
-- Publish ONLY app_builder_device_state. Realtime "postgres_changes" checks
-- each subscriber's SELECT privilege and RLS before delivering INSERT/UPDATE
-- events, so a subscriber gets only the devices it is a viewer of.
--
-- Replica identity: left at DEFAULT (the primary key). INSERT and UPDATE
-- events carry the full NEW row with any replica identity; only the OLD row
-- needs FULL, and on an RLS-enabled table Realtime sends only the primary key
-- of the old row even with FULL - so FULL would only add WAL volume. DELETE
-- events are NOT filtered by RLS (Postgres cannot check access to a row that
-- is gone): every subscriber to this table receives the deleted row's
-- primary key, i.e. a device_id. That id is not a secret (it grants nothing),
-- and deletes happen only when the platform removes a device. Accepted for
-- now; the fix (Broadcast on private channels) is in the notes.
--
-- Guarded: does nothing if the table is already published; if the
-- publication is missing or publishes all tables, it says so and changes
-- nothing (FOR ALL TABLES would already publish every table in the database,
-- which needs attention by itself).
do $pub$
begin
  if not exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime') then
    raise notice 'publication supabase_realtime not found; app_builder_device_state not published';
  elsif exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime' and puballtables) then
    raise notice 'publication supabase_realtime is FOR ALL TABLES; nothing added';
  elsif not exists (
    select 1 from pg_catalog.pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'app_builder_device_state'
  ) then
    alter publication supabase_realtime add table public.app_builder_device_state;
  end if;
end;
$pub$;

commit;
