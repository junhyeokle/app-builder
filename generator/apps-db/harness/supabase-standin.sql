-- Local stand-in for the parts of the generated-apps Supabase database that
-- the app wall depends on. Run ONCE, as the container's real superuser
-- (supabase_admin), on a throwaway postgres:17 container. Never run this
-- against a real database. See README.md next to this file for what it does
-- not reproduce.
--
-- What stage 0 (2026-12-06, real apps DB) measured and this file mirrors:
--   - the admin role "postgres" is NOT a superuser; it has CREATEROLE and
--     BYPASSRLS and owns the database (it can create schemas);
--   - it can SET ROLE anon / authenticated / service_role;
--   - it has USAGE on schema auth WITHOUT grant option, so
--     "grant usage on schema auth to <app role>" is a silent no-op;
--   - auth.uid() / auth.jwt() / auth.role() / auth.email() are EXECUTE-able by
--     PUBLIC, read request.jwt.claims, and are not search_path-hardened;
--   - PostgREST logs in as authenticator (NOINHERIT, member of anon,
--     authenticated, service_role) with statement_timeout = lock_timeout = 8s;
--   - default privileges: tables / functions / sequences the admin creates
--     in public are granted to anon, authenticated, service_role (Supabase's
--     "alter default privileges" for postgres) - tables an app role creates
--     get nothing (stage 0: API answered 401 permission denied);
--   - publication supabase_realtime exists and is owned by the superuser.
--
-- Passwords for the two login roles are set by harness.js afterwards.

\set ON_ERROR_STOP on

-- API roles -----------------------------------------------------------------
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
create role authenticator login noinherit;
grant anon, authenticated, service_role to authenticator;
alter role authenticator set statement_timeout = '8s';
alter role authenticator set lock_timeout = '8s';

-- Supabase's internal owner of the auth schema (not a login role here).
create role supabase_auth_admin nologin noinherit createrole;

-- The platform's admin role: what APPS_DATABASE_URL logs in as.
create role postgres login createrole bypassrls nosuperuser inherit;
grant anon, authenticated, service_role to postgres with admin option;   -- Supabase lets the dashboard role run ALTER ROLE authenticated SET ... (its "timeouts" guide); the platform migration relies on it for default_transaction_isolation
-- R6: trusted platform paths open their transactions SERIALIZABLE (the compiled guards refuse anything else): the harness's admin roles default to it,
-- the way the platform pipeline sets default_transaction_isolation on its admin connection. anon / authenticated / authenticator / service_role do not.
alter role postgres set default_transaction_isolation = 'serializable';
alter role supabase_admin set default_transaction_isolation = 'serializable';
alter database postgres owner to postgres;

-- auth -----------------------------------------------------------------------
create schema auth authorization supabase_auth_admin;
create table auth.users (
  id uuid primary key,
  email text,
  is_anonymous boolean not null default false,
  email_confirmed_at timestamptz,
  raw_app_meta_data jsonb,
  created_at timestamptz not null default now()
);
alter table auth.users owner to supabase_auth_admin;

-- Supabase's own definitions (no SET search_path, as in the real project).
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
create function auth.role() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;
create function auth.email() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.email', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email')
  )::text
$$;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')
  )::jsonb
$$;
alter function auth.uid() owner to supabase_auth_admin;
alter function auth.role() owner to supabase_auth_admin;
alter function auth.email() owner to supabase_auth_admin;
alter function auth.jwt() owner to supabase_auth_admin;

-- USAGE without grant option: the admin can use auth, but cannot pass it on.
grant usage on schema auth to anon, authenticated, service_role, postgres;
-- [assumption] the admin can read and reference auth.users (the device-link
-- migration's "references auth.users" relies on it); no grant option.
grant select, references on auth.users to postgres;
grant select on auth.users to service_role;

-- extensions schema (Supabase installs pgcrypto etc. here) ------------------
create schema extensions;
grant usage on schema extensions to anon, authenticated, service_role, postgres;
create extension if not exists pgcrypto schema extensions;
create extension if not exists "uuid-ossp" schema extensions;

-- public: owned by pg_database_owner (= postgres here), PG15+ default ACL
-- (USAGE for PUBLIC, CREATE only for the owner).
grant usage on schema public to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant all on functions to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant all on sequences to anon, authenticated, service_role;

-- Realtime publication, owned by the superuser.
create publication supabase_realtime;

-- supautils stand-in ----------------------------------------------------------
-- On hosted Supabase, supautils lets a non-superuser run CREATE EXTENSION for
-- a list of "privileged" extensions and executes it as the superuser
-- (stage 0: an app role's "create extension dblink" succeeded and installed
-- 41 functions into public, 39 callable by anon). The stand-in cannot load
-- supautils, so it offers the same capability as a SECURITY DEFINER helper
-- owned by the superuser and callable by everyone. The probe calls it from app
-- SQL so that verify_app's extension check is exercised. It is NOT part of the
-- design; it exists only in this harness.
create schema supautils_sim;
grant usage on schema supautils_sim to public;
create function supautils_sim.create_extension(p_name text, p_schema text default 'public')
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_name not in ('dblink', 'hstore', 'pg_trgm', 'tablefunc') then
    raise exception 'extension % is not in the simulated privileged list', p_name;
  end if;
  execute pg_catalog.format('create extension if not exists %I schema %I', p_name, p_schema);
end;
$$;
grant execute on function supautils_sim.create_extension(text, text) to public;
