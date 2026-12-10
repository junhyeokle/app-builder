-- DRAFT - NOT APPLIED to any database; needs security review and owner
-- approval. Apply only by hand, to the GENERATED-APPS Supabase project, as the
-- project's admin role ("postgres"), after review. Safe to run more than once.
--
-- SUPERSEDES 2026-12-06_app_wall.sql (the draft that the security review
-- broke, docs/research/app-wall-security-review.md X1-X10). Never apply both:
-- this file refuses to run when the old draft's functions are present.
--
-- Design: docs/research/data-spec-design.md (A = typed app data spec compiled
-- by platform code, B-1 = this file, F = hardening, H = milestone M0).
-- Tested only against the local stand-in in generator/apps-db/harness/;
-- probes: generator/scripts/app-data-regression.js (platform + X1-X10) and
-- generator/scripts/data-spec-probe.js (compiler + access matrix).
--
-- What changed against the broken draft
--   * No app-authored SQL exists. The model fills a typed spec; platform code
--     (generator/lib/data-spec/) compiles it to tables, policies and fixed
--     trigger templates. Nothing from the model is a string function body.
--   * Identity is read from the JWT claims by app_builder.uid()/app(); the
--     platform never calls Supabase's auth.uid() (unqualified ::uuid casts,
--     X6). Tokens carry app = P; the wall tests token app AND roster (X2).
--   * Every platform function sets search_path = pg_catalog, pg_temp (pg_temp
--     LAST) and qualifies types/operators. Where possible the body is SQL
--     standard (stored as a parse tree, names resolved at CREATE time).
--   * TEMP is revoked from PUBLIC and from the API roles (X3, X6).
--   * App objects are owned by app_<P>_owner (NOLOGIN). There is no login role
--     for apps and no app session: DDL is applied by the admin connection only.
--   * Per-app enrolment failure budget (X9), user cap 100 for pre-publication
--     apps (F-1), teardown and verify_app by name, owner-agnostic (X10).
--
-- Creates
--   public.app_builder_apps         one row per app (closed / write-frozen,
--                                   join method + config, user cap, failure
--                                   budget window)
--   public.app_builder_app_users    the roster ("users of this app")
--   public.app_builder_app_roles    roles held by roster members
--   app_builder (schema, NOT exposed through the API)
--     .role_defs .invite_codes .join_requests .enrol_attempts
--     .outbox .rules .expected      platform part tables (every row has
--                                   app_prefix, so one app can be extracted)
--     .claims() .uid() .app()       identity from the JWT claims
--     .in_app(p) .has_role(p, r) .app_open(p) .app_writable(p) .require(c, code)
--     .enqueue(p, rule, payload)
--     .provision_app .teardown_app .configure_app .issue_invite_code
--     .admin_grant_role .admin_revoke_role .admin_set_status .set_expected
--     .verify_app(p)                catalogue check, by name, owner-agnostic
--   public.app_builder_enrol / _leave / _grant_role / _revoke_role /
--          _suspend / _unsuspend / _decide      the roster RPCs
--
-- To undo (one app): select app_builder.teardown_app('<prefix>');
-- To undo everything (after tearing down every app): 2026-12-07_app_data_v2.undo.sql (removes every object, role, grant and
-- setting this file creates; proved by scripts/shared-data-undo-check.js). The file changes no setting or privilege of the
-- existing roles (anon, authenticated, service_role) or of the database.

begin;

-- Pin the session while this file runs (types below are also qualified).
set local search_path = pg_catalog, pg_temp;
set local standard_conforming_strings = on;
set local check_function_bodies = on;

-- ---------------------------------------------------------------------------
-- Preconditions
-- ---------------------------------------------------------------------------
do $pre$
begin
  if (select r.rolsuper from pg_catalog.pg_roles r where r.rolname = current_user) then
    raise exception 'run this as the platform admin role, not a superuser (the functions are owned by the role that runs it)';
  end if;
  if ((select r.rolcreaterole from pg_catalog.pg_roles r where r.rolname = current_user)) is not true then
    raise exception 'the admin role needs CREATEROLE';
  end if;
  if pg_catalog.current_setting('server_version_num')::pg_catalog.int4 < 160000 then
    raise exception 'PostgreSQL 16 or later is required (role membership options, SQL-standard bodies)';
  end if;
  if exists (select 1 from pg_catalog.pg_proc p
              where p.pronamespace = to_regnamespace('app_builder')
                and p.proname in ('finish_build', 'attach_wall', 'denied_function_pattern')) then
    raise exception 'the superseded 2026-12-06_app_wall.sql draft is present; do not apply both';
  end if;
end;
$pre$;

-- ---------------------------------------------------------------------------
-- The API role of shared-data apps (security review F1/F6). Requests of these
-- apps run as app_builder_member: the relay signs { role: app_builder_member,
-- sub, app } and PostgREST's authenticator switches to it. Only this role is
-- SERIALIZABLE (and gets the 8 s statement timeout of authenticated); anon,
-- authenticated and service_role - every existing app on this project - are
-- not changed in any way. The role gets no privilege on anything that existed
-- before (default privileges name anon/authenticated/service_role, not it), so
-- an app token cannot reach the private-per-user tables of older apps.
--
-- TEMP is NOT revoked any more (F6): TEMP on a database is granted to PUBLIC,
-- so it cannot be taken from one role alone, and revoking it from PUBLIC
-- changes every role on the project. It is not needed: no client path runs SQL
-- of its own (PostgREST: tables, views and functions only; compiled actions are
-- not offered to models), and every platform function pins
-- search_path = pg_catalog, pg_temp with qualified names, so an object in
-- pg_temp is never resolved by platform code (X3/X6).
-- ---------------------------------------------------------------------------
do $member$
begin
  if not exists (select 1 from pg_catalog.pg_roles r where r.rolname operator(pg_catalog.=) 'app_builder_member') then
    create role app_builder_member nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls noreplication;
  end if;
end;
$member$;
grant app_builder_member to authenticator with inherit false, set true;
-- the admin connection (the relay's enrolment, the probes) acts as the role with SET ROLE; it does not inherit its rights
do $self$ begin execute pg_catalog.format('grant app_builder_member to %I with inherit false, set true', current_user); end; $self$;
grant usage on schema public to app_builder_member;
alter role app_builder_member set default_transaction_isolation = 'serializable';
alter role app_builder_member set statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.app_builder_apps (
  app_prefix pg_catalog.text primary key
    check (pg_catalog.char_length(app_prefix) <= 30
           and app_prefix ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'
           and app_prefix !~ '^(app_builder|pg_)'),
  app_slug pg_catalog.text not null unique
    check (pg_catalog.char_length(app_slug) <= 40 and app_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  project_id pg_catalog.text not null check (pg_catalog.char_length(project_id) <= 200),
  closed_at pg_catalog.timestamptz,
  write_frozen_at pg_catalog.timestamptz,
  created_at pg_catalog.timestamptz not null default pg_catalog.now(),
  join_method pg_catalog.text not null default 'invite_code'
    check (join_method in ('anyone', 'invite_code', 'approval', 'email_domain')),
  join_config pg_catalog.jsonb not null default '{}'::pg_catalog.jsonb,
  -- F-1: pre-publication apps hold at most 100 users (owner decision 2026-12-09; was 20) (active + suspended;
  -- people who left are not counted). The owner may change it.
  -- Counts members only: the creator's seat is reserved and outside the cap
  -- (S3), and only enrolled non-anonymous accounts take a seat.
  user_cap pg_catalog.int4 not null default 100 check (user_cap > 0),
  -- S3: the account that provisioned the app. firstMember roles are bound to it
  -- at configure time, never to join order. NULL for an admin-provisioned app.
  creator_id pg_catalog.uuid references auth.users (id) on delete set null,
  -- S7: failed enrolments per hour window before wrong guesses are refused
  -- (a VALID proof never consults it). Raised by the platform per app.
  fail_budget pg_catalog.int4 not null default 50 check (fail_budget > 0),
  -- X9: failed enrolments across ALL callers in the current hour window.
  fail_window_started_at pg_catalog.timestamptz,
  fail_count pg_catalog.int4 not null default 0 check (fail_count >= 0),
  -- N3: when the budget is spent the app refuses proof-based enrolments for a
  -- while, BEFORE the proof is looked at (so a wrong and a right code look the
  -- same). The block doubles each time it is reached again (level) and decays;
  -- the creator clears it by rotating the code.
  block_until pg_catalog.timestamptz,
  block_level pg_catalog.int4 not null default 0 check (block_level >= 0),
  -- N5: new members per hour for an app anybody may join. Throwaway accounts
  -- cannot fill the cap faster than this, and the creator sees it happen
  -- (join attempts) and evicts. The platform may raise it per app.
  join_rate pg_catalog.int4 not null default 10 check (join_rate > 0)
);

create table if not exists public.app_builder_app_users (
  app_prefix pg_catalog.text not null references public.app_builder_apps (app_prefix) on delete cascade,
  user_id pg_catalog.uuid not null references auth.users (id) on delete cascade,
  status pg_catalog.text not null check (status in ('active', 'suspended')),
  -- 'creator' seats are outside the cap and cannot be removed or leave (S3).
  seat pg_catalog.text not null default 'member' check (seat in ('creator', 'member')),
  enrolled_at pg_catalog.timestamptz not null default pg_catalog.now(),
  enrolled_by pg_catalog.uuid,
  primary key (app_prefix, user_id)
);
create index if not exists app_builder_app_users_user_id_idx on public.app_builder_app_users (user_id);

create table if not exists public.app_builder_app_roles (
  app_prefix pg_catalog.text not null,
  user_id pg_catalog.uuid not null,
  role pg_catalog.text not null check (role ~ '^[a-z][a-z0-9_]{0,30}$'),
  granted_by pg_catalog.uuid,
  granted_at pg_catalog.timestamptz not null default pg_catalog.now(),
  primary key (app_prefix, user_id, role),
  foreign key (app_prefix, user_id) references public.app_builder_app_users (app_prefix, user_id) on delete cascade
);

create schema if not exists app_builder;
revoke all on schema app_builder from public;
-- USAGE for everyone: wall policies and trigger templates run as the
-- requesting role. The schema is not in PostgREST's exposed list (stage 0:
-- only public and graphql_public), so nothing in it is callable over the API.
grant usage on schema app_builder to public;

create table if not exists app_builder.role_defs (
  app_prefix pg_catalog.text not null references public.app_builder_apps (app_prefix) on delete cascade,
  role pg_catalog.text not null check (role ~ '^[a-z][a-z0-9_]{0,30}$'),
  granted_by pg_catalog.jsonb not null,           -- {"code":true} | {"role":"x"} | {"firstMember":true}
  max_count pg_catalog.int4 check (max_count > 0),
  can_suspend pg_catalog.bool not null default false,
  primary key (app_prefix, role)
);

create table if not exists app_builder.invite_codes (
  id pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  app_prefix pg_catalog.text not null references public.app_builder_apps (app_prefix) on delete cascade,
  code_hash pg_catalog.bytea not null,            -- sha256(prefix || ':' || code); the code itself is never stored
  expires_at pg_catalog.timestamptz,
  max_uses pg_catalog.int4 check (max_uses > 0),
  uses pg_catalog.int4 not null default 0 check (uses >= 0),
  created_at pg_catalog.timestamptz not null default pg_catalog.now(),
  unique (app_prefix, code_hash)
);

create table if not exists app_builder.join_requests (
  app_prefix pg_catalog.text not null references public.app_builder_apps (app_prefix) on delete cascade,
  user_id pg_catalog.uuid not null references auth.users (id) on delete cascade,
  created_at pg_catalog.timestamptz not null default pg_catalog.now(),
  primary key (app_prefix, user_id)
);

-- S4: the per-app credential the relay requires, besides the user's login,
-- before it mints a token for the app. Only a hash is stored.
create table if not exists app_builder.app_credentials (
  app_prefix pg_catalog.text primary key references public.app_builder_apps (app_prefix) on delete cascade,
  secret_hash pg_catalog.bytea not null,
  issued_at pg_catalog.timestamptz not null default pg_catalog.now()
);

create table if not exists app_builder.enrol_attempts (
  user_id pg_catalog.uuid primary key references auth.users (id) on delete cascade,
  window_started_at pg_catalog.timestamptz not null,
  failures pg_catalog.int4 not null default 0 check (failures >= 0),
  -- N3: per-account back-off across ALL apps: the window doubles (10 min x 2^level, at most 24 h)
  -- each time an account runs into the limit, and shrinks again after a quiet window.
  level pg_catalog.int4 not null default 0 check (level >= 0)
);

-- N3: what the creator can see of join attempts (no user ids, no codes).
create table if not exists app_builder.join_attempts (
  id pg_catalog.int8 generated always as identity primary key,
  app_prefix pg_catalog.text not null references public.app_builder_apps (app_prefix) on delete cascade,
  at pg_catalog.timestamptz not null default pg_catalog.now(),
  result pg_catalog.text not null check (result in ('ok', 'wrong', 'blocked', 'full', 'rate')),
  user_id pg_catalog.uuid
);
create index if not exists join_attempts_app_idx on app_builder.join_attempts (app_prefix, at);

-- N4: removing a member is a BAN: the account cannot enrol again until the
-- creator forgives it (app_builder_forgive). Leaving is not a ban.
create table if not exists app_builder.bans (
  app_prefix pg_catalog.text not null references public.app_builder_apps (app_prefix) on delete cascade,
  user_id pg_catalog.uuid not null references auth.users (id) on delete cascade,
  banned_at pg_catalog.timestamptz not null default pg_catalog.now(),
  banned_by pg_catalog.uuid,
  primary key (app_prefix, user_id)
);

-- Automation queue (A-7). The relay executes it (M4); here it only exists so
-- that platform trigger templates have somewhere to write.
create table if not exists app_builder.outbox (
  id pg_catalog.int8 generated always as identity primary key,
  app_prefix pg_catalog.text not null references public.app_builder_apps (app_prefix) on delete cascade,
  rule pg_catalog.text not null,
  payload pg_catalog.jsonb not null default '{}'::pg_catalog.jsonb,
  created_at pg_catalog.timestamptz not null default pg_catalog.now(),
  processed_at pg_catalog.timestamptz
);

create table if not exists app_builder.rules (
  app_prefix pg_catalog.text not null references public.app_builder_apps (app_prefix) on delete cascade,
  rule pg_catalog.text not null check (rule ~ '^[a-z][a-z0-9_]{0,30}$'),
  primary key (app_prefix, rule)
);

-- What the compiler says it created (verify_app compares the catalogue to it).
-- `oids` is the registry of the exact objects recorded after the script ran
-- (S1): ownership of an app's objects is never decided by a name pattern.
create table if not exists app_builder.expected (
  app_prefix pg_catalog.text primary key references public.app_builder_apps (app_prefix) on delete cascade,
  objects pg_catalog.jsonb not null,
  oids pg_catalog.jsonb,
  -- N2: the full content of every object of the app right after the compiled script ran (app_builder.snapshot).
  snapshot pg_catalog.jsonb,
  recorded_at pg_catalog.timestamptz not null default pg_catalog.now()
);

alter table public.app_builder_apps enable row level security;
alter table public.app_builder_app_users enable row level security;
alter table public.app_builder_app_roles enable row level security;
alter table app_builder.role_defs enable row level security;
alter table app_builder.invite_codes enable row level security;
alter table app_builder.join_requests enable row level security;
alter table app_builder.enrol_attempts enable row level security;
alter table app_builder.outbox enable row level security;
alter table app_builder.rules enable row level security;
alter table app_builder.expected enable row level security;
alter table app_builder.app_credentials enable row level security;
alter table app_builder.join_attempts enable row level security;
alter table app_builder.bans enable row level security;
-- All privileges revoked, service_role included: anything service_role can
-- reach is reachable by a code path that escalates to it (review X1).
revoke all on public.app_builder_apps, public.app_builder_app_users, public.app_builder_app_roles
  from public, anon, authenticated, service_role;
revoke all on app_builder.role_defs, app_builder.invite_codes, app_builder.join_requests,
              app_builder.enrol_attempts, app_builder.outbox, app_builder.rules, app_builder.expected,
              app_builder.app_credentials, app_builder.join_attempts, app_builder.bans
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Identity. Reads the claims directly; never calls auth.uid() (X6). SQL
-- standard bodies: names are resolved when the function is created.
-- ---------------------------------------------------------------------------
create or replace function app_builder.claims() returns pg_catalog.jsonb
language sql stable set search_path = pg_catalog, pg_temp
return nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::pg_catalog.jsonb;

create or replace function app_builder.uid() returns pg_catalog.uuid
language sql stable set search_path = pg_catalog, pg_temp
return nullif(app_builder.claims() operator(pg_catalog.->>) 'sub', '')::pg_catalog.uuid;

create or replace function app_builder.app() returns pg_catalog.text
language sql stable set search_path = pg_catalog, pg_temp
return nullif(app_builder.claims() operator(pg_catalog.->>) 'app', '');

-- S1: ownership by NAME is an exact comparison, never a pattern. An object
-- belongs to app P when its name is P || '__' || something. The prefix grammar
-- (^[a-z][a-z0-9]*(_[a-z0-9]+)*$: no '__', no trailing '_') and the table name
-- grammar (same) mean the text before the FIRST '__' is the prefix, so no
-- valid prefix is a prefix of another app's object names ('club' vs
-- 'club_board__notes', 'a_b' vs 'a__b'). LIKE is not used anywhere for this:
-- '_' is a wildcard in LIKE.
create or replace function app_builder.owns_name(p pg_catalog.text, p_name pg_catalog.text) returns pg_catalog.bool
language sql immutable set search_path = pg_catalog, pg_temp
return p is not null and p_name is not null
       and p operator(pg_catalog.~) '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'
       and pg_catalog.strpos(p_name, '__') operator(pg_catalog.>) 0
       and pg_catalog.split_part(p_name, '__', 1) operator(pg_catalog.=) p
       and pg_catalog.substr(p_name, pg_catalog.length(p) operator(pg_catalog.+) 3) operator(pg_catalog.~) '^[a-z][a-z0-9]*(_[a-z0-9]+)*$';

-- True for anonymous sign-ins (S3): the token claim, or the account itself.
create or replace function app_builder.is_anonymous(p_uid pg_catalog.uuid) returns pg_catalog.bool
language sql stable security definer set search_path = pg_catalog, pg_temp
return coalesce((app_builder.claims() operator(pg_catalog.->>) 'is_anonymous') operator(pg_catalog.=) 'true', false)
    or coalesce((select x.is_anonymous from auth.users x where x.id operator(pg_catalog.=) p_uid), false);

-- The wall: the token's app is P AND the caller is an active roster member of
-- an open app P. Wrapped as (select ...) in every policy (one evaluation).
create or replace function app_builder.in_app(p pg_catalog.text) returns pg_catalog.bool
language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select coalesce(app_builder.app() operator(pg_catalog.=) p, false)
     and exists (select 1
                   from public.app_builder_app_users u
                   join public.app_builder_apps a on a.app_prefix operator(pg_catalog.=) u.app_prefix
                  where u.app_prefix operator(pg_catalog.=) p
                    and u.user_id operator(pg_catalog.=) app_builder.uid()
                    and u.status operator(pg_catalog.=) 'active'
                    and a.closed_at is null);
end;

create or replace function app_builder.has_role(p pg_catalog.text, r pg_catalog.text) returns pg_catalog.bool
language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select app_builder.in_app(p)
     and exists (select 1 from public.app_builder_app_roles x
                  where x.app_prefix operator(pg_catalog.=) p
                    and x.user_id operator(pg_catalog.=) app_builder.uid()
                    and x.role operator(pg_catalog.=) r);
end;

create or replace function app_builder.app_open(p pg_catalog.text) returns pg_catalog.bool
language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select exists (select 1 from public.app_builder_apps a
                  where a.app_prefix operator(pg_catalog.=) p and a.closed_at is null);
end;

create or replace function app_builder.app_writable(p pg_catalog.text) returns pg_catalog.bool
language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select exists (select 1 from public.app_builder_apps a
                  where a.app_prefix operator(pg_catalog.=) p
                    and a.closed_at is null and a.write_frozen_at is null);
end;

-- R6: fail closed. Every rule that depends on SERIALIZABLE (action guards, limit triggers, commit-time invariant checks) asks this first and refuses
-- with 'not_serializable' (not a 40001, so PostgREST does not retry it) when the transaction runs at another level: a plain SET ROLE, service_role, the
-- platform admin connection or a creator's own SQL no longer slips past a race protection silently. Trusted platform paths open their transactions
-- as serializable (the pipeline sets default_transaction_isolation on its admin connection).
create or replace function app_builder.is_serializable() returns pg_catalog.bool
language sql stable set search_path = pg_catalog, pg_temp
return pg_catalog.current_setting('transaction_isolation') operator(pg_catalog.=) 'serializable';

-- "Stop if false" for compiled bodies that have no IF (A-6).
create or replace function app_builder.require(cond pg_catalog.bool, code pg_catalog.text) returns void
language plpgsql stable set search_path = pg_catalog, pg_temp
as $fn$
begin
  if cond is not true then
    raise exception using errcode = 'P0001', message = pg_catalog.left(code, 60);
  end if;
end;
$fn$;

-- Automation queue entry point for platform trigger templates. The rule must
-- be registered for that app, and the caller must be inside the wall.
create or replace function app_builder.enqueue(p pg_catalog.text, p_rule pg_catalog.text, p_payload pg_catalog.jsonb)
returns void
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $fn$
begin
  if (app_builder.in_app(p)) is not true then
    raise exception using errcode = 'P0001', message = 'not_member';
  end if;
  if not exists (select 1 from app_builder.rules r where r.app_prefix operator(pg_catalog.=) p and r.rule operator(pg_catalog.=) p_rule) then
    raise exception using errcode = 'P0001', message = 'unknown_rule';
  end if;
  insert into app_builder.outbox (app_prefix, rule, payload) values (p, p_rule, coalesce(p_payload, '{}'::pg_catalog.jsonb));
end;
$fn$;

-- ---------------------------------------------------------------------------
-- Failure throttles (X9). A refusal is a NORMAL RETURN so that the counters
-- persist; errors carry no argument.
--   per caller: 5 failures / 10 minutes   (accounts are free: anonymous
--   per app:    50 failures / hour         sign-in is on, so the per-app
--   budget is what actually bounds guessing)
-- ---------------------------------------------------------------------------
create or replace function app_builder.throttle_take(p_uid pg_catalog.uuid)
returns pg_catalog.bool
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_now pg_catalog.timestamptz := pg_catalog.clock_timestamp();
  v_started pg_catalog.timestamptz;
  v_failures pg_catalog.int4;
  v_level pg_catalog.int4;
begin
  insert into app_builder.enrol_attempts (user_id, window_started_at, failures)
  values (p_uid, v_now, 0) on conflict (user_id) do nothing;
  select a.window_started_at, a.failures, a.level into v_started, v_failures, v_level
    from app_builder.enrol_attempts a where a.user_id operator(pg_catalog.=) p_uid for update skip locked;
  if not found then
    return false;
  end if;
  -- N3: 5 failures per window; the window is 10 min x 2^level (at most 24 h). Reaching the limit raises the
  -- level for the next window, a quiet window lowers it, so a throwaway account gets slower every time.
  if v_started <= v_now - pg_catalog.make_interval(mins => least(10 operator(pg_catalog.*) (2 ^ v_level)::pg_catalog.int4, 1440)) then
    v_level := case when v_failures >= 5 then least(v_level + 1, 8) else greatest(v_level - 1, 0) end;
    update app_builder.enrol_attempts set window_started_at = v_now, failures = 0, level = v_level where user_id operator(pg_catalog.=) p_uid;
    v_failures := 0;
  end if;
  return v_failures < 5;
end;
$fn$;

create or replace function app_builder.throttle_fail(p_uid pg_catalog.uuid)
returns void
language sql volatile security definer set search_path = pg_catalog, pg_temp
begin atomic
  update app_builder.enrol_attempts set failures = failures + 1 where user_id operator(pg_catalog.=) p_uid;
end;

-- N3: false while the app is blocked (its failure budget was spent). Checked
-- BEFORE the proof is evaluated: during a block a right and a wrong code get
-- the same answer, so spare accounts learn nothing after the budget. A block
-- lasts 15 min x 2^level (at most 2 h), the level grows each time the budget is
-- spent again within a day and shrinks after a quiet hour. The creator clears
-- it at once by rotating the code (app_builder_rotate_code).
create or replace function app_builder.budget_ok(p pg_catalog.text)
returns pg_catalog.bool
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_now pg_catalog.timestamptz := pg_catalog.clock_timestamp();
  v_started pg_catalog.timestamptz;
  v_block pg_catalog.timestamptz;
begin
  select a.fail_window_started_at, a.block_until into v_started, v_block
    from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p for no key update;
  if not found then
    return false;
  end if;
  if v_block is not null and v_block > v_now then
    insert into app_builder.join_attempts (app_prefix, result) values (p, 'blocked');
    return false;
  end if;
  if v_started is null or v_started <= v_now - pg_catalog.make_interval(hours => 1) then
    update public.app_builder_apps
       set fail_window_started_at = v_now, fail_count = 0,
           block_level = case when v_started is not null then greatest(block_level - 1, 0) else block_level end
     where app_prefix operator(pg_catalog.=) p;
  end if;
  return true;
end;
$fn$;

-- L2: one account adds at most 3 wrong answers an hour to the app's budget (the rest are logged, not counted), so a handful of spare accounts
-- cannot spend the budget and lock honest joiners out: the budget needs failures from at least budget / 3 different accounts.
create or replace function app_builder.budget_fail(p pg_catalog.text, p_uid pg_catalog.uuid default null)
returns void
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_count pg_catalog.int4;
  v_budget pg_catalog.int4;
  v_level pg_catalog.int4;
  v_mine pg_catalog.int4 := 0;
begin
  if p_uid is not null then
    select pg_catalog.count(*)::pg_catalog.int4 into v_mine from app_builder.join_attempts j
     where j.app_prefix operator(pg_catalog.=) p and j.user_id operator(pg_catalog.=) p_uid and j.result operator(pg_catalog.=) 'wrong'
       and j.at operator(pg_catalog.>) (pg_catalog.now() operator(pg_catalog.-) pg_catalog.make_interval(hours => 1));
  end if;
  update public.app_builder_apps set fail_count = fail_count + case when v_mine < 3 then 1 else 0 end where app_prefix operator(pg_catalog.=) p
  returning fail_count, fail_budget, block_level into v_count, v_budget, v_level;
  insert into app_builder.join_attempts (app_prefix, result, user_id) values (p, 'wrong', p_uid);
  delete from app_builder.join_attempts j where j.app_prefix operator(pg_catalog.=) p and j.at operator(pg_catalog.<) (pg_catalog.now() operator(pg_catalog.-) pg_catalog.make_interval(days => 7));
  if v_count >= v_budget then
    update public.app_builder_apps
       set block_until = pg_catalog.clock_timestamp() operator(pg_catalog.+) pg_catalog.make_interval(mins => least(15 operator(pg_catalog.*) (2 ^ v_level)::pg_catalog.int4, 120)),
           block_level = least(v_level + 1, 8), fail_count = 0, fail_window_started_at = pg_catalog.clock_timestamp()
     where app_prefix operator(pg_catalog.=) p;
  end if;
end;
$fn$;

-- ---------------------------------------------------------------------------
-- Invite codes (the platform's code part, A-2). Only a salted hash is stored.
-- ---------------------------------------------------------------------------
-- Codes are written by the PLATFORM only (N3): 12 characters from an alphabet
-- without look-alikes (31 symbols, about 59 bits). A creator cannot choose a
-- weak code; there is no function that stores a code someone else made up.
-- Comparison ignores case, dashes and spaces.
create or replace function app_builder.normalise_code(p_code pg_catalog.text)
returns pg_catalog.text
language sql immutable set search_path = pg_catalog, pg_temp
return pg_catalog.upper(pg_catalog.regexp_replace(coalesce(p_code, ''), '[-[:space:]]', '', 'g'));

create or replace function app_builder.code_hash(p pg_catalog.text, p_code pg_catalog.text)
returns pg_catalog.bytea
language sql immutable set search_path = pg_catalog, pg_temp
return pg_catalog.sha256(pg_catalog.convert_to(p operator(pg_catalog.||) ':' operator(pg_catalog.||) app_builder.normalise_code(p_code), 'UTF8'));

create or replace function app_builder.code_valid(p pg_catalog.text, p_code pg_catalog.text)
returns pg_catalog.bool
language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select p_code is not null
     and pg_catalog.char_length(p_code) between 1 and 128
     and exists (select 1 from app_builder.invite_codes c
                  where c.app_prefix operator(pg_catalog.=) p
                    and c.code_hash operator(pg_catalog.=) app_builder.code_hash(p, p_code)
                    and (c.expires_at is null or c.expires_at > pg_catalog.now())
                    and (c.max_uses is null or c.uses < c.max_uses));
end;

-- Issues a new code and returns it ONCE (only the hash is kept). p_revoke_others
-- also expires every earlier code (rotation) and clears the app's block.
create or replace function app_builder.issue_invite_code(p pg_catalog.text, p_expires_at pg_catalog.timestamptz default null,
                                                          p_max_uses pg_catalog.int4 default null, p_revoke_others pg_catalog.bool default false)
returns pg_catalog.text
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $fn$
declare
  c_alphabet constant pg_catalog.text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_hex pg_catalog.text := pg_catalog.replace(pg_catalog.gen_random_uuid()::pg_catalog.text operator(pg_catalog.||) pg_catalog.gen_random_uuid()::pg_catalog.text, '-', '');
  v_code pg_catalog.text := '';
  v_i pg_catalog.int4;
begin
  if not exists (select 1 from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p) then
    raise exception 'issue_invite_code: unknown app';
  end if;
  -- bytes 0-5 of each uuid (hex digits 1-12 and 33-44) are fully random; byte 6 and 8 carry the version bits and are not used
  for v_i in 0 .. 11 loop
    v_code := v_code operator(pg_catalog.||) pg_catalog.substr(c_alphabet, 1 operator(pg_catalog.+) (pg_catalog.get_byte(pg_catalog.decode(pg_catalog.substr(v_hex, case when v_i < 6 then 1 operator(pg_catalog.+) 2 * v_i else 33 operator(pg_catalog.+) 2 * (v_i - 6) end, 2), 'hex'), 0) operator(pg_catalog.%) 31), 1);
  end loop;
  if p_revoke_others then
    update app_builder.invite_codes set expires_at = least(coalesce(expires_at, pg_catalog.now()), pg_catalog.now()) where app_prefix operator(pg_catalog.=) p;
    update public.app_builder_apps set block_until = null, block_level = 0, fail_count = 0, fail_window_started_at = null where app_prefix operator(pg_catalog.=) p;
  end if;
  insert into app_builder.invite_codes (app_prefix, code_hash, expires_at, max_uses)
  values (p, app_builder.code_hash(p, v_code), p_expires_at, p_max_uses);
  return pg_catalog.substr(v_code, 1, 4) operator(pg_catalog.||) '-' operator(pg_catalog.||) pg_catalog.substr(v_code, 5, 4) operator(pg_catalog.||) '-' operator(pg_catalog.||) pg_catalog.substr(v_code, 9, 4);
end;
$fn$;

-- ---------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------
-- Grants role r to user u. Checks: the user is on the roster and the role's
-- max is not exceeded. Returns an error code or null.
create or replace function app_builder.grant_role_checked(p pg_catalog.text, p_user pg_catalog.uuid, p_role pg_catalog.text, p_by pg_catalog.uuid)
returns pg_catalog.text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_max pg_catalog.int4;
begin
  select d.max_count into v_max from app_builder.role_defs d
   where d.app_prefix operator(pg_catalog.=) p and d.role operator(pg_catalog.=) p_role;
  if not found then
    return 'rejected';
  end if;
  if not exists (select 1 from public.app_builder_app_users u
                  where u.app_prefix operator(pg_catalog.=) p and u.user_id operator(pg_catalog.=) p_user
                    and u.status operator(pg_catalog.=) 'active') then
    return 'rejected';
  end if;
  perform 1 from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p for no key update;
  if exists (select 1 from public.app_builder_app_roles x
              where x.app_prefix operator(pg_catalog.=) p and x.user_id operator(pg_catalog.=) p_user and x.role operator(pg_catalog.=) p_role) then
    return null;
  end if;
  if v_max is not null and (select pg_catalog.count(*) from public.app_builder_app_roles x
                             where x.app_prefix operator(pg_catalog.=) p and x.role operator(pg_catalog.=) p_role) >= v_max then
    return 'role_full';
  end if;
  insert into public.app_builder_app_roles (app_prefix, user_id, role, granted_by) values (p, p_user, p_role, p_by);
  return null;
end;
$fn$;

-- ---------------------------------------------------------------------------
-- Roster RPCs. Responses: {"ok":true} | {"ok":false,"error":E} with E in
-- not_signed_in, rejected, rate_limited, app_rate_limited, suspended,
-- app_closed, app_frozen, app_full, pending_approval, role_full.
-- ---------------------------------------------------------------------------
create or replace function public.app_builder_enrol(p_prefix pg_catalog.text, p_proof pg_catalog.jsonb default '{}'::pg_catalog.jsonb)
returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := app_builder.uid();
  v_app public.app_builder_apps%rowtype;
  v_status pg_catalog.text;
  v_proof pg_catalog.jsonb := coalesce(p_proof, '{}'::pg_catalog.jsonb);
  v_email pg_catalog.text;
  v_domain pg_catalog.text;
  v_ok pg_catalog.bool := false;
begin
  if v_uid is null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'not_signed_in');
  end if;
  -- S3: the app comes from the VERIFIED token claim; an argument that names a
  -- different app is refused before anything is read or written, so another
  -- app's code cannot enrol its users here (or burn their throttle).
  if app_builder.app() is distinct from p_prefix then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  -- S3: anonymous sign-ins cost nothing, so they never take a seat.
  if app_builder.is_anonymous(v_uid) then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'anonymous');
  end if;
  -- N5: an account that never confirmed an address costs nothing either.
  if not exists (select 1 from auth.users x where x.id operator(pg_catalog.=) v_uid and x.email_confirmed_at is not null) then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'unconfirmed');
  end if;
  if (app_builder.throttle_take(v_uid)) is not true then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;
  if pg_catalog.pg_column_size(v_proof) > 4096 then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  -- Serialises enrolments of one app (cap, max).
  select * into v_app from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p_prefix for no key update;
  if not found then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  if v_app.closed_at is not null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'app_closed');
  end if;
  if v_app.write_frozen_at is not null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'app_frozen');
  end if;
  -- N4: a removed account stays out, whatever the join method (before the proof is looked at).
  if exists (select 1 from app_builder.bans b where b.app_prefix operator(pg_catalog.=) p_prefix and b.user_id operator(pg_catalog.=) v_uid) then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'banned');
  end if;
  select u.status into v_status from public.app_builder_app_users u
   where u.app_prefix operator(pg_catalog.=) p_prefix and u.user_id operator(pg_catalog.=) v_uid;
  if v_status operator(pg_catalog.=) 'active' then
    return pg_catalog.jsonb_build_object('ok', true);
  elsif v_status operator(pg_catalog.=) 'suspended' then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'suspended');
  end if;

  if v_app.join_method operator(pg_catalog.=) 'approval' then
    -- S7: stale requests expire, one account holds at most 5 pending requests
    -- across all apps, and the queue is capped per app; the creator can clear it.
    delete from app_builder.join_requests r
     where r.app_prefix operator(pg_catalog.=) p_prefix and r.created_at operator(pg_catalog.<) (pg_catalog.now() operator(pg_catalog.-) pg_catalog.make_interval(hours => 24));
    if exists (select 1 from app_builder.join_requests r where r.app_prefix operator(pg_catalog.=) p_prefix and r.user_id operator(pg_catalog.=) v_uid) then
      return pg_catalog.jsonb_build_object('ok', false, 'error', 'pending_approval');
    end if;
    if (select pg_catalog.count(*) from app_builder.join_requests r where r.user_id operator(pg_catalog.=) v_uid) >= 5
       or (select pg_catalog.count(*) from app_builder.join_requests r where r.app_prefix operator(pg_catalog.=) p_prefix) >= 100 then
      return pg_catalog.jsonb_build_object('ok', false, 'error', 'app_rate_limited');
    end if;
    insert into app_builder.join_requests (app_prefix, user_id) values (p_prefix, v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'pending_approval');
  end if;

  if v_app.join_method operator(pg_catalog.=) 'anyone' then
    v_ok := true;
  elsif v_app.join_method operator(pg_catalog.=) 'invite_code' then
    -- N3: while the app is blocked the proof is not even looked at
    if (app_builder.budget_ok(p_prefix)) is not true then
      return pg_catalog.jsonb_build_object('ok', false, 'error', 'app_rate_limited');
    end if;
    v_ok := app_builder.code_valid(p_prefix, case pg_catalog.jsonb_typeof(v_proof operator(pg_catalog.->) 'code')
                                              when 'string' then v_proof operator(pg_catalog.->>) 'code' else null end);
  elsif v_app.join_method operator(pg_catalog.=) 'email_domain' then
    if (app_builder.budget_ok(p_prefix)) is not true then
      return pg_catalog.jsonb_build_object('ok', false, 'error', 'app_rate_limited');
    end if;
    select pg_catalog.lower(x.email) into v_email from auth.users x
     where x.id operator(pg_catalog.=) v_uid and x.email_confirmed_at is not null;
    v_domain := pg_catalog.split_part(coalesce(v_email, ''), '@', 2);
    v_ok := v_domain operator(pg_catalog.<>) ''
            and (v_app.join_config operator(pg_catalog.->) 'domains') operator(pg_catalog.?) v_domain;
  end if;

  if v_ok is not true then
    -- N3: every wrong proof counts against the account (back-off across all apps) and against the app
    -- (a block, checked before the proof, once the budget is spent).
    perform app_builder.throttle_fail(v_uid);
    perform app_builder.budget_fail(p_prefix, v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  -- S3: the cap counts members only (the creator's seat is reserved).
  if (select pg_catalog.count(*) from public.app_builder_app_users u
       where u.app_prefix operator(pg_catalog.=) p_prefix and u.seat operator(pg_catalog.=) 'member') >= v_app.user_cap then
    insert into app_builder.join_attempts (app_prefix, result) values (p_prefix, 'full');
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'app_full');
  end if;
  -- N5: new members per hour (the app row is locked above, so the count cannot race).
  if (select pg_catalog.count(*) from app_builder.join_attempts j
       where j.app_prefix operator(pg_catalog.=) p_prefix and j.result operator(pg_catalog.=) 'ok'
         and j.at operator(pg_catalog.>) (pg_catalog.now() operator(pg_catalog.-) pg_catalog.make_interval(hours => 1))) >= v_app.join_rate then
    insert into app_builder.join_attempts (app_prefix, result) values (p_prefix, 'rate');
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'join_rate_limited');
  end if;
  insert into app_builder.join_attempts (app_prefix, result) values (p_prefix, 'ok');

  insert into public.app_builder_app_users (app_prefix, user_id, status, seat, enrolled_by)
  values (p_prefix, v_uid, 'active', 'member', null) on conflict (app_prefix, user_id) do nothing;
  if v_app.join_method operator(pg_catalog.=) 'invite_code' then
    update app_builder.invite_codes set uses = uses + 1
     where app_prefix operator(pg_catalog.=) p_prefix
       and code_hash operator(pg_catalog.=) app_builder.code_hash(p_prefix, v_proof operator(pg_catalog.->>) 'code');
  end if;
  -- No role is handed out by join order. firstMember roles went to the
  -- creator when the app was configured (configure_app).
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

-- Front part of every roster action by an existing member: signed in, not
-- throttled, token app = P, caller active, app open and writable.
create or replace function app_builder.actor_check(p_uid pg_catalog.uuid, p pg_catalog.text)
returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_app public.app_builder_apps%rowtype;
begin
  if p_uid is null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'not_signed_in');
  end if;
  -- S3: the token must be this app's own. Refused before anything is counted:
  -- another app's code holding the user's token must not be able to burn the
  -- user's throttle here either.
  if app_builder.app() is distinct from p then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  if (app_builder.throttle_take(p_uid)) is not true then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;
  select * into v_app from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p;
  if not found then
    perform app_builder.throttle_fail(p_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  if v_app.closed_at is not null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'app_closed');
  end if;
  if v_app.write_frozen_at is not null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'app_frozen');
  end if;
  if (app_builder.in_app(p)) is not true then
    perform app_builder.throttle_fail(p_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  return null;
end;
$fn$;

create or replace function public.app_builder_grant_role(p_prefix pg_catalog.text, p_user_id pg_catalog.uuid, p_role pg_catalog.text)
returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := app_builder.uid();
  v_refusal pg_catalog.jsonb := app_builder.actor_check(v_uid, p_prefix);
  v_by pg_catalog.text;
  v_err pg_catalog.text;
begin
  if v_refusal is not null then
    return v_refusal;
  end if;
  select d.granted_by operator(pg_catalog.->>) 'role' into v_by from app_builder.role_defs d
   where d.app_prefix operator(pg_catalog.=) p_prefix and d.role operator(pg_catalog.=) p_role;
  if v_by is null or p_user_id is null or not app_builder.has_role(p_prefix, v_by) then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  v_err := app_builder.grant_role_checked(p_prefix, p_user_id, p_role, v_uid);
  if v_err is not null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', v_err);
  end if;
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

create or replace function public.app_builder_revoke_role(p_prefix pg_catalog.text, p_user_id pg_catalog.uuid, p_role pg_catalog.text)
returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := app_builder.uid();
  v_refusal pg_catalog.jsonb := app_builder.actor_check(v_uid, p_prefix);
  v_by pg_catalog.text;
begin
  if v_refusal is not null then
    return v_refusal;
  end if;
  select d.granted_by operator(pg_catalog.->>) 'role' into v_by from app_builder.role_defs d
   where d.app_prefix operator(pg_catalog.=) p_prefix and d.role operator(pg_catalog.=) p_role;
  if v_by is null or p_user_id is null or not app_builder.has_role(p_prefix, v_by) then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  delete from public.app_builder_app_roles x
   where x.app_prefix operator(pg_catalog.=) p_prefix and x.user_id operator(pg_catalog.=) p_user_id and x.role operator(pg_catalog.=) p_role;
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

create or replace function app_builder.set_status(p pg_catalog.text, p_user pg_catalog.uuid, p_from pg_catalog.text, p_to pg_catalog.text)
returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := app_builder.uid();
  v_refusal pg_catalog.jsonb := app_builder.actor_check(v_uid, p);
begin
  if v_refusal is not null then
    return v_refusal;
  end if;
  -- the caller needs a role that may suspend; a role-holder with that power
  -- cannot be suspended through this RPC (and nobody suspends themselves)
  if p_user is null or p_user operator(pg_catalog.=) v_uid
     or not exists (select 1 from public.app_builder_app_roles x join app_builder.role_defs d
                      on d.app_prefix operator(pg_catalog.=) x.app_prefix and d.role operator(pg_catalog.=) x.role
                     where x.app_prefix operator(pg_catalog.=) p and x.user_id operator(pg_catalog.=) v_uid and d.can_suspend)
     or exists (select 1 from public.app_builder_app_roles x join app_builder.role_defs d
                  on d.app_prefix operator(pg_catalog.=) x.app_prefix and d.role operator(pg_catalog.=) x.role
                 where x.app_prefix operator(pg_catalog.=) p and x.user_id operator(pg_catalog.=) p_user and d.can_suspend)
     or not exists (select 1 from public.app_builder_app_users u
                     where u.app_prefix operator(pg_catalog.=) p and u.user_id operator(pg_catalog.=) p_user and u.status operator(pg_catalog.=) p_from) then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  update public.app_builder_app_users set status = p_to
   where app_prefix operator(pg_catalog.=) p and user_id operator(pg_catalog.=) p_user and status operator(pg_catalog.=) p_from;
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

create or replace function public.app_builder_suspend(p_prefix pg_catalog.text, p_user_id pg_catalog.uuid)
returns pg_catalog.jsonb
language sql volatile security definer set search_path = pg_catalog, pg_temp
return app_builder.set_status(p_prefix, p_user_id, 'active', 'suspended');

create or replace function public.app_builder_unsuspend(p_prefix pg_catalog.text, p_user_id pg_catalog.uuid)
returns pg_catalog.jsonb
language sql volatile security definer set search_path = pg_catalog, pg_temp
return app_builder.set_status(p_prefix, p_user_id, 'suspended', 'active');

-- Approval join (A-2): the approver role decides a pending request.
create or replace function public.app_builder_decide(p_prefix pg_catalog.text, p_user_id pg_catalog.uuid, p_approve pg_catalog.bool)
returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := app_builder.uid();
  v_refusal pg_catalog.jsonb := app_builder.actor_check(v_uid, p_prefix);
  v_app public.app_builder_apps%rowtype;
begin
  if v_refusal is not null then
    return v_refusal;
  end if;
  select * into v_app from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p_prefix for no key update;
  if v_app.join_method operator(pg_catalog.<>) 'approval'
     or p_user_id is null
     or not app_builder.has_role(p_prefix, v_app.join_config operator(pg_catalog.->>) 'approverRole')
     or exists (select 1 from app_builder.bans b where b.app_prefix operator(pg_catalog.=) p_prefix and b.user_id operator(pg_catalog.=) p_user_id)
     or not exists (select 1 from app_builder.join_requests r where r.app_prefix operator(pg_catalog.=) p_prefix and r.user_id operator(pg_catalog.=) p_user_id) then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  if p_approve then
    if (select pg_catalog.count(*) from public.app_builder_app_users u
         where u.app_prefix operator(pg_catalog.=) p_prefix and u.seat operator(pg_catalog.=) 'member') >= v_app.user_cap then
      return pg_catalog.jsonb_build_object('ok', false, 'error', 'app_full');
    end if;
    insert into public.app_builder_app_users (app_prefix, user_id, status, seat, enrolled_by)
    values (p_prefix, p_user_id, 'active', 'member', v_uid) on conflict (app_prefix, user_id) do nothing;
  end if;
  delete from app_builder.join_requests r where r.app_prefix operator(pg_catalog.=) p_prefix and r.user_id operator(pg_catalog.=) p_user_id;
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

-- Leaving needs no one's permission. A suspended row stays (leaving and
-- re-enrolling must not lift a suspension). Roles go with the row.
create or replace function public.app_builder_leave(p_prefix pg_catalog.text)
returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := app_builder.uid();
begin
  if v_uid is null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'not_signed_in');
  end if;
  -- S3: only with this app's own token (a token for another app removed the
  -- owner of this one before).
  if app_builder.app() is distinct from p_prefix then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  -- The creator's seat is the app's owner: it cannot leave, and nothing
  -- hands its roles to anyone else.
  if exists (select 1 from public.app_builder_app_users u
              where u.app_prefix operator(pg_catalog.=) p_prefix and u.user_id operator(pg_catalog.=) v_uid and u.seat operator(pg_catalog.=) 'creator') then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'creator_cannot_leave');
  end if;
  delete from public.app_builder_app_users u
   where u.app_prefix operator(pg_catalog.=) p_prefix and u.user_id operator(pg_catalog.=) v_uid and u.status operator(pg_catalog.=) 'active' and u.seat operator(pg_catalog.=) 'member';
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

-- S3: the creator removes a member (roles go with the row). The creator's own
-- seat cannot be removed. Needs the app's own token, like every roster action.
create or replace function public.app_builder_remove_member(p_prefix pg_catalog.text, p_user_id pg_catalog.uuid)
returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := app_builder.uid();
  v_refusal pg_catalog.jsonb := app_builder.actor_check(v_uid, p_prefix);
begin
  if v_refusal is not null then
    return v_refusal;
  end if;
  if p_user_id is null
     or not exists (select 1 from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p_prefix and a.creator_id operator(pg_catalog.=) v_uid) then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  if exists (select 1 from public.app_builder_app_users u where u.app_prefix operator(pg_catalog.=) p_prefix and u.user_id operator(pg_catalog.=) p_user_id and u.seat operator(pg_catalog.=) 'creator') then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'creator_cannot_leave');
  end if;
  -- N4: removal is a ban (the row, the roles, and the way back in).
  insert into app_builder.bans (app_prefix, user_id, banned_by) values (p_prefix, p_user_id, v_uid) on conflict (app_prefix, user_id) do nothing;
  delete from public.app_builder_app_users u
   where u.app_prefix operator(pg_catalog.=) p_prefix and u.user_id operator(pg_catalog.=) p_user_id and u.seat operator(pg_catalog.=) 'member';
  return pg_catalog.jsonb_build_object('ok', true, 'banned', true);
end;
$fn$;

-- N4: the creator lets a removed account try again.
create or replace function public.app_builder_forgive(p_prefix pg_catalog.text, p_user_id pg_catalog.uuid)
returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := app_builder.uid();
  v_refusal pg_catalog.jsonb := app_builder.actor_check(v_uid, p_prefix);
begin
  if v_refusal is not null then
    return v_refusal;
  end if;
  if p_user_id is null
     or not exists (select 1 from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p_prefix and a.creator_id operator(pg_catalog.=) v_uid) then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  delete from app_builder.bans b where b.app_prefix operator(pg_catalog.=) p_prefix and b.user_id operator(pg_catalog.=) p_user_id;
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

-- N5: the creator sees who holds the seats (ids, times, status; no emails) and can evict.
create or replace function public.app_builder_members(p_prefix pg_catalog.text)
returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := app_builder.uid();
  v_refusal pg_catalog.jsonb := app_builder.actor_check(v_uid, p_prefix);
begin
  if v_refusal is not null then
    return v_refusal;
  end if;
  if not exists (select 1 from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p_prefix and a.creator_id operator(pg_catalog.=) v_uid) then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  return pg_catalog.jsonb_build_object('ok', true,
    'members', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('user_id', u.user_id, 'status', u.status, 'seat', u.seat, 'enrolled_at', u.enrolled_at) order by u.enrolled_at), '[]'::pg_catalog.jsonb)
                  from public.app_builder_app_users u where u.app_prefix operator(pg_catalog.=) p_prefix),
    'banned', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('user_id', b.user_id, 'banned_at', b.banned_at) order by b.banned_at), '[]'::pg_catalog.jsonb)
                 from app_builder.bans b where b.app_prefix operator(pg_catalog.=) p_prefix));
end;
$fn$;

-- S7: the creator clears the failure budget and the approval queue.
create or replace function public.app_builder_reset_limits(p_prefix pg_catalog.text)
returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := app_builder.uid();
  v_refusal pg_catalog.jsonb := app_builder.actor_check(v_uid, p_prefix);
begin
  if v_refusal is not null then
    return v_refusal;
  end if;
  if not exists (select 1 from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p_prefix and a.creator_id operator(pg_catalog.=) v_uid) then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  update public.app_builder_apps set fail_count = 0, fail_window_started_at = null, block_until = null, block_level = 0 where app_prefix operator(pg_catalog.=) p_prefix;
  delete from app_builder.join_requests r where r.app_prefix operator(pg_catalog.=) p_prefix;
  -- N5: the creator who evicted a flood clears the new-member window too
  delete from app_builder.join_attempts j where j.app_prefix operator(pg_catalog.=) p_prefix and j.result in ('ok', 'rate', 'full');
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

-- N3: the creator rotates the invite code: every earlier code stops working,
-- the app's block and failure count are cleared, and the NEW code is returned
-- once. Legitimate joiners get the new code from the creator.
create or replace function public.app_builder_rotate_code(p_prefix pg_catalog.text)
returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := app_builder.uid();
  v_refusal pg_catalog.jsonb := app_builder.actor_check(v_uid, p_prefix);
begin
  if v_refusal is not null then
    return v_refusal;
  end if;
  if not exists (select 1 from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p_prefix and a.creator_id operator(pg_catalog.=) v_uid and a.join_method operator(pg_catalog.=) 'invite_code') then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  return pg_catalog.jsonb_build_object('ok', true, 'code', app_builder.issue_invite_code(p_prefix, null, null, true));
end;
$fn$;

-- N3: what the creator sees of join attempts: counts and times, never user ids or codes.
create or replace function public.app_builder_join_attempts(p_prefix pg_catalog.text)
returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := app_builder.uid();
  v_refusal pg_catalog.jsonb := app_builder.actor_check(v_uid, p_prefix);
  v_app public.app_builder_apps%rowtype;
begin
  if v_refusal is not null then
    return v_refusal;
  end if;
  select * into v_app from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p_prefix and a.creator_id operator(pg_catalog.=) v_uid;
  if not found then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  return pg_catalog.jsonb_build_object('ok', true,
    'blocked_until', v_app.block_until, 'block_level', v_app.block_level, 'failures_in_window', v_app.fail_count, 'fail_budget', v_app.fail_budget,
    'last_hour', (select pg_catalog.jsonb_object_agg(r.result, r.n) from (select j.result, pg_catalog.count(*)::pg_catalog.int4 n from app_builder.join_attempts j
                   where j.app_prefix operator(pg_catalog.=) p_prefix and j.at operator(pg_catalog.>) (pg_catalog.now() operator(pg_catalog.-) pg_catalog.make_interval(hours => 1)) group by j.result) r),
    'recent', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('at', r.at, 'result', r.result) order by r.at desc), '[]'::pg_catalog.jsonb)
                 from (select j.at, j.result from app_builder.join_attempts j where j.app_prefix operator(pg_catalog.=) p_prefix order by j.at desc limit 20) r));
end;
$fn$;

-- ---------------------------------------------------------------------------
-- Platform-only functions (admin connection; execute revoked from everyone
-- else below). Invoker functions: they run with the admin's own rights.
-- ---------------------------------------------------------------------------
create or replace function app_builder.provision_app(p_prefix pg_catalog.text, p_slug pg_catalog.text, p_project_id pg_catalog.text,
                                                      p_creator pg_catalog.uuid default null)
returns pg_catalog.name
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_role pg_catalog.name := ('app_' operator(pg_catalog.||) p_prefix operator(pg_catalog.||) '_owner')::pg_catalog.name;
  v_admin pg_catalog.name := current_user;
begin
  if p_prefix is null or p_prefix !~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$' or pg_catalog.length(p_prefix) > 30
     or p_prefix ~ '^(app_builder|pg_)'
     or p_prefix in ('public', 'auth', 'storage', 'extensions', 'graphql', 'graphql_public', 'realtime', 'vault',
                     'supabase_functions', 'supabase_migrations', 'net', 'cron', 'pgsodium', 'pgbouncer',
                     'information_schema', 'platform') then
    raise exception 'provision_app: invalid prefix';
  end if;
  if exists (select 1 from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p_prefix
              and (a.app_slug operator(pg_catalog.<>) p_slug or a.project_id operator(pg_catalog.<>) p_project_id)) then
    raise exception 'provision_app: prefix belongs to another project';
  end if;
  if exists (select 1 from pg_catalog.pg_namespace n
              where n.nspname operator(pg_catalog.=) p_prefix
                and n.nspowner operator(pg_catalog.<>) coalesce((select r.oid from pg_catalog.pg_roles r where r.rolname operator(pg_catalog.=) v_role), 0::pg_catalog.oid)) then
    raise exception 'provision_app: schema name % is taken', p_prefix;
  end if;
  if exists (select 1 from pg_catalog.pg_roles r where r.rolname operator(pg_catalog.=) v_role)
     and not exists (select 1 from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p_prefix) then
    raise exception 'provision_app: role % exists but is not a registered app', v_role;
  end if;

  insert into public.app_builder_apps (app_prefix, app_slug, project_id, creator_id)
  values (p_prefix, p_slug, p_project_id, p_creator) on conflict (app_prefix) do nothing;
  -- S3: the creator holds a reserved seat from the start, outside the cap.
  -- firstMember roles are granted to this seat by configure_app.
  if p_creator is not null then
    if (select a.creator_id from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p_prefix) is distinct from p_creator then
      raise exception 'provision_app: the app already has another creator';
    end if;
    insert into public.app_builder_app_users (app_prefix, user_id, status, seat, enrolled_by)
    values (p_prefix, p_creator, 'active', 'creator', p_creator) on conflict (app_prefix, user_id) do nothing;
  end if;

  -- The owner role cannot log in, owns only this app's objects and holds no
  -- other privilege. There is no app login and no app session (X3).
  if not exists (select 1 from pg_catalog.pg_roles r where r.rolname operator(pg_catalog.=) v_role) then
    execute pg_catalog.format('create role %I nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication', v_role);
  end if;
  execute pg_catalog.format('grant %I to %I with inherit true, set true', v_role, v_admin);
  execute pg_catalog.format('create schema if not exists %I authorization %I', p_prefix, v_role);
  execute pg_catalog.format('revoke all on schema %I from public', p_prefix);
  execute pg_catalog.format('grant usage on schema %I to anon, app_builder_member', p_prefix);
  return v_role;
end;
$fn$;

-- Removes the app's objects. What belongs to the app is decided by EXACT
-- name equality (app_builder.owns_name: the text before the first '__' equals
-- the prefix, no pattern anywhere), by the owner role, and by the exact
-- schema P; never by a LIKE (S1). Before anything is dropped the list is
-- built and compared with the registry (app_builder.expected): an object
-- that the compiler did not create makes the teardown stop, unless p_force.
create or replace function app_builder.teardown_plan(p_prefix pg_catalog.text)
returns pg_catalog.text[]
language plpgsql stable set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_role pg_catalog.name := ('app_' operator(pg_catalog.||) p_prefix operator(pg_catalog.||) '_owner')::pg_catalog.name;
  v_roleoid pg_catalog.oid := (select r.oid from pg_catalog.pg_roles r where r.rolname operator(pg_catalog.=) v_role);
  v_sch pg_catalog.oid := (select n.oid from pg_catalog.pg_namespace n where n.nspname operator(pg_catalog.=) p_prefix);
  v_exp pg_catalog.jsonb := (select e.objects from app_builder.expected e where e.app_prefix operator(pg_catalog.=) p_prefix);
  v_all pg_catalog.text[];
  v_known pg_catalog.text[];
begin
  select pg_catalog.array_agg(x order by x) into v_all from (
    select 'relation ' operator(pg_catalog.||) c.relname::pg_catalog.text as x from pg_catalog.pg_class c
     where c.relnamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and (app_builder.owns_name(p_prefix, c.relname::pg_catalog.text) or c.relowner operator(pg_catalog.=) v_roleoid)
    union
    select 'relation ' operator(pg_catalog.||) c.relname::pg_catalog.text from pg_catalog.pg_class c
     where c.relnamespace operator(pg_catalog.=) v_sch and c.relkind in ('r', 'p', 'v', 'm', 'f')
    union
    select 'function ' operator(pg_catalog.||) n.nspname::pg_catalog.text operator(pg_catalog.||) '.' operator(pg_catalog.||) pr.proname::pg_catalog.text
      from pg_catalog.pg_proc pr join pg_catalog.pg_namespace n on n.oid operator(pg_catalog.=) pr.pronamespace
     where (n.nspname operator(pg_catalog.=) 'public' and (app_builder.owns_name(p_prefix, pr.proname::pg_catalog.text) or pr.proowner operator(pg_catalog.=) v_roleoid))
        or n.oid operator(pg_catalog.=) v_sch
  ) q;
  if v_exp is null then
    return v_all;
  end if;
  -- everything that is not in the registry
  select pg_catalog.array_agg(x order by x) into v_known from (
    select 'relation ' operator(pg_catalog.||) e as x from pg_catalog.jsonb_array_elements_text(v_exp operator(pg_catalog.->) 'relations') e
    union
    select 'function ' operator(pg_catalog.||) e from pg_catalog.jsonb_array_elements_text(v_exp operator(pg_catalog.->) 'functions') e
  ) k;
  return array(select x from pg_catalog.unnest(coalesce(v_all, array[]::pg_catalog.text[])) x
                where not (x operator(pg_catalog.=) any (coalesce(v_known, array[]::pg_catalog.text[]))));
end;
$fn$;

create or replace function app_builder.teardown_app(p_prefix pg_catalog.text, p_force pg_catalog.bool default false)
returns void
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_role pg_catalog.name := ('app_' operator(pg_catalog.||) p_prefix operator(pg_catalog.||) '_owner')::pg_catalog.name;
  v_sch pg_catalog.oid;
  v_unexpected pg_catalog.text[];
  r pg_catalog.record;
begin
  if p_prefix is null or p_prefix !~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$' then
    raise exception 'teardown_app: invalid prefix';
  end if;
  v_unexpected := app_builder.teardown_plan(p_prefix);
  -- the registry says what the compiler created; anything else found under
  -- this app's name or owner stops the teardown (dry-run gate)
  if v_unexpected is not null and pg_catalog.cardinality(v_unexpected) operator(pg_catalog.>) 0 and not p_force then
    raise exception 'teardown_app: objects that the registry does not list: %', pg_catalog.array_to_string(v_unexpected, ', ');
  end if;
  v_sch := (select n.oid from pg_catalog.pg_namespace n where n.nspname operator(pg_catalog.=) p_prefix);
  for r in select c.relname, c.relkind from pg_catalog.pg_class c
            where c.relnamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace
              and app_builder.owns_name(p_prefix, c.relname::pg_catalog.text) and c.relkind in ('r', 'p', 'v', 'm', 'f')
            order by (c.relkind operator(pg_catalog.=) 'v') desc
  loop
    if r.relkind operator(pg_catalog.=) 'v' then
      execute pg_catalog.format('drop view if exists public.%I cascade', r.relname);
    elsif r.relkind operator(pg_catalog.=) 'm' then
      execute pg_catalog.format('drop materialized view if exists public.%I cascade', r.relname);
    else
      execute pg_catalog.format('drop table if exists public.%I cascade', r.relname);
    end if;
  end loop;
  for r in select p.oid::pg_catalog.regprocedure::pg_catalog.text sig from pg_catalog.pg_proc p
            where p.pronamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace
              and app_builder.owns_name(p_prefix, p.proname::pg_catalog.text)
  loop
    execute pg_catalog.format('drop function if exists %s cascade', r.sig);
  end loop;
  for r in select t.typname from pg_catalog.pg_type t
            where t.typnamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace
              and app_builder.owns_name(p_prefix, t.typname::pg_catalog.text) and t.typtype in ('d', 'e', 'b', 'r')
  loop
    execute pg_catalog.format('drop type if exists public.%I cascade', r.typname);
  end loop;
  execute pg_catalog.format('drop schema if exists %I cascade', p_prefix);
  if exists (select 1 from pg_catalog.pg_roles x where x.rolname operator(pg_catalog.=) v_role) then
    execute pg_catalog.format('drop owned by %I cascade', v_role);
    execute pg_catalog.format('drop role %I', v_role);
  end if;
  delete from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p_prefix;
end;
$fn$;

-- spec -> registry: join method and roles. p_join: {"method":..., ...},
-- p_roles: [{"name","grantedBy","max","canSuspend"}].
create or replace function app_builder.configure_app(p pg_catalog.text, p_project_id pg_catalog.text, p_join pg_catalog.jsonb, p_roles pg_catalog.jsonb)
returns void
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_method pg_catalog.text := p_join operator(pg_catalog.->>) 'method';
  v_role pg_catalog.jsonb;
  v_keys pg_catalog.text[];
  v_by pg_catalog.jsonb;
  v_creator pg_catalog.uuid;
begin
  perform app_builder.assert_project(p, p_project_id);
  if v_method is null or v_method not in ('anyone', 'invite_code', 'approval', 'email_domain') then
    raise exception 'configure_app: bad join method';
  end if;
  if pg_catalog.jsonb_typeof(p_roles) operator(pg_catalog.<>) 'array' or pg_catalog.jsonb_array_length(p_roles) > 20 then
    raise exception 'configure_app: roles must be an array of at most 20';
  end if;
  if v_method operator(pg_catalog.=) 'email_domain'
     and (pg_catalog.jsonb_typeof(p_join operator(pg_catalog.->) 'domains') is distinct from 'array'
          or pg_catalog.jsonb_array_length(p_join operator(pg_catalog.->) 'domains') not between 1 and 20) then
    raise exception 'configure_app: email_domain needs 1 to 20 domains';
  end if;
  if v_method operator(pg_catalog.=) 'approval'
     and not exists (select 1 from pg_catalog.jsonb_array_elements(p_roles) e where (e operator(pg_catalog.->>) 'name') operator(pg_catalog.=) (p_join operator(pg_catalog.->>) 'approverRole')) then
    raise exception 'configure_app: approval needs approverRole to be one of the roles';
  end if;
  delete from app_builder.role_defs d where d.app_prefix operator(pg_catalog.=) p;
  for v_role in select e from pg_catalog.jsonb_array_elements(p_roles) e loop
    v_by := v_role operator(pg_catalog.->) 'grantedBy';
    select pg_catalog.array_agg(k order by k) into v_keys from pg_catalog.jsonb_object_keys(v_by) k;
    if v_keys is distinct from array['code']::pg_catalog.text[] and v_keys is distinct from array['role']::pg_catalog.text[]
       and v_keys is distinct from array['firstMember']::pg_catalog.text[] then
      raise exception 'configure_app: bad grantedBy';
    end if;
    insert into app_builder.role_defs (app_prefix, role, granted_by, max_count, can_suspend)
    values (p, v_role operator(pg_catalog.->>) 'name', v_by, (v_role operator(pg_catalog.->>) 'max')::pg_catalog.int4,
            coalesce((v_role operator(pg_catalog.->>) 'canSuspend')::pg_catalog.bool, false));
  end loop;
  update public.app_builder_apps set join_method = v_method, join_config = p_join where app_prefix operator(pg_catalog.=) p;
  -- S3: roles that go to "the first member" go to the app's creator, who holds
  -- a reserved seat since provisioning. Join order never grants a role. An app
  -- provisioned without a creator leaves them ungranted (the platform grants
  -- them with admin_grant_role).
  select a.creator_id into v_creator from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p;
  if v_creator is not null then
    for v_role in select e from pg_catalog.jsonb_array_elements(p_roles) e where (e operator(pg_catalog.->) 'grantedBy' operator(pg_catalog.->) 'firstMember') is not null loop
      perform app_builder.grant_role_checked(p, v_creator, v_role operator(pg_catalog.->>) 'name', null);
    end loop;
  end if;
end;
$fn$;

create or replace function app_builder.admin_grant_role(p pg_catalog.text, p_user pg_catalog.uuid, p_role pg_catalog.text)
returns pg_catalog.text
language sql volatile set search_path = pg_catalog, pg_temp
return app_builder.grant_role_checked(p, p_user, p_role, null);

create or replace function app_builder.admin_revoke_role(p pg_catalog.text, p_user pg_catalog.uuid, p_role pg_catalog.text)
returns void
language sql volatile set search_path = pg_catalog, pg_temp
begin atomic
  delete from public.app_builder_app_roles x
   where x.app_prefix operator(pg_catalog.=) p and x.user_id operator(pg_catalog.=) p_user and x.role operator(pg_catalog.=) p_role;
end;

create or replace function app_builder.admin_set_status(p pg_catalog.text, p_user pg_catalog.uuid, p_status pg_catalog.text)
returns void
language sql volatile set search_path = pg_catalog, pg_temp
begin atomic
  update public.app_builder_app_users set status = p_status
   where app_prefix operator(pg_catalog.=) p and user_id operator(pg_catalog.=) p_user;
end;

-- Security re-review N1: every account of B that a shared-data app uses belongs to the ONE app it was created in. All apps share
-- B's login, and a password is typed into screens the app's creator controls; without this, app X could send what its users type
-- home and sign them in to app Y through the relay. The relay (platform-only connection, never the API) binds an account at
-- sign-up and refuses sign-in, refresh, enrolment and the owner claim for any other app - and for accounts with no row at all
-- (users of the older private apps). One e-mail address = one shared-data app, until per-app accounts exist.
create table if not exists app_builder.accounts (
  user_id pg_catalog.uuid primary key references auth.users (id) on delete cascade,
  home_app pg_catalog.text not null references public.app_builder_apps (app_prefix) on delete cascade,
  created_at pg_catalog.timestamptz not null default pg_catalog.now()
);
revoke all on app_builder.accounts from public, anon, authenticated, service_role, app_builder_member;

-- Binds a fresh account to the app it signed up in; true when the account's home is (now) p. Platform-only.
create or replace function app_builder.bind_account(p_user pg_catalog.uuid, p pg_catalog.text)
returns pg_catalog.bool
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $fn$
begin
  insert into app_builder.accounts (user_id, home_app) values (p_user, p) on conflict (user_id) do nothing;
  return exists (select 1 from app_builder.accounts a where a.user_id operator(pg_catalog.=) p_user and a.home_app operator(pg_catalog.=) p);
end;
$fn$;

-- Is p the account's home app? (false for an account of another app and for one with no row). Platform-only.
create or replace function app_builder.account_in(p_user pg_catalog.uuid, p pg_catalog.text)
returns pg_catalog.bool
language sql stable security definer set search_path = pg_catalog, pg_temp
return exists (select 1 from app_builder.accounts a where a.user_id operator(pg_catalog.=) p_user and a.home_app operator(pg_catalog.=) p);

-- S3 for apps provisioned without a creator (shared-data apps: the creator's platform account lives in the platform database,
-- not in this project's auth.users). The relay calls this once the creator has proved who they are with the owner code
-- shown to them on the platform (relay/core.js claimOwner): the presenting account becomes the app's creator (creator-only
-- RPCs) and its seat the reserved creator seat. Only when there is no creator yet; never by e-mail. Platform-only.
create or replace function app_builder.admin_set_creator(p pg_catalog.text, p_user pg_catalog.uuid)
returns pg_catalog.bool
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $fn$
begin
  update public.app_builder_apps set creator_id = p_user
   where app_prefix operator(pg_catalog.=) p and creator_id is null;
  if not found then
    return false;
  end if;
  update public.app_builder_app_users set seat = 'creator'
   where app_prefix operator(pg_catalog.=) p and user_id operator(pg_catalog.=) p_user;
  return true;
end;
$fn$;

-- S8: a compiled script is bound to the app the platform provisioned: every
-- registry write names the project and is refused when it is not the project
-- that owns the prefix (the spec text never decides which app is changed).
create or replace function app_builder.assert_project(p pg_catalog.text, p_project_id pg_catalog.text)
returns void
language plpgsql stable set search_path = pg_catalog, pg_temp
as $fn$
begin
  if p is null or p_project_id is null
     or not exists (select 1 from public.app_builder_apps a
                     where a.app_prefix operator(pg_catalog.=) p and a.project_id operator(pg_catalog.=) p_project_id) then
    raise exception 'assert_project: app % is not provisioned for this project', p;
  end if;
end;
$fn$;

create or replace function app_builder.set_expected(p pg_catalog.text, p_project_id pg_catalog.text, p_objects pg_catalog.jsonb)
returns void
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $fn$
begin
  perform app_builder.assert_project(p, p_project_id);
  insert into app_builder.expected (app_prefix, objects) values (p, p_objects)
  on conflict (app_prefix) do update set objects = excluded.objects, oids = null, snapshot = null, recorded_at = pg_catalog.now();
end;
$fn$;

-- The registry of exact objects (S1): after the script created everything,
-- the OIDs of the listed relations and functions are recorded. verify_app
-- compares them, so a table dropped and re-created under the same name is
-- noticed.
create or replace function app_builder.record_oids(p pg_catalog.text, p_project_id pg_catalog.text)
returns void
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_exp pg_catalog.jsonb;
  v_rel pg_catalog.jsonb := '{}'::pg_catalog.jsonb;
  v_fn pg_catalog.jsonb := '{}'::pg_catalog.jsonb;
  x pg_catalog.text;
  v_oid pg_catalog.oid;
begin
  perform app_builder.assert_project(p, p_project_id);
  select e.objects into v_exp from app_builder.expected e where e.app_prefix operator(pg_catalog.=) p;
  if v_exp is null then
    raise exception 'record_oids: no expected list';
  end if;
  for x in select pg_catalog.jsonb_array_elements_text(v_exp operator(pg_catalog.->) 'relations') loop
    select c.oid into v_oid from pg_catalog.pg_class c
     where c.relnamespace in ('public'::pg_catalog.regnamespace, pg_catalog.to_regnamespace(p)) and c.relname operator(pg_catalog.=) x;
    if v_oid is null then raise exception 'record_oids: relation % does not exist', x; end if;
    v_rel := v_rel operator(pg_catalog.||) pg_catalog.jsonb_build_object(x, v_oid::pg_catalog.int8);
  end loop;
  for x in select pg_catalog.jsonb_array_elements_text(v_exp operator(pg_catalog.->) 'functions') loop
    select pr.oid into v_oid from pg_catalog.pg_proc pr join pg_catalog.pg_namespace n on n.oid operator(pg_catalog.=) pr.pronamespace
     where n.nspname operator(pg_catalog.=) pg_catalog.split_part(x, '.', 1) and pr.proname operator(pg_catalog.=) pg_catalog.split_part(x, '.', 2);
    if v_oid is null then raise exception 'record_oids: function % does not exist', x; end if;
    v_fn := v_fn operator(pg_catalog.||) pg_catalog.jsonb_build_object(x, v_oid::pg_catalog.int8);
  end loop;
  update app_builder.expected set oids = pg_catalog.jsonb_build_object('relations', v_rel, 'functions', v_fn) where app_prefix operator(pg_catalog.=) p;
end;
$fn$;

-- Rules the compiler registered for the automation queue.
create or replace function app_builder.set_rules(p pg_catalog.text, p_project_id pg_catalog.text, p_rules pg_catalog.text[])
returns void
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $fn$
begin
  perform app_builder.assert_project(p, p_project_id);
  delete from app_builder.rules r where r.app_prefix operator(pg_catalog.=) p;
  insert into app_builder.rules (app_prefix, rule) select p, x from pg_catalog.unnest(p_rules) x;
end;
$fn$;

-- S7: the platform raises the cap or the failure budget for one app.
create or replace function app_builder.admin_set_limits(p pg_catalog.text, p_user_cap pg_catalog.int4, p_fail_budget pg_catalog.int4, p_join_rate pg_catalog.int4 default null)
returns void
language sql volatile set search_path = pg_catalog, pg_temp
begin atomic
  update public.app_builder_apps
     set user_cap = coalesce(p_user_cap, user_cap), fail_budget = coalesce(p_fail_budget, fail_budget), join_rate = coalesce(p_join_rate, join_rate)
   where app_prefix operator(pg_catalog.=) p;
end;

-- S4: the per-app credential. The relay mints a token for app P only when it
-- is shown P's own credential in addition to the user's login (and the user
-- is an active member, or is joining). Issuing returns the secret ONCE; only
-- a hash is stored; issuing again replaces it (rotation).
create or replace function app_builder.issue_app_credential(p pg_catalog.text)
returns pg_catalog.text
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_secret pg_catalog.text := 'ab_' operator(pg_catalog.||) pg_catalog.replace(pg_catalog.gen_random_uuid()::pg_catalog.text operator(pg_catalog.||) pg_catalog.gen_random_uuid()::pg_catalog.text, '-', '');
begin
  if not exists (select 1 from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p) then
    raise exception 'issue_app_credential: unknown app';
  end if;
  insert into app_builder.app_credentials (app_prefix, secret_hash) values (p, pg_catalog.sha256(pg_catalog.convert_to(p operator(pg_catalog.||) ':' operator(pg_catalog.||) v_secret, 'UTF8')))
  on conflict (app_prefix) do update set secret_hash = excluded.secret_hash, issued_at = pg_catalog.now();
  return v_secret;
end;
$fn$;

create or replace function app_builder.check_app_credential(p pg_catalog.text, p_secret pg_catalog.text)
returns pg_catalog.bool
language sql stable set search_path = pg_catalog, pg_temp
return p_secret is not null and exists (select 1 from app_builder.app_credentials c
        where c.app_prefix operator(pg_catalog.=) p
          and c.secret_hash operator(pg_catalog.=) pg_catalog.sha256(pg_catalog.convert_to(p operator(pg_catalog.||) ':' operator(pg_catalog.||) p_secret, 'UTF8')));

-- May the relay mint a token for this user and app? Needs the app's own
-- credential AND an active roster seat (joining goes through enrolment with a
-- join-time token, minted with the credential and the join proof; the relay
-- requirement is in the design report).
create or replace function app_builder.may_mint(p pg_catalog.text, p_uid pg_catalog.uuid, p_secret pg_catalog.text)
returns pg_catalog.bool
language sql stable set search_path = pg_catalog, pg_temp
return app_builder.check_app_credential(p, p_secret)
   and exists (select 1 from public.app_builder_app_users u
                where u.app_prefix operator(pg_catalog.=) p and u.user_id operator(pg_catalog.=) p_uid and u.status operator(pg_catalog.=) 'active');

-- ---------------------------------------------------------------------------
-- N2: content, not names. snapshot(p) is the complete, normalised state of
-- everything that belongs to app P: for every relation its owner, RLS and
-- FORCE RLS, persistence, privileges (table and column level), columns with
-- type / default / identity / generated, constraints and indexes as the
-- database deparses them, every policy with command, roles, permissive flag
-- and the USING / WITH CHECK expressions (pg_get_expr, so the stored parse
-- tree and not the text that was typed), every trigger with its enabled
-- state and definition, rewrite rules; for every function the full
-- definition (md5 of pg_get_functiondef), owner, SECURITY DEFINER flag,
-- volatility, strictness, search_path and other settings, language, and its
-- EXECUTE privileges; the owner role's attributes and memberships, the
-- schema's owner and privileges, the default privileges that apply to the
-- owner role or to schema P, and everything else the owner role owns.
-- The compiled script records the snapshot as its last act (record_snapshot);
-- verify_app recomputes it and any difference, in either direction, fails.
-- ---------------------------------------------------------------------------
create or replace function app_builder.snapshot(p pg_catalog.text)
returns pg_catalog.jsonb
language plpgsql stable set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_role pg_catalog.name := ('app_' operator(pg_catalog.||) p operator(pg_catalog.||) '_owner')::pg_catalog.name;
  v_roleoid pg_catalog.oid := (select r.oid from pg_catalog.pg_roles r where r.rolname operator(pg_catalog.=) v_role);
  v_sch pg_catalog.oid := (select n.oid from pg_catalog.pg_namespace n where n.nspname operator(pg_catalog.=) p);
  v_rels pg_catalog.jsonb;
  v_fns pg_catalog.jsonb;
  v_misc pg_catalog.jsonb;
begin
  select coalesce(pg_catalog.jsonb_object_agg(q.k, q.v), '{}'::pg_catalog.jsonb) into v_rels from (
    select (c.relnamespace::pg_catalog.regnamespace::pg_catalog.text operator(pg_catalog.||) '.' operator(pg_catalog.||) c.relname::pg_catalog.text) k,
      pg_catalog.jsonb_build_object(
        'kind', c.relkind, 'owner', pg_catalog.pg_get_userbyid(c.relowner), 'rls', c.relrowsecurity, 'force_rls', c.relforcerowsecurity,
        'persistence', c.relpersistence, 'options', c.reloptions, 'partition', c.relispartition, 'acl_default', c.relacl is null,
        'view_def', case when c.relkind operator(pg_catalog.=) 'v' then pg_catalog.pg_get_viewdef(c.oid, true) end,
        'acl', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(case a.grantee when 0 then 'public' else pg_catalog.pg_get_userbyid(a.grantee) end, a.privilege_type, a.is_grantable, pg_catalog.pg_get_userbyid(a.grantor)) order by case a.grantee when 0 then 'public' else pg_catalog.pg_get_userbyid(a.grantee) end, a.privilege_type), '[]'::pg_catalog.jsonb)
                  from pg_catalog.aclexplode(c.relacl) a),
        'columns', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(at.attname, pg_catalog.format_type(at.atttypid, at.atttypmod), at.attnotnull, pg_catalog.pg_get_expr(ad.adbin, ad.adrelid), at.attgenerated, at.attidentity,
                       (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(case a.grantee when 0 then 'public' else pg_catalog.pg_get_userbyid(a.grantee) end, a.privilege_type) order by case a.grantee when 0 then 'public' else pg_catalog.pg_get_userbyid(a.grantee) end, a.privilege_type), '[]'::pg_catalog.jsonb) from pg_catalog.aclexplode(at.attacl) a)) order by at.attnum), '[]'::pg_catalog.jsonb)
                      from pg_catalog.pg_attribute at left join pg_catalog.pg_attrdef ad on ad.adrelid operator(pg_catalog.=) at.attrelid and ad.adnum operator(pg_catalog.=) at.attnum
                     where at.attrelid operator(pg_catalog.=) c.oid and at.attnum operator(pg_catalog.>) 0 and not at.attisdropped),
        'constraints', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(k2.conname, k2.contype, pg_catalog.pg_get_constraintdef(k2.oid), k2.convalidated) order by k2.conname), '[]'::pg_catalog.jsonb)
                          from pg_catalog.pg_constraint k2 where k2.conrelid operator(pg_catalog.=) c.oid),
        'indexes', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.pg_get_indexdef(i.indexrelid) order by pg_catalog.pg_get_indexdef(i.indexrelid)), '[]'::pg_catalog.jsonb) from pg_catalog.pg_index i where i.indrelid operator(pg_catalog.=) c.oid),
        'policies', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(pol.polname, pol.polcmd, pol.polpermissive,
                       (select coalesce(pg_catalog.jsonb_agg(case r.r when 0 then 'public' else pg_catalog.pg_get_userbyid(r.r) end order by r.r), '[]'::pg_catalog.jsonb) from pg_catalog.unnest(pol.polroles) r(r)),
                       pg_catalog.pg_get_expr(pol.polqual, pol.polrelid), pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid)) order by pol.polname), '[]'::pg_catalog.jsonb)
                       from pg_catalog.pg_policy pol where pol.polrelid operator(pg_catalog.=) c.oid),
        'triggers', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(t.tgname, t.tgenabled, pg_catalog.pg_get_triggerdef(t.oid), t.tgfoid::pg_catalog.regproc::pg_catalog.text) order by t.tgname), '[]'::pg_catalog.jsonb)
                       from pg_catalog.pg_trigger t where t.tgrelid operator(pg_catalog.=) c.oid and not t.tgisinternal),
        'rules', (select coalesce(pg_catalog.jsonb_agg(rw.rulename order by rw.rulename), '[]'::pg_catalog.jsonb) from pg_catalog.pg_rewrite rw where rw.ev_class operator(pg_catalog.=) c.oid and rw.rulename operator(pg_catalog.<>) '_RETURN'),
        'inherits', (select coalesce(pg_catalog.jsonb_agg(h.inhparent::pg_catalog.regclass::pg_catalog.text order by h.inhparent), '[]'::pg_catalog.jsonb) from pg_catalog.pg_inherits h where h.inhrelid operator(pg_catalog.=) c.oid)
      ) v
      from pg_catalog.pg_class c
     where c.relkind not in ('i', 'I', 't')
       and ((c.relnamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace and app_builder.owns_name(p, c.relname::pg_catalog.text))
            or c.relnamespace operator(pg_catalog.=) v_sch or c.relowner operator(pg_catalog.=) v_roleoid)
       and not pg_catalog.starts_with(c.relnamespace::pg_catalog.regnamespace::pg_catalog.text, 'pg_toast')
  ) q;

  select coalesce(pg_catalog.jsonb_object_agg(q.k, q.v), '{}'::pg_catalog.jsonb) into v_fns from (
    select (pr.pronamespace::pg_catalog.regnamespace::pg_catalog.text operator(pg_catalog.||) '.' operator(pg_catalog.||) pr.proname::pg_catalog.text operator(pg_catalog.||) '(' operator(pg_catalog.||) pg_catalog.oidvectortypes(pr.proargtypes) operator(pg_catalog.||) ')') k,
      pg_catalog.jsonb_build_object(
        'owner', pg_catalog.pg_get_userbyid(pr.proowner), 'definer', pr.prosecdef, 'volatility', pr.provolatile, 'strict', pr.proisstrict, 'leakproof', pr.proleakproof,
        'parallel', pr.proparallel, 'kind', pr.prokind, 'config', pr.proconfig, 'lang', (select l.lanname from pg_catalog.pg_language l where l.oid operator(pg_catalog.=) pr.prolang),
        'returns', pg_catalog.format_type(pr.prorettype, null), 'definition_md5', pg_catalog.md5(pg_catalog.pg_get_functiondef(pr.oid)),
        'acl_default', pr.proacl is null,
        'acl', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(case a.grantee when 0 then 'public' else pg_catalog.pg_get_userbyid(a.grantee) end, a.privilege_type, a.is_grantable) order by case a.grantee when 0 then 'public' else pg_catalog.pg_get_userbyid(a.grantee) end, a.privilege_type), '[]'::pg_catalog.jsonb)
                  from pg_catalog.aclexplode(pr.proacl) a)
      ) v
      from pg_catalog.pg_proc pr
     where pr.prokind in ('f', 'p')
       and ((pr.pronamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace and app_builder.owns_name(p, pr.proname::pg_catalog.text))
            or pr.pronamespace operator(pg_catalog.=) v_sch or pr.proowner operator(pg_catalog.=) v_roleoid)
  ) q;

  v_misc := pg_catalog.jsonb_build_object(
    'role', (select pg_catalog.to_jsonb(array[r.rolcanlogin, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls, r.rolreplication, r.rolinherit]) from pg_catalog.pg_roles r where r.oid operator(pg_catalog.=) v_roleoid),
    'role_temp', case when v_roleoid is null then null else pg_catalog.has_database_privilege(v_role, pg_catalog.current_database(), 'TEMP') end,
    'memberships', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(pg_catalog.pg_get_userbyid(m.roleid), pg_catalog.pg_get_userbyid(m.member)) order by pg_catalog.pg_get_userbyid(m.roleid), pg_catalog.pg_get_userbyid(m.member)), '[]'::pg_catalog.jsonb)
                      from pg_catalog.pg_auth_members m where m.roleid operator(pg_catalog.=) v_roleoid or m.member operator(pg_catalog.=) v_roleoid),
    'schema', (select pg_catalog.jsonb_build_object('owner', pg_catalog.pg_get_userbyid(n.nspowner),
                 'acl', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(case a.grantee when 0 then 'public' else pg_catalog.pg_get_userbyid(a.grantee) end, a.privilege_type) order by case a.grantee when 0 then 'public' else pg_catalog.pg_get_userbyid(a.grantee) end, a.privilege_type), '[]'::pg_catalog.jsonb) from pg_catalog.aclexplode(n.nspacl) a))
                 from pg_catalog.pg_namespace n where n.oid operator(pg_catalog.=) v_sch),
    'default_acl', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(pg_catalog.pg_get_userbyid(d.defaclrole), d.defaclnamespace::pg_catalog.regnamespace::pg_catalog.text, d.defaclobjtype,
                       (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(case a.grantee when 0 then 'public' else pg_catalog.pg_get_userbyid(a.grantee) end, a.privilege_type) order by case a.grantee when 0 then 'public' else pg_catalog.pg_get_userbyid(a.grantee) end, a.privilege_type), '[]'::pg_catalog.jsonb) from pg_catalog.aclexplode(d.defaclacl) a))
                       order by d.defaclobjtype, d.defaclnamespace), '[]'::pg_catalog.jsonb)
                     from pg_catalog.pg_default_acl d where d.defaclrole operator(pg_catalog.=) v_roleoid or d.defaclnamespace operator(pg_catalog.=) v_sch),
    'types', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(t.typnamespace::pg_catalog.regnamespace::pg_catalog.text, t.typname, t.typtype, pg_catalog.pg_get_userbyid(t.typowner)) order by t.typname), '[]'::pg_catalog.jsonb)
                from pg_catalog.pg_type t where t.typrelid operator(pg_catalog.=) 0 and t.typelem operator(pg_catalog.=) 0
                 and (t.typnamespace operator(pg_catalog.=) v_sch or t.typowner operator(pg_catalog.=) v_roleoid or (t.typnamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace and app_builder.owns_name(p, t.typname::pg_catalog.text)))));
  return pg_catalog.jsonb_build_object('relations', v_rels, 'functions', v_fns, 'misc', v_misc);
end;
$fn$;

create or replace function app_builder.record_snapshot(p pg_catalog.text, p_project_id pg_catalog.text)
returns void
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $fn$
begin
  perform app_builder.assert_project(p, p_project_id);
  update app_builder.expected set snapshot = app_builder.snapshot(p) where app_prefix operator(pg_catalog.=) p;
  if not found then
    raise exception 'record_snapshot: no expected list';
  end if;
end;
$fn$;

-- What differs between two snapshots, as readable lines ("relations public.x: content differs (policies, acl)").
create or replace function app_builder.snapshot_diff(p_want pg_catalog.jsonb, p_have pg_catalog.jsonb)
returns pg_catalog.text[]
language plpgsql immutable set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_out pg_catalog.text[] := array[]::pg_catalog.text[];
  v_group pg_catalog.text;
  r pg_catalog.record;
  v_fields pg_catalog.text;
begin
  foreach v_group in array array['relations', 'functions'] loop
    for r in select k, (p_want operator(pg_catalog.->) v_group operator(pg_catalog.->) k) w, (p_have operator(pg_catalog.->) v_group operator(pg_catalog.->) k) h
               from (select pg_catalog.jsonb_object_keys(p_want operator(pg_catalog.->) v_group) k union select pg_catalog.jsonb_object_keys(p_have operator(pg_catalog.->) v_group)) x
              order by k
    loop
      if r.w is null then
        v_out := v_out operator(pg_catalog.||) (v_group operator(pg_catalog.||) ' ' operator(pg_catalog.||) r.k operator(pg_catalog.||) ': extra object');
      elsif r.h is null then
        v_out := v_out operator(pg_catalog.||) (v_group operator(pg_catalog.||) ' ' operator(pg_catalog.||) r.k operator(pg_catalog.||) ': missing');
      elsif r.w is distinct from r.h then
        select pg_catalog.string_agg(f.key, ', ' order by f.key) into v_fields
          from pg_catalog.jsonb_each(r.w) f where (r.h operator(pg_catalog.->) f.key) is distinct from f.value;
        v_out := v_out operator(pg_catalog.||) (v_group operator(pg_catalog.||) ' ' operator(pg_catalog.||) r.k operator(pg_catalog.||) ': content differs (' operator(pg_catalog.||) coalesce(v_fields, '?') operator(pg_catalog.||) ')');
      end if;
    end loop;
  end loop;
  select pg_catalog.string_agg(f.key, ', ' order by f.key) into v_fields
    from pg_catalog.jsonb_each(p_want operator(pg_catalog.->) 'misc') f where ((p_have operator(pg_catalog.->) 'misc') operator(pg_catalog.->) f.key) is distinct from f.value;
  if v_fields is not null then
    v_out := v_out operator(pg_catalog.||) ('app level content differs (' operator(pg_catalog.||) v_fields operator(pg_catalog.||) ')');
  end if;
  return v_out;
end;
$fn$;

-- ---------------------------------------------------------------------------
-- verify_app(p): the structure check (design D-3). Run by the admin
-- connection in a clean session, owner-agnostic: everything named P__* in
-- public and everything in schema P is listed and compared to what the
-- compiler said it created (app_builder.expected). Returns a jsonb array of
-- violations; empty = ok. Anything unexpected is an alarm, whoever owns it.
-- ---------------------------------------------------------------------------
create or replace function app_builder.verify_app(p pg_catalog.text)
returns pg_catalog.jsonb
language plpgsql stable set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_role pg_catalog.name := ('app_' operator(pg_catalog.||) p operator(pg_catalog.||) '_owner')::pg_catalog.name;
  v_roleoid pg_catalog.oid := (select r.oid from pg_catalog.pg_roles r where r.rolname operator(pg_catalog.=) v_role);
  v_exp pg_catalog.jsonb := (select e.objects from app_builder.expected e where e.app_prefix operator(pg_catalog.=) p);
  v_out pg_catalog.text[] := array[]::pg_catalog.text[];
  v_sch pg_catalog.oid := (select n.oid from pg_catalog.pg_namespace n where n.nspname operator(pg_catalog.=) p);
  v_actual pg_catalog.text[];
  v_expected pg_catalog.text[];
  r pg_catalog.record;
  v_n pg_catalog.text;
begin
  if v_exp is null then
    return pg_catalog.to_jsonb(array['no expected list recorded']::pg_catalog.text[]);
  end if;
  if v_roleoid is null then
    v_out := v_out operator(pg_catalog.||) 'owner role missing'::pg_catalog.text;
  else
    if exists (select 1 from pg_catalog.pg_roles x where x.oid operator(pg_catalog.=) v_roleoid
                and (x.rolcanlogin or x.rolsuper or x.rolcreaterole or x.rolcreatedb or x.rolbypassrls or x.rolreplication)) then
      v_out := v_out operator(pg_catalog.||) 'owner role has attributes it must not have'::pg_catalog.text;
    end if;
    if has_database_privilege(v_role, pg_catalog.current_database(), 'TEMP') then
      v_out := v_out operator(pg_catalog.||) 'owner role has TEMP'::pg_catalog.text;
    end if;
  end if;
  if v_sch is null then
    v_out := v_out operator(pg_catalog.||) 'schema missing'::pg_catalog.text;
  elsif (select n.nspowner from pg_catalog.pg_namespace n where n.oid operator(pg_catalog.=) v_sch) is distinct from v_roleoid then
    v_out := v_out operator(pg_catalog.||) 'schema not owned by the owner role'::pg_catalog.text;
  end if;

  -- R5: the API roles must run SERIALIZABLE (the only thing that closes read-then-write races now that actions take no locks)
  for v_n in select iso.n from (values ('app_builder_member')) iso(n) where not exists (select 1 from pg_catalog.pg_db_role_setting d join pg_catalog.pg_roles x on x.oid operator(pg_catalog.=) d.setrole
                    where x.rolname operator(pg_catalog.=) iso.n and d.setdatabase in (0, (select db.oid from pg_catalog.pg_database db where db.datname operator(pg_catalog.=) pg_catalog.current_database()))
                      and 'default_transaction_isolation=serializable' operator(pg_catalog.=) any (coalesce(d.setconfig, array[]::pg_catalog.text[]))) loop
    v_out := v_out operator(pg_catalog.||) ('isolation: ' operator(pg_catalog.||) v_n operator(pg_catalog.||) ' does not run serializable (alter role ... set default_transaction_isolation)');
  end loop;

  -- N2: the full content, compared exactly with what the compiled script left
  if (select e.snapshot from app_builder.expected e where e.app_prefix operator(pg_catalog.=) p) is null then
    v_out := v_out operator(pg_catalog.||) 'content snapshot missing'::pg_catalog.text;
  else
    v_out := v_out operator(pg_catalog.||) app_builder.snapshot_diff((select e.snapshot from app_builder.expected e where e.app_prefix operator(pg_catalog.=) p), app_builder.snapshot(p));
  end if;

  -- the registry of exact objects (S1): each recorded OID still carries its name
  if (select e.oids from app_builder.expected e where e.app_prefix operator(pg_catalog.=) p) is null then
    v_out := v_out operator(pg_catalog.||) 'object registry (oids) missing'::pg_catalog.text;
  else
    for v_n in select k from pg_catalog.jsonb_object_keys((select e.oids operator(pg_catalog.->) 'relations' from app_builder.expected e where e.app_prefix operator(pg_catalog.=) p)) k loop
      if not exists (select 1 from pg_catalog.pg_class c
                      where c.oid operator(pg_catalog.=) (((select e.oids operator(pg_catalog.->) 'relations' operator(pg_catalog.->>) v_n from app_builder.expected e where e.app_prefix operator(pg_catalog.=) p))::pg_catalog.int8)::pg_catalog.oid
                        and c.relname operator(pg_catalog.=) v_n) then
        v_out := v_out operator(pg_catalog.||) ('registered relation ' operator(pg_catalog.||) v_n operator(pg_catalog.||) ' was replaced or removed');
      end if;
    end loop;
    for v_n in select k from pg_catalog.jsonb_object_keys((select e.oids operator(pg_catalog.->) 'functions' from app_builder.expected e where e.app_prefix operator(pg_catalog.=) p)) k loop
      if not exists (select 1 from pg_catalog.pg_proc pr
                      where pr.oid operator(pg_catalog.=) (((select e.oids operator(pg_catalog.->) 'functions' operator(pg_catalog.->>) v_n from app_builder.expected e where e.app_prefix operator(pg_catalog.=) p))::pg_catalog.int8)::pg_catalog.oid
                        and pr.proname operator(pg_catalog.=) pg_catalog.split_part(v_n, '.', 2)) then
        v_out := v_out operator(pg_catalog.||) ('registered function ' operator(pg_catalog.||) v_n operator(pg_catalog.||) ' was replaced or removed');
      end if;
    end loop;
  end if;

  -- relations: public.P__* plus anything in schema P
  select pg_catalog.array_agg(c.relname::pg_catalog.text order by c.relname) into v_actual from pg_catalog.pg_class c
   where ((c.relnamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace and app_builder.owns_name(p, c.relname::pg_catalog.text))
      or c.relnamespace operator(pg_catalog.=) v_sch)
     and c.relkind not in ('i', 'I');           -- indexes follow their tables
  select pg_catalog.array_agg(x order by x) into v_expected from pg_catalog.jsonb_array_elements_text(v_exp operator(pg_catalog.->) 'relations') x;
  if coalesce(v_actual, array[]::pg_catalog.text[]) is distinct from coalesce(v_expected, array[]::pg_catalog.text[]) then
    v_out := v_out operator(pg_catalog.||) ('relations differ: actual ' operator(pg_catalog.||) coalesce(pg_catalog.array_to_string(v_actual, ','), '')
                                           operator(pg_catalog.||) ' expected ' operator(pg_catalog.||) coalesce(pg_catalog.array_to_string(v_expected, ','), ''));
  end if;
  for r in select c.oid, c.relname, c.relkind, c.relowner, c.relrowsecurity from pg_catalog.pg_class c
            where c.relnamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace and app_builder.owns_name(p, c.relname::pg_catalog.text)
              and c.relkind not in ('i', 'I')
  loop
    if r.relowner is distinct from v_roleoid then
      v_out := v_out operator(pg_catalog.||) (r.relname operator(pg_catalog.||) ': not owned by the owner role');
    end if;
    if r.relkind operator(pg_catalog.=) 'v' then
      -- derived values (M2): a view the compiler made, evaluated with the CALLER's rights, readable by signed-in members only
      if not exists (select 1 from pg_catalog.pg_class c2 where c2.oid operator(pg_catalog.=) r.oid and 'security_invoker=true' operator(pg_catalog.=) any (coalesce(c2.reloptions, array[]::pg_catalog.text[]))) then
        v_out := v_out operator(pg_catalog.||) (r.relname operator(pg_catalog.||) ': view is not security_invoker');
      end if;
      if exists (select 1 from pg_catalog.pg_class c2, pg_catalog.aclexplode(c2.relacl) a
                  where c2.oid operator(pg_catalog.=) r.oid and a.grantee operator(pg_catalog.<>) v_roleoid
                    and (a.privilege_type operator(pg_catalog.<>) 'SELECT' or a.grantee operator(pg_catalog.=) 0
                         or pg_catalog.pg_get_userbyid(a.grantee) not in ('authenticated', 'app_builder_member'))) then
        v_out := v_out operator(pg_catalog.||) (r.relname operator(pg_catalog.||) ': view privileges outside select for authenticated');
      end if;
      continue;
    end if;
    if r.relkind operator(pg_catalog.<>) 'r' then
      v_out := v_out operator(pg_catalog.||) (r.relname operator(pg_catalog.||) ': not an ordinary table');
      continue;
    end if;
    if not r.relrowsecurity then
      v_out := v_out operator(pg_catalog.||) (r.relname operator(pg_catalog.||) ': row level security is off');
    end if;
    -- privileges: only select/insert/update/delete, never for public, never column-level
    if exists (select 1 from pg_catalog.pg_class c2, pg_catalog.aclexplode(c2.relacl) a
                where c2.oid operator(pg_catalog.=) r.oid
                  and a.grantee operator(pg_catalog.<>) v_roleoid
                  and (a.privilege_type not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE') or a.grantee operator(pg_catalog.=) 0)) then
      v_out := v_out operator(pg_catalog.||) (r.relname operator(pg_catalog.||) ': privileges outside select/insert/update/delete or granted to PUBLIC');
    end if;
    if exists (select 1 from pg_catalog.pg_attribute att where att.attrelid operator(pg_catalog.=) r.oid and att.attacl is not null) then
      v_out := v_out operator(pg_catalog.||) (r.relname operator(pg_catalog.||) ': column-level privileges');
    end if;
    -- policies: exactly the expected names; the wall ones restrictive and naming this app
    select pg_catalog.array_agg(pol.polname::pg_catalog.text order by pol.polname) into v_actual from pg_catalog.pg_policy pol where pol.polrelid operator(pg_catalog.=) r.oid;
    select pg_catalog.array_agg(x order by x) into v_expected from pg_catalog.jsonb_array_elements_text((v_exp operator(pg_catalog.->) 'policies') operator(pg_catalog.->) r.relname::pg_catalog.text) x;
    if coalesce(v_actual, array[]::pg_catalog.text[]) is distinct from coalesce(v_expected, array[]::pg_catalog.text[]) then
      v_out := v_out operator(pg_catalog.||) (r.relname operator(pg_catalog.||) ': policies differ');
    end if;
    for v_n in select pol.polname::pg_catalog.text from pg_catalog.pg_policy pol where pol.polrelid operator(pg_catalog.=) r.oid and pg_catalog.starts_with(pol.polname::pg_catalog.text, 'app_builder_') loop
      if exists (select 1 from pg_catalog.pg_policy pol where pol.polrelid operator(pg_catalog.=) r.oid and pol.polname operator(pg_catalog.=) v_n and pol.polpermissive) then
        v_out := v_out operator(pg_catalog.||) (r.relname operator(pg_catalog.||) ': wall policy ' operator(pg_catalog.||) v_n operator(pg_catalog.||) ' is permissive');
      end if;
      if pg_catalog.starts_with(v_n, 'app_builder_serial_') then
        -- the fail-closed write policies do not name an app: they must call the isolation check
        if not exists (select 1 from pg_catalog.pg_policy pol
                        where pol.polrelid operator(pg_catalog.=) r.oid and pol.polname operator(pg_catalog.=) v_n
                          and (pg_catalog.strpos(coalesce(pg_catalog.pg_get_expr(pol.polqual, pol.polrelid), ''), 'app_builder.is_serializable()') operator(pg_catalog.>) 0
                               or pg_catalog.strpos(coalesce(pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid), ''), 'app_builder.is_serializable()') operator(pg_catalog.>) 0)) then
          v_out := v_out operator(pg_catalog.||) (r.relname operator(pg_catalog.||) ': wall policy ' operator(pg_catalog.||) v_n operator(pg_catalog.||) ' does not check the isolation level');
        end if;
        continue;
      end if;
      if not exists (select 1 from pg_catalog.pg_policy pol
                      where pol.polrelid operator(pg_catalog.=) r.oid and pol.polname operator(pg_catalog.=) v_n
                        and (pg_catalog.strpos(coalesce(pg_catalog.pg_get_expr(pol.polqual, pol.polrelid), ''), '(''' operator(pg_catalog.||) p operator(pg_catalog.||) '''::text)') operator(pg_catalog.>) 0
                             or pg_catalog.strpos(coalesce(pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid), ''), '(''' operator(pg_catalog.||) p operator(pg_catalog.||) '''::text)') operator(pg_catalog.>) 0)) then
        v_out := v_out operator(pg_catalog.||) (r.relname operator(pg_catalog.||) ': wall policy ' operator(pg_catalog.||) v_n operator(pg_catalog.||) ' does not name this app');
      end if;
    end loop;
    -- user triggers: exactly the expected names
    select pg_catalog.array_agg(t.tgname::pg_catalog.text order by t.tgname) into v_actual from pg_catalog.pg_trigger t where t.tgrelid operator(pg_catalog.=) r.oid and not t.tgisinternal;
    select pg_catalog.array_agg(x order by x) into v_expected from pg_catalog.jsonb_array_elements_text((v_exp operator(pg_catalog.->) 'triggers') operator(pg_catalog.->) r.relname::pg_catalog.text) x;
    if coalesce(v_actual, array[]::pg_catalog.text[]) is distinct from coalesce(v_expected, array[]::pg_catalog.text[]) then
      v_out := v_out operator(pg_catalog.||) (r.relname operator(pg_catalog.||) ': triggers differ');
    end if;
    -- rules (a view rule can reach set_config; X8)
    if exists (select 1 from pg_catalog.pg_rewrite rw where rw.ev_class operator(pg_catalog.=) r.oid) then
      v_out := v_out operator(pg_catalog.||) (r.relname operator(pg_catalog.||) ': has a rewrite rule');
    end if;
  end loop;

  -- functions: public.P__* plus schema P
  select pg_catalog.array_agg((n.nspname operator(pg_catalog.||) '.' operator(pg_catalog.||) pr.proname)::pg_catalog.text order by n.nspname, pr.proname) into v_actual
    from pg_catalog.pg_proc pr join pg_catalog.pg_namespace n on n.oid operator(pg_catalog.=) pr.pronamespace
   where (n.nspname operator(pg_catalog.=) 'public' and app_builder.owns_name(p, pr.proname::pg_catalog.text))
      or n.oid operator(pg_catalog.=) v_sch;
  select pg_catalog.array_agg(x order by x) into v_expected from pg_catalog.jsonb_array_elements_text(v_exp operator(pg_catalog.->) 'functions') x;
  if coalesce(v_actual, array[]::pg_catalog.text[]) is distinct from coalesce(v_expected, array[]::pg_catalog.text[]) then
    v_out := v_out operator(pg_catalog.||) ('functions differ: actual ' operator(pg_catalog.||) coalesce(pg_catalog.array_to_string(v_actual, ','), '')
                                           operator(pg_catalog.||) ' expected ' operator(pg_catalog.||) coalesce(pg_catalog.array_to_string(v_expected, ','), ''));
  end if;
  for r in select pr.oid, pr.proname, pr.proowner, pr.proconfig, pr.proacl, pr.prolang
             from pg_catalog.pg_proc pr join pg_catalog.pg_namespace n on n.oid operator(pg_catalog.=) pr.pronamespace
            where (n.nspname operator(pg_catalog.=) 'public' and app_builder.owns_name(p, pr.proname::pg_catalog.text))
               or n.oid operator(pg_catalog.=) v_sch
  loop
    if r.proowner is distinct from v_roleoid then
      v_out := v_out operator(pg_catalog.||) (r.proname operator(pg_catalog.||) ': function not owned by the owner role');
    end if;
    if r.proconfig is null or not ('search_path=pg_catalog, pg_temp' operator(pg_catalog.=) any (r.proconfig)) then
      v_out := v_out operator(pg_catalog.||) (r.proname operator(pg_catalog.||) ': search_path is not pg_catalog, pg_temp');
    end if;
    if r.proacl is null or exists (select 1 from pg_catalog.aclexplode(r.proacl) a where a.grantee operator(pg_catalog.=) 0) then
      v_out := v_out operator(pg_catalog.||) (r.proname operator(pg_catalog.||) ': executable by PUBLIC');
    end if;
    if r.prolang not in ((select l.oid from pg_catalog.pg_language l where l.lanname operator(pg_catalog.=) 'sql'),
                         (select l.oid from pg_catalog.pg_language l where l.lanname operator(pg_catalog.=) 'plpgsql')) then
      v_out := v_out operator(pg_catalog.||) (r.proname operator(pg_catalog.||) ': language is neither sql nor plpgsql');
    end if;
  end loop;

  -- anything else in schema P (types, domains) and in public named P__*
  if exists (select 1 from pg_catalog.pg_type t
              where (t.typnamespace operator(pg_catalog.=) v_sch or (t.typnamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace and app_builder.owns_name(p, t.typname::pg_catalog.text)))
                and t.typrelid operator(pg_catalog.=) 0 and t.typelem operator(pg_catalog.=) 0) then
    v_out := v_out operator(pg_catalog.||) 'unexpected type or domain'::pg_catalog.text;
  end if;
  -- temp objects in THIS session (meaningful only in a clean admin session)
  if exists (select 1 from pg_catalog.pg_class c where c.relnamespace operator(pg_catalog.=) pg_catalog.pg_my_temp_schema())
     or exists (select 1 from pg_catalog.pg_type t where t.typnamespace operator(pg_catalog.=) pg_catalog.pg_my_temp_schema() and t.typrelid operator(pg_catalog.=) 0 and t.typelem operator(pg_catalog.=) 0) then
    v_out := v_out operator(pg_catalog.||) 'the verifying session holds temp objects'::pg_catalog.text;
  end if;
  return pg_catalog.to_jsonb(v_out);
end;
$fn$;

-- ---------------------------------------------------------------------------
-- The second allow-list for compiled actions (review S5, design A-6): after a
-- function was created, the catalogue says what it really depends on, whatever
-- the text looked like. Every relation must be one of P's own public tables,
-- every function one of the allowed 'schema.name' entries, every type and
-- operator a pg_catalog one. Returns the list of violations (empty = ok).
-- LIMIT, measured: PostgreSQL records no dependency on PINNED system objects
-- (the bootstrap catalogs such as pg_proc and pg_class, and every built-in
-- function, type and operator). This check therefore sees user tables, user
-- functions and the system VIEWS (pg_settings, pg_stat_activity, ...), not
-- set_config() or a read of pg_proc. The other half of the second check is
-- the JavaScript one: pg_get_functiondef() of the created function is run
-- through the same allow-list validator again (validateDeparsedFunction).
-- The compiler of actions (milestone M3) MUST do both and drop the function
-- when either finds something.
-- ---------------------------------------------------------------------------
create or replace function app_builder.function_deps(p pg_catalog.text, p_fn pg_catalog.regprocedure, p_funcs pg_catalog.text[])
returns pg_catalog.text[]
language plpgsql stable set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_out pg_catalog.text[] := array[]::pg_catalog.text[];
  r pg_catalog.record;
begin
  for r in select d.refclassid::pg_catalog.regclass::pg_catalog.text cls, d.refobjid obj
             from pg_catalog.pg_depend d
            where d.classid operator(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass and d.objid operator(pg_catalog.=) p_fn::pg_catalog.oid
              and d.deptype operator(pg_catalog.=) 'n'
  loop
    if r.cls operator(pg_catalog.=) 'pg_class' then
      if not exists (select 1 from pg_catalog.pg_class c
                      where c.oid operator(pg_catalog.=) r.obj and c.relnamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace
                        and c.relkind operator(pg_catalog.=) 'r' and app_builder.owns_name(p, c.relname::pg_catalog.text)) then
        v_out := v_out operator(pg_catalog.||) ('relation ' operator(pg_catalog.||) r.obj::pg_catalog.regclass::pg_catalog.text);
      end if;
    elsif r.cls operator(pg_catalog.=) 'pg_proc' then
      if not exists (select 1 from pg_catalog.pg_proc pr join pg_catalog.pg_namespace n on n.oid operator(pg_catalog.=) pr.pronamespace
                      where pr.oid operator(pg_catalog.=) r.obj
                        and (n.nspname operator(pg_catalog.||) '.' operator(pg_catalog.||) pr.proname) operator(pg_catalog.=) any (coalesce(p_funcs, array[]::pg_catalog.text[]))) then
        v_out := v_out operator(pg_catalog.||) ('function ' operator(pg_catalog.||) r.obj::pg_catalog.regprocedure::pg_catalog.text);
      end if;
    elsif r.cls operator(pg_catalog.=) 'pg_type' then
      if not exists (select 1 from pg_catalog.pg_type t where t.oid operator(pg_catalog.=) r.obj and t.typnamespace operator(pg_catalog.=) 'pg_catalog'::pg_catalog.regnamespace) then
        v_out := v_out operator(pg_catalog.||) ('type ' operator(pg_catalog.||) r.obj::pg_catalog.regtype::pg_catalog.text);
      end if;
    elsif r.cls operator(pg_catalog.=) 'pg_operator' then
      if not exists (select 1 from pg_catalog.pg_operator o where o.oid operator(pg_catalog.=) r.obj and o.oprnamespace operator(pg_catalog.=) 'pg_catalog'::pg_catalog.regnamespace) then
        v_out := v_out operator(pg_catalog.||) ('operator ' operator(pg_catalog.||) r.obj::pg_catalog.regoper::pg_catalog.text);
      end if;
    elsif r.cls operator(pg_catalog.<>) all (array['pg_collation', 'pg_namespace']) then
      v_out := v_out operator(pg_catalog.||) ('dependency on ' operator(pg_catalog.||) r.cls);
    end if;
  end loop;
  return v_out;
end;
$fn$;

-- The in-script half of the action check: the compiled script calls this right
-- after CREATE FUNCTION of every action; a dependency outside the allow-list
-- raises, and the whole script (one transaction) is rolled back. The other
-- half (the stored definition through the JavaScript allow-list) runs in
-- lib/data-spec/apply.js before the commit.
create or replace function app_builder.assert_function(p pg_catalog.text, p_fn pg_catalog.regprocedure, p_funcs pg_catalog.text[])
returns void
language plpgsql stable set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_bad pg_catalog.text[] := app_builder.function_deps(p, p_fn, p_funcs);
begin
  if pg_catalog.cardinality(v_bad) operator(pg_catalog.>) 0 then
    raise exception 'assert_function: % depends on %', p_fn::pg_catalog.text, pg_catalog.array_to_string(v_bad, ', ');
  end if;
end;
$fn$;

-- ---------------------------------------------------------------------------
-- Privileges on the functions. PostgreSQL grants EXECUTE to PUBLIC by
-- default and Supabase's default privileges add anon / authenticated /
-- service_role for functions in public: revoke everything, then grant.
-- ---------------------------------------------------------------------------
do $grants$
declare
  r pg_catalog.record;
begin
  for r in
    select p.oid::pg_catalog.regprocedure::pg_catalog.text sig from pg_catalog.pg_proc p
     where p.pronamespace operator(pg_catalog.=) 'app_builder'::pg_catalog.regnamespace
        or (p.pronamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace and pg_catalog.starts_with(p.proname::pg_catalog.text, 'app_builder_'))
  loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', r.sig);
  end loop;
end;
$grants$;

-- Called from policies, triggers and compiled definer functions, as the
-- requesting role or as an app owner role: they only answer about the caller.
grant execute on function app_builder.claims() to public;
grant execute on function app_builder.uid() to public;
grant execute on function app_builder.app() to public;
grant execute on function app_builder.in_app(pg_catalog.text) to public;
grant execute on function app_builder.has_role(pg_catalog.text, pg_catalog.text) to public;
grant execute on function app_builder.owns_name(pg_catalog.text, pg_catalog.text) to public;
grant execute on function app_builder.app_open(pg_catalog.text) to public;
grant execute on function app_builder.app_writable(pg_catalog.text) to public;
grant execute on function app_builder.require(pg_catalog.bool, pg_catalog.text) to public;
grant execute on function app_builder.is_serializable() to public;
grant execute on function app_builder.enqueue(pg_catalog.text, pg_catalog.text, pg_catalog.jsonb) to public;
-- The roster RPCs: signed-in callers only.
grant execute on function public.app_builder_enrol(pg_catalog.text, pg_catalog.jsonb) to app_builder_member;
grant execute on function public.app_builder_leave(pg_catalog.text) to app_builder_member;
grant execute on function public.app_builder_grant_role(pg_catalog.text, pg_catalog.uuid, pg_catalog.text) to app_builder_member;
grant execute on function public.app_builder_revoke_role(pg_catalog.text, pg_catalog.uuid, pg_catalog.text) to app_builder_member;
grant execute on function public.app_builder_suspend(pg_catalog.text, pg_catalog.uuid) to app_builder_member;
grant execute on function public.app_builder_unsuspend(pg_catalog.text, pg_catalog.uuid) to app_builder_member;
grant execute on function public.app_builder_decide(pg_catalog.text, pg_catalog.uuid, pg_catalog.bool) to app_builder_member;
grant execute on function public.app_builder_remove_member(pg_catalog.text, pg_catalog.uuid) to app_builder_member;
grant execute on function public.app_builder_forgive(pg_catalog.text, pg_catalog.uuid) to app_builder_member;
grant execute on function public.app_builder_members(pg_catalog.text) to app_builder_member;
grant execute on function public.app_builder_reset_limits(pg_catalog.text) to app_builder_member;
grant execute on function public.app_builder_rotate_code(pg_catalog.text) to app_builder_member;
grant execute on function public.app_builder_join_attempts(pg_catalog.text) to app_builder_member;
-- Everything else in app_builder (throttles, code checks, provisioning,
-- configure_app, issue_invite_code, admin_*, set_expected, verify_app,
-- teardown_app) stays revoked: only the admin connection (the owner) runs it.

-- R5: app requests run SERIALIZABLE through app_builder_member's own setting (above); PostgREST applies the impersonated role's settings to its
-- transaction. PostgREST does NOT re-run a transaction that fails with 40001: the generated client retries (lib/data-spec/ts.js). verify reports
-- the role without the setting.
notify pgrst, 'reload config';

commit;
