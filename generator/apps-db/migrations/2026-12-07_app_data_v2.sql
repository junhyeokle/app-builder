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
--   * Per-app enrolment failure budget (X9), user cap 20 for pre-publication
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
--     .provision_app .teardown_app .configure_app .create_invite_code
--     .admin_grant_role .admin_revoke_role .admin_set_status .set_expected
--     .verify_app(p)                catalogue check, by name, owner-agnostic
--   public.app_builder_enrol / _leave / _grant_role / _revoke_role /
--          _suspend / _unsuspend / _decide      the roster RPCs
--
-- To undo (one app): select app_builder.teardown_app('<prefix>');
-- To undo everything (after tearing down every app):
--   begin;
--   drop function if exists public.app_builder_enrol(text, jsonb);
--   drop function if exists public.app_builder_leave(text);
--   drop function if exists public.app_builder_grant_role(text, uuid, text);
--   drop function if exists public.app_builder_revoke_role(text, uuid, text);
--   drop function if exists public.app_builder_suspend(text, uuid);
--   drop function if exists public.app_builder_unsuspend(text, uuid);
--   drop function if exists public.app_builder_decide(text, uuid, boolean);
--   drop table if exists public.app_builder_app_roles;
--   drop table if exists public.app_builder_app_users;
--   drop table if exists public.app_builder_apps cascade;
--   drop schema if exists app_builder cascade;
--   commit;
-- (TEMP stays revoked; re-grant by hand only if the owner decides to.)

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
  if not (select r.rolcreaterole from pg_catalog.pg_roles r where r.rolname = current_user) then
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
-- TEMP: nobody on the API side may create temporary objects (X3, X6).
-- Hosted Supabase may re-grant it; checked in M7 on the real project.
-- ---------------------------------------------------------------------------
do $temp$
begin
  execute pg_catalog.format('revoke temporary on database %I from public, anon, authenticated, service_role',
                            pg_catalog.current_database());
end;
$temp$;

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
  -- F-1: pre-publication apps hold at most 20 users (active + suspended;
  -- people who left are not counted). The owner may change it.
  -- Counts members only: the creator's seat is reserved and outside the cap
  -- (S3), and only enrolled non-anonymous accounts take a seat.
  user_cap pg_catalog.int4 not null default 20 check (user_cap > 0),
  -- S3: the account that provisioned the app. firstMember roles are bound to it
  -- at configure time, never to join order. NULL for an admin-provisioned app.
  creator_id pg_catalog.uuid references auth.users (id) on delete set null,
  -- S7: failed enrolments per hour window before wrong guesses are refused
  -- (a VALID proof never consults it). Raised by the platform per app.
  fail_budget pg_catalog.int4 not null default 50 check (fail_budget > 0),
  -- X9: failed enrolments across ALL callers in the current hour window.
  fail_window_started_at pg_catalog.timestamptz,
  fail_count pg_catalog.int4 not null default 0 check (fail_count >= 0)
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
  failures pg_catalog.int4 not null default 0 check (failures >= 0)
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
-- All privileges revoked, service_role included: anything service_role can
-- reach is reachable by a code path that escalates to it (review X1).
revoke all on public.app_builder_apps, public.app_builder_app_users, public.app_builder_app_roles
  from public, anon, authenticated, service_role;
revoke all on app_builder.role_defs, app_builder.invite_codes, app_builder.join_requests,
              app_builder.enrol_attempts, app_builder.outbox, app_builder.rules, app_builder.expected,
              app_builder.app_credentials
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
return p is not null and p_name is not null and pg_catalog.strpos(p_name, '__') operator(pg_catalog.>) 0
       and pg_catalog.split_part(p_name, '__', 1) operator(pg_catalog.=) p;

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
  if not app_builder.in_app(p) then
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
begin
  insert into app_builder.enrol_attempts (user_id, window_started_at, failures)
  values (p_uid, v_now, 0) on conflict (user_id) do nothing;
  select a.window_started_at, a.failures into v_started, v_failures
    from app_builder.enrol_attempts a where a.user_id operator(pg_catalog.=) p_uid for update skip locked;
  if not found then
    return false;
  end if;
  if v_started <= v_now - pg_catalog.make_interval(mins => 10) then
    update app_builder.enrol_attempts set window_started_at = v_now, failures = 0 where user_id operator(pg_catalog.=) p_uid;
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

-- true while the app is under its failure budget; opens a new hour window
-- when the old one ended.
create or replace function app_builder.budget_ok(p pg_catalog.text)
returns pg_catalog.bool
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_now pg_catalog.timestamptz := pg_catalog.clock_timestamp();
  v_started pg_catalog.timestamptz;
  v_count pg_catalog.int4;
  v_budget pg_catalog.int4;
begin
  select a.fail_window_started_at, a.fail_count into v_started, v_count
    from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p for no key update;
  if not found then
    return false;
  end if;
  v_budget := (select a.fail_budget from public.app_builder_apps a where a.app_prefix operator(pg_catalog.=) p);
  if v_started is null or v_started <= v_now - pg_catalog.make_interval(hours => 1) then
    update public.app_builder_apps set fail_window_started_at = v_now, fail_count = 0 where app_prefix operator(pg_catalog.=) p;
    return true;
  end if;
  return v_count < v_budget;
end;
$fn$;

create or replace function app_builder.budget_fail(p pg_catalog.text)
returns void
language sql volatile security definer set search_path = pg_catalog, pg_temp
begin atomic
  update public.app_builder_apps set fail_count = fail_count + 1 where app_prefix operator(pg_catalog.=) p;
end;

-- ---------------------------------------------------------------------------
-- Invite codes (the platform's code part, A-2). Only a salted hash is stored.
-- ---------------------------------------------------------------------------
create or replace function app_builder.code_hash(p pg_catalog.text, p_code pg_catalog.text)
returns pg_catalog.bytea
language sql immutable set search_path = pg_catalog, pg_temp
return pg_catalog.sha256(pg_catalog.convert_to(p operator(pg_catalog.||) ':' operator(pg_catalog.||) p_code, 'UTF8'));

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

create or replace function app_builder.create_invite_code(p pg_catalog.text, p_code pg_catalog.text,
                                                           p_expires_at pg_catalog.timestamptz default null,
                                                           p_max_uses pg_catalog.int4 default null)
returns void
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $fn$
begin
  if p_code is null or pg_catalog.char_length(p_code) not between 6 and 128 then
    raise exception 'create_invite_code: the code must be 6 to 128 characters';
  end if;
  insert into app_builder.invite_codes (app_prefix, code_hash, expires_at, max_uses)
  values (p, app_builder.code_hash(p, p_code), p_expires_at, p_max_uses)
  on conflict (app_prefix, code_hash) do update set expires_at = excluded.expires_at, max_uses = excluded.max_uses;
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
  if not app_builder.throttle_take(v_uid) then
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
    v_ok := app_builder.code_valid(p_prefix, case pg_catalog.jsonb_typeof(v_proof operator(pg_catalog.->) 'code')
                                              when 'string' then v_proof operator(pg_catalog.->>) 'code' else null end);
  elsif v_app.join_method operator(pg_catalog.=) 'email_domain' then
    select pg_catalog.lower(x.email) into v_email from auth.users x
     where x.id operator(pg_catalog.=) v_uid and x.email_confirmed_at is not null;
    v_domain := pg_catalog.split_part(coalesce(v_email, ''), '@', 2);
    v_ok := v_domain operator(pg_catalog.<>) ''
            and (v_app.join_config operator(pg_catalog.->) 'domains') operator(pg_catalog.?) v_domain;
  end if;

  if not v_ok then
    -- S7: only WRONG proofs spend the app's failure budget, and a valid proof
    -- never consults it, so strangers cannot lock honest joiners out. The
    -- per-account throttle still counts every wrong guess either way.
    perform app_builder.throttle_fail(v_uid);
    if not app_builder.budget_ok(p_prefix) then
      return pg_catalog.jsonb_build_object('ok', false, 'error', 'app_rate_limited');
    end if;
    perform app_builder.budget_fail(p_prefix);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  -- S3: the cap counts members only (the creator's seat is reserved).
  if (select pg_catalog.count(*) from public.app_builder_app_users u
       where u.app_prefix operator(pg_catalog.=) p_prefix and u.seat operator(pg_catalog.=) 'member') >= v_app.user_cap then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'app_full');
  end if;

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
  if not app_builder.throttle_take(p_uid) then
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
  if not app_builder.in_app(p) then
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
  delete from public.app_builder_app_users u
   where u.app_prefix operator(pg_catalog.=) p_prefix and u.user_id operator(pg_catalog.=) p_user_id and u.seat operator(pg_catalog.=) 'member';
  return pg_catalog.jsonb_build_object('ok', true);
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
  update public.app_builder_apps set fail_count = 0, fail_window_started_at = null where app_prefix operator(pg_catalog.=) p_prefix;
  delete from app_builder.join_requests r where r.app_prefix operator(pg_catalog.=) p_prefix;
  return pg_catalog.jsonb_build_object('ok', true);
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
  execute pg_catalog.format('grant usage on schema %I to anon, authenticated', p_prefix);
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
  on conflict (app_prefix) do update set objects = excluded.objects, oids = null, recorded_at = pg_catalog.now();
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
     where c.relnamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace and c.relname operator(pg_catalog.=) x;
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
create or replace function app_builder.admin_set_limits(p pg_catalog.text, p_user_cap pg_catalog.int4, p_fail_budget pg_catalog.int4)
returns void
language sql volatile set search_path = pg_catalog, pg_temp
begin atomic
  update public.app_builder_apps
     set user_cap = coalesce(p_user_cap, user_cap), fail_budget = coalesce(p_fail_budget, fail_budget)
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
    v_out := v_out operator(pg_catalog.||) 'owner role missing';
  else
    if exists (select 1 from pg_catalog.pg_roles x where x.oid operator(pg_catalog.=) v_roleoid
                and (x.rolcanlogin or x.rolsuper or x.rolcreaterole or x.rolcreatedb or x.rolbypassrls or x.rolreplication)) then
      v_out := v_out operator(pg_catalog.||) 'owner role has attributes it must not have';
    end if;
    if has_database_privilege(v_role, pg_catalog.current_database(), 'TEMP') then
      v_out := v_out operator(pg_catalog.||) 'owner role has TEMP';
    end if;
  end if;
  if v_sch is null then
    v_out := v_out operator(pg_catalog.||) 'schema missing';
  elsif (select n.nspowner from pg_catalog.pg_namespace n where n.oid operator(pg_catalog.=) v_sch) is distinct from v_roleoid then
    v_out := v_out operator(pg_catalog.||) 'schema not owned by the owner role';
  end if;

  -- the registry of exact objects (S1): each recorded OID still carries its name
  if (select e.oids from app_builder.expected e where e.app_prefix operator(pg_catalog.=) p) is null then
    v_out := v_out operator(pg_catalog.||) 'object registry (oids) missing';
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
    v_out := v_out operator(pg_catalog.||) 'unexpected type or domain';
  end if;
  -- temp objects in THIS session (meaningful only in a clean admin session)
  if exists (select 1 from pg_catalog.pg_class c where c.relnamespace operator(pg_catalog.=) pg_catalog.pg_my_temp_schema())
     or exists (select 1 from pg_catalog.pg_type t where t.typnamespace operator(pg_catalog.=) pg_catalog.pg_my_temp_schema() and t.typrelid operator(pg_catalog.=) 0 and t.typelem operator(pg_catalog.=) 0) then
    v_out := v_out operator(pg_catalog.||) 'the verifying session holds temp objects';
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
grant execute on function app_builder.enqueue(pg_catalog.text, pg_catalog.text, pg_catalog.jsonb) to public;
-- The roster RPCs: signed-in callers only.
grant execute on function public.app_builder_enrol(pg_catalog.text, pg_catalog.jsonb) to authenticated;
grant execute on function public.app_builder_leave(pg_catalog.text) to authenticated;
grant execute on function public.app_builder_grant_role(pg_catalog.text, pg_catalog.uuid, pg_catalog.text) to authenticated;
grant execute on function public.app_builder_revoke_role(pg_catalog.text, pg_catalog.uuid, pg_catalog.text) to authenticated;
grant execute on function public.app_builder_suspend(pg_catalog.text, pg_catalog.uuid) to authenticated;
grant execute on function public.app_builder_unsuspend(pg_catalog.text, pg_catalog.uuid) to authenticated;
grant execute on function public.app_builder_decide(pg_catalog.text, pg_catalog.uuid, pg_catalog.bool) to authenticated;
grant execute on function public.app_builder_remove_member(pg_catalog.text, pg_catalog.uuid) to authenticated;
grant execute on function public.app_builder_reset_limits(pg_catalog.text) to authenticated;
-- Everything else in app_builder (throttles, code checks, provisioning,
-- configure_app, create_invite_code, admin_*, set_expected, verify_app,
-- teardown_app) stays revoked: only the admin connection (the owner) runs it.

commit;
