-- Compiled by generator/lib/data-spec from the spec of app "cafe" (target dedicated). Run once, by the platform admin connection. Do not edit; change the spec and compile again.

begin;

set local search_path = pg_catalog, pg_temp;

set local standard_conforming_strings = on;

set local check_function_bodies = on;

do $do$ begin if not exists (select 1 from pg_catalog.pg_roles r where r.rolname operator(pg_catalog.=) 'app_cafe_owner') then create role "app_cafe_owner" nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication; end if; end $do$;

grant "app_cafe_owner" to current_user with inherit true, set true;

create schema if not exists "cafe" authorization "app_cafe_owner";

revoke all on schema "cafe" from public;

grant usage on schema "cafe" to anon, authenticated;

select app_builder.configure_dedicated('cafe', '{"method":"anyone"}'::pg_catalog.jsonb);

grant create on schema public to "app_cafe_owner";

create table public."cafe__menu" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "name" pg_catalog.text not null check (pg_catalog.char_length("name") <= 2000),
  "price" pg_catalog.int8 not null,
  "sold_out" pg_catalog.bool default false,
  constraint "cafe__menu_chk1" check (coalesce("price" >= 0, false))
);

alter table public."cafe__menu" owner to "app_cafe_owner";

create table public."cafe__orders" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "customer" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "status" pg_catalog.text not null default '접수' check ("status" in ('접수', '확정', '만드는중', '준비완료', '픽업', '거절')),
  "total" pg_catalog.int8,
  "stamped" pg_catalog.bool default false,
  "reject_reason" pg_catalog.text check (pg_catalog.char_length("reject_reason") <= 2000)
);

alter table public."cafe__orders" owner to "app_cafe_owner";

create table public."cafe__order_items" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "order_id" pg_catalog.uuid not null references public."cafe__orders" (id) on delete cascade,
  "menu_id" pg_catalog.uuid not null references public."cafe__menu" (id) on delete restrict,
  "qty" pg_catalog.int4 not null,
  "unit_price" pg_catalog.int8 not null,
  constraint "cafe__order_items_chk1" check (coalesce("qty" >= 1 and "qty" <= 20, false))
);

alter table public."cafe__order_items" owner to "app_cafe_owner";

create table public."cafe__stamps" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "customer" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "stamp_count" pg_catalog.int4 default 0,
  constraint "cafe__stamps_uq1" unique ("customer")
);

alter table public."cafe__stamps" owner to "app_cafe_owner";

revoke all on table public."cafe__menu" from public, anon, authenticated, service_role;

grant select, insert, update, delete on table public."cafe__menu" to authenticated;

grant select on table public."cafe__menu" to anon;

alter table public."cafe__menu" enable row level security;

revoke all on table public."cafe__orders" from public, anon, authenticated, service_role;

grant select, insert, update on table public."cafe__orders" to authenticated;

alter table public."cafe__orders" enable row level security;

revoke all on table public."cafe__order_items" from public, anon, authenticated, service_role;

grant select, insert on table public."cafe__order_items" to authenticated;

alter table public."cafe__order_items" enable row level security;

revoke all on table public."cafe__stamps" from public, anon, authenticated, service_role;

grant select on table public."cafe__stamps" to authenticated;

alter table public."cafe__stamps" enable row level security;

create function "cafe"."chk_orders_1"(pid pg_catalog.uuid) returns pg_catalog.bool language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select exists (select 1 from public."cafe__orders" x where x."id" = pid and x."customer" = app_builder.uid());
end;

alter function "cafe"."chk_orders_1"(pg_catalog.uuid) owner to "app_cafe_owner";

revoke all on function "cafe"."chk_orders_1"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "cafe"."chk_orders_1"(pg_catalog.uuid) to anon, authenticated;

create function "cafe"."chk_orders_2"(pid pg_catalog.uuid) returns pg_catalog.bool language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select exists (select 1 from public."cafe__orders" x where x."id" = pid and (x."customer" = app_builder.uid() and x."status" = '접수'));
end;

alter function "cafe"."chk_orders_2"(pg_catalog.uuid) owner to "app_cafe_owner";

revoke all on function "cafe"."chk_orders_2"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "cafe"."chk_orders_2"(pg_catalog.uuid) to anon, authenticated;

create function "cafe"."cpy_menu_1"(pid pg_catalog.uuid) returns pg_catalog.int8 language sql stable security invoker set search_path = pg_catalog, pg_temp
begin atomic
  select x."price" from public."cafe__menu" x where x."id" = pid;
end;

alter function "cafe"."cpy_menu_1"(pg_catalog.uuid) owner to "app_cafe_owner";

revoke all on function "cafe"."cpy_menu_1"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "cafe"."cpy_menu_1"(pg_catalog.uuid) to authenticated;

create function "cafe"."inv_total_matches_1"(pid pg_catalog.uuid) returns pg_catalog.bool language sql volatile security definer set search_path = pg_catalog, pg_temp
begin atomic
  select not exists (select 1 from public."cafe__orders" p where p."id" = pid and p."total" is not null and ((exists (select 1 from public."cafe__order_items" c where c."order_id" = p."id" and (c."order_id" is null or c."qty" is null or c."unit_price" is null))) or not coalesce(coalesce((select pg_catalog.sum(c."qty" * c."unit_price") from public."cafe__order_items" c where c."order_id" = p."id"), 0) = p."total", false)));
end;

alter function "cafe"."inv_total_matches_1"(pg_catalog.uuid) owner to "app_cafe_owner";

revoke all on function "cafe"."inv_total_matches_1"(pg_catalog.uuid) from public, anon, authenticated, service_role;

create function "cafe"."trg_menu_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  return new;
end
$f$;

alter function "cafe"."trg_menu_bi"() owner to "app_cafe_owner";

revoke all on function "cafe"."trg_menu_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."cafe__menu" for each row execute function "cafe"."trg_menu_bi"();

create function "cafe"."trg_menu_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name then
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    return new;
  end if;
  if app_builder.has_role('cafe', 'owner') then
    v_allowed := v_allowed operator(pg_catalog.||) array['name', 'price', 'sold_out']::pg_catalog.text[];
  end if;
  if app_builder.has_role('cafe', 'staff') then
    v_allowed := v_allowed operator(pg_catalog.||) array['sold_out']::pg_catalog.text[];
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  return new;
end
$f$;

alter function "cafe"."trg_menu_bu"() owner to "app_cafe_owner";

revoke all on function "cafe"."trg_menu_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."cafe__menu" for each row execute function "cafe"."trg_menu_bu"();

create function "cafe"."trg_orders_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."customer" is not null and new."customer" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."customer" := coalesce(new."customer", app_builder.uid());
  else
    new."customer" := app_builder.uid();
  end if;
  if not (current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name) then
    new."total" := null;
  end if;
  if not (current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name) then
    new."stamped" := false;
  end if;
  if not (current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name) then
    new."status" := '접수';
  elsif app_builder.uid() is not null and new."status" is distinct from '접수' then
    raise exception using errcode = 'P0001', message = 'transition_not_allowed';
  end if;
  return new;
end
$f$;

alter function "cafe"."trg_orders_bi"() owner to "app_cafe_owner";

revoke all on function "cafe"."trg_orders_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."cafe__orders" for each row execute function "cafe"."trg_orders_bi"();

create function "cafe"."trg_orders_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."customer" is distinct from old."customer" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    if app_builder.uid() is not null and new."status" is distinct from old."status" then
      if not coalesce((
        (old."status" = '확정' and new."status" = '만드는중' and (false or ((app_builder.has_role('cafe', 'owner')) or (app_builder.has_role('cafe', 'staff'))) and ((app_builder.has_role('cafe', 'owner')) or (app_builder.has_role('cafe', 'staff'))))) or
        (old."status" = '접수' and new."status" = '확정' and (coalesce(pg_catalog.current_setting('app_builder.action', true), '') operator(pg_catalog.=) any (array['confirm_order']::pg_catalog.text[]) or false)) or
        (old."status" = '접수' and new."status" = '거절' and (false or ((app_builder.has_role('cafe', 'owner'))) and ((app_builder.has_role('cafe', 'owner')) or (app_builder.has_role('cafe', 'staff'))))) or
        (old."status" = '확정' and new."status" = '거절' and (false or ((app_builder.has_role('cafe', 'owner'))) and ((app_builder.has_role('cafe', 'owner')) or (app_builder.has_role('cafe', 'staff'))))) or
        (old."status" = '만드는중' and new."status" = '준비완료' and (false or ((app_builder.has_role('cafe', 'owner')) or (app_builder.has_role('cafe', 'staff'))) and ((app_builder.has_role('cafe', 'owner')) or (app_builder.has_role('cafe', 'staff'))))) or
        (old."status" = '준비완료' and new."status" = '픽업' and (false or ((app_builder.has_role('cafe', 'owner')) or (app_builder.has_role('cafe', 'staff'))) and ((app_builder.has_role('cafe', 'owner')) or (app_builder.has_role('cafe', 'staff')))))
      ), false) then
        raise exception using errcode = 'P0001', message = 'transition_not_allowed';
      end if;
    end if;
    return new;
  end if;
  if app_builder.has_role('cafe', 'owner') then
    v_allowed := v_allowed operator(pg_catalog.||) array['status', 'reject_reason']::pg_catalog.text[];
  end if;
  if app_builder.has_role('cafe', 'staff') then
    v_allowed := v_allowed operator(pg_catalog.||) array['status']::pg_catalog.text[];
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  if new."status" is distinct from old."status" then
    if not coalesce((
      (old."status" = '확정' and new."status" = '만드는중' and ((app_builder.has_role('cafe', 'owner')) or (app_builder.has_role('cafe', 'staff')))) or
      (old."status" = '접수' and new."status" = '확정' and (false)) or
      (old."status" = '접수' and new."status" = '거절' and ((app_builder.has_role('cafe', 'owner')))) or
      (old."status" = '확정' and new."status" = '거절' and ((app_builder.has_role('cafe', 'owner')))) or
      (old."status" = '만드는중' and new."status" = '준비완료' and ((app_builder.has_role('cafe', 'owner')) or (app_builder.has_role('cafe', 'staff')))) or
      (old."status" = '준비완료' and new."status" = '픽업' and ((app_builder.has_role('cafe', 'owner')) or (app_builder.has_role('cafe', 'staff'))))
    ), false) then
      raise exception using errcode = 'P0001', message = 'transition_not_allowed';
    end if;
  end if;
  return new;
end
$f$;

alter function "cafe"."trg_orders_bu"() owner to "app_cafe_owner";

revoke all on function "cafe"."trg_orders_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."cafe__orders" for each row execute function "cafe"."trg_orders_bu"();

create function "cafe"."trg_order_items_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if new."menu_id" is not null then
    if app_builder.uid() is not null and not exists (select 1 from public."cafe__menu" s where s."id" = new."menu_id" and ((true))) then
      raise exception using errcode = 'P0001', message = 'source_not_readable';
    end if;
    new."unit_price" := "cafe"."cpy_menu_1"(new."menu_id");
  else
    new."unit_price" := null;
  end if;
  return new;
end
$f$;

alter function "cafe"."trg_order_items_bi"() owner to "app_cafe_owner";

revoke all on function "cafe"."trg_order_items_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."cafe__order_items" for each row execute function "cafe"."trg_order_items_bi"();

create function "cafe"."trg_order_items_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name then
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    if new."menu_id" is distinct from old."menu_id" or new."unit_price" is distinct from old."unit_price" then
      if new."menu_id" is not null then
    if app_builder.uid() is not null and not exists (select 1 from public."cafe__menu" s where s."id" = new."menu_id" and ((true))) then
      raise exception using errcode = 'P0001', message = 'source_not_readable';
    end if;
    new."unit_price" := "cafe"."cpy_menu_1"(new."menu_id");
      else
        new."unit_price" := null;
      end if;
    end if;
    return new;
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  if new."menu_id" is distinct from old."menu_id" then
    if new."menu_id" is not null then
    if app_builder.uid() is not null and not exists (select 1 from public."cafe__menu" s where s."id" = new."menu_id" and ((true))) then
      raise exception using errcode = 'P0001', message = 'source_not_readable';
    end if;
    new."unit_price" := "cafe"."cpy_menu_1"(new."menu_id");
    else
      new."unit_price" := null;
    end if;
  end if;
  return new;
end
$f$;

alter function "cafe"."trg_order_items_bu"() owner to "app_cafe_owner";

revoke all on function "cafe"."trg_order_items_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."cafe__order_items" for each row execute function "cafe"."trg_order_items_bu"();

create function "cafe"."trg_stamps_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name then
    new."customer" := coalesce(new."customer", app_builder.uid());
  else
    new."customer" := app_builder.uid();
  end if;
  if not (current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name) then
    new."stamp_count" := 0;
  end if;
  return new;
end
$f$;

alter function "cafe"."trg_stamps_bi"() owner to "app_cafe_owner";

revoke all on function "cafe"."trg_stamps_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."cafe__stamps" for each row execute function "cafe"."trg_stamps_bi"();

create function "cafe"."trg_stamps_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_cafe_owner'::pg_catalog.name then
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    return new;
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  return new;
end
$f$;

alter function "cafe"."trg_stamps_bu"() owner to "app_cafe_owner";

revoke all on function "cafe"."trg_stamps_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."cafe__stamps" for each row execute function "cafe"."trg_stamps_bu"();

create function "cafe"."trg_orders_inv_total_matches_p"() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $f$
begin
    if not app_builder.is_serializable() then
      raise exception using errcode = 'P0001', message = 'not_serializable';
    end if;
    if not coalesce(("cafe"."inv_total_matches_1"(new."id")), false) then
      raise exception using errcode = 'P0001', message = 'invariant_violated', detail = 'total_matches';
    end if;
  return null;
end
$f$;

alter function "cafe"."trg_orders_inv_total_matches_p"() owner to "app_cafe_owner";

revoke all on function "cafe"."trg_orders_inv_total_matches_p"() from public, anon, authenticated, service_role;

create constraint trigger "trg_inv_total_matches_p" after insert or update of "total" on public."cafe__orders" deferrable initially deferred for each row execute function "cafe"."trg_orders_inv_total_matches_p"();

create function "cafe"."trg_order_items_inv_total_matches_c"() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $f$
declare
  v_new pg_catalog.uuid;
  v_old pg_catalog.uuid;
begin
  if not app_builder.is_serializable() then
    raise exception using errcode = 'P0001', message = 'not_serializable';
  end if;
  if tg_op = 'DELETE' then
    v_old := old."order_id";
  elsif tg_op = 'INSERT' then
    v_new := new."order_id";
  else
    v_new := new."order_id";
    v_old := old."order_id";
  end if;
  if v_new is not null and not coalesce(("cafe"."inv_total_matches_1"(v_new)), false) then
      raise exception using errcode = 'P0001', message = 'invariant_violated', detail = 'total_matches';
  end if;
  if v_old is not null and v_old is distinct from v_new and not coalesce(("cafe"."inv_total_matches_1"(v_old)), false) then
      raise exception using errcode = 'P0001', message = 'invariant_violated', detail = 'total_matches';
  end if;
  return null;
end
$f$;

alter function "cafe"."trg_order_items_inv_total_matches_c"() owner to "app_cafe_owner";

revoke all on function "cafe"."trg_order_items_inv_total_matches_c"() from public, anon, authenticated, service_role;

create constraint trigger "trg_inv_total_matches_c" after insert or update of "order_id", "qty", "unit_price" or delete on public."cafe__order_items" deferrable initially deferred for each row execute function "cafe"."trg_order_items_inv_total_matches_c"();

create policy "app_builder_wall" on public."cafe__menu" as restrictive for all to authenticated using ((select app_builder.in_app('cafe'))) with check ((select app_builder.in_app('cafe')));

create policy "app_builder_serial_i" on public."cafe__menu" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."cafe__menu" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."cafe__menu" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "menu_sel_1" on public."cafe__menu" as permissive for select to anon, authenticated using (true);

create policy "menu_ins_1" on public."cafe__menu" as permissive for insert to authenticated with check ((select app_builder.has_role('cafe', 'owner')));

create policy "menu_upd_1" on public."cafe__menu" as permissive for update to authenticated using ((select app_builder.has_role('cafe', 'owner'))) with check ((select app_builder.has_role('cafe', 'owner')));

create policy "menu_del_1" on public."cafe__menu" as permissive for delete to authenticated using ((select app_builder.has_role('cafe', 'owner')));

create policy "menu_upd_2" on public."cafe__menu" as permissive for update to authenticated using ((select app_builder.has_role('cafe', 'staff'))) with check ((select app_builder.has_role('cafe', 'staff')));

create policy "app_builder_wall" on public."cafe__orders" as restrictive for all to authenticated using ((select app_builder.in_app('cafe'))) with check ((select app_builder.in_app('cafe')));

create policy "app_builder_serial_i" on public."cafe__orders" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."cafe__orders" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."cafe__orders" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "orders_sel_1" on public."cafe__orders" as permissive for select to authenticated using ("customer" = (select app_builder.uid()));

create policy "orders_ins_1" on public."cafe__orders" as permissive for insert to authenticated with check ("customer" = (select app_builder.uid()));

create policy "orders_sel_2" on public."cafe__orders" as permissive for select to authenticated using ((select app_builder.has_role('cafe', 'owner')));

create policy "orders_upd_1" on public."cafe__orders" as permissive for update to authenticated using ((select app_builder.has_role('cafe', 'owner'))) with check ((select app_builder.has_role('cafe', 'owner')));

create policy "orders_sel_3" on public."cafe__orders" as permissive for select to authenticated using ((select app_builder.has_role('cafe', 'staff')));

create policy "orders_upd_2" on public."cafe__orders" as permissive for update to authenticated using ((select app_builder.has_role('cafe', 'staff'))) with check ((select app_builder.has_role('cafe', 'staff')));

create policy "app_builder_wall" on public."cafe__order_items" as restrictive for all to authenticated using ((select app_builder.in_app('cafe'))) with check ((select app_builder.in_app('cafe')));

create policy "app_builder_serial_i" on public."cafe__order_items" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."cafe__order_items" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."cafe__order_items" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "order_items_sel_1" on public."cafe__order_items" as permissive for select to authenticated using ("cafe"."chk_orders_1"("order_id"));

create policy "order_items_ins_1" on public."cafe__order_items" as permissive for insert to authenticated with check ("cafe"."chk_orders_2"("order_id"));

create policy "order_items_sel_2" on public."cafe__order_items" as permissive for select to authenticated using ((select app_builder.has_role('cafe', 'owner')));

create policy "order_items_sel_3" on public."cafe__order_items" as permissive for select to authenticated using ((select app_builder.has_role('cafe', 'staff')));

create policy "app_builder_wall" on public."cafe__stamps" as restrictive for all to authenticated using ((select app_builder.in_app('cafe'))) with check ((select app_builder.in_app('cafe')));

create policy "app_builder_serial_i" on public."cafe__stamps" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."cafe__stamps" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."cafe__stamps" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "stamps_sel_1" on public."cafe__stamps" as permissive for select to authenticated using ("customer" = (select app_builder.uid()));

create view public."cafe__daily_sales" with (security_invoker = true) as
select pg_catalog.timezone('UTC', x."created_at")::pg_catalog.date as "grp", pg_catalog.sum(x."total")::pg_catalog.numeric as "val"
  from public."cafe__orders" x where (x."status" = '픽업') and ((app_builder.has_role('cafe', 'owner')))
  group by 1;

alter view public."cafe__daily_sales" owner to "app_cafe_owner";

revoke all on table public."cafe__daily_sales" from public, anon, authenticated, service_role;

grant select on table public."cafe__daily_sales" to authenticated;

create function public."cafe__confirm_order"(p_order pg_catalog.uuid) returns pg_catalog.int8 language sql security definer set search_path = pg_catalog, pg_temp
begin atomic
  select pg_catalog.set_config('app_builder.action', 'confirm_order', true);
  select app_builder.require(app_builder.is_serializable(), 'not_serializable');
  select app_builder.require(app_builder.in_app('cafe') and app_builder.app_writable('cafe') and (true), 'not_allowed');

  select app_builder.require(exists (select 1 from public.cafe__orders o where o.id = p_order and o.customer = app_builder.uid() and o.status = '접수'), 'not_your_order');
  update public.cafe__orders set total = (select coalesce(sum(i.qty * i.unit_price), 0) from public.cafe__order_items i where i.order_id = p_order), status = '확정' where id = p_order;
  select o.total from public.cafe__orders o where o.id = p_order;
end;

alter function public."cafe__confirm_order"(uuid) owner to "app_cafe_owner";

revoke all on function public."cafe__confirm_order"(uuid) from public, anon, authenticated, service_role;

grant execute on function public."cafe__confirm_order"(uuid) to authenticated;

create function public."cafe__add_stamp"(p_order pg_catalog.uuid) returns void language sql security definer set search_path = pg_catalog, pg_temp
begin atomic
  select pg_catalog.set_config('app_builder.action', 'add_stamp', true);
  select app_builder.require(app_builder.is_serializable(), 'not_serializable');
  select app_builder.require(app_builder.in_app('cafe') and app_builder.app_writable('cafe') and ((app_builder.has_role('cafe', 'owner')) or (app_builder.has_role('cafe', 'staff'))), 'not_allowed');

  select app_builder.require(exists (select 1 from public.cafe__orders o where o.id = p_order and o.status = '픽업' and o.stamped = false), 'not_pickup_or_stamped');
  insert into public.cafe__stamps (customer, stamp_count) select o.customer, 1 from public.cafe__orders o where o.id = p_order
    on conflict (customer) do update set stamp_count = public.cafe__stamps.stamp_count + 1;
  update public.cafe__orders set stamped = true where id = p_order;
end;

alter function public."cafe__add_stamp"(uuid) owner to "app_cafe_owner";

revoke all on function public."cafe__add_stamp"(uuid) from public, anon, authenticated, service_role;

grant execute on function public."cafe__add_stamp"(uuid) to authenticated;

revoke create on schema public from "app_cafe_owner";

select app_builder.record_dedicated('cafe');

commit;
