-- Compiled by generator/lib/data-spec from the spec of app "club" (target shared). Run once, by the platform admin connection,
-- after app_builder.provision_app('club', ...). Do not edit; change the spec and compile again.

begin;

set local search_path = pg_catalog, pg_temp;

set local standard_conforming_strings = on;

set local check_function_bodies = on;

select app_builder.assert_project('club', 'proj-club');

select app_builder.configure_app('club', 'proj-club', '{"method":"invite_code"}'::pg_catalog.jsonb, '[{"name":"president","grantedBy":{"code":true},"max":1,"canSuspend":true}]'::pg_catalog.jsonb);

grant create on schema public to "app_club_owner";

create table public."club__posts" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "author" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "title" pg_catalog.text not null check (pg_catalog.char_length("title") <= 200),
  "body" pg_catalog.text not null check (pg_catalog.char_length("body") <= 5000)
);

alter table public."club__posts" owner to "app_club_owner";

create table public."club__comments" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "post_id" pg_catalog.uuid not null references public."club__posts" (id) on delete cascade,
  "author" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "body" pg_catalog.text not null check (pg_catalog.char_length("body") <= 1000)
);

alter table public."club__comments" owner to "app_club_owner";

revoke all on table public."club__posts" from public, anon, authenticated, service_role;

grant select, insert, update, delete on table public."club__posts" to authenticated;

alter table public."club__posts" enable row level security;

revoke all on table public."club__comments" from public, anon, authenticated, service_role;

grant select, insert, update, delete on table public."club__comments" to authenticated;

alter table public."club__comments" enable row level security;

create function "club"."chk_posts_1"(pid pg_catalog.uuid) returns pg_catalog.bool language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select exists (select 1 from public."club__posts" x where x."id" = pid and true);
end;

alter function "club"."chk_posts_1"(pg_catalog.uuid) owner to "app_club_owner";

revoke all on function "club"."chk_posts_1"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "club"."chk_posts_1"(pg_catalog.uuid) to authenticated;

create function "club"."trg_posts_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_club_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_club_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."author" is not null and new."author" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."author" := coalesce(new."author", app_builder.uid());
  else
    new."author" := app_builder.uid();
  end if;
  return new;
end
$f$;

alter function "club"."trg_posts_bi"() owner to "app_club_owner";

revoke all on function "club"."trg_posts_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."club__posts" for each row execute function "club"."trg_posts_bi"();

create function "club"."trg_posts_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_club_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."author" is distinct from old."author" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    return new;
  end if;
  if old."author" = app_builder.uid() then
    v_allowed := v_allowed operator(pg_catalog.||) array['title', 'body']::pg_catalog.text[];
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  return new;
end
$f$;

alter function "club"."trg_posts_bu"() owner to "app_club_owner";

revoke all on function "club"."trg_posts_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."club__posts" for each row execute function "club"."trg_posts_bu"();

create function "club"."trg_comments_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_club_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_club_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."author" is not null and new."author" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."author" := coalesce(new."author", app_builder.uid());
  else
    new."author" := app_builder.uid();
  end if;
  return new;
end
$f$;

alter function "club"."trg_comments_bi"() owner to "app_club_owner";

revoke all on function "club"."trg_comments_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."club__comments" for each row execute function "club"."trg_comments_bi"();

create function "club"."trg_comments_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_club_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."author" is distinct from old."author" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    return new;
  end if;
  if old."author" = app_builder.uid() then
    v_allowed := v_allowed operator(pg_catalog.||) array['body']::pg_catalog.text[];
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  return new;
end
$f$;

alter function "club"."trg_comments_bu"() owner to "app_club_owner";

revoke all on function "club"."trg_comments_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."club__comments" for each row execute function "club"."trg_comments_bu"();

create policy "app_builder_wall" on public."club__posts" as restrictive for all to authenticated using ((select app_builder.in_app('club'))) with check ((select app_builder.in_app('club')));

create policy "app_builder_serial_i" on public."club__posts" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."club__posts" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."club__posts" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."club__posts" as restrictive for select to public using ((select app_builder.app_open('club')));

create policy "app_builder_frozen_i" on public."club__posts" as restrictive for insert to public with check ((select app_builder.app_writable('club')));

create policy "app_builder_frozen_u" on public."club__posts" as restrictive for update to public using ((select app_builder.app_writable('club'))) with check ((select app_builder.app_writable('club')));

create policy "app_builder_frozen_d" on public."club__posts" as restrictive for delete to public using ((select app_builder.app_writable('club')));

create policy "posts_sel_1" on public."club__posts" as permissive for select to authenticated using (true);

create policy "posts_ins_1" on public."club__posts" as permissive for insert to authenticated with check (true);

create policy "posts_upd_1" on public."club__posts" as permissive for update to authenticated using ("author" = (select app_builder.uid())) with check ("author" = (select app_builder.uid()));

create policy "posts_del_1" on public."club__posts" as permissive for delete to authenticated using ("author" = (select app_builder.uid()));

create policy "posts_del_2" on public."club__posts" as permissive for delete to authenticated using ((select app_builder.has_role('club', 'president')));

create policy "app_builder_wall" on public."club__comments" as restrictive for all to authenticated using ((select app_builder.in_app('club'))) with check ((select app_builder.in_app('club')));

create policy "app_builder_serial_i" on public."club__comments" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."club__comments" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."club__comments" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."club__comments" as restrictive for select to public using ((select app_builder.app_open('club')));

create policy "app_builder_frozen_i" on public."club__comments" as restrictive for insert to public with check ((select app_builder.app_writable('club')));

create policy "app_builder_frozen_u" on public."club__comments" as restrictive for update to public using ((select app_builder.app_writable('club'))) with check ((select app_builder.app_writable('club')));

create policy "app_builder_frozen_d" on public."club__comments" as restrictive for delete to public using ((select app_builder.app_writable('club')));

create policy "comments_sel_1" on public."club__comments" as permissive for select to authenticated using ("club"."chk_posts_1"("post_id"));

create policy "comments_ins_1" on public."club__comments" as permissive for insert to authenticated with check ("club"."chk_posts_1"("post_id"));

create policy "comments_upd_1" on public."club__comments" as permissive for update to authenticated using ("author" = (select app_builder.uid())) with check ("author" = (select app_builder.uid()));

create policy "comments_del_1" on public."club__comments" as permissive for delete to authenticated using ("author" = (select app_builder.uid()));

create policy "comments_del_2" on public."club__comments" as permissive for delete to authenticated using ((select app_builder.has_role('club', 'president')));

select app_builder.set_expected('club', 'proj-club', '{"relations":["club__comments","club__posts"],"policies":{"club__posts":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","posts_sel_1","posts_ins_1","posts_upd_1","posts_del_1","posts_del_2"],"club__comments":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","comments_sel_1","comments_ins_1","comments_upd_1","comments_del_1","comments_del_2"]},"triggers":{"club__posts":["trg_bi","trg_bu"],"club__comments":["trg_bi","trg_bu"]},"functions":["club.chk_posts_1","club.trg_comments_bi","club.trg_comments_bu","club.trg_posts_bi","club.trg_posts_bu"]}'::pg_catalog.jsonb);

select app_builder.record_oids('club', 'proj-club');

revoke create on schema public from "app_club_owner";

select app_builder.record_snapshot('club', 'proj-club');

commit;
