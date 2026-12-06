-- DRAFT - NOT APPLIED to any database; needs security review and owner
-- approval. Apply only by hand, to the GENERATED-APPS Supabase project, as the
-- project's admin role ("postgres"), after review. Safe to run more than once.
--
-- Spec: docs/research/shared-data-design.md, sections A (the wall), B-1..B-3
-- and F-1 (stages 1-2). Tested only against the local stand-in in
-- generator/apps-db/harness/ (see its README for what the stand-in cannot
-- reproduce); probe: generator/scripts/app-wall-probe.js. Runner:
-- generator/lib/app-wall.js.
--
-- What this creates
--   public.app_builder_apps          one row per app (prefix, slug, project,
--                                    closed / write-frozen switches, the
--                                    per-app hourly enrolment cap)
--   public.app_builder_app_users     the roster: "users of this app" - the wall
--   app_builder (schema, NOT exposed through the API)
--     .allowed_extensions            extensions present when this ran
--     .app_tables                    per-table wall config (wall.json mirror)
--                                    and which table oid carries the wall
--     .enrol_attempts                per-caller failure throttle
--     .uid() .jwt() .email() .role() caller identity for app code (an app
--                                    role cannot use schema auth, stage 0)
--     .in_app(p) .app_open(p) .app_writable(p)   what wall policies call
--     .provision_app(...) .teardown_app(p)       platform only
--     .set_table_access(p, table, open_read, open_write)  platform only
--     .attach_wall(p)                internal (called by finish_build)
--     .verify_app(p [, phase])       the catalogue check (A-5 3)
--     .finish_build(p)               verify(pre) -> attach -> verify(final);
--                                    called by the runner inside the app's
--                                    build transaction
--     .extension_violations()        post-commit re-check (A-5 1-e)
--   public.app_builder_enrol / _enrol_other / _suspend / _unsuspend / _leave
--                                    the roster RPCs (A-4)
--
-- Hardening (same rules as 2026-12-04_device_link.sql): SECURITY DEFINER
-- functions owned by the admin, set search_path = '', every relation, type
-- and function schema-qualified, arguments used only as values or through
-- format('%I'/'%L'), lock_timeout on the RPCs, refusals are normal returns
-- (so counters persist), errors carry no argument. RLS on every platform
-- table with no policies, and all privileges revoked from PUBLIC, anon,
-- authenticated AND service_role (see "service_role" below).
--
-- service_role: unlike the device-link tables, these tables are revoked from
-- service_role too. Measured on the stand-in (vanilla PG 17): app code that
-- runs inside an API request as an INVOKER function can execute
-- set_config('role', 'service_role', true), because the API session's login
-- role (authenticator) is a member of service_role. Anything service_role can
-- reach is therefore reachable by any app's server code unless verify_app's
-- body scan catches it. The roster must not be one of those things.
--
-- To undo (one app): select app_builder.teardown_app('<prefix>');
-- To undo everything (after tearing down every app):
--   begin;
--   drop function if exists public.app_builder_enrol(text, jsonb);
--   drop function if exists public.app_builder_enrol_other(text, uuid);
--   drop function if exists public.app_builder_suspend(text, uuid);
--   drop function if exists public.app_builder_unsuspend(text, uuid);
--   drop function if exists public.app_builder_leave(text);
--   drop table if exists public.app_builder_app_users;
--   drop table if exists public.app_builder_apps;
--   drop schema if exists app_builder cascade;
--   commit;

begin;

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
  if pg_catalog.current_setting('server_version_num')::int < 150000 then
    raise exception 'PostgreSQL 15 or later is required (security_invoker views)';
  end if;
end;
$pre$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.app_builder_apps (
  -- Same shape as generator/lib/slug.js with "-" -> "_": lowercase words
  -- joined by single underscores, <= 40 chars. Never "app_builder..." or
  -- "pg_...". The prefix is also the app's private schema name and, with
  -- "app_" in front, its database role.
  app_prefix text primary key
    check (char_length(app_prefix) <= 40
           and app_prefix ~ '^[a-z0-9]+(_[a-z0-9]+)*$'
           and app_prefix !~ '^(app_builder|pg_)'),
  app_slug text not null unique
    check (char_length(app_slug) <= 40 and app_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  project_id text not null check (char_length(project_id) <= 200),
  closed_at timestamptz,
  write_frozen_at timestamptz,
  created_at timestamptz not null default now(),
  -- Platform cost cap (A-4): successful enrolments per app per hour.
  -- [owner decision F-3] 500 is a placeholder.
  enrol_hourly_cap integer not null default 500 check (enrol_hourly_cap > 0),
  enrol_hour_started_at timestamptz,
  enrol_hour_count integer not null default 0 check (enrol_hour_count >= 0)
);

create table if not exists public.app_builder_app_users (
  app_prefix text not null references public.app_builder_apps (app_prefix) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  status text not null check (status in ('active', 'suspended')),
  enrolled_at timestamptz not null default now(),
  enrolled_by uuid,                                  -- null = enrolled themselves
  primary key (app_prefix, user_id)
);
create index if not exists app_builder_app_users_user_id_idx
  on public.app_builder_app_users (user_id);

create schema if not exists app_builder;
-- USAGE for everyone: wall policies are evaluated as the requesting role
-- (anon / authenticated) and the app roles' own SQL calls the identity
-- wrappers. EXECUTE is granted function by function below. The schema is not
-- in PostgREST's exposed list (stage 0: only public and graphql_public), so
-- nothing in it is callable over the API (PGRST106).
revoke all on schema app_builder from public;
grant usage on schema app_builder to public;

create table if not exists app_builder.allowed_extensions (
  extname name primary key,
  noted_at timestamptz not null default now()
);
-- Baseline = what is installed when the migration runs (the platform's own
-- set). Review the notice below before approving.
insert into app_builder.allowed_extensions (extname)
select e.extname from pg_catalog.pg_extension e
on conflict (extname) do nothing;

-- Per-table wall config (the platform's wall.json, A-3) and the oid of the
-- table the wall was last attached to (verify_app's "this table was walled
-- before this build" test).
create table if not exists app_builder.app_tables (
  app_prefix text not null references public.app_builder_apps (app_prefix) on delete cascade,
  rel_name name not null,
  open_read boolean not null default false,
  open_write boolean not null default false,
  walled_oid oid,
  walled_open_read boolean,
  walled_open_write boolean,
  primary key (app_prefix, rel_name)
);

create table if not exists app_builder.enrol_attempts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  window_started_at timestamptz not null,
  failures integer not null default 0 check (failures >= 0)
);

alter table public.app_builder_apps enable row level security;
alter table public.app_builder_app_users enable row level security;
alter table app_builder.allowed_extensions enable row level security;
alter table app_builder.app_tables enable row level security;
alter table app_builder.enrol_attempts enable row level security;
revoke all on public.app_builder_apps from public, anon, authenticated, service_role;
revoke all on public.app_builder_app_users from public, anon, authenticated, service_role;
revoke all on app_builder.allowed_extensions from public, anon, authenticated, service_role;
revoke all on app_builder.app_tables from public, anon, authenticated, service_role;
revoke all on app_builder.enrol_attempts from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Caller identity for app code (A-5 1-c). Definer, because app roles have no
-- USAGE on schema auth and the admin cannot grant it (no grant option).
-- ---------------------------------------------------------------------------
create or replace function app_builder.uid() returns uuid
language sql stable security definer set search_path = '' as $fn$ select auth.uid() $fn$;
create or replace function app_builder.jwt() returns jsonb
language sql stable security definer set search_path = '' as $fn$ select auth.jwt() $fn$;
create or replace function app_builder.email() returns text
language sql stable security definer set search_path = '' as $fn$ select auth.jwt() operator(pg_catalog.->>) 'email' $fn$;
create or replace function app_builder.role() returns text
language sql stable security definer set search_path = '' as $fn$ select auth.role() $fn$;

-- ---------------------------------------------------------------------------
-- What wall policies call. Wrapped as (select ...) in every policy so it is
-- evaluated once per statement (InitPlan; stage 0).
-- ---------------------------------------------------------------------------
create or replace function app_builder.in_app(p_prefix text) returns boolean
language sql stable security definer set search_path = '' as $fn$
  select exists (
    select 1
      from public.app_builder_app_users u
      join public.app_builder_apps a on a.app_prefix = u.app_prefix
     where u.app_prefix = p_prefix
       and u.user_id = auth.uid()
       and u.status = 'active'
       and a.closed_at is null)
$fn$;

create or replace function app_builder.app_open(p_prefix text) returns boolean
language sql stable security definer set search_path = '' as $fn$
  select exists (select 1 from public.app_builder_apps a
                  where a.app_prefix = p_prefix and a.closed_at is null)
$fn$;

create or replace function app_builder.app_writable(p_prefix text) returns boolean
language sql stable security definer set search_path = '' as $fn$
  select exists (select 1 from public.app_builder_apps a
                  where a.app_prefix = p_prefix and a.closed_at is null and a.write_frozen_at is null)
$fn$;

-- The exact policy set a table must carry. One source for attach_wall (which
-- creates them) and verify_app (which compares pg_policy against them).
--   full wall (default)         app_builder_wall       ALL to authenticated
--   open_read only              app_builder_wall_insert/_update/_delete
--   open_write only             app_builder_wall_select
--   open_read and open_write    (no in_app policy)
--   always                      app_builder_open       SELECT to PUBLIC (closed app => nothing)
--                               app_builder_frozen_insert/_update/_delete  to PUBLIC
-- polcmd: * all, r select, a insert, w update, d delete. "qual"/"wcheck" are
-- what pg_get_expr prints for them (with search_path = '').
create or replace function app_builder.wall_expected(p_prefix text, p_open_read boolean, p_open_write boolean)
returns table (polname name, polcmd "char", cmd text, to_role text, qual text, wcheck text, using_sql text, check_sql text)
language plpgsql immutable set search_path = '' as $fn$
declare
  v_in text := pg_catalog.format('( SELECT app_builder.in_app(%L::text) AS in_app)', p_prefix);
  v_in_sql text := pg_catalog.format('(select app_builder.in_app(%L::text))', p_prefix);
  v_open text := pg_catalog.format('( SELECT app_builder.app_open(%L::text) AS app_open)', p_prefix);
  v_open_sql text := pg_catalog.format('(select app_builder.app_open(%L::text))', p_prefix);
  v_wr text := pg_catalog.format('( SELECT app_builder.app_writable(%L::text) AS app_writable)', p_prefix);
  v_wr_sql text := pg_catalog.format('(select app_builder.app_writable(%L::text))', p_prefix);
begin
  if not p_open_read and not p_open_write then
    return query select 'app_builder_wall'::name, '*'::"char", 'all', 'authenticated', v_in, v_in, v_in_sql, v_in_sql;
  elsif p_open_read and not p_open_write then
    return query values
      ('app_builder_wall_insert'::name, 'a'::"char", 'insert', 'authenticated', null::text, v_in, null::text, v_in_sql),
      ('app_builder_wall_update'::name, 'w'::"char", 'update', 'authenticated', v_in, v_in, v_in_sql, v_in_sql),
      ('app_builder_wall_delete'::name, 'd'::"char", 'delete', 'authenticated', v_in, null::text, v_in_sql, null::text);
  elsif p_open_write and not p_open_read then
    return query select 'app_builder_wall_select'::name, 'r'::"char", 'select', 'authenticated', v_in, null::text, v_in_sql, null::text;
  end if;
  return query values
    ('app_builder_open'::name, 'r'::"char", 'select', 'public', v_open, null::text, v_open_sql, null::text),
    ('app_builder_frozen_insert'::name, 'a'::"char", 'insert', 'public', null::text, v_wr, null::text, v_wr_sql),
    ('app_builder_frozen_update'::name, 'w'::"char", 'update', 'public', v_wr, v_wr, v_wr_sql, v_wr_sql),
    ('app_builder_frozen_delete'::name, 'd'::"char", 'delete', 'public', v_wr, null::text, v_wr_sql, null::text);
end;
$fn$;

-- Expected ACL of a relation the wall covers, as aclitem text without the
-- grantor, sorted. Tables and views: authenticated SELECT/INSERT/UPDATE/DELETE
-- (never TRUNCATE, REFERENCES, TRIGGER, MAINTAIN); anon gets SELECT when the
-- table is open_read and INSERT/UPDATE/DELETE when open_write. Sequences:
-- USAGE for authenticated, and for anon when the app has an open_write table.
create or replace function app_builder.expected_acl(p_owner name, p_kind "char", p_open_read boolean, p_open_write boolean, p_anon_seq boolean)
returns text[]
language sql immutable set search_path = '' as $fn$
  select pg_catalog.array_agg(x order by x) from (
    select pg_catalog.format('%s=%s', p_owner, case when p_kind = 'S' then 'rwU' else 'arwdDxtm' end) x
    union all select 'authenticated=' || case when p_kind = 'S' then 'U' else 'arwd' end
    union all select 'anon=' || case when p_kind = 'S' then 'U'
                                     else (case when p_open_write then 'a' else '' end)
                                          || (case when p_open_read then 'r' else '' end)
                                          || (case when p_open_write then 'wd' else '' end) end
     where (p_kind = 'S' and p_anon_seq) or (p_kind <> 'S' and (p_open_read or p_open_write))
  ) s
$fn$;

-- ACL of a relation as sorted "grantee=privs" (grantor dropped; grant options
-- kept as "*", which never match an expected entry).
create or replace function app_builder.acl_text(p_acl pg_catalog.aclitem[])
returns text[]
language sql stable set search_path = '' as $fn$
  select pg_catalog.array_agg(x order by x) from (
    select case when e.grantee = 0 then '' else pg_catalog.pg_get_userbyid(e.grantee)::text end
           || '=' || pg_catalog.string_agg(
                       case e.privilege_type
                         when 'INSERT' then 'a' when 'SELECT' then 'r' when 'UPDATE' then 'w'
                         when 'DELETE' then 'd' when 'TRUNCATE' then 'D' when 'REFERENCES' then 'x'
                         when 'TRIGGER' then 't' when 'MAINTAIN' then 'm' when 'USAGE' then 'U'
                         when 'EXECUTE' then 'X' when 'CREATE' then 'C' else '?' end
                       || case when e.is_grantable then '*' else '' end, ''
                       order by case e.privilege_type
                         when 'INSERT' then 1 when 'SELECT' then 2 when 'UPDATE' then 3
                         when 'DELETE' then 4 when 'TRUNCATE' then 5 when 'REFERENCES' then 6
                         when 'TRIGGER' then 7 when 'MAINTAIN' then 8 when 'USAGE' then 9 else 10 end) x
      from pg_catalog.aclexplode(p_acl) e
     group by e.grantee
  ) s
$fn$;

-- Functions that let code change the session's identity or run arbitrary SQL
-- text, reach files / the network / other sessions, or hold the backend.
-- Searched in stored expressions (pg_depend) and, lexically, in function
-- bodies. set_config is first: with it, app code inside an API request can
-- become service_role or rewrite request.jwt.claims (any user's identity).
create or replace function app_builder.denied_function_pattern() returns text
language sql immutable set search_path = '' as $fn$
  select '^(set_config|query_to_xml.*|cursor_to_xml.*|table_to_xml.*|schema_to_xml.*|database_to_xml.*'
      || '|ts_stat|ts_rewrite|pg_sleep.*|dblink.*|lo_import|lo_export|pg_read_file|pg_read_binary_file'
      || '|pg_ls_.*|pg_stat_file|pg_terminate_backend|pg_cancel_backend|pg_advisory_lock.*'
      || '|pg_try_advisory_lock.*|pg_reload_conf)$'
$fn$;

-- ---------------------------------------------------------------------------
-- verify_app: the catalogue check (A-5 3). Raises one exception listing every
-- violation (SQLSTATE 'WALL1'), so the runner rolls the whole build back.
--   p_phase 'pre'   before attach_wall, inside the build transaction: things
--                   the app's SQL changed that attach_wall must not paper over
--                   (a previously walled table lost its wall or RLS, grants
--                   the app made, ...). New tables may still lack the wall.
--   p_phase 'final' after attach_wall: the full state.
-- ---------------------------------------------------------------------------
create or replace function app_builder.verify_app(p_prefix text, p_phase text default 'final')
returns void
language plpgsql volatile security definer
set search_path = '' set quote_all_identifiers = off
as $fn$
declare
  v_role name;
  v_roleoid oid;
  v_admin oid;
  v_nsp oid;
  v_public oid;
  v_bad text[] := '{}';
  v_pfx text;
  v_anon_seq boolean;
  v_body text;
  v_deny text := app_builder.denied_function_pattern();
  r record;
  e record;
begin
  if p_prefix is null or p_prefix !~ '^[a-z0-9]+(_[a-z0-9]+)*$' or p_phase not in ('pre', 'final') then
    raise exception 'verify_app: bad arguments' using errcode = 'WALL1';
  end if;
  v_role := ('app_' || p_prefix)::name;
  v_pfx := p_prefix || '__';
  -- Only the app's own build session or the platform may run it.
  if session_user <> v_role and session_user <> current_user then
    raise exception 'verify_app: not allowed for this session' using errcode = '42501';
  end if;
  select r2.oid into v_roleoid from pg_catalog.pg_roles r2 where r2.rolname = v_role;
  select r2.oid into v_admin from pg_catalog.pg_roles r2 where r2.rolname = current_user;
  select n.oid into v_nsp from pg_catalog.pg_namespace n where n.nspname = p_prefix;
  select n.oid into v_public from pg_catalog.pg_namespace n where n.nspname = 'public';
  if v_roleoid is null or v_nsp is null
     or not exists (select 1 from public.app_builder_apps a where a.app_prefix = p_prefix) then
    raise exception 'app_wall_violation: app % is not provisioned', p_prefix using errcode = 'WALL1';
  end if;

  -- 1. The role itself (1-a, 1-d, 1-f).
  select * into r from pg_catalog.pg_roles r2 where r2.oid = v_roleoid;
  if r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolreplication or r.rolbypassrls
     or r.rolinherit or not r.rolcanlogin or r.rolconnlimit < 1 or r.rolconnlimit > 3 then
    v_bad := v_bad || 'role_attributes'::text;
  end if;
  if exists (select 1 from pg_catalog.pg_db_role_setting s where s.setrole = v_roleoid) then
    v_bad := v_bad || 'role_settings: the app role has its own settings (alter role ... set)'::text;
  end if;
  for e in select pg_catalog.pg_get_userbyid(m.roleid) g from pg_catalog.pg_auth_members m where m.member = v_roleoid loop
    v_bad := v_bad || pg_catalog.format('role_membership: app role is a member of %s', e.g);
  end loop;
  for e in select pg_catalog.pg_get_userbyid(m.member) g from pg_catalog.pg_auth_members m
            where m.roleid = v_roleoid and m.member <> v_admin loop
    v_bad := v_bad || pg_catalog.format('role_membership: app role granted to %s', e.g);
  end loop;
  if exists (select 1 from pg_catalog.pg_default_acl d where d.defaclrole = v_roleoid) then
    v_bad := v_bad || 'default_privileges: alter default privileges is not allowed'::text;
  end if;

  -- 2. Everything the role owns in this database must be where it belongs.
  -- Relations, functions and types are listed by their owner column (indexes
  -- have no pg_shdepend owner row of their own - measured); everything else
  -- through pg_shdepend.
  for e in
    select 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid classid, c.oid objid
      from pg_catalog.pg_class c where c.relowner = v_roleoid
    union all
    select 'pg_catalog.pg_proc'::pg_catalog.regclass::pg_catalog.oid, p.oid
      from pg_catalog.pg_proc p where p.proowner = v_roleoid
    union all
    select 'pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid, t.oid
      from pg_catalog.pg_type t where t.typowner = v_roleoid
    union all
    select d.classid, d.objid
      from pg_catalog.pg_shdepend d
     where d.refclassid = 'pg_catalog.pg_authid'::pg_catalog.regclass
       and d.refobjid = v_roleoid and d.deptype = 'o'
       and d.classid not in ('pg_catalog.pg_class'::pg_catalog.regclass, 'pg_catalog.pg_proc'::pg_catalog.regclass,
                             'pg_catalog.pg_type'::pg_catalog.regclass)
       and d.dbid in (0, (select db.oid from pg_catalog.pg_database db where db.datname = pg_catalog.current_database()))
  loop
    if e.classid = 'pg_catalog.pg_class'::pg_catalog.regclass then
      select c.relname, c.relkind, c.relnamespace, n.nspname into r
        from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace where c.oid = e.objid;
      if r.nspname like 'pg\_temp\_%' or r.nspname like 'pg\_toast%' then
        continue;  -- session-temporary, gone when the build session ends / toast of an owned table
      elsif r.relnamespace = v_public then
        if pg_catalog.left(r.relname, pg_catalog.length(v_pfx)) <> v_pfx then
          v_bad := v_bad || pg_catalog.format('object_name: public.%s is not named %s*', r.relname, v_pfx);
        end if;
        if r.relkind not in ('r', 'p', 'v', 'S', 'i', 'I', 'c') then
          v_bad := v_bad || pg_catalog.format('relation_kind: public.%s has kind %s (materialized views and foreign tables cannot carry the wall)', r.relname, r.relkind);
        end if;
      elsif r.relnamespace = v_nsp then
        if r.relkind <> 'c' then
          v_bad := v_bad || pg_catalog.format('object_place: %s.%s - only functions and types may live in the app schema', r.nspname, r.relname);
        end if;
      else
        v_bad := v_bad || pg_catalog.format('object_place: %s.%s is outside the app''s places', r.nspname, r.relname);
      end if;
    elsif e.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass then
      select p.oid, p.proname, p.pronamespace, p.proconfig, p.prosecdef, p.prolang, p.prosrc, p.prokind,
             l.lanname, p.oid::pg_catalog.regprocedure::text sig
        into r
        from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid = p.prolang where p.oid = e.objid;
      if r.pronamespace <> v_nsp then
        v_bad := v_bad || pg_catalog.format('function_place: %s - app functions belong in schema %s (the platform makes the public entrances)', r.sig, p_prefix);
        continue;
      end if;
      if r.prokind <> 'a' and r.lanname not in ('sql', 'plpgsql') then
        v_bad := v_bad || pg_catalog.format('function_language: %s uses %s', r.sig, r.lanname);
      end if;
      if exists (select 1 from pg_catalog.unnest(r.proconfig) c where c !~ '^search_path=') then
        v_bad := v_bad || pg_catalog.format('function_settings: %s sets something other than search_path (statement_timeout, role, request.jwt.* ... are refused)', r.sig);
      end if;
      -- Lexical body scan (heuristic; see the notes). Comments are removed
      -- first; a nested comment is refused rather than parsed.
      v_body := pg_catalog.regexp_replace(coalesce(r.prosrc, ''), '--[^\n\r]*', ' ', 'g');
      v_body := pg_catalog.regexp_replace(v_body, '/\*.*?\*/', ' ', 'g');
      if pg_catalog.strpos(v_body, '/*') > 0 then
        v_bad := v_bad || pg_catalog.format('function_body: %s has a nested or unterminated comment', r.sig);
      end if;
      if v_body ~* '\m(set_config|query_to_xml\w*|cursor_to_xml\w*|table_to_xml\w*|schema_to_xml\w*|database_to_xml\w*|ts_stat|ts_rewrite|pg_sleep\w*|dblink\w*|lo_import|lo_export|pg_read_file|pg_read_binary_file|pg_ls_\w+|pg_stat_file|pg_terminate_backend|pg_cancel_backend|pg_advisory_lock\w*|pg_try_advisory_lock\w*|pg_reload_conf)\M' then
        v_bad := v_bad || pg_catalog.format('function_body: %s calls a refused function (identity/session change, SQL-from-text, files, network, other sessions)', r.sig);
      end if;
      if v_body ~* '\mexecute\M' then
        v_bad := v_bad || pg_catalog.format('function_body: %s uses dynamic SQL (EXECUTE)', r.sig);
      end if;
      if v_body ~* '(^|[;(>])\s*(set|reset)\M' or v_body ~* '\m(begin|then|else|loop|declare|exception)\s+(set|reset)\M' then
        v_bad := v_bad || pg_catalog.format('function_body: %s runs SET/RESET (session settings, role, claims)', r.sig);
      end if;
      if v_body ~* '\mu&\s*["'']' then
        v_bad := v_bad || pg_catalog.format('function_body: %s uses U& escapes', r.sig);
      end if;
      -- Definer functions bypass the app's own RLS and wall; only the app
      -- role (and the platform, through the roster RPCs) may run them, or any
      -- other app's code running as "authenticated" could call them for a
      -- user who is not in this app. Triggers still fire (no EXECUTE check
      -- at fire time; measured).
      if r.prosecdef and p_phase = 'final' and exists (
           select 1 from pg_catalog.pg_proc p2, pg_catalog.aclexplode(coalesce(p2.proacl, pg_catalog.acldefault('f', v_roleoid))) x
            where p2.oid = r.oid and x.grantee <> v_roleoid) then
        v_bad := v_bad || pg_catalog.format('definer_function_grant: %s is SECURITY DEFINER and executable by others', r.sig);
      end if;
      if exists (select 1 from pg_catalog.pg_proc p2, pg_catalog.aclexplode(p2.proacl) x
                  where p2.oid = r.oid and (x.is_grantable or x.grantee not in (0, v_roleoid))) then
        v_bad := v_bad || pg_catalog.format('function_grant: %s was granted to a specific role', r.sig);
      end if;
      -- Rule functions the roster RPCs call (A-4): exact shape, definer, one each.
      if r.proname in ('admit', 'may_admit', 'may_suspend', 'may_read_email') then
        if not r.prosecdef or r.prokind <> 'f'
           or (select p2.prorettype from pg_catalog.pg_proc p2 where p2.oid = r.oid) <> 'pg_catalog.bool'::pg_catalog.regtype
           or (select pg_catalog.count(*) from pg_catalog.pg_proc p2 where p2.pronamespace = v_nsp and p2.proname = r.proname) <> 1
           or (select pg_catalog.oidvectortypes(p2.proargtypes) from pg_catalog.pg_proc p2 where p2.oid = r.oid)
              <> (case r.proname when 'admit' then 'uuid, jsonb' else 'uuid, uuid' end) then
          v_bad := v_bad || pg_catalog.format('rule_function: %s must be the only %s, SECURITY DEFINER, (%s) returns boolean', r.sig, r.proname,
                             case r.proname when 'admit' then 'uuid, jsonb' else 'uuid, uuid' end);
        end if;
      end if;
    elsif e.classid = 'pg_catalog.pg_type'::pg_catalog.regclass then
      select t.typname, t.typnamespace, t.typrelid, t.typelem, t.typcategory into r
        from pg_catalog.pg_type t where t.oid = e.objid;
      if r.typrelid <> 0 or (r.typcategory = 'A' and r.typelem <> 0) then
        continue;  -- row type of an owned relation / array type: judged with its relation or element
      elsif r.typnamespace = v_public then
        if pg_catalog.left(r.typname, pg_catalog.length(v_pfx)) <> v_pfx then
          v_bad := v_bad || pg_catalog.format('object_name: type public.%s is not named %s*', r.typname, v_pfx);
        end if;
      elsif r.typnamespace <> v_nsp then
        v_bad := v_bad || pg_catalog.format('object_place: type %s is outside the app''s places', r.typname);
      end if;
    elsif e.classid = 'pg_catalog.pg_namespace'::pg_catalog.regclass then
      if e.objid <> v_nsp then
        v_bad := v_bad || pg_catalog.format('object_place: app owns schema %s', (select n.nspname from pg_catalog.pg_namespace n where n.oid = e.objid));
      end if;
    elsif e.classid = 'pg_catalog.pg_largeobject'::pg_catalog.regclass then
      v_bad := v_bad || 'object_kind: large objects are not allowed'::text;
    else
      -- Operators, aggregates' support, collations, conversions, text search,
      -- operator classes/families, extended statistics: only in schema P,
      -- except extended statistics, which live next to their table.
      select (pg_catalog.pg_identify_object(e.classid, e.objid, 0)).* into r;
      if e.classid = 'pg_catalog.pg_statistic_ext'::pg_catalog.regclass and r.schema = 'public'
         and pg_catalog.left(r.name, pg_catalog.length(v_pfx)) = v_pfx then
        continue;
      end if;
      if r.schema is distinct from p_prefix then
        v_bad := v_bad || pg_catalog.format('object_place: %s %s is outside the app schema', r.type, r.identity);
      end if;
    end if;
  end loop;

  -- Casts and transforms have no owner of their own; refuse any that touch
  -- an app type or function.
  for e in
    select pg_catalog.format_type(c.castsource, null) s, pg_catalog.format_type(c.casttarget, null) t
      from pg_catalog.pg_cast c
     where exists (select 1 from pg_catalog.pg_type t where t.oid in (c.castsource, c.casttarget) and t.typowner = v_roleoid)
        or exists (select 1 from pg_catalog.pg_proc p where p.oid = c.castfunc and p.proowner = v_roleoid)
  loop
    v_bad := v_bad || pg_catalog.format('cast: (%s as %s) is not allowed', e.s, e.t);
  end loop;
  if exists (select 1 from pg_catalog.pg_transform tr join pg_catalog.pg_type t on t.oid = tr.trftype where t.typowner = v_roleoid) then
    v_bad := v_bad || 'transform: not allowed'::text;
  end if;

  -- 3. Functions called from stored expressions: policies, column defaults
  -- and generated columns, check and domain constraints, views and rules,
  -- index expressions and predicates, trigger WHEN, extended statistics,
  -- SQL-standard function bodies (read from their node trees: funcid /
  -- opfuncid / aggfnoid / winfnoid / opno), plus aggregates' and operators'
  -- support functions. Exact, unlike the body scan above. (pg_depend cannot
  -- be used for this: dependencies on pinned built-ins such as set_config are
  -- not recorded - measured.) Allowed: pg_catalog functions not on the deny
  -- list, the app's own schema, and app_builder's identity/wall functions.
  for e in
    with trees (what, tree) as (
      select pg_catalog.format('policy %s on %s', p.polname, c.relname),
             coalesce(p.polqual::text, '') || ' ' || coalesce(p.polwithcheck::text, '')
        from pg_catalog.pg_policy p join pg_catalog.pg_class c on c.oid = p.polrelid where c.relowner = v_roleoid
      union all
      select pg_catalog.format('default of %s.%s', c.relname, a.attname), d.adbin::text
        from pg_catalog.pg_attrdef d join pg_catalog.pg_class c on c.oid = d.adrelid
        join pg_catalog.pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
       where c.relowner = v_roleoid
      union all
      select pg_catalog.format('constraint %s', k.conname), k.conbin::text
        from pg_catalog.pg_constraint k
        left join pg_catalog.pg_class c on c.oid = k.conrelid left join pg_catalog.pg_type t on t.oid = k.contypid
       where k.conbin is not null and (c.relowner = v_roleoid or t.typowner = v_roleoid)
      union all
      select pg_catalog.format('rule %s on %s', w.rulename, c.relname), w.ev_action::text || ' ' || coalesce(w.ev_qual::text, '')
        from pg_catalog.pg_rewrite w join pg_catalog.pg_class c on c.oid = w.ev_class where c.relowner = v_roleoid
      union all
      select pg_catalog.format('index %s', ic.relname), coalesce(i.indexprs::text, '') || ' ' || coalesce(i.indpred::text, '')
        from pg_catalog.pg_index i join pg_catalog.pg_class ic on ic.oid = i.indexrelid where ic.relowner = v_roleoid
      union all
      select pg_catalog.format('trigger %s', g.tgname), g.tgqual::text
        from pg_catalog.pg_trigger g join pg_catalog.pg_class c on c.oid = g.tgrelid
       where c.relowner = v_roleoid and g.tgqual is not null
      union all
      select pg_catalog.format('statistics %s', x.stxname), x.stxexprs::text
        from pg_catalog.pg_statistic_ext x where x.stxowner = v_roleoid and x.stxexprs is not null
      union all
      select pg_catalog.format('function %s', p.oid::pg_catalog.regprocedure), p.prosqlbody::text
        from pg_catalog.pg_proc p where p.proowner = v_roleoid and p.prosqlbody is not null
    ),
    calls (what, fn) as (
      select t.what, m[2]::pg_catalog.oid
        from trees t, pg_catalog.regexp_matches(t.tree, ':(funcid|opfuncid|aggfnoid|winfnoid) ([0-9]+)', 'g') m
      union all
      select t.what, o.oprcode::pg_catalog.oid
        from trees t, pg_catalog.regexp_matches(t.tree, ':opno ([0-9]+)', 'g') m
        join pg_catalog.pg_operator o on o.oid = m[1]::pg_catalog.oid
      union all
      select pg_catalog.format('aggregate %s', g.aggfnoid::pg_catalog.regprocedure), f
        from pg_catalog.pg_aggregate g join pg_catalog.pg_proc p on p.oid = g.aggfnoid,
             pg_catalog.unnest(array[g.aggtransfn, g.aggfinalfn, g.aggcombinefn, g.aggserialfn, g.aggdeserialfn,
                                     g.aggmtransfn, g.aggminvtransfn, g.aggmfinalfn]::pg_catalog.oid[]) f
       where p.proowner = v_roleoid and f <> 0
      union all
      select pg_catalog.format('operator %s', o.oid::pg_catalog.regoperator), f
        from pg_catalog.pg_operator o, pg_catalog.unnest(array[o.oprcode, o.oprrest, o.oprjoin]::pg_catalog.oid[]) f
       where o.oprowner = v_roleoid and f <> 0
    )
    select distinct c.what, n.nspname, p.proname
      from calls c
      join pg_catalog.pg_proc p on p.oid = c.fn
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where p.proname ~ v_deny
        or p.pronamespace not in ('pg_catalog'::pg_catalog.regnamespace, v_nsp, 'app_builder'::pg_catalog.regnamespace)
        or (p.pronamespace = 'app_builder'::pg_catalog.regnamespace
            and p.proname not in ('uid', 'jwt', 'email', 'role', 'in_app', 'app_open', 'app_writable'))
  loop
    v_bad := v_bad || pg_catalog.format('expression_function: %s calls %s.%s', e.what, e.nspname, e.proname);
  end loop;

  -- 4. Relations named P__* (whoever owns them) and the wall on them.
  v_anon_seq := exists (select 1 from app_builder.app_tables t where t.app_prefix = p_prefix and t.open_write);
  for r in
    select c.oid, c.relname, c.relkind, c.relowner, c.relrowsecurity, c.relacl, c.reloptions,
           t.open_read, t.open_write, t.walled_oid, t.walled_open_read, t.walled_open_write
      from pg_catalog.pg_class c
      left join app_builder.app_tables t on t.app_prefix = p_prefix and t.rel_name = c.relname
     where c.relnamespace = v_public
       and pg_catalog.left(c.relname, pg_catalog.length(v_pfx)) = v_pfx
       and c.relkind in ('r', 'p', 'v', 'S', 'm', 'f')
  loop
    if r.relowner <> v_roleoid then
      v_bad := v_bad || pg_catalog.format('object_owner: public.%s is not owned by the app role', r.relname);
      continue;
    end if;
    if exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = r.oid and a.attacl is not null) then
      v_bad := v_bad || pg_catalog.format('grant: column-level grants on public.%s', r.relname);
    end if;
    if exists (select 1 from pg_catalog.pg_rewrite w where w.ev_class = r.oid and w.rulename <> '_RETURN') then
      v_bad := v_bad || pg_catalog.format('rule: public.%s has a rewrite rule (rules run with the owner''s rights and skip the wall)', r.relname);
    end if;
    if r.relkind = 'v' and not coalesce(
         (select o.option_value = 'true' or o.option_value = 'on'
            from pg_catalog.pg_options_to_table(r.reloptions) o where o.option_name = 'security_invoker'), false) then
      v_bad := v_bad || pg_catalog.format('view: public.%s must be security_invoker', r.relname);
    end if;
    if r.relkind in ('r', 'p') then
      -- "walled before this build" = attach_wall last saw this very table.
      if p_phase = 'final' or r.walled_oid = r.oid then
        if not r.relrowsecurity then
          v_bad := v_bad || pg_catalog.format('rls_off: public.%s', r.relname);
        end if;
        declare
          v_or boolean := case when p_phase = 'final' then coalesce(r.open_read, false) else r.walled_open_read end;
          v_ow boolean := case when p_phase = 'final' then coalesce(r.open_write, false) else r.walled_open_write end;
        begin
          if exists (
               select x.polname, x.polcmd, x.to_role, x.qual, x.wcheck from app_builder.wall_expected(p_prefix, v_or, v_ow) x
               except
               select p.polname, p.polcmd,
                      case when p.polroles = '{0}'::oid[] then 'public'
                           when pg_catalog.array_length(p.polroles, 1) = 1 then pg_catalog.pg_get_userbyid(p.polroles[1])::text
                           else '?' end,
                      pg_catalog.pg_get_expr(p.polqual, p.polrelid), pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid)
                 from pg_catalog.pg_policy p where p.polrelid = r.oid and not p.polpermissive)
             or exists (
               select 1 from pg_catalog.pg_policy p
                where p.polrelid = r.oid and p.polname like 'app\_builder%'
                  and (p.polpermissive or p.polname not in (select x.polname from app_builder.wall_expected(p_prefix, v_or, v_ow) x))) then
            v_bad := v_bad || pg_catalog.format('wall: public.%s does not carry the exact wall policies', r.relname);
          end if;
          if app_builder.acl_text(r.relacl) is distinct from app_builder.expected_acl(pg_catalog.pg_get_userbyid(v_roleoid), r.relkind, v_or, v_ow, false) then
            v_bad := v_bad || pg_catalog.format('grant: public.%s has privileges other than the platform''s', r.relname);
          end if;
        end;
      else
        -- New in this build: no reserved policy names, no privileges yet.
        if exists (select 1 from pg_catalog.pg_policy p where p.polrelid = r.oid and p.polname like 'app\_builder%') then
          v_bad := v_bad || pg_catalog.format('wall: public.%s has a policy with a reserved app_builder name', r.relname);
        end if;
        if r.relacl is not null and app_builder.acl_text(r.relacl) <> array[pg_catalog.format('%s=arwdDxtm', pg_catalog.pg_get_userbyid(v_roleoid))] then
          v_bad := v_bad || pg_catalog.format('grant: public.%s was granted by the app', r.relname);
        end if;
      end if;
    elsif r.relkind in ('v', 'S') then
      if p_phase = 'final' then
        if app_builder.acl_text(r.relacl) is distinct from app_builder.expected_acl(pg_catalog.pg_get_userbyid(v_roleoid), r.relkind,
             coalesce(r.open_read, false), coalesce(r.open_write, false), v_anon_seq) then
          v_bad := v_bad || pg_catalog.format('grant: public.%s has privileges other than the platform''s', r.relname);
        end if;
      elsif exists (select 1 from pg_catalog.aclexplode(r.relacl) x
                     where x.grantee <> v_roleoid
                       and (x.is_grantable or x.grantee not in ('anon'::pg_catalog.regrole, 'authenticated'::pg_catalog.regrole)
                            or x.privilege_type not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'USAGE'))) then
        v_bad := v_bad || pg_catalog.format('grant: public.%s was granted beyond the platform''s envelope', r.relname);
      end if;
    end if;
  end loop;

  -- 5. The app schema: owned by the app role; USAGE for anon/authenticated
  -- (platform), nothing else.
  if (select n.nspowner from pg_catalog.pg_namespace n where n.oid = v_nsp) <> v_roleoid
     or app_builder.acl_text((select n.nspacl from pg_catalog.pg_namespace n where n.oid = v_nsp))
        is distinct from (select pg_catalog.array_agg(x order by x)
                            from pg_catalog.unnest(array['anon=U', 'authenticated=U', pg_catalog.format('%s=UC', v_role)]) x) then
    v_bad := v_bad || pg_catalog.format('schema: %s has an unexpected owner or privileges', p_prefix);
  end if;

  -- 6. Extensions (1-e): nothing beyond the platform's baseline.
  for e in select x.extname from pg_catalog.pg_extension x
            where x.extname not in (select a.extname from app_builder.allowed_extensions a) loop
    v_bad := v_bad || pg_catalog.format('extension: %s is not on the platform''s list', e.extname);
  end loop;

  if pg_catalog.cardinality(v_bad) > 0 then
    raise exception 'app_wall_violation (%): %', p_phase,
      pg_catalog.array_to_string(v_bad[1:25], '; ') || case when pg_catalog.cardinality(v_bad) > 25 then ' ...' else '' end
      using errcode = 'WALL1';
  end if;
end;
$fn$;

-- ---------------------------------------------------------------------------
-- attach_wall: enable RLS, (re)create the platform's policies, set the
-- platform's privileges, from app_builder.app_tables. Never grants TRUNCATE,
-- REFERENCES, TRIGGER or MAINTAIN. Internal: only finish_build calls it, after
-- verify_app('pre') has refused anything the app's SQL did to these objects.
-- ---------------------------------------------------------------------------
create or replace function app_builder.attach_wall(p_prefix text)
returns integer
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_role name := ('app_' || p_prefix)::name;
  v_pfx text := p_prefix || '__';
  v_n integer := 0;
  v_anon_seq boolean;
  r record;
  x record;
begin
  -- Rows for tables seen for the first time get the default (full wall).
  insert into app_builder.app_tables (app_prefix, rel_name)
  select p_prefix, c.relname from pg_catalog.pg_class c
   where c.relnamespace = 'public'::pg_catalog.regnamespace and c.relkind in ('r', 'p', 'v')
     and pg_catalog.left(c.relname, pg_catalog.length(v_pfx)) = v_pfx
     and c.relowner = (select ro.oid from pg_catalog.pg_roles ro where ro.rolname = v_role)
  on conflict (app_prefix, rel_name) do nothing;
  update app_builder.app_tables t set walled_oid = null, walled_open_read = null, walled_open_write = null
   where t.app_prefix = p_prefix
     and not exists (select 1 from pg_catalog.pg_class c where c.oid = t.walled_oid and c.relname = t.rel_name);
  v_anon_seq := exists (select 1 from app_builder.app_tables t where t.app_prefix = p_prefix and t.open_write);

  for r in
    select c.oid, c.relname, c.relkind, t.open_read, t.open_write
      from pg_catalog.pg_class c
      join app_builder.app_tables t on t.app_prefix = p_prefix and t.rel_name = c.relname
     where c.relnamespace = 'public'::pg_catalog.regnamespace and c.relkind in ('r', 'p', 'v')
       and c.relowner = (select ro.oid from pg_catalog.pg_roles ro where ro.rolname = v_role)
  loop
    if r.relkind in ('r', 'p') then
      execute pg_catalog.format('alter table public.%I enable row level security', r.relname);
      for x in select p.polname from pg_catalog.pg_policy p where p.polrelid = r.oid and p.polname like 'app\_builder%' loop
        execute pg_catalog.format('drop policy %I on public.%I', x.polname, r.relname);
      end loop;
      for x in select * from app_builder.wall_expected(p_prefix, r.open_read, r.open_write) loop
        execute pg_catalog.format('create policy %I on public.%I as restrictive for %s to %s%s%s',
          x.polname, r.relname, x.cmd, x.to_role,
          case when x.using_sql is not null then ' using (' || x.using_sql || ')' else '' end,
          case when x.check_sql is not null then ' with check (' || x.check_sql || ')' else '' end);
      end loop;
      update app_builder.app_tables t
         set walled_oid = r.oid, walled_open_read = r.open_read, walled_open_write = r.open_write
       where t.app_prefix = p_prefix and t.rel_name = r.relname;
    end if;
    execute pg_catalog.format('revoke all on public.%I from public, anon, authenticated, service_role', r.relname);
    execute pg_catalog.format('grant select, insert, update, delete on public.%I to authenticated', r.relname);
    if r.open_read then
      execute pg_catalog.format('grant select on public.%I to anon', r.relname);
    end if;
    if r.open_write then
      execute pg_catalog.format('grant insert, update, delete on public.%I to anon', r.relname);
    end if;
    v_n := v_n + 1;
  end loop;

  for r in
    select c.relname from pg_catalog.pg_class c
     where c.relnamespace = 'public'::pg_catalog.regnamespace and c.relkind = 'S'
       and pg_catalog.left(c.relname, pg_catalog.length(v_pfx)) = v_pfx
       and c.relowner = (select ro.oid from pg_catalog.pg_roles ro where ro.rolname = v_role)
  loop
    execute pg_catalog.format('revoke all on sequence public.%I from public, anon, authenticated, service_role', r.relname);
    execute pg_catalog.format('grant usage on sequence public.%I to authenticated', r.relname);
    if v_anon_seq then
      execute pg_catalog.format('grant usage on sequence public.%I to anon', r.relname);
    end if;
  end loop;

  -- Definer functions in the app schema: app role only (see verify_app).
  for r in
    select p.oid::pg_catalog.regprocedure::text sig from pg_catalog.pg_proc p
     where p.pronamespace = (select n.oid from pg_catalog.pg_namespace n where n.nspname = p_prefix) and p.prosecdef
  loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', r.sig);
  end loop;
  return v_n;
end;
$fn$;

-- The runner's last step inside the app's build transaction.
create or replace function app_builder.finish_build(p_prefix text)
returns integer
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_n integer;
begin
  if p_prefix is null or p_prefix !~ '^[a-z0-9]+(_[a-z0-9]+)*$'
     or (session_user <> ('app_' || p_prefix)::name and session_user <> current_user) then
    raise exception 'finish_build: not allowed for this session' using errcode = '42501';
  end if;
  perform app_builder.verify_app(p_prefix, 'pre');
  v_n := app_builder.attach_wall(p_prefix);
  perform app_builder.verify_app(p_prefix, 'final');
  return v_n;
end;
$fn$;

-- Post-commit re-check (A-5 1-e): until it is confirmed that a supautils
-- CREATE EXTENSION rolls back with the build transaction, the platform runs
-- this after every build and drops what it returns.
create or replace function app_builder.extension_violations()
returns setof name
language sql stable security definer set search_path = '' as $fn$
  select x.extname from pg_catalog.pg_extension x
   where x.extname not in (select a.extname from app_builder.allowed_extensions a)
$fn$;

-- ---------------------------------------------------------------------------
-- Provisioning and teardown (platform only; A-5 1-a, 1-d; F-2 deletion duty)
-- ---------------------------------------------------------------------------
-- p_password: a SCRAM-SHA-256 verifier ("SCRAM-SHA-256$4096:..."), so the
-- plaintext never reaches the server or its logs (lib/app-wall.js makes it).
create or replace function app_builder.provision_app(p_prefix text, p_slug text, p_project_id text, p_password text)
returns name
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_role name := ('app_' || p_prefix)::name;
  v_admin name := current_user;
begin
  if p_prefix is null or p_prefix !~ '^[a-z0-9]+(_[a-z0-9]+)*$' or pg_catalog.length(p_prefix) > 40
     or p_prefix ~ '^(app_builder|pg_)' then
    raise exception 'provision_app: invalid prefix';
  end if;
  if p_password is null or p_password !~ '^SCRAM-SHA-256\$' then
    raise exception 'provision_app: password must be a SCRAM-SHA-256 verifier';
  end if;
  if exists (select 1 from public.app_builder_apps a where a.app_prefix = p_prefix
              and (a.app_slug <> p_slug or a.project_id <> p_project_id)) then
    raise exception 'provision_app: prefix belongs to another project';
  end if;
  -- The schema name is the prefix: it must not be an existing schema that
  -- is not this app's (auth, storage, extensions, a future Supabase schema).
  if exists (select 1 from pg_catalog.pg_namespace n
              where n.nspname = p_prefix
                and n.nspowner <> coalesce((select r.oid from pg_catalog.pg_roles r where r.rolname = v_role), 0)) then
    raise exception 'provision_app: schema name % is taken', p_prefix;
  end if;
  if exists (select 1 from pg_catalog.pg_roles r where r.rolname = v_role)
     and not exists (select 1 from public.app_builder_apps a where a.app_prefix = p_prefix) then
    raise exception 'provision_app: role % exists but is not a registered app', v_role;
  end if;

  insert into public.app_builder_apps (app_prefix, app_slug, project_id)
  values (p_prefix, p_slug, p_project_id)
  on conflict (app_prefix) do nothing;

  if not exists (select 1 from pg_catalog.pg_roles r where r.rolname = v_role) then
    execute pg_catalog.format('create role %I login nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication connection limit 3', v_role);
  end if;
  -- (SUPERUSER / REPLICATION / CREATEDB cannot be named in ALTER ROLE by an
  -- admin that lacks them, even to turn them off; the role is created
  -- without them above, and verify_app checks all attributes.)
  execute pg_catalog.format('alter role %I login noinherit nobypassrls connection limit 3 password %L', v_role, p_password);
  execute pg_catalog.format('alter role %I reset all', v_role);
  -- Stage 0: "create schema ... authorization app_P" needs the admin to be
  -- able to SET ROLE app_P. INHERIT too: attach_wall acts as the table owner.
  execute pg_catalog.format('grant %I to %I', v_role, v_admin);
  execute pg_catalog.format('create schema if not exists %I authorization %I', p_prefix, v_role);
  execute pg_catalog.format('revoke all on schema %I from public', p_prefix);
  execute pg_catalog.format('grant usage on schema %I to anon, authenticated', p_prefix);
  execute pg_catalog.format('grant create on schema public to %I', v_role);
  execute pg_catalog.format('grant execute on function app_builder.finish_build(text) to %I', v_role);
  execute pg_catalog.format('grant execute on function app_builder.verify_app(text, text) to %I', v_role);
  return v_role;
end;
$fn$;

-- Project deletion. Ends the app's sessions, drops everything the app role
-- owns (its P__* tables and views, schema P and its functions, large
-- objects), the registry rows (roster and wall config cascade) and the role.
-- Never TRUNCATE; nothing outside what the role owns is touched.
create or replace function app_builder.teardown_app(p_prefix text)
returns void
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_role name := ('app_' || p_prefix)::name;
begin
  if p_prefix is null or p_prefix !~ '^[a-z0-9]+(_[a-z0-9]+)*$' then
    raise exception 'teardown_app: invalid prefix';
  end if;
  if exists (select 1 from pg_catalog.pg_roles r where r.rolname = v_role) then
    perform pg_catalog.pg_terminate_backend(a.pid) from pg_catalog.pg_stat_activity a where a.usename = v_role;
    execute pg_catalog.format('drop owned by %I cascade', v_role);
    execute pg_catalog.format('drop role %I', v_role);
  end if;
  delete from public.app_builder_apps a where a.app_prefix = p_prefix;
end;
$fn$;

-- wall.json -> registry (A-3 open_read / open_write). Takes effect at the
-- next finish_build (the next build of that app).
create or replace function app_builder.set_table_access(p_prefix text, p_rel_name text, p_open_read boolean, p_open_write boolean)
returns void
language sql volatile security definer set search_path = '' as $fn$
  insert into app_builder.app_tables (app_prefix, rel_name, open_read, open_write)
  values (p_prefix, p_rel_name, coalesce(p_open_read, false), coalesce(p_open_write, false))
  on conflict (app_prefix, rel_name) do update set open_read = excluded.open_read, open_write = excluded.open_write
$fn$;

-- ---------------------------------------------------------------------------
-- Roster RPCs (A-4). Responses: {"ok":true} | {"ok":false,"error":E} with E in
-- not_signed_in, rejected, rate_limited, invalid_proof, suspended,
-- app_closed, app_frozen, app_full.
--   - Failure throttle per caller: 5 failures per 10 minutes across all apps
--     and all of enrol / enrol_other / suspend / unsuspend (device-link shape;
--     the 6th attempt is refused before anything is looked at).
--   - Per-app successful enrolments per hour: app_builder_apps.enrol_hourly_cap.
--   - p_proof: at most 4096 bytes (binary jsonb size; no text conversion).
--   - The app's rule function runs in a sub-transaction; any error it raises
--     is a refusal whose message never reaches the caller. A statement
--     timeout is NOT an error it can catch: it cancels the request (the API's
--     8 s), and that attempt is not counted (residual, see the notes).
--   - Rule functions must be SECURITY DEFINER owned by the app role (checked
--     here AND by verify_app): an invoker one would run with the admin's
--     rights, since these RPCs run as the admin.
-- ---------------------------------------------------------------------------
create or replace function app_builder.throttle_take(p_uid uuid)
returns boolean   -- true = may proceed
language plpgsql volatile security definer set search_path = '' set lock_timeout = '2s'
as $fn$
declare
  v_now pg_catalog.timestamptz := pg_catalog.clock_timestamp();
  v_started pg_catalog.timestamptz;
  v_failures pg_catalog.int4;
begin
  insert into app_builder.enrol_attempts (user_id, window_started_at, failures)
  values (p_uid, v_now, 0) on conflict (user_id) do nothing;
  select a.window_started_at, a.failures into v_started, v_failures
    from app_builder.enrol_attempts a where a.user_id = p_uid for update skip locked;
  if not found then
    return false;  -- a concurrent attempt by the same caller
  end if;
  if v_started <= v_now - pg_catalog.make_interval(mins => 10) then
    update app_builder.enrol_attempts set window_started_at = v_now, failures = 0 where user_id = p_uid;
    v_failures := 0;
  end if;
  return v_failures < 5;
end;
$fn$;

create or replace function app_builder.throttle_fail(p_uid uuid)
returns void
language sql volatile security definer set search_path = '' as $fn$
  update app_builder.enrol_attempts set failures = failures + 1 where user_id = p_uid
$fn$;

-- The app's rule function, if it has the required shape; null otherwise.
create or replace function app_builder.rule_function(p_prefix text, p_name text)
returns text
language sql stable security definer set search_path = '' as $fn$
  select pg_catalog.format('%I.%I', p_prefix, p_name)
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = p_prefix and p.proname = p_name
     and p.prosecdef and p.prokind = 'f'
     and p.proowner = (select r.oid from pg_catalog.pg_roles r where r.rolname = ('app_' || p_prefix)::name)
     and p.prorettype = 'pg_catalog.bool'::pg_catalog.regtype
     and pg_catalog.oidvectortypes(p.proargtypes) = case p_name when 'admit' then 'uuid, jsonb' else 'uuid, uuid' end
     and (select pg_catalog.count(*) from pg_catalog.pg_proc p2 where p2.pronamespace = n.oid and p2.proname = p_name) = 1
$fn$;

-- Calls the rule function; false on any error (message discarded).
create or replace function app_builder.ask_rule(p_fn text, p_a uuid, p_b anyelement)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v boolean;
begin
  begin
    execute pg_catalog.format('select %s($1, $2)', p_fn) into v using p_a, p_b;
  exception when others then
    return false;
  end;
  return coalesce(v, false);
end;
$fn$;

-- Takes one slot of the app's hourly enrolment cap; false when full.
create or replace function app_builder.cap_take(p_prefix text)
returns boolean
language plpgsql volatile security definer set search_path = '' set lock_timeout = '2s'
as $fn$
declare
  v_now pg_catalog.timestamptz := pg_catalog.clock_timestamp();
  a record;
begin
  select x.enrol_hourly_cap, x.enrol_hour_started_at, x.enrol_hour_count into a
    from public.app_builder_apps x where x.app_prefix = p_prefix for no key update;
  if a.enrol_hour_started_at is null or a.enrol_hour_started_at <= v_now - pg_catalog.make_interval(hours => 1) then
    update public.app_builder_apps set enrol_hour_started_at = v_now, enrol_hour_count = 1 where app_prefix = p_prefix;
    return true;
  end if;
  if a.enrol_hour_count >= a.enrol_hourly_cap then
    return false;
  end if;
  update public.app_builder_apps set enrol_hour_count = enrol_hour_count + 1 where app_prefix = p_prefix;
  return true;
end;
$fn$;

create or replace function public.app_builder_enrol(p_prefix text, p_proof jsonb default '{}')
returns jsonb
language plpgsql volatile security definer set search_path = '' set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := auth.uid();
  v_app record;
  v_status pg_catalog.text;
  v_fn pg_catalog.text;
  v_proof pg_catalog.jsonb := coalesce(p_proof, '{}'::pg_catalog.jsonb);
begin
  if v_uid is null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'not_signed_in');
  end if;
  if not app_builder.throttle_take(v_uid) then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;
  if pg_catalog.pg_column_size(v_proof) > 4096 then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'invalid_proof');
  end if;
  select a.closed_at, a.write_frozen_at into v_app from public.app_builder_apps a where a.app_prefix = p_prefix;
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
  select u.status into v_status from public.app_builder_app_users u where u.app_prefix = p_prefix and u.user_id = v_uid;
  if v_status = 'active' then
    return pg_catalog.jsonb_build_object('ok', true);
  elsif v_status = 'suspended' then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'suspended');
  end if;
  v_fn := app_builder.rule_function(p_prefix, 'admit');
  if v_fn is null or not app_builder.ask_rule(v_fn, v_uid, v_proof) then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  if not app_builder.cap_take(p_prefix) then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'app_full');
  end if;
  insert into public.app_builder_app_users (app_prefix, user_id, status, enrolled_by)
  values (p_prefix, v_uid, 'active', null)
  on conflict (app_prefix, user_id) do nothing;
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

-- Shared front part of enrol_other / suspend / unsuspend: signed in, not
-- throttled, app exists / open / writable, caller is an active user of it.
-- Returns null to proceed, or the refusal.
create or replace function app_builder.actor_check(p_uid uuid, p_prefix text)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $fn$
declare
  v_app record;
begin
  if p_uid is null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'not_signed_in');
  end if;
  if not app_builder.throttle_take(p_uid) then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;
  select a.closed_at, a.write_frozen_at into v_app from public.app_builder_apps a where a.app_prefix = p_prefix;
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
  if not exists (select 1 from public.app_builder_app_users u
                  where u.app_prefix = p_prefix and u.user_id = p_uid and u.status = 'active') then
    perform app_builder.throttle_fail(p_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  return null;
end;
$fn$;

create or replace function public.app_builder_enrol_other(p_prefix text, p_user_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = '' set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := auth.uid();
  v_refusal pg_catalog.jsonb;
  v_status pg_catalog.text;
  v_fn pg_catalog.text;
begin
  v_refusal := app_builder.actor_check(v_uid, p_prefix);
  if v_refusal is not null then
    return v_refusal;
  end if;
  if p_user_id is null or p_user_id = v_uid
     or not exists (select 1 from auth.users u where u.id = p_user_id) then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  select u.status into v_status from public.app_builder_app_users u where u.app_prefix = p_prefix and u.user_id = p_user_id;
  if v_status = 'active' then
    return pg_catalog.jsonb_build_object('ok', true);
  elsif v_status = 'suspended' then
    -- Re-admitting a suspended user is unsuspend's job (may_suspend decides).
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'suspended');
  end if;
  v_fn := app_builder.rule_function(p_prefix, 'may_admit');
  if v_fn is null or not app_builder.ask_rule(v_fn, v_uid, p_user_id) then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  if not app_builder.cap_take(p_prefix) then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'app_full');
  end if;
  insert into public.app_builder_app_users (app_prefix, user_id, status, enrolled_by)
  values (p_prefix, p_user_id, 'active', v_uid)
  on conflict (app_prefix, user_id) do nothing;
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

create or replace function app_builder.set_status(p_prefix text, p_user_id uuid, p_from text, p_to text)
returns jsonb
language plpgsql volatile security definer set search_path = '' set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := auth.uid();
  v_refusal pg_catalog.jsonb;
  v_fn pg_catalog.text;
begin
  v_refusal := app_builder.actor_check(v_uid, p_prefix);
  if v_refusal is not null then
    return v_refusal;
  end if;
  if p_user_id is null or not exists (
       select 1 from public.app_builder_app_users u
        where u.app_prefix = p_prefix and u.user_id = p_user_id and u.status = p_from) then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  v_fn := app_builder.rule_function(p_prefix, 'may_suspend');
  if v_fn is null or not app_builder.ask_rule(v_fn, v_uid, p_user_id) then
    perform app_builder.throttle_fail(v_uid);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  update public.app_builder_app_users set status = p_to
   where app_prefix = p_prefix and user_id = p_user_id and status = p_from;
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

create or replace function public.app_builder_suspend(p_prefix text, p_user_id uuid)
returns jsonb
language sql volatile security definer set search_path = '' as $fn$
  select app_builder.set_status(p_prefix, p_user_id, 'active', 'suspended')
$fn$;

create or replace function public.app_builder_unsuspend(p_prefix text, p_user_id uuid)
returns jsonb
language sql volatile security definer set search_path = '' as $fn$
  select app_builder.set_status(p_prefix, p_user_id, 'suspended', 'active')
$fn$;

-- Leaving needs no one's permission. A suspended user's row stays (leaving
-- and re-enrolling must not lift a suspension).
create or replace function public.app_builder_leave(p_prefix text)
returns jsonb
language plpgsql volatile security definer set search_path = '' set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := auth.uid();
begin
  if v_uid is null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'not_signed_in');
  end if;
  delete from public.app_builder_app_users u
   where u.app_prefix = p_prefix and u.user_id = v_uid and u.status = 'active';
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

-- ---------------------------------------------------------------------------
-- Privileges on the functions. PostgreSQL grants EXECUTE to PUBLIC by
-- default and Supabase's default privileges add anon / authenticated /
-- service_role for functions in public: revoke everything, then grant.
-- ---------------------------------------------------------------------------
do $grants$
declare
  r record;
begin
  for r in
    select p.oid::pg_catalog.regprocedure::text sig from pg_catalog.pg_proc p
     where p.pronamespace = 'app_builder'::pg_catalog.regnamespace
        or (p.pronamespace = 'public'::pg_catalog.regnamespace
            and p.proname in ('app_builder_enrol', 'app_builder_enrol_other', 'app_builder_suspend',
                              'app_builder_unsuspend', 'app_builder_leave'))
  loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', r.sig);
  end loop;
end;
$grants$;

-- Called from policies (as anon / authenticated) and from app SQL (as app_P).
grant execute on function app_builder.uid() to public;
grant execute on function app_builder.jwt() to public;
grant execute on function app_builder.email() to public;
grant execute on function app_builder.role() to public;
grant execute on function app_builder.in_app(text) to public;
grant execute on function app_builder.app_open(text) to public;
grant execute on function app_builder.app_writable(text) to public;
-- The roster RPCs: signed-in callers only.
grant execute on function public.app_builder_enrol(text, jsonb) to authenticated;
grant execute on function public.app_builder_enrol_other(text, uuid) to authenticated;
grant execute on function public.app_builder_suspend(text, uuid) to authenticated;
grant execute on function public.app_builder_unsuspend(text, uuid) to authenticated;
grant execute on function public.app_builder_leave(text) to authenticated;
-- finish_build / verify_app: granted per app role by provision_app.
-- Re-grant to app roles that already exist (re-runs of this migration).
do $regrant$
declare
  r record;
begin
  for r in select a.app_prefix from public.app_builder_apps a
            where exists (select 1 from pg_catalog.pg_roles x where x.rolname = ('app_' || a.app_prefix)::name) loop
    execute pg_catalog.format('grant execute on function app_builder.finish_build(text) to %I', 'app_' || r.app_prefix);
    execute pg_catalog.format('grant execute on function app_builder.verify_app(text, text) to %I', 'app_' || r.app_prefix);
  end loop;
end;
$regrant$;

do $note$
begin
  raise notice 'app_builder.allowed_extensions baseline: %',
    (select pg_catalog.string_agg(a.extname::text, ', ' order by a.extname) from app_builder.allowed_extensions a);
end;
$note$;

commit;
