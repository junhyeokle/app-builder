-- APPLIED to the development PLATFORM Supabase project (project "A") on
-- 2026-11-19, with the owner's approval. Any other environment (a future
-- production project) still needs it run by hand - nothing applies it
-- automatically.
-- To undo: grant select on public.platform_projects to anon, authenticated;
--
-- Stops signed-in users from reading platform_projects.last_error (raw
-- generator output, including server paths) and platform_projects.spec (the
-- internal requirements) of their own rows through the Supabase API with the
-- public anon key. The routes already stopped sending them to the browser;
-- without this, RLS still lets the owner select them directly.
--
-- A column-level REVOKE does nothing while a table-level SELECT grant exists
-- (Supabase grants one to anon and authenticated by default), so the table
-- grant is replaced by a column list. Every column NOT listed becomes
-- unreadable through the API - including columns added later, which must be
-- added to this grant if the app reads them.
--
-- Safe for the current code: no route or page reads last_error or spec with
-- the user's session (they are only written, which needs UPDATE, not
-- SELECT). The generator reads spec over PLATFORM_DATABASE_URL, which is not
-- affected. Safe to run more than once.

revoke select on public.platform_projects from anon, authenticated;

grant select (
  id,
  user_id,
  slug,
  app_name,
  status,
  apk_url,
  mode,
  messages,
  preview_version,
  progress_stage,
  created_at,
  updated_at
) on public.platform_projects to authenticated;
