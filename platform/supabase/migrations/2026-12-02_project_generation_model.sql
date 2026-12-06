-- NOT APPLIED to any database. Apply by hand to the PLATFORM Supabase project
-- (project "A"), any time - independent of the 2026-12-01 migrations. Until
-- it is applied the platform still works: it detects the missing column once,
-- warns once and keeps the model choice in the browser only
-- (platform/lib/project-model.ts).
-- To undo:
--   revoke select (generation_model) on public.platform_projects from authenticated;
--   alter table public.platform_projects drop column if exists generation_model;
--
-- Stores the generation model the creator last chose for a project (the model
-- picker next to the chat input), so the picker shows it as the project's
-- default on any device. A catalogue id from generator/lib/llm/catalog.js;
-- null = the generator's default. Written only by the platform server after
-- it has validated the id against the catalogue.
--
-- Readable by the project's owner like the other non-internal columns: the
-- table's SELECT is a column list since 2026-11-18_hide_internal_columns.sql,
-- so a new column is unreadable until it is added to that grant. Not
-- writable by users (2026-12-01_server_only_project_writes.sql revokes
-- writes). Safe to run more than once.

alter table public.platform_projects add column if not exists generation_model text;

grant select (generation_model) on public.platform_projects to authenticated;
