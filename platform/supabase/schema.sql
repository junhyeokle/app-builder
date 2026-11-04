-- PLATFORM Supabase project (project "A") - the complete schema for it.
--
-- Deliberately a SEPARATE Supabase project from the one that hosts generated
-- apps' tables and their end users (project "B"). Both used to share one
-- project, which meant one shared auth.users pool: anyone who signed up
-- inside a generated app could log into this builder platform with the same
-- credentials (and burn the owner's Gemini/EAS quota), and auth settings
-- like "require email confirmation" could not differ between the builder and
-- the apps it generates. See PROBLEM.md "수정2".
--
-- Project B needs no schema file of its own: every generated app's tables are
-- created there at generation time by generator/generate.js / freeform.js,
-- each prefixed with its project slug.
--
-- Tracks a platform user's app-building projects: the chat/spec state and
-- where to find the generated artifacts (preview + APK).

create table if not exists public.platform_projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  slug text not null unique,
  app_name text,
  -- Template path: the structured spec analyze.js produced. Freeform path:
  -- the synthesized technical description + requirement_state (see ROADMAP).
  -- This doubles as the only backup of what a project was - it is what made
  -- recovering proj-4w01ru possible after its spec file was deleted.
  spec jsonb,
  status text not null default 'chatting',
  -- chatting | ready | failed | building_apk | ready_with_apk | apk_failed
  apk_url text,
  -- 'template' (the V0.1/V0.2 pipeline) or 'freeform' (generator/freeform.js,
  -- see ROADMAP.md) - set once at creation.
  mode text not null default 'template',
  -- Chat transcript as [{role: 'user'|'ai', text: string}, ...], rewritten on
  -- every turn. Fine while conversations stay short; if modification turns
  -- into a long-running conversation, split this into its own table.
  messages jsonb not null default '[]'::jsonb,
  -- Bumped on every successful modification (V0.2) so the preview iframe's
  -- cache-busting query param changes and it actually reloads the rebuilt
  -- static export instead of showing a stale cached version.
  preview_version integer not null default 0,
  -- Human-readable pipeline stage ("코드를 작성하고 있어요...") written by
  -- generator/lib/progress.js while a generation runs, polled by the UI, and
  -- cleared when the request finishes. Cosmetic only.
  progress_stage text,
  -- Last generation/build failure, for diagnosis only. Freeform can fail
  -- non-deterministically, and without this a failure has to be reproduced
  -- by hand to find out why.
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.platform_projects enable row level security;

create policy "Users can view their own projects"
  on public.platform_projects for select
  using (auth.uid() = user_id);

create policy "Users can insert their own projects"
  on public.platform_projects for insert
  with check (auth.uid() = user_id);

create policy "Users can update their own projects"
  on public.platform_projects for update
  using (auth.uid() = user_id);

create policy "Users can delete their own projects"
  on public.platform_projects for delete
  using (auth.uid() = user_id);
