-- Reference schema for the hand-built "list + form + auth" scaffold's example
-- app (Todo). Its main job is to be the pattern generator/generate.js shows
-- Gemini: one table per resource, owned by user_id, with matching RLS policies.
--
-- Generated apps do NOT reuse this table - each gets its own prefixed tables
-- created at generation time in the GENERATED-APPS Supabase project
-- ("project B", APPS_DATABASE_URL). Only apply this file manually, to project
-- B, if you want to run app-template itself as a working app for development.

create table if not exists public.todos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null,
  is_done boolean not null default false,
  due_date date,
  created_at timestamptz not null default now()
);

alter table public.todos enable row level security;

create policy "Users can view their own todos"
  on public.todos for select
  using (auth.uid() = user_id);

create policy "Users can insert their own todos"
  on public.todos for insert
  with check (auth.uid() = user_id);

create policy "Users can update their own todos"
  on public.todos for update
  using (auth.uid() = user_id);

create policy "Users can delete their own todos"
  on public.todos for delete
  using (auth.uid() = user_id);
