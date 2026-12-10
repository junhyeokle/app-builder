-- Compiled by generator/lib/data-spec from the spec of app "ledger" (target shared). Run once, by the platform admin connection,
-- after app_builder.provision_app('ledger', ...). Do not edit; change the spec and compile again.

begin;

set local search_path = pg_catalog, pg_temp;

set local standard_conforming_strings = on;

set local check_function_bodies = on;

select app_builder.assert_project('ledger', 'proj-ledger');

select app_builder.configure_app('ledger', 'proj-ledger', '{"method":"invite_code"}'::pg_catalog.jsonb, '[]'::pg_catalog.jsonb);

grant create on schema public to "app_ledger_owner";

create table public."ledger__books" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "created_by" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "title" pg_catalog.text not null check (pg_catalog.char_length("title") <= 60)
);

alter table public."ledger__books" owner to "app_ledger_owner";

create table public."ledger__book_members" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "book" pg_catalog.uuid not null references public."ledger__books" (id) on delete cascade,
  "member" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  constraint "ledger__book_members_uq1" unique ("book", "member")
);

alter table public."ledger__book_members" owner to "app_ledger_owner";

create table public."ledger__accounts" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "book" pg_catalog.uuid not null references public."ledger__books" (id) on delete cascade,
  "created_by" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "name" pg_catalog.text not null check (pg_catalog.char_length("name") <= 60),
  "private" pg_catalog.bool default false,
  "currency" pg_catalog.text not null default 'KRW' check ("currency" in ('KRW', 'USD', 'JPY', 'EUR'))
);

alter table public."ledger__accounts" owner to "app_ledger_owner";

create table public."ledger__entries" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "book" pg_catalog.uuid not null references public."ledger__books" (id) on delete cascade,
  "account" pg_catalog.uuid not null references public."ledger__accounts" (id) on delete cascade,
  "created_by" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "amount" pg_catalog.int8 not null,
  "kind" pg_catalog.text not null default '지출' check ("kind" in ('수입', '지출', '이체'))
);

alter table public."ledger__entries" owner to "app_ledger_owner";

revoke all on table public."ledger__books" from public, anon, authenticated, service_role;

grant select, insert, update, delete on table public."ledger__books" to authenticated;

alter table public."ledger__books" enable row level security;

revoke all on table public."ledger__book_members" from public, anon, authenticated, service_role;

grant select, insert, delete on table public."ledger__book_members" to authenticated;

alter table public."ledger__book_members" enable row level security;

revoke all on table public."ledger__accounts" from public, anon, authenticated, service_role;

grant select, insert, update, delete on table public."ledger__accounts" to authenticated;

alter table public."ledger__accounts" enable row level security;

revoke all on table public."ledger__entries" from public, anon, authenticated, service_role;

grant select, insert, update, delete on table public."ledger__entries" to authenticated;

alter table public."ledger__entries" enable row level security;

create function "ledger"."mem_book_members_1"(g pg_catalog.uuid) returns pg_catalog.bool language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select exists (select 1 from public."ledger__book_members" m where m."book" = g and m."member" = app_builder.uid());
end;

alter function "ledger"."mem_book_members_1"(pg_catalog.uuid) owner to "app_ledger_owner";

revoke all on function "ledger"."mem_book_members_1"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "ledger"."mem_book_members_1"(pg_catalog.uuid) to authenticated;

create function "ledger"."chk_books_1"(pid pg_catalog.uuid) returns pg_catalog.bool language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select exists (select 1 from public."ledger__books" x where x."id" = pid and x."created_by" = app_builder.uid());
end;

alter function "ledger"."chk_books_1"(pg_catalog.uuid) owner to "app_ledger_owner";

revoke all on function "ledger"."chk_books_1"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "ledger"."chk_books_1"(pg_catalog.uuid) to authenticated;

create function "ledger"."chk_accounts_2"(pid pg_catalog.uuid) returns pg_catalog.bool language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select exists (select 1 from public."ledger__accounts" x where x."id" = pid and "ledger"."mem_book_members_1"(x."book"));
end;

alter function "ledger"."chk_accounts_2"(pg_catalog.uuid) owner to "app_ledger_owner";

revoke all on function "ledger"."chk_accounts_2"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "ledger"."chk_accounts_2"(pg_catalog.uuid) to authenticated;

create function "ledger"."chk_accounts_3"(pid pg_catalog.uuid) returns pg_catalog.bool language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select exists (select 1 from public."ledger__accounts" x where x."id" = pid and (x."private" = false or x."created_by" = app_builder.uid()));
end;

alter function "ledger"."chk_accounts_3"(pg_catalog.uuid) owner to "app_ledger_owner";

revoke all on function "ledger"."chk_accounts_3"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "ledger"."chk_accounts_3"(pg_catalog.uuid) to authenticated;

create function "ledger"."trg_books_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_ledger_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_ledger_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."created_by" is not null and new."created_by" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."created_by" := coalesce(new."created_by", app_builder.uid());
  else
    new."created_by" := app_builder.uid();
  end if;
  return new;
end
$f$;

alter function "ledger"."trg_books_bi"() owner to "app_ledger_owner";

revoke all on function "ledger"."trg_books_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."ledger__books" for each row execute function "ledger"."trg_books_bi"();

create function "ledger"."trg_books_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_ledger_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."created_by" is distinct from old."created_by" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    return new;
  end if;
  if old."created_by" = app_builder.uid() then
    v_allowed := v_allowed operator(pg_catalog.||) array['title']::pg_catalog.text[];
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  return new;
end
$f$;

alter function "ledger"."trg_books_bu"() owner to "app_ledger_owner";

revoke all on function "ledger"."trg_books_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."ledger__books" for each row execute function "ledger"."trg_books_bu"();

create function "ledger"."trg_book_members_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_ledger_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  return new;
end
$f$;

alter function "ledger"."trg_book_members_bi"() owner to "app_ledger_owner";

revoke all on function "ledger"."trg_book_members_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."ledger__book_members" for each row execute function "ledger"."trg_book_members_bi"();

create function "ledger"."trg_book_members_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_ledger_owner'::pg_catalog.name then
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

alter function "ledger"."trg_book_members_bu"() owner to "app_ledger_owner";

revoke all on function "ledger"."trg_book_members_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."ledger__book_members" for each row execute function "ledger"."trg_book_members_bu"();

create function "ledger"."trg_accounts_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_ledger_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_ledger_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."created_by" is not null and new."created_by" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."created_by" := coalesce(new."created_by", app_builder.uid());
  else
    new."created_by" := app_builder.uid();
  end if;
  return new;
end
$f$;

alter function "ledger"."trg_accounts_bi"() owner to "app_ledger_owner";

revoke all on function "ledger"."trg_accounts_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."ledger__accounts" for each row execute function "ledger"."trg_accounts_bi"();

create function "ledger"."trg_accounts_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_ledger_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."created_by" is distinct from old."created_by" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    return new;
  end if;
  if ("ledger"."mem_book_members_1"(old."book") and (old."private" = false or old."created_by" = app_builder.uid())) then
    v_allowed := v_allowed operator(pg_catalog.||) array['book', 'name', 'private', 'currency']::pg_catalog.text[];
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  return new;
end
$f$;

alter function "ledger"."trg_accounts_bu"() owner to "app_ledger_owner";

revoke all on function "ledger"."trg_accounts_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."ledger__accounts" for each row execute function "ledger"."trg_accounts_bu"();

create function "ledger"."trg_entries_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_ledger_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_ledger_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."created_by" is not null and new."created_by" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."created_by" := coalesce(new."created_by", app_builder.uid());
  else
    new."created_by" := app_builder.uid();
  end if;
  return new;
end
$f$;

alter function "ledger"."trg_entries_bi"() owner to "app_ledger_owner";

revoke all on function "ledger"."trg_entries_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."ledger__entries" for each row execute function "ledger"."trg_entries_bi"();

create function "ledger"."trg_entries_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_ledger_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."created_by" is distinct from old."created_by" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    return new;
  end if;
  if ("ledger"."mem_book_members_1"(old."book") and "ledger"."chk_accounts_2"(old."account") and "ledger"."chk_accounts_3"(old."account")) then
    v_allowed := v_allowed operator(pg_catalog.||) array['book', 'account', 'amount', 'kind']::pg_catalog.text[];
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  return new;
end
$f$;

alter function "ledger"."trg_entries_bu"() owner to "app_ledger_owner";

revoke all on function "ledger"."trg_entries_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."ledger__entries" for each row execute function "ledger"."trg_entries_bu"();

create policy "app_builder_wall" on public."ledger__books" as restrictive for all to authenticated using ((select app_builder.in_app('ledger'))) with check ((select app_builder.in_app('ledger')));

create policy "app_builder_serial_i" on public."ledger__books" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."ledger__books" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."ledger__books" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."ledger__books" as restrictive for select to public using ((select app_builder.app_open('ledger')));

create policy "app_builder_frozen_i" on public."ledger__books" as restrictive for insert to public with check ((select app_builder.app_writable('ledger')));

create policy "app_builder_frozen_u" on public."ledger__books" as restrictive for update to public using ((select app_builder.app_writable('ledger'))) with check ((select app_builder.app_writable('ledger')));

create policy "app_builder_frozen_d" on public."ledger__books" as restrictive for delete to public using ((select app_builder.app_writable('ledger')));

create policy "books_sel_1" on public."ledger__books" as permissive for select to authenticated using ("ledger"."mem_book_members_1"("id"));

create policy "books_ins_1" on public."ledger__books" as permissive for insert to authenticated with check ("created_by" = (select app_builder.uid()));

create policy "books_upd_1" on public."ledger__books" as permissive for update to authenticated using ("created_by" = (select app_builder.uid())) with check ("created_by" = (select app_builder.uid()));

create policy "books_del_1" on public."ledger__books" as permissive for delete to authenticated using ("created_by" = (select app_builder.uid()));

create policy "app_builder_wall" on public."ledger__book_members" as restrictive for all to authenticated using ((select app_builder.in_app('ledger'))) with check ((select app_builder.in_app('ledger')));

create policy "app_builder_serial_i" on public."ledger__book_members" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."ledger__book_members" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."ledger__book_members" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."ledger__book_members" as restrictive for select to public using ((select app_builder.app_open('ledger')));

create policy "app_builder_frozen_i" on public."ledger__book_members" as restrictive for insert to public with check ((select app_builder.app_writable('ledger')));

create policy "app_builder_frozen_u" on public."ledger__book_members" as restrictive for update to public using ((select app_builder.app_writable('ledger'))) with check ((select app_builder.app_writable('ledger')));

create policy "app_builder_frozen_d" on public."ledger__book_members" as restrictive for delete to public using ((select app_builder.app_writable('ledger')));

create policy "book_members_sel_1" on public."ledger__book_members" as permissive for select to authenticated using ("ledger"."mem_book_members_1"("book"));

create policy "book_members_ins_1" on public."ledger__book_members" as permissive for insert to authenticated with check ("ledger"."chk_books_1"("book"));

create policy "book_members_del_1" on public."ledger__book_members" as permissive for delete to authenticated using (("ledger"."chk_books_1"("book") or "member" = (select app_builder.uid())));

create policy "app_builder_wall" on public."ledger__accounts" as restrictive for all to authenticated using ((select app_builder.in_app('ledger'))) with check ((select app_builder.in_app('ledger')));

create policy "app_builder_serial_i" on public."ledger__accounts" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."ledger__accounts" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."ledger__accounts" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."ledger__accounts" as restrictive for select to public using ((select app_builder.app_open('ledger')));

create policy "app_builder_frozen_i" on public."ledger__accounts" as restrictive for insert to public with check ((select app_builder.app_writable('ledger')));

create policy "app_builder_frozen_u" on public."ledger__accounts" as restrictive for update to public using ((select app_builder.app_writable('ledger'))) with check ((select app_builder.app_writable('ledger')));

create policy "app_builder_frozen_d" on public."ledger__accounts" as restrictive for delete to public using ((select app_builder.app_writable('ledger')));

create policy "accounts_sel_1" on public."ledger__accounts" as permissive for select to authenticated using (("ledger"."mem_book_members_1"("book") and ("private" = false or "created_by" = (select app_builder.uid()))));

create policy "accounts_ins_1" on public."ledger__accounts" as permissive for insert to authenticated with check (("ledger"."mem_book_members_1"("book") and ("private" = false or "created_by" = (select app_builder.uid()))));

create policy "accounts_upd_1" on public."ledger__accounts" as permissive for update to authenticated using (("ledger"."mem_book_members_1"("book") and ("private" = false or "created_by" = (select app_builder.uid())))) with check (("ledger"."mem_book_members_1"("book") and ("private" = false or "created_by" = (select app_builder.uid()))));

create policy "accounts_del_1" on public."ledger__accounts" as permissive for delete to authenticated using (("ledger"."mem_book_members_1"("book") and ("private" = false or "created_by" = (select app_builder.uid()))));

create policy "app_builder_wall" on public."ledger__entries" as restrictive for all to authenticated using ((select app_builder.in_app('ledger'))) with check ((select app_builder.in_app('ledger')));

create policy "app_builder_serial_i" on public."ledger__entries" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."ledger__entries" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."ledger__entries" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."ledger__entries" as restrictive for select to public using ((select app_builder.app_open('ledger')));

create policy "app_builder_frozen_i" on public."ledger__entries" as restrictive for insert to public with check ((select app_builder.app_writable('ledger')));

create policy "app_builder_frozen_u" on public."ledger__entries" as restrictive for update to public using ((select app_builder.app_writable('ledger'))) with check ((select app_builder.app_writable('ledger')));

create policy "app_builder_frozen_d" on public."ledger__entries" as restrictive for delete to public using ((select app_builder.app_writable('ledger')));

create policy "entries_sel_1" on public."ledger__entries" as permissive for select to authenticated using (("ledger"."mem_book_members_1"("book") and "ledger"."chk_accounts_2"("account") and "ledger"."chk_accounts_3"("account")));

create policy "entries_ins_1" on public."ledger__entries" as permissive for insert to authenticated with check (("ledger"."mem_book_members_1"("book") and "ledger"."chk_accounts_2"("account") and "ledger"."chk_accounts_3"("account")));

create policy "entries_upd_1" on public."ledger__entries" as permissive for update to authenticated using (("ledger"."mem_book_members_1"("book") and "ledger"."chk_accounts_2"("account") and "ledger"."chk_accounts_3"("account"))) with check (("ledger"."mem_book_members_1"("book") and "ledger"."chk_accounts_2"("account") and "ledger"."chk_accounts_3"("account")));

create policy "entries_del_1" on public."ledger__entries" as permissive for delete to authenticated using (("ledger"."mem_book_members_1"("book") and "ledger"."chk_accounts_2"("account") and "ledger"."chk_accounts_3"("account")));

create view public."ledger__balance" with (security_invoker = true) as
select x."account" as "grp", pg_catalog.sum(x."amount")::pg_catalog.numeric as "val"
  from public."ledger__entries" x where (true) and (true)
  group by 1;

alter view public."ledger__balance" owner to "app_ledger_owner";

revoke all on table public."ledger__balance" from public, anon, authenticated, service_role;

grant select on table public."ledger__balance" to authenticated;

create function public."ledger__create_book"(p_title pg_catalog.text) returns pg_catalog.uuid language sql security definer set search_path = pg_catalog, pg_temp
begin atomic
  select pg_catalog.set_config('app_builder.action', 'create_book', true);
  select app_builder.require(app_builder.is_serializable(), 'not_serializable');
  select app_builder.require(app_builder.in_app('ledger') and app_builder.app_writable('ledger') and (true), 'not_allowed');

  with b as (insert into public.ledger__books (title) values (p_title) returning id),
       m as (insert into public.ledger__book_members (book, member) select b.id, app_builder.uid() from b)
  select b.id from b;
end;

alter function public."ledger__create_book"(text) owner to "app_ledger_owner";

revoke all on function public."ledger__create_book"(text) from public, anon, authenticated, service_role;

grant execute on function public."ledger__create_book"(text) to authenticated;

select app_builder.assert_function('ledger', 'public."ledger__create_book"(text)'::pg_catalog.regprocedure, array['app_builder.uid', 'app_builder.has_role', 'app_builder.in_app', 'app_builder.app_writable', 'app_builder.require', 'app_builder.is_serializable']::pg_catalog.text[]);

create function public."ledger__transfer"(p_from pg_catalog.uuid, p_to pg_catalog.uuid, p_amt pg_catalog.int8) returns void language sql security invoker set search_path = pg_catalog, pg_temp
begin atomic
  select pg_catalog.set_config('app_builder.action', 'transfer', true);
  select app_builder.require(app_builder.is_serializable(), 'not_serializable');
  select app_builder.require(app_builder.in_app('ledger') and app_builder.app_writable('ledger') and (true), 'not_allowed');

  select app_builder.require(p_amt > 0 and p_from <> p_to, 'bad_transfer');
  select app_builder.require((select count(*) from public.ledger__accounts a where a.id in (p_from, p_to)) = 2, 'account_not_visible');
  insert into public.ledger__entries (book, account, amount, kind) select a.book, a.id, -p_amt, '이체' from public.ledger__accounts a where a.id = p_from;
  insert into public.ledger__entries (book, account, amount, kind) select a.book, a.id, p_amt, '이체' from public.ledger__accounts a where a.id = p_to;
end;

alter function public."ledger__transfer"(uuid, uuid, int8) owner to "app_ledger_owner";

revoke all on function public."ledger__transfer"(uuid, uuid, int8) from public, anon, authenticated, service_role;

grant execute on function public."ledger__transfer"(uuid, uuid, int8) to authenticated;

select app_builder.assert_function('ledger', 'public."ledger__transfer"(uuid, uuid, int8)'::pg_catalog.regprocedure, array['app_builder.uid', 'app_builder.has_role', 'app_builder.in_app', 'app_builder.app_writable', 'app_builder.require', 'app_builder.is_serializable']::pg_catalog.text[]);

select app_builder.set_expected('ledger', 'proj-ledger', '{"relations":["ledger__accounts","ledger__balance","ledger__book_members","ledger__books","ledger__entries"],"policies":{"ledger__books":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","books_sel_1","books_ins_1","books_upd_1","books_del_1"],"ledger__book_members":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","book_members_sel_1","book_members_ins_1","book_members_del_1"],"ledger__accounts":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","accounts_sel_1","accounts_ins_1","accounts_upd_1","accounts_del_1"],"ledger__entries":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","entries_sel_1","entries_ins_1","entries_upd_1","entries_del_1"]},"triggers":{"ledger__books":["trg_bi","trg_bu"],"ledger__book_members":["trg_bi","trg_bu"],"ledger__accounts":["trg_bi","trg_bu"],"ledger__entries":["trg_bi","trg_bu"]},"functions":["ledger.chk_accounts_2","ledger.chk_accounts_3","ledger.chk_books_1","ledger.mem_book_members_1","ledger.trg_accounts_bi","ledger.trg_accounts_bu","ledger.trg_book_members_bi","ledger.trg_book_members_bu","ledger.trg_books_bi","ledger.trg_books_bu","ledger.trg_entries_bi","ledger.trg_entries_bu","public.ledger__create_book","public.ledger__transfer"]}'::pg_catalog.jsonb);

select app_builder.record_oids('ledger', 'proj-ledger');

revoke create on schema public from "app_ledger_owner";

select app_builder.record_snapshot('ledger', 'proj-ledger');

commit;
