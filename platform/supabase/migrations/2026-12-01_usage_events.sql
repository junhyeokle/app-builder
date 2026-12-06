-- NOT APPLIED to any database. Apply by hand to the PLATFORM Supabase project
-- (project "A"), FIRST - before setting SUPABASE_SERVICE_ROLE_KEY for the
-- platform server and before 2026-12-01_server_only_project_writes.sql. Once
-- the key is set, the server needs both objects created here: the chat and
-- APK routes refuse paid work they cannot record in platform_usage_events
-- (they fail closed), and project creation calls platform_create_project.
-- Purpose: the server-side usage ledger and capped project creation
-- (ISS-0005); changes nothing for users or existing code paths.
-- To undo:
--   drop function if exists public.platform_create_project(uuid, text, text, text, integer);
--   drop table if exists public.platform_usage_events;
--
-- Per-user usage ledger for the daily limits in platform/lib/usage-limits.ts
-- (ISS-0005): one row per paid action - a discovery chat turn ('question'),
-- a turn that builds an app ('generation'), a chat turn on a built app
-- ('modification'), an APK build ('apk_build'). Rows are written and counted
-- only by the platform server with the service-role key. Users get no
-- access at all - not even to read their own rows - because a user who could
-- delete their events could reset their own limits. RLS is on with no
-- policies, and the privileges are revoked as well.
--
-- Counted by usage_key, not user_id: an HMAC of the normalised e-mail
-- address with a server-side salt (APP_BUILDER_USAGE_KEY_SALT; see
-- usageKey() in lib/usage-limits.ts). Deleting the account sets user_id to
-- null but keeps the rows, so deleting and signing up again with the same
-- address does not reset the limits; the rows then hold no personal data
-- beyond that salted hash. Only the last 24 hours are counted, and the index
-- keeps that count cheap.
--
-- Safe to run more than once, including over an earlier draft of this file
-- (user_id NOT NULL with on delete cascade, no usage_key) - the statements
-- after the create bring such a table to this shape.

create table if not exists public.platform_usage_events (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users (id) on delete set null,
  usage_key text not null,
  kind text not null,
  -- The project the work was for. Not a foreign key: the event must outlive
  -- the project, or deleting a project would hand its usage back.
  project_slug text,
  created_at timestamptz not null default now()
);

alter table public.platform_usage_events add column if not exists usage_key text;
alter table public.platform_usage_events alter column user_id drop not null;

do $$
begin
  -- user_id must not delete the usage with the account.
  if exists (
    select 1 from pg_constraint
    where conrelid = 'public.platform_usage_events'::regclass
      and conname = 'platform_usage_events_user_id_fkey'
      and confdeltype <> 'n'
  ) then
    alter table public.platform_usage_events drop constraint platform_usage_events_user_id_fkey;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.platform_usage_events'::regclass
      and conname = 'platform_usage_events_user_id_fkey'
  ) then
    alter table public.platform_usage_events
      add constraint platform_usage_events_user_id_fkey
      foreign key (user_id) references auth.users (id) on delete set null;
  end if;

  -- The kinds the server writes.
  if exists (
    select 1 from pg_constraint
    where conrelid = 'public.platform_usage_events'::regclass
      and conname = 'platform_usage_events_kind'
  ) then
    alter table public.platform_usage_events drop constraint platform_usage_events_kind;
  end if;
  alter table public.platform_usage_events
    add constraint platform_usage_events_kind
    check (kind in ('question', 'generation', 'modification', 'apk_build'));
end
$$;

-- Rows from an earlier draft have no key; they cannot be attributed and are
-- not needed (only the last 24 hours count).
delete from public.platform_usage_events where usage_key is null;
alter table public.platform_usage_events alter column usage_key set not null;

drop index if exists public.platform_usage_events_user_kind_time;
create index if not exists platform_usage_events_key_kind_time
  on public.platform_usage_events (usage_key, kind, created_at);

alter table public.platform_usage_events enable row level security;

revoke all on public.platform_usage_events from anon, authenticated;
grant select, insert, delete on public.platform_usage_events to service_role;

-- Server-wide daily caps count by kind alone (lib/usage-limits.ts GLOBAL).
create index if not exists platform_usage_events_kind_time
  on public.platform_usage_events (kind, created_at);

-- Project creation with the per-user cap enforced in the database, not by a
-- count-then-insert in the server (50 parallel requests at 19 of 20 used to
-- create ~69). Count and insert run in one transaction under a per-user
-- advisory lock, so concurrent creations for one user are serialised. The
-- cap is an argument: its single source is APP_BUILDER_MAX_PROJECTS_PER_USER
-- in the server (platform/lib/usage-limits.ts), which is the only caller -
-- only service_role may execute this. At the cap it raises
-- 'platform_project_limit' (platform/lib/project-store.ts matches on it); a
-- taken slug raises the usual unique violation (23505).
create or replace function public.platform_create_project(
  p_user_id uuid,
  p_slug text,
  p_app_name text,
  p_mode text,
  p_max_projects integer
)
returns public.platform_projects
language plpgsql
security invoker
set search_path = public
as $$
declare
  created public.platform_projects;
begin
  perform pg_advisory_xact_lock(hashtext('platform_create_project:' || p_user_id::text));
  if (select count(*) from public.platform_projects where user_id = p_user_id) >= p_max_projects then
    raise exception 'platform_project_limit';
  end if;
  insert into public.platform_projects (user_id, slug, status, app_name, mode)
  values (p_user_id, p_slug, 'chatting', p_app_name, p_mode)
  returning * into created;
  return created;
end;
$$;

revoke execute on function public.platform_create_project(uuid, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.platform_create_project(uuid, text, text, text, integer) to service_role;
