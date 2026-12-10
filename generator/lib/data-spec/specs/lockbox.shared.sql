-- Compiled by generator/lib/data-spec from the spec of app "lockbox" (target shared). Run once, by the platform admin connection,
-- after app_builder.provision_app('lockbox', ...). Do not edit; change the spec and compile again.

begin;

set local search_path = pg_catalog, pg_temp;

set local standard_conforming_strings = on;

set local check_function_bodies = on;

select app_builder.assert_project('lockbox', 'proj-lockbox');

select app_builder.configure_app('lockbox', 'proj-lockbox', '{"method":"anyone"}'::pg_catalog.jsonb, '[]'::pg_catalog.jsonb);

grant create on schema public to "app_lockbox_owner";

create table public."lockbox__secrets" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "who" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "pin" pg_catalog.text check (pg_catalog.char_length("pin") <= 50)
);

alter table public."lockbox__secrets" owner to "app_lockbox_owner";

create table public."lockbox__notes" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "who" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "secret_id" pg_catalog.uuid not null references public."lockbox__secrets" (id) on delete cascade,
  "pin" pg_catalog.text check (pg_catalog.char_length("pin") <= 50),
  "memo" pg_catalog.text check (pg_catalog.char_length("memo") <= 100)
);

alter table public."lockbox__notes" owner to "app_lockbox_owner";

revoke all on table public."lockbox__secrets" from public, anon, authenticated, service_role;

grant select, insert, update, delete on table public."lockbox__secrets" to authenticated;

alter table public."lockbox__secrets" enable row level security;

revoke all on table public."lockbox__notes" from public, anon, authenticated, service_role;

grant select, insert, update, delete on table public."lockbox__notes" to authenticated;

alter table public."lockbox__notes" enable row level security;

create function "lockbox"."cpy_secrets_1"(pid pg_catalog.uuid) returns pg_catalog.text language sql stable security invoker set search_path = pg_catalog, pg_temp
begin atomic
  select x."pin" from public."lockbox__secrets" x where x."id" = pid;
end;

alter function "lockbox"."cpy_secrets_1"(pg_catalog.uuid) owner to "app_lockbox_owner";

revoke all on function "lockbox"."cpy_secrets_1"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "lockbox"."cpy_secrets_1"(pg_catalog.uuid) to authenticated;

create function "lockbox"."trg_secrets_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_lockbox_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_lockbox_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."who" is not null and new."who" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."who" := coalesce(new."who", app_builder.uid());
  else
    new."who" := app_builder.uid();
  end if;
  return new;
end
$f$;

alter function "lockbox"."trg_secrets_bi"() owner to "app_lockbox_owner";

revoke all on function "lockbox"."trg_secrets_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."lockbox__secrets" for each row execute function "lockbox"."trg_secrets_bi"();

create function "lockbox"."trg_secrets_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_lockbox_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."who" is distinct from old."who" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    return new;
  end if;
  if old."who" = app_builder.uid() then
    v_allowed := v_allowed operator(pg_catalog.||) array['pin']::pg_catalog.text[];
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  return new;
end
$f$;

alter function "lockbox"."trg_secrets_bu"() owner to "app_lockbox_owner";

revoke all on function "lockbox"."trg_secrets_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."lockbox__secrets" for each row execute function "lockbox"."trg_secrets_bu"();

create function "lockbox"."trg_notes_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_lockbox_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_lockbox_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."who" is not null and new."who" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."who" := coalesce(new."who", app_builder.uid());
  else
    new."who" := app_builder.uid();
  end if;
  if new."secret_id" is not null then
    if app_builder.uid() is not null and not exists (select 1 from public."lockbox__secrets" s where s."id" = new."secret_id" and ((s."who" = app_builder.uid()))) then
      raise exception using errcode = 'P0001', message = 'source_not_readable';
    end if;
    new."pin" := "lockbox"."cpy_secrets_1"(new."secret_id");
  else
    new."pin" := null;
  end if;
  return new;
end
$f$;

alter function "lockbox"."trg_notes_bi"() owner to "app_lockbox_owner";

revoke all on function "lockbox"."trg_notes_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."lockbox__notes" for each row execute function "lockbox"."trg_notes_bi"();

create function "lockbox"."trg_notes_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_lockbox_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."who" is distinct from old."who" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    if new."secret_id" is distinct from old."secret_id" or new."pin" is distinct from old."pin" then
      if new."secret_id" is not null then
    if app_builder.uid() is not null and not exists (select 1 from public."lockbox__secrets" s where s."id" = new."secret_id" and ((s."who" = app_builder.uid()))) then
      raise exception using errcode = 'P0001', message = 'source_not_readable';
    end if;
    new."pin" := "lockbox"."cpy_secrets_1"(new."secret_id");
      else
        new."pin" := null;
      end if;
    end if;
    return new;
  end if;
  if old."who" = app_builder.uid() then
    v_allowed := v_allowed operator(pg_catalog.||) array['secret_id', 'memo']::pg_catalog.text[];
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  if new."secret_id" is distinct from old."secret_id" then
    if new."secret_id" is not null then
    if app_builder.uid() is not null and not exists (select 1 from public."lockbox__secrets" s where s."id" = new."secret_id" and ((s."who" = app_builder.uid()))) then
      raise exception using errcode = 'P0001', message = 'source_not_readable';
    end if;
    new."pin" := "lockbox"."cpy_secrets_1"(new."secret_id");
    else
      new."pin" := null;
    end if;
  end if;
  return new;
end
$f$;

alter function "lockbox"."trg_notes_bu"() owner to "app_lockbox_owner";

revoke all on function "lockbox"."trg_notes_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."lockbox__notes" for each row execute function "lockbox"."trg_notes_bu"();

create policy "app_builder_wall" on public."lockbox__secrets" as restrictive for all to authenticated using ((select app_builder.in_app('lockbox'))) with check ((select app_builder.in_app('lockbox')));

create policy "app_builder_serial_i" on public."lockbox__secrets" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."lockbox__secrets" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."lockbox__secrets" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."lockbox__secrets" as restrictive for select to public using ((select app_builder.app_open('lockbox')));

create policy "app_builder_frozen_i" on public."lockbox__secrets" as restrictive for insert to public with check ((select app_builder.app_writable('lockbox')));

create policy "app_builder_frozen_u" on public."lockbox__secrets" as restrictive for update to public using ((select app_builder.app_writable('lockbox'))) with check ((select app_builder.app_writable('lockbox')));

create policy "app_builder_frozen_d" on public."lockbox__secrets" as restrictive for delete to public using ((select app_builder.app_writable('lockbox')));

create policy "secrets_sel_1" on public."lockbox__secrets" as permissive for select to authenticated using ("who" = (select app_builder.uid()));

create policy "secrets_ins_1" on public."lockbox__secrets" as permissive for insert to authenticated with check ("who" = (select app_builder.uid()));

create policy "secrets_upd_1" on public."lockbox__secrets" as permissive for update to authenticated using ("who" = (select app_builder.uid())) with check ("who" = (select app_builder.uid()));

create policy "secrets_del_1" on public."lockbox__secrets" as permissive for delete to authenticated using ("who" = (select app_builder.uid()));

create policy "app_builder_wall" on public."lockbox__notes" as restrictive for all to authenticated using ((select app_builder.in_app('lockbox'))) with check ((select app_builder.in_app('lockbox')));

create policy "app_builder_serial_i" on public."lockbox__notes" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."lockbox__notes" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."lockbox__notes" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."lockbox__notes" as restrictive for select to public using ((select app_builder.app_open('lockbox')));

create policy "app_builder_frozen_i" on public."lockbox__notes" as restrictive for insert to public with check ((select app_builder.app_writable('lockbox')));

create policy "app_builder_frozen_u" on public."lockbox__notes" as restrictive for update to public using ((select app_builder.app_writable('lockbox'))) with check ((select app_builder.app_writable('lockbox')));

create policy "app_builder_frozen_d" on public."lockbox__notes" as restrictive for delete to public using ((select app_builder.app_writable('lockbox')));

create policy "notes_sel_1" on public."lockbox__notes" as permissive for select to authenticated using ("who" = (select app_builder.uid()));

create policy "notes_ins_1" on public."lockbox__notes" as permissive for insert to authenticated with check ("who" = (select app_builder.uid()));

create policy "notes_upd_1" on public."lockbox__notes" as permissive for update to authenticated using ("who" = (select app_builder.uid())) with check ("who" = (select app_builder.uid()));

create policy "notes_del_1" on public."lockbox__notes" as permissive for delete to authenticated using ("who" = (select app_builder.uid()));

select app_builder.set_expected('lockbox', 'proj-lockbox', '{"relations":["lockbox__notes","lockbox__secrets"],"policies":{"lockbox__secrets":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","secrets_sel_1","secrets_ins_1","secrets_upd_1","secrets_del_1"],"lockbox__notes":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","notes_sel_1","notes_ins_1","notes_upd_1","notes_del_1"]},"triggers":{"lockbox__secrets":["trg_bi","trg_bu"],"lockbox__notes":["trg_bi","trg_bu"]},"functions":["lockbox.cpy_secrets_1","lockbox.trg_notes_bi","lockbox.trg_notes_bu","lockbox.trg_secrets_bi","lockbox.trg_secrets_bu"]}'::pg_catalog.jsonb);

select app_builder.record_oids('lockbox', 'proj-lockbox');

revoke create on schema public from "app_lockbox_owner";

select app_builder.record_snapshot('lockbox', 'proj-lockbox');

commit;
