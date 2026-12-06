-- APPLIED to the development PLATFORM Supabase project (project "A") on
-- 2026-11-19, with the owner's approval. Any other environment (a future
-- production project) still needs it run by hand - nothing applies it
-- automatically.
-- To undo: alter table public.platform_projects drop constraint platform_projects_slug_shape;
--
-- Adds the platform_projects_slug_shape check that schema.sql now declares
-- (schema.sql uses "create table if not exists", so an existing table never
-- picks it up). Why it has to live in the database and not only in the
-- routes: users can write their own platform_projects rows directly through
-- the Supabase API, and the slug becomes a directory name on the generator
-- host and a SQL table prefix in project B: single hyphens only, because
-- "proj-a--b" becomes the prefix "proj_a__b" inside proj-a's own
-- "proj_a__<table>" namespace, and at most 40 chars so "__<table>" still
-- fits Postgres's 63-byte identifier limit.
--
-- Added NOT VALID first, then validated: if any existing row violates the
-- shape, the add still succeeds (new writes are checked from then on) and
-- only the validate step fails, naming the problem - fix those rows and
-- re-run the validate. Safe to run more than once.

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'platform_projects_slug_shape'
      and conrelid = 'public.platform_projects'::regclass
  ) then
    alter table public.platform_projects
      add constraint platform_projects_slug_shape
      check (char_length(slug) <= 40 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$') not valid;
  end if;
end
$$;

alter table public.platform_projects validate constraint platform_projects_slug_shape;
