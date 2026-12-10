-- Compiled by generator/lib/data-spec from the spec of app "arcade" (target shared). Run once, by the platform admin connection,
-- after app_builder.provision_app('arcade', ...). Do not edit; change the spec and compile again.

begin;

set local search_path = pg_catalog, pg_temp;

set local standard_conforming_strings = on;

set local check_function_bodies = on;

select app_builder.assert_project('arcade', 'proj-arcade');

select app_builder.configure_app('arcade', 'proj-arcade', '{"method":"invite_code"}'::pg_catalog.jsonb, '[]'::pg_catalog.jsonb);

grant create on schema public to "app_arcade_owner";

create table "arcade".limit_log (
  "tbl" pg_catalog.text not null,
  "owner" pg_catalog.uuid not null,
  "at" pg_catalog.timestamptz not null
);

create index "limit_log_idx" on "arcade".limit_log ("tbl", "owner", "at");

alter table "arcade".limit_log owner to "app_arcade_owner";

revoke all on table "arcade".limit_log from public, anon, authenticated, service_role;

create table public."arcade__wallet" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "player" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "nickname" pg_catalog.text check (pg_catalog.char_length("nickname") <= 20),
  "coins" pg_catalog.int4 not null default 0,
  "hearts_stored" pg_catalog.int4 not null default 5,
  "hearts_at" pg_catalog.timestamptz check ("hearts_at" <> 'infinity'::pg_catalog.timestamptz and "hearts_at" <> '-infinity'::pg_catalog.timestamptz),
  "bonus_at" pg_catalog.timestamptz check ("bonus_at" <> 'infinity'::pg_catalog.timestamptz and "bonus_at" <> '-infinity'::pg_catalog.timestamptz),
  constraint "arcade__wallet_chk1" check (coalesce("coins" >= 0, false)),
  constraint "arcade__wallet_chk2" check (coalesce("hearts_stored" >= 0 and "hearts_stored" <= 5, false)),
  constraint "arcade__wallet_uq1" unique ("player")
);

alter table public."arcade__wallet" owner to "app_arcade_owner";

create table public."arcade__scores" (
  "id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid(),
  "created_at" pg_catalog.timestamptz not null default pg_catalog.now(),
  "player" pg_catalog.uuid not null references auth.users (id) on delete cascade,
  "points" pg_catalog.int4 not null,
  "level" pg_catalog.int4 not null,
  constraint "arcade__scores_chk1" check (coalesce("points" >= 0 and "points" <= 1000000, false)),
  constraint "arcade__scores_chk2" check (coalesce("level" >= 1 and "level" <= 99, false))
);

alter table public."arcade__scores" owner to "app_arcade_owner";

revoke all on table public."arcade__wallet" from public, anon, authenticated, service_role;

grant select, insert, update on table public."arcade__wallet" to authenticated;

alter table public."arcade__wallet" enable row level security;

revoke all on table public."arcade__scores" from public, anon, authenticated, service_role;

grant select, insert, delete on table public."arcade__scores" to authenticated;

alter table public."arcade__scores" enable row level security;

create function "arcade"."cnt_scores_1"(p_user pg_catalog.uuid, p_since pg_catalog.timestamptz) returns pg_catalog.int4 language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select pg_catalog.count(*)::pg_catalog.int4 from "arcade".limit_log x where x."tbl" = 'scores' and x."owner" = p_user and x."at" >= p_since;
end;

alter function "arcade"."cnt_scores_1"(pg_catalog.uuid, pg_catalog.timestamptz) owner to "app_arcade_owner";

revoke all on function "arcade"."cnt_scores_1"(pg_catalog.uuid, pg_catalog.timestamptz) from public, anon, authenticated, service_role;

create function "arcade"."rec_scores_1"(p_user pg_catalog.uuid, p_at pg_catalog.timestamptz) returns void language sql volatile security definer set search_path = pg_catalog, pg_temp
begin atomic
  insert into "arcade".limit_log ("tbl", "owner", "at") values ('scores', p_user, p_at);
end;

alter function "arcade"."rec_scores_1"(pg_catalog.uuid, pg_catalog.timestamptz) owner to "app_arcade_owner";

revoke all on function "arcade"."rec_scores_1"(pg_catalog.uuid, pg_catalog.timestamptz) from public, anon, authenticated, service_role;

create function "arcade"."trg_wallet_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_arcade_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_arcade_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."player" is not null and new."player" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."player" := coalesce(new."player", app_builder.uid());
  else
    new."player" := app_builder.uid();
  end if;
  if not (current_user operator(pg_catalog.=) 'app_arcade_owner'::pg_catalog.name) then
    new."coins" := 0;
  end if;
  if not (current_user operator(pg_catalog.=) 'app_arcade_owner'::pg_catalog.name) then
    new."hearts_stored" := 5;
  end if;
  if not (current_user operator(pg_catalog.=) 'app_arcade_owner'::pg_catalog.name) then
    new."hearts_at" := null;
  end if;
  if not (current_user operator(pg_catalog.=) 'app_arcade_owner'::pg_catalog.name) then
    new."bonus_at" := null;
  end if;
  return new;
end
$f$;

alter function "arcade"."trg_wallet_bi"() owner to "app_arcade_owner";

revoke all on function "arcade"."trg_wallet_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."arcade__wallet" for each row execute function "arcade"."trg_wallet_bi"();

create function "arcade"."trg_wallet_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_arcade_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."player" is distinct from old."player" then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    if app_builder.uid() is not null then
      new."created_at" := old."created_at";
    end if;
    return new;
  end if;
  if old."player" = app_builder.uid() then
    v_allowed := v_allowed operator(pg_catalog.||) array['nickname']::pg_catalog.text[];
  end if;
  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then
    raise exception using errcode = 'P0001', message = 'field_not_allowed';
  end if;
  return new;
end
$f$;

alter function "arcade"."trg_wallet_bu"() owner to "app_arcade_owner";

revoke all on function "arcade"."trg_wallet_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."arcade__wallet" for each row execute function "arcade"."trg_wallet_bu"();

create function "arcade"."trg_scores_bi"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
begin
  if not (current_user operator(pg_catalog.=) 'app_arcade_owner'::pg_catalog.name) or app_builder.uid() is not null then
    new."created_at" := pg_catalog.now();
  end if;
  if current_user operator(pg_catalog.=) 'app_arcade_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."player" is not null and new."player" is distinct from app_builder.uid() then
      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';
    end if;
    new."player" := coalesce(new."player", app_builder.uid());
  else
    new."player" := app_builder.uid();
  end if;
  return new;
end
$f$;

alter function "arcade"."trg_scores_bi"() owner to "app_arcade_owner";

revoke all on function "arcade"."trg_scores_bi"() from public, anon, authenticated, service_role;

create trigger "trg_bi" before insert on public."arcade__scores" for each row execute function "arcade"."trg_scores_bi"();

create function "arcade"."trg_scores_lim"() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $f$
begin
  if coalesce((true), true) then
    if not app_builder.is_serializable() then
      raise exception using errcode = 'P0001', message = 'not_serializable';
    end if;
    if "arcade"."cnt_scores_1"(coalesce(app_builder.uid(), new."player"), pg_catalog.now() operator(pg_catalog.-) pg_catalog.make_interval(days => 1)) >= 5 then
      raise exception using errcode = 'P0001', message = 'limit_reached';
    end if;
    perform "arcade"."rec_scores_1"(coalesce(app_builder.uid(), new."player"), case when app_builder.uid() is null then new."created_at" else pg_catalog.now() end);
  end if;
  return new;
end
$f$;

alter function "arcade"."trg_scores_lim"() owner to "app_arcade_owner";

revoke all on function "arcade"."trg_scores_lim"() from public, anon, authenticated, service_role;

create trigger "trg_lim" before insert on public."arcade__scores" for each row execute function "arcade"."trg_scores_lim"();

create function "arcade"."trg_scores_bu"() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $f$
declare
  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];
begin
  if current_user operator(pg_catalog.=) 'app_arcade_owner'::pg_catalog.name then
    if app_builder.uid() is not null and new."player" is distinct from old."player" then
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

alter function "arcade"."trg_scores_bu"() owner to "app_arcade_owner";

revoke all on function "arcade"."trg_scores_bu"() from public, anon, authenticated, service_role;

create trigger "trg_bu" before update on public."arcade__scores" for each row execute function "arcade"."trg_scores_bu"();

create policy "app_builder_wall" on public."arcade__wallet" as restrictive for all to authenticated using ((select app_builder.in_app('arcade'))) with check ((select app_builder.in_app('arcade')));

create policy "app_builder_serial_i" on public."arcade__wallet" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."arcade__wallet" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."arcade__wallet" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."arcade__wallet" as restrictive for select to public using ((select app_builder.app_open('arcade')));

create policy "app_builder_frozen_i" on public."arcade__wallet" as restrictive for insert to public with check ((select app_builder.app_writable('arcade')));

create policy "app_builder_frozen_u" on public."arcade__wallet" as restrictive for update to public using ((select app_builder.app_writable('arcade'))) with check ((select app_builder.app_writable('arcade')));

create policy "app_builder_frozen_d" on public."arcade__wallet" as restrictive for delete to public using ((select app_builder.app_writable('arcade')));

create policy "wallet_sel_1" on public."arcade__wallet" as permissive for select to authenticated using ("player" = (select app_builder.uid()));

create policy "wallet_ins_1" on public."arcade__wallet" as permissive for insert to authenticated with check ("player" = (select app_builder.uid()));

create policy "wallet_upd_1" on public."arcade__wallet" as permissive for update to authenticated using ("player" = (select app_builder.uid())) with check ("player" = (select app_builder.uid()));

create policy "app_builder_wall" on public."arcade__scores" as restrictive for all to authenticated using ((select app_builder.in_app('arcade'))) with check ((select app_builder.in_app('arcade')));

create policy "app_builder_serial_i" on public."arcade__scores" as restrictive for insert to public with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_u" on public."arcade__scores" as restrictive for update to public using ((select app_builder.is_serializable())) with check ((select app_builder.is_serializable()));

create policy "app_builder_serial_d" on public."arcade__scores" as restrictive for delete to public using ((select app_builder.is_serializable()));

create policy "app_builder_open" on public."arcade__scores" as restrictive for select to public using ((select app_builder.app_open('arcade')));

create policy "app_builder_frozen_i" on public."arcade__scores" as restrictive for insert to public with check ((select app_builder.app_writable('arcade')));

create policy "app_builder_frozen_u" on public."arcade__scores" as restrictive for update to public using ((select app_builder.app_writable('arcade'))) with check ((select app_builder.app_writable('arcade')));

create policy "app_builder_frozen_d" on public."arcade__scores" as restrictive for delete to public using ((select app_builder.app_writable('arcade')));

create policy "scores_sel_1" on public."arcade__scores" as permissive for select to authenticated using (true);

create policy "scores_ins_1" on public."arcade__scores" as permissive for insert to authenticated with check ("player" = (select app_builder.uid()));

create policy "scores_del_1" on public."arcade__scores" as permissive for delete to authenticated using ("player" = (select app_builder.uid()));

create view public."arcade__hearts_now" with (security_invoker = true) as
select x."id" as "id", x."player" as "grp",
  coalesce(least(5, x."hearts_stored" + greatest(0, pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.now() operator(pg_catalog.-) x."hearts_at") / 1800)::pg_catalog.int4)), x."hearts_stored")::pg_catalog.int4 as "val"
  from public."arcade__wallet" x where (true);

alter view public."arcade__hearts_now" owner to "app_arcade_owner";

revoke all on table public."arcade__hearts_now" from public, anon, authenticated, service_role;

grant select on table public."arcade__hearts_now" to authenticated;

create view public."arcade__best_score" with (security_invoker = true) as
select x."player" as "grp", pg_catalog.max(x."points")::pg_catalog.numeric as "val"
  from public."arcade__scores" x where (true) and (true)
  group by 1;

alter view public."arcade__best_score" owner to "app_arcade_owner";

revoke all on table public."arcade__best_score" from public, anon, authenticated, service_role;

grant select on table public."arcade__best_score" to authenticated;

create function public."arcade__start_game"(p_nickname pg_catalog.text) returns void language sql security definer set search_path = pg_catalog, pg_temp
begin atomic
  select pg_catalog.set_config('app_builder.action', 'start_game', true);
  select app_builder.require(app_builder.is_serializable(), 'not_serializable');
  select app_builder.require(app_builder.in_app('arcade') and app_builder.app_writable('arcade') and (true), 'not_allowed');

  insert into public.arcade__wallet (nickname, hearts_at) values (p_nickname, now()) on conflict (player) do nothing;
end;

alter function public."arcade__start_game"(text) owner to "app_arcade_owner";

revoke all on function public."arcade__start_game"(text) from public, anon, authenticated, service_role;

grant execute on function public."arcade__start_game"(text) to authenticated;

select app_builder.assert_function('arcade', 'public."arcade__start_game"(text)'::pg_catalog.regprocedure, array['app_builder.uid', 'app_builder.has_role', 'app_builder.in_app', 'app_builder.app_writable', 'app_builder.require', 'app_builder.is_serializable']::pg_catalog.text[]);

create function public."arcade__claim_bonus"() returns void language sql security definer set search_path = pg_catalog, pg_temp
begin atomic
  select pg_catalog.set_config('app_builder.action', 'claim_bonus', true);
  select app_builder.require(app_builder.is_serializable(), 'not_serializable');
  select app_builder.require(app_builder.in_app('arcade') and app_builder.app_writable('arcade') and (true), 'not_allowed');

  select app_builder.require(exists (select 1 from public.arcade__wallet w where w.player = app_builder.uid() and (w.bonus_at is null or extract(epoch from now() - w.bonus_at) >= 86400)), 'bonus_not_ready');
  update public.arcade__wallet set coins = coins + 10, bonus_at = now() where player = app_builder.uid();
end;

alter function public."arcade__claim_bonus"() owner to "app_arcade_owner";

revoke all on function public."arcade__claim_bonus"() from public, anon, authenticated, service_role;

grant execute on function public."arcade__claim_bonus"() to authenticated;

select app_builder.assert_function('arcade', 'public."arcade__claim_bonus"()'::pg_catalog.regprocedure, array['app_builder.uid', 'app_builder.has_role', 'app_builder.in_app', 'app_builder.app_writable', 'app_builder.require', 'app_builder.is_serializable']::pg_catalog.text[]);

create function public."arcade__spend_heart"() returns void language sql security definer set search_path = pg_catalog, pg_temp
begin atomic
  select pg_catalog.set_config('app_builder.action', 'spend_heart', true);
  select app_builder.require(app_builder.is_serializable(), 'not_serializable');
  select app_builder.require(app_builder.in_app('arcade') and app_builder.app_writable('arcade') and (true), 'not_allowed');

  select app_builder.require((select least(5, w.hearts_stored + greatest(0, coalesce(floor(extract(epoch from now() - w.hearts_at) / 1800), 0))) from public.arcade__wallet w where w.player = app_builder.uid()) >= 1, 'no_hearts');
  update public.arcade__wallet set hearts_stored = least(5, hearts_stored + greatest(0, coalesce(floor(extract(epoch from now() - hearts_at) / 1800), 0))::int) - 1, hearts_at = now() where player = app_builder.uid();
end;

alter function public."arcade__spend_heart"() owner to "app_arcade_owner";

revoke all on function public."arcade__spend_heart"() from public, anon, authenticated, service_role;

grant execute on function public."arcade__spend_heart"() to authenticated;

select app_builder.assert_function('arcade', 'public."arcade__spend_heart"()'::pg_catalog.regprocedure, array['app_builder.uid', 'app_builder.has_role', 'app_builder.in_app', 'app_builder.app_writable', 'app_builder.require', 'app_builder.is_serializable']::pg_catalog.text[]);

create function public."arcade__spend_coins"(p_cost pg_catalog.int4) returns void language sql security definer set search_path = pg_catalog, pg_temp
begin atomic
  select pg_catalog.set_config('app_builder.action', 'spend_coins', true);
  select app_builder.require(app_builder.is_serializable(), 'not_serializable');
  select app_builder.require(app_builder.in_app('arcade') and app_builder.app_writable('arcade') and (true), 'not_allowed');

  select app_builder.require(p_cost > 0, 'bad_cost');
  select app_builder.require(coalesce((select w.coins from public.arcade__wallet w where w.player = app_builder.uid()), 0) >= p_cost, 'not_enough_coins');
  update public.arcade__wallet set coins = coins - p_cost where player = app_builder.uid();
end;

alter function public."arcade__spend_coins"(int4) owner to "app_arcade_owner";

revoke all on function public."arcade__spend_coins"(int4) from public, anon, authenticated, service_role;

grant execute on function public."arcade__spend_coins"(int4) to authenticated;

select app_builder.assert_function('arcade', 'public."arcade__spend_coins"(int4)'::pg_catalog.regprocedure, array['app_builder.uid', 'app_builder.has_role', 'app_builder.in_app', 'app_builder.app_writable', 'app_builder.require', 'app_builder.is_serializable']::pg_catalog.text[]);

select app_builder.set_expected('arcade', 'proj-arcade', '{"relations":["arcade__best_score","arcade__hearts_now","arcade__scores","arcade__wallet","limit_log"],"policies":{"arcade__wallet":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","wallet_sel_1","wallet_ins_1","wallet_upd_1"],"arcade__scores":["app_builder_wall","app_builder_serial_i","app_builder_serial_u","app_builder_serial_d","app_builder_open","app_builder_frozen_i","app_builder_frozen_u","app_builder_frozen_d","scores_sel_1","scores_ins_1","scores_del_1"]},"triggers":{"arcade__wallet":["trg_bi","trg_bu"],"arcade__scores":["trg_bi","trg_lim","trg_bu"]},"functions":["arcade.cnt_scores_1","arcade.rec_scores_1","arcade.trg_scores_bi","arcade.trg_scores_bu","arcade.trg_scores_lim","arcade.trg_wallet_bi","arcade.trg_wallet_bu","public.arcade__claim_bonus","public.arcade__spend_coins","public.arcade__spend_heart","public.arcade__start_game"]}'::pg_catalog.jsonb);

select app_builder.record_oids('arcade', 'proj-arcade');

revoke create on schema public from "app_arcade_owner";

select app_builder.record_snapshot('arcade', 'proj-arcade');

commit;
