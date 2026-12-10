-- Compiled by generator/lib/data-spec from the spec of app "bazaar" (target shared). Run once, by the platform admin connection,
-- after app_builder.provision_app('bazaar', ...). Do not edit; change the spec and compile again.

begin;

set local search_path = pg_catalog, pg_temp;

set local standard_conforming_strings = on;

set local check_function_bodies = on;

select app_builder.assert_project('bazaar', 'proj-bazaar');

select app_builder.configure_app('bazaar', 'proj-bazaar', '{"method":"invite_code"}'::pg_catalog.jsonb, '[{"name":"mod","grantedBy":{"code":true}}]'::pg_catalog.jsonb);

grant create on schema public to "app_bazaar_owner";

create table "bazaar".limit_log (
  "tbl" pg_catalog.text not null,
  "owner" pg_catalog.uuid not null,
  "at" pg_catalog.timestamptz not null
);

create index "limit_log_idx" on "bazaar".limit_log ("tbl", "owner", "at");

alter table "bazaar".limit_log owner to "app_bazaar_owner";

revoke all on table "bazaar".limit_log from public, anon, authenticated, service_role;

create table public."bazaar__listings" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "seller" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "title" pg_catalog.text not null check (pg_catalog.char_length("title") <= 100),
  "price" pg_catalog.int8 not null,
  "status" pg_catalog.text not null default '판매중' check ("status" in ('판매중', '예약중', '거래완료', '숨김')),
  constraint "bazaar__listings_chk1" check (coalesce("price" >= 0, false))
);

alter table public."bazaar__listings" owner to "app_bazaar_owner";

create table public."bazaar__blocks" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "blocker" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "blocked" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  constraint "bazaar__blocks_uq1" unique ("blocker", "blocked")
);

alter table public."bazaar__blocks" owner to "app_bazaar_owner";

create table public."bazaar__chats" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "listing" pg_catalog.uuid not null references public."bazaar__listings" (id) on delete cascade,
  "seller" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "buyer" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "done" pg_catalog.bool default false
);

alter table public."bazaar__chats" owner to "app_bazaar_owner";

create table public."bazaar__messages" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "chat" pg_catalog.uuid not null references public."bazaar__chats" (id) on delete cascade,
  "sender" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "body" pg_catalog.text not null check (pg_catalog.char_length("body") <= 500)
);

alter table public."bazaar__messages" owner to "app_bazaar_owner";

create table public."bazaar__ratings" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "chat" pg_catalog.uuid not null references public."bazaar__chats" (id) on delete cascade,
  "rater" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "ratee" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "score" pg_catalog.int4 not null,
  constraint "bazaar__ratings_chk1" check (coalesce("score" >= 1 and "score" <= 5, false)),
  constraint "bazaar__ratings_chk2" check (coalesce("rater" <> "ratee", false)),
  constraint "bazaar__ratings_uq1" unique ("chat", "rater")
);

alter table public."bazaar__ratings" owner to "app_bazaar_owner";

revoke all on table public."bazaar__listings" from public, anon, authenticated, service_role;

grant select, insert, update, delete on table public."bazaar__listings" to authenticated;

alter table public."bazaar__listings" enable row level security;

revoke all on table public."bazaar__blocks" from public, anon, authenticated, service_role;

grant select, insert, delete on table public."bazaar__blocks" to authenticated;

alter table public."bazaar__blocks" enable row level security;

revoke all on table public."bazaar__chats" from public, anon, authenticated, service_role;

grant select, insert, update on table public."bazaar__chats" to authenticated;

alter table public."bazaar__chats" enable row level security;

revoke all on table public."bazaar__messages" from public, anon, authenticated, service_role;

grant select, insert on table public."bazaar__messages" to authenticated;

alter table public."bazaar__messages" enable row level security;

revoke all on table public."bazaar__ratings" from public, anon, authenticated, service_role;

grant select, insert on table public."bazaar__ratings" to authenticated;

alter table public."bazaar__ratings" enable row level security;

create function "bazaar"."blk_blocks_1"(a pg_catalog.uuid, b pg_catalog.uuid) returns pg_catalog.bool language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select exists (select 1 from public."bazaar__blocks" x where ((x."blocker" = a and x."blocked" = b) or (x."blocker" = b and x."blocked" = a)) and (a = app_builder.uid() or b = app_builder.uid()));
end;

alter function "bazaar"."blk_blocks_1"(pg_catalog.uuid, pg_catalog.uuid) owner to "app_bazaar_owner";

revoke all on function "bazaar"."blk_blocks_1"(pg_catalog.uuid, pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "bazaar"."blk_blocks_1"(pg_catalog.uuid, pg_catalog.uuid) to authenticated;

create function "bazaar"."cnt_listings_1"(p_user pg_catalog.uuid, p_since pg_catalog.timestamptz) returns pg_catalog.int4 language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select pg_catalog.count(*)::pg_catalog.int4 from "bazaar".limit_log x where x."tbl" = 'listings' and x."owner" = p_user and x."at" >= p_since;
end;

alter function "bazaar"."cnt_listings_1"(pg_catalog.uuid, pg_catalog.timestamptz) owner to "app_bazaar_owner";

revoke all on function "bazaar"."cnt_listings_1"(pg_catalog.uuid, pg_catalog.timestamptz) from public, anon, authenticated, service_role;

create function "bazaar"."rec_listings_1"(p_user pg_catalog.uuid, p_at pg_catalog.timestamptz) returns void language sql volatile security definer set search_path = pg_catalog, pg_temp
begin atomic
  insert into "bazaar".limit_log ("tbl", "owner", "at") values ('listings', p_user, p_at);
end;

alter function "bazaar"."rec_listings_1"(pg_catalog.uuid, pg_catalog.timestamptz) owner to "app_bazaar_owner";

revoke all on function "bazaar"."rec_listings_1"(pg_catalog.uuid, pg_catalog.timestamptz) from public, anon, authenticated, service_role;

create function "bazaar"."chk_listings_1"(pid pg_catalog.uuid) returns pg_catalog.bool language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select exists (select 1 from public."bazaar__listings" x where x."id" = pid and (x."status" in ('판매중', '예약중') and (not "bazaar"."blk_blocks_1"(app_builder.uid(), x."seller"))));
end;

alter function "bazaar"."chk_listings_1"(pg_catalog.uuid) owner to "app_bazaar_owner";

revoke all on function "bazaar"."chk_listings_1"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "bazaar"."chk_listings_1"(pg_catalog.uuid) to authenticated;

create function "bazaar"."cpy_listings_1"(pid pg_catalog.uuid) returns pg_catalog.uuid language sql stable security invoker set search_path = pg_catalog, pg_temp
begin atomic
  select x."seller" from public."bazaar__listings" x where x."id" = pid;
end;

alter function "bazaar"."cpy_listings_1"(pg_catalog.uuid) owner to "app_bazaar_owner";

revoke all on function "bazaar"."cpy_listings_1"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "bazaar"."cpy_listings_1"(pg_catalog.uuid) to authenticated;

create function "bazaar"."chk_chats_2"(pid pg_catalog.uuid) returns pg_catalog.bool language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select exists (select 1 from public."bazaar__chats" x where x."id" = pid and (x."seller" = app_builder.uid() or x."buyer" = app_builder.uid()));
end;

alter function "bazaar"."chk_chats_2"(pg_catalog.uuid) owner to "app_bazaar_owner";

revoke all on function "bazaar"."chk_chats_2"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "bazaar"."chk_chats_2"(pg_catalog.uuid) to authenticated;

create function "bazaar"."chk_chats_3"(pid pg_catalog.uuid) returns pg_catalog.bool language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select exists (select 1 from public."bazaar__chats" x where x."id" = pid and ((x."seller" = app_builder.uid() or x."buyer" = app_builder.uid()) and x."buyer" = app_builder.uid() and x."done" = true));
end;

alter function "bazaar"."chk_chats_3"(pg_catalog.uuid) owner to "app_bazaar_owner";

revoke all on function "bazaar"."chk_chats_3"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "bazaar"."chk_chats_3"(pg_catalog.uuid) to authenticated;

create function "bazaar"."cpy_chats_2"(pid pg_catalog.uuid) returns pg_catalog.uuid language sql stable security invoker set search_path = pg_catalog, pg_temp
begin atomic
  select x."seller" from public."bazaar__chats" x where x."id" = pid;
end;

alter function "bazaar"."cpy_chats_2"(pg_catalog.uuid) owner to "app_bazaar_owner";

revoke all on function "bazaar"."cpy_chats_2"(pg_catalog.uuid) from public, anon, authenticated, service_role;

grant execute on function "bazaar"."cpy_chats_2"(pg_catalog.uuid) to authenticated;

create function "bazaar"."trg_listings_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."seller" is not null and new."seller" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."seller" := coalesce(new."seller", app_builder.uid());
  else
    new."seller" := app_builder.uid();
  end if;
  if not (current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name) then
    new."status" := '판매중';
  elsif app_builder.uid() is not null and new."status" is distinct from '판매중' then
    raise exception using errcode = 'P0001', message = 'transition_not_allowed';
  end if;
  return new;
end
$f$;

alter function "bazaar"."trg_listings_bi"() owner to "app_bazaar_owner";

revoke all on function "bazaar"."trg_listings_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."bazaar__listings" for each row execute function "bazaar"."trg_listings_bi"();

create function "bazaar"."trg_listings_lim"() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $f$
begin
  if coalesce((true), true) then
    if not app_builder.is_serializable() then
      raise exception using errcode = 'P0001', message = 'not_serializable';
    end if;
    if "bazaar"."cnt_listings_1"(coalesce(app_builder.uid(), new."seller"), pg_catalog.now() operator(pg_catalog.-) pg_catalog.make_interval(days => 1)) >= 3 then
      raise exception using errcode = 'P0001', message = 'limit_reached';
    end if;
    perform "bazaar"."rec_listings_1"(coalesce(app_builder.uid(), new."seller"), case when app_builder.uid() is null then new."created_at" else pg_catalog.now() end);
  end if;
  return new;
end
$f$;

alter function "bazaar"."trg_listings_lim"() owner to "app_bazaar_owner";

revoke all on function "bazaar"."trg_listings_lim"() from public, anon, authenticated, service_role;

create trigger "trg_lim" before insert on public."bazaar__listings" for each row execute function "bazaar"."trg_listings_lim"();

create function "bazaar"."trg_listings_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."seller" is distinct from old."seller" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    if app_builder.uid() is not null and new."status" is distinct from old."status" then
      if not coalesce((
        (old."status" = '판매중' and new."status" = '예약중' and (false or (true) and ((old."seller" = app_builder.uid())))) or
        (old."status" = '예약중' and new."status" = '판매중' and (false or (true) and ((old."seller" = app_builder.uid())))) or
        (old."status" = '판매중' and new."status" = '거래완료' and (false or (true) and ((old."seller" = app_builder.uid())))) or
        (old."status" = '예약중' and new."status" = '거래완료' and (false or (true) and ((old."seller" = app_builder.uid())))) or
        (new."status" = '숨김' and (false or (true) and ((old."seller" = app_builder.uid())))) or
        (old."status" = '숨김' and new."status" = '판매중' and (false or (true) and ((old."seller" = app_builder.uid()))))
      ), false) then
        raise exception using errcode = 'P0001', message = 'transition_not_allowed';
      end if;
    end if;
    return new;
  end if;
  if old."seller" = app_builder.uid() then
    v_allowed := v_allowed operator(pg_catalog.||) array['title', 'price', 'status']::pg_catalog.text[];
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  if new."status" is distinct from old."status" then
    if not coalesce((
      (old."status" = '판매중' and new."status" = '예약중' and (true)) or
      (old."status" = '예약중' and new."status" = '판매중' and (true)) or
      (old."status" = '판매중' and new."status" = '거래완료' and (true)) or
      (old."status" = '예약중' and new."status" = '거래완료' and (true)) or
      (new."status" = '숨김' and (true)) or
      (old."status" = '숨김' and new."status" = '판매중' and (true))
    ), false) then
      raise exception using errcode = 'P0001', message = 'transition_not_allowed';
    end if;
  end if;
  return new;
end
$f$;

alter function "bazaar"."trg_listings_bu"() owner to "app_bazaar_owner";

revoke all on function "bazaar"."trg_listings_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."bazaar__listings" for each row execute function "bazaar"."trg_listings_bu"();

create function "bazaar"."trg_blocks_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."blocker" is not null and new."blocker" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."blocker" := coalesce(new."blocker", app_builder.uid());
  else
    new."blocker" := app_builder.uid();
  end if;
  return new;
end
$f$;

alter function "bazaar"."trg_blocks_bi"() owner to "app_bazaar_owner";

revoke all on function "bazaar"."trg_blocks_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."bazaar__blocks" for each row execute function "bazaar"."trg_blocks_bi"();

create function "bazaar"."trg_blocks_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."blocker" is distinct from old."blocker" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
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

alter function "bazaar"."trg_blocks_bu"() owner to "app_bazaar_owner";

revoke all on function "bazaar"."trg_blocks_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."bazaar__blocks" for each row execute function "bazaar"."trg_blocks_bu"();

create function "bazaar"."trg_chats_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if new."listing" is not null then
    if app_builder.uid() is not null and not exists (select 1 from public."bazaar__listings" s where s."id" = new."listing" and (((s."status" in ('판매중', '예약중', '거래완료') and (not "bazaar"."blk_blocks_1"(app_builder.uid(), s."seller")))) or (s."seller" = app_builder.uid()) or (app_builder.has_role('bazaar', 'mod')))) then
      raise exception using errcode = 'P0001', message = 'source_not_readable';
    end if;
    new."seller" := "bazaar"."cpy_listings_1"(new."listing");
  else
    new."seller" := null;
  end if;
  if current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."buyer" is not null and new."buyer" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."buyer" := coalesce(new."buyer", app_builder.uid());
  else
    new."buyer" := app_builder.uid();
  end if;
  return new;
end
$f$;

alter function "bazaar"."trg_chats_bi"() owner to "app_bazaar_owner";

revoke all on function "bazaar"."trg_chats_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."bazaar__chats" for each row execute function "bazaar"."trg_chats_bi"();

create function "bazaar"."trg_chats_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."buyer" is distinct from old."buyer" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    if new."listing" is distinct from old."listing" or new."seller" is distinct from old."seller" then
      if new."listing" is not null then
    if app_builder.uid() is not null and not exists (select 1 from public."bazaar__listings" s where s."id" = new."listing" and (((s."status" in ('판매중', '예약중', '거래완료') and (not "bazaar"."blk_blocks_1"(app_builder.uid(), s."seller")))) or (s."seller" = app_builder.uid()) or (app_builder.has_role('bazaar', 'mod')))) then
      raise exception using errcode = 'P0001', message = 'source_not_readable';
    end if;
    new."seller" := "bazaar"."cpy_listings_1"(new."listing");
      else
        new."seller" := null;
      end if;
    end if;
    return new;
  end if;
  if old."seller" = app_builder.uid() then
    v_allowed := v_allowed operator(pg_catalog.||) array['done']::pg_catalog.text[];
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  if new."listing" is distinct from old."listing" then
    if new."listing" is not null then
    if app_builder.uid() is not null and not exists (select 1 from public."bazaar__listings" s where s."id" = new."listing" and (((s."status" in ('판매중', '예약중', '거래완료') and (not "bazaar"."blk_blocks_1"(app_builder.uid(), s."seller")))) or (s."seller" = app_builder.uid()) or (app_builder.has_role('bazaar', 'mod')))) then
      raise exception using errcode = 'P0001', message = 'source_not_readable';
    end if;
    new."seller" := "bazaar"."cpy_listings_1"(new."listing");
    else
      new."seller" := null;
    end if;
  end if;
  return new;
end
$f$;

alter function "bazaar"."trg_chats_bu"() owner to "app_bazaar_owner";

revoke all on function "bazaar"."trg_chats_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."bazaar__chats" for each row execute function "bazaar"."trg_chats_bu"();

create function "bazaar"."trg_messages_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."sender" is not null and new."sender" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."sender" := coalesce(new."sender", app_builder.uid());
  else
    new."sender" := app_builder.uid();
  end if;
  return new;
end
$f$;

alter function "bazaar"."trg_messages_bi"() owner to "app_bazaar_owner";

revoke all on function "bazaar"."trg_messages_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."bazaar__messages" for each row execute function "bazaar"."trg_messages_bi"();

create function "bazaar"."trg_messages_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."sender" is distinct from old."sender" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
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

alter function "bazaar"."trg_messages_bu"() owner to "app_bazaar_owner";

revoke all on function "bazaar"."trg_messages_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."bazaar__messages" for each row execute function "bazaar"."trg_messages_bu"();

create function "bazaar"."trg_ratings_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."rater" is not null and new."rater" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."rater" := coalesce(new."rater", app_builder.uid());
  else
    new."rater" := app_builder.uid();
  end if;
  if new."chat" is not null then
    if app_builder.uid() is not null and not exists (select 1 from public."bazaar__chats" s where s."id" = new."chat" and (((s."seller" = app_builder.uid() or s."buyer" = app_builder.uid())))) then
      raise exception using errcode = 'P0001', message = 'source_not_readable';
    end if;
    new."ratee" := "bazaar"."cpy_chats_2"(new."chat");
  else
    new."ratee" := null;
  end if;
  return new;
end
$f$;

alter function "bazaar"."trg_ratings_bi"() owner to "app_bazaar_owner";

revoke all on function "bazaar"."trg_ratings_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."bazaar__ratings" for each row execute function "bazaar"."trg_ratings_bi"();

create function "bazaar"."trg_ratings_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_bazaar_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."rater" is distinct from old."rater" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    if new."chat" is distinct from old."chat" or new."ratee" is distinct from old."ratee" then
      if new."chat" is not null then
    if app_builder.uid() is not null and not exists (select 1 from public."bazaar__chats" s where s."id" = new."chat" and (((s."seller" = app_builder.uid() or s."buyer" = app_builder.uid())))) then
      raise exception using errcode = 'P0001', message = 'source_not_readable';
    end if;
    new."ratee" := "bazaar"."cpy_chats_2"(new."chat");
      else
        new."ratee" := null;
      end if;
    end if;
    return new;
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  if new."chat" is distinct from old."chat" then
    if new."chat" is not null then
    if app_builder.uid() is not null and not exists (select 1 from public."bazaar__chats" s where s."id" = new."chat" and (((s."seller" = app_builder.uid() or s."buyer" = app_builder.uid())))) then
      raise exception using errcode = 'P0001', message = 'source_not_readable';
    end if;
    new."ratee" := "bazaar"."cpy_chats_2"(new."chat");
    else
      new."ratee" := null;
    end if;
  end if;
  return new;
end
$f$;

alter function "bazaar"."trg_ratings_bu"() owner to "app_bazaar_owner";

revoke all on function "bazaar"."trg_ratings_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."bazaar__ratings" for each row execute function "bazaar"."trg_ratings_bu"();

create policy "app_builder_wall" on public."bazaar__listings" as restrictive for all to authenticated using ((select app_builder.in_app('bazaar'))) with check ((select app_builder.in_app('bazaar')));

create policy "app_builder_serial_i" on public."bazaar__listings" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."bazaar__listings" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."bazaar__listings" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."bazaar__listings" as restrictive for select to public using ((select app_builder.app_open('bazaar')));

create policy "app_builder_frozen_i" on public."bazaar__listings" as restrictive for insert to public with check ((select app_builder.app_writable('bazaar')));

create policy "app_builder_frozen_u" on public."bazaar__listings" as restrictive for update to public using ((select app_builder.app_writable('bazaar'))) with check ((select app_builder.app_writable('bazaar')));

create policy "app_builder_frozen_d" on public."bazaar__listings" as restrictive for delete to public using ((select app_builder.app_writable('bazaar')));

create policy "listings_sel_1" on public."bazaar__listings" as permissive for select to authenticated using (("status" in ('판매중', '예약중', '거래완료') and (not "bazaar"."blk_blocks_1"((select app_builder.uid()), "seller"))));

create policy "listings_sel_2" on public."bazaar__listings" as permissive for select to authenticated using ("seller" = (select app_builder.uid()));

create policy "listings_ins_1" on public."bazaar__listings" as permissive for insert to authenticated with check ("seller" = (select app_builder.uid()));

create policy "listings_upd_1" on public."bazaar__listings" as permissive for update to authenticated using ("seller" = (select app_builder.uid())) with check ("seller" = (select app_builder.uid()));

create policy "listings_del_1" on public."bazaar__listings" as permissive for delete to authenticated using ("seller" = (select app_builder.uid()));

create policy "listings_sel_3" on public."bazaar__listings" as permissive for select to authenticated using ((select app_builder.has_role('bazaar', 'mod')));

create policy "listings_del_2" on public."bazaar__listings" as permissive for delete to authenticated using ((select app_builder.has_role('bazaar', 'mod')));

create policy "app_builder_wall" on public."bazaar__blocks" as restrictive for all to authenticated using ((select app_builder.in_app('bazaar'))) with check ((select app_builder.in_app('bazaar')));

create policy "app_builder_serial_i" on public."bazaar__blocks" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."bazaar__blocks" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."bazaar__blocks" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."bazaar__blocks" as restrictive for select to public using ((select app_builder.app_open('bazaar')));

create policy "app_builder_frozen_i" on public."bazaar__blocks" as restrictive for insert to public with check ((select app_builder.app_writable('bazaar')));

create policy "app_builder_frozen_u" on public."bazaar__blocks" as restrictive for update to public using ((select app_builder.app_writable('bazaar'))) with check ((select app_builder.app_writable('bazaar')));

create policy "app_builder_frozen_d" on public."bazaar__blocks" as restrictive for delete to public using ((select app_builder.app_writable('bazaar')));

create policy "blocks_sel_1" on public."bazaar__blocks" as permissive for select to authenticated using ("blocker" = (select app_builder.uid()));

create policy "blocks_ins_1" on public."bazaar__blocks" as permissive for insert to authenticated with check ("blocker" = (select app_builder.uid()));

create policy "blocks_del_1" on public."bazaar__blocks" as permissive for delete to authenticated using ("blocker" = (select app_builder.uid()));

create policy "app_builder_wall" on public."bazaar__chats" as restrictive for all to authenticated using ((select app_builder.in_app('bazaar'))) with check ((select app_builder.in_app('bazaar')));

create policy "app_builder_serial_i" on public."bazaar__chats" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."bazaar__chats" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."bazaar__chats" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."bazaar__chats" as restrictive for select to public using ((select app_builder.app_open('bazaar')));

create policy "app_builder_frozen_i" on public."bazaar__chats" as restrictive for insert to public with check ((select app_builder.app_writable('bazaar')));

create policy "app_builder_frozen_u" on public."bazaar__chats" as restrictive for update to public using ((select app_builder.app_writable('bazaar'))) with check ((select app_builder.app_writable('bazaar')));

create policy "app_builder_frozen_d" on public."bazaar__chats" as restrictive for delete to public using ((select app_builder.app_writable('bazaar')));

create policy "chats_sel_1" on public."bazaar__chats" as permissive for select to authenticated using (("seller" = (select app_builder.uid()) or "buyer" = (select app_builder.uid())));

create policy "chats_ins_1" on public."bazaar__chats" as permissive for insert to authenticated with check (("buyer" = (select app_builder.uid()) and "done" = false and "bazaar"."chk_listings_1"("listing")));

create policy "chats_upd_1" on public."bazaar__chats" as permissive for update to authenticated using ("seller" = (select app_builder.uid())) with check ("seller" = (select app_builder.uid()));

create policy "app_builder_wall" on public."bazaar__messages" as restrictive for all to authenticated using ((select app_builder.in_app('bazaar'))) with check ((select app_builder.in_app('bazaar')));

create policy "app_builder_serial_i" on public."bazaar__messages" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."bazaar__messages" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."bazaar__messages" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."bazaar__messages" as restrictive for select to public using ((select app_builder.app_open('bazaar')));

create policy "app_builder_frozen_i" on public."bazaar__messages" as restrictive for insert to public with check ((select app_builder.app_writable('bazaar')));

create policy "app_builder_frozen_u" on public."bazaar__messages" as restrictive for update to public using ((select app_builder.app_writable('bazaar'))) with check ((select app_builder.app_writable('bazaar')));

create policy "app_builder_frozen_d" on public."bazaar__messages" as restrictive for delete to public using ((select app_builder.app_writable('bazaar')));

create policy "messages_sel_1" on public."bazaar__messages" as permissive for select to authenticated using ("bazaar"."chk_chats_2"("chat"));

create policy "messages_ins_1" on public."bazaar__messages" as permissive for insert to authenticated with check (("sender" = (select app_builder.uid()) and "bazaar"."chk_chats_2"("chat")));

create policy "app_builder_wall" on public."bazaar__ratings" as restrictive for all to authenticated using ((select app_builder.in_app('bazaar'))) with check ((select app_builder.in_app('bazaar')));

create policy "app_builder_serial_i" on public."bazaar__ratings" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."bazaar__ratings" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."bazaar__ratings" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."bazaar__ratings" as restrictive for select to public using ((select app_builder.app_open('bazaar')));

create policy "app_builder_frozen_i" on public."bazaar__ratings" as restrictive for insert to public with check ((select app_builder.app_writable('bazaar')));

create policy "app_builder_frozen_u" on public."bazaar__ratings" as restrictive for update to public using ((select app_builder.app_writable('bazaar'))) with check ((select app_builder.app_writable('bazaar')));

create policy "app_builder_frozen_d" on public."bazaar__ratings" as restrictive for delete to public using ((select app_builder.app_writable('bazaar')));

create policy "ratings_sel_1" on public."bazaar__ratings" as permissive for select to authenticated using ("bazaar"."chk_chats_2"("chat"));

create policy "ratings_ins_1" on public."bazaar__ratings" as permissive for insert to authenticated with check (("rater" = (select app_builder.uid()) and "bazaar"."chk_chats_3"("chat")));

create view public."bazaar__manner_score" with (security_invoker = true) as
select x."ratee" as "grp", pg_catalog.avg(x."score")::pg_catalog.numeric as "val"
  from public."bazaar__ratings" x where (true) and (true)
  group by 1;

alter view public."bazaar__manner_score" owner to "app_bazaar_owner";

revoke all on table public."bazaar__manner_score" from public, anon, authenticated, service_role;

grant select on table public."bazaar__manner_score" to authenticated;

select app_builder.set_expected('bazaar', 'proj-bazaar', '{"relations":["bazaar__blocks","bazaar__chats","bazaar__listings","bazaar__manner_score","bazaar__messages","bazaar__ratings","limit_log"],"policies":{"bazaar__listings":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","listings_sel_1","listings_sel_2","listings_ins_1","listings_upd_1","listings_del_1","listings_sel_3","listings_del_2"],"bazaar__blocks":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","blocks_sel_1","blocks_ins_1","blocks_del_1"],"bazaar__chats":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","chats_sel_1","chats_ins_1","chats_upd_1"],"bazaar__messages":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","messages_sel_1","messages_ins_1"],"bazaar__ratings":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","ratings_sel_1","ratings_ins_1"]},"triggers":{"bazaar__listings":["trg_bi","trg_lim","trg_bu"],"bazaar__blocks":["trg_bi","trg_bu"],"bazaar__chats":["trg_bi","trg_bu"],"bazaar__messages":["trg_bi","trg_bu"],"bazaar__ratings":["trg_bi","trg_bu"]},"functions":["bazaar.blk_blocks_1","bazaar.chk_chats_2","bazaar.chk_chats_3","bazaar.chk_listings_1","bazaar.cnt_listings_1","bazaar.cpy_chats_2","bazaar.cpy_listings_1","bazaar.rec_listings_1","bazaar.trg_blocks_bi","bazaar.trg_blocks_bu","bazaar.trg_chats_bi","bazaar.trg_chats_bu","bazaar.trg_listings_bi","bazaar.trg_listings_bu","bazaar.trg_listings_lim","bazaar.trg_messages_bi","bazaar.trg_messages_bu","bazaar.trg_ratings_bi","bazaar.trg_ratings_bu"]}'::pg_catalog.jsonb);

select app_builder.record_oids('bazaar', 'proj-bazaar');

revoke create on schema public from "app_bazaar_owner";

select app_builder.record_snapshot('bazaar', 'proj-bazaar');

commit;
