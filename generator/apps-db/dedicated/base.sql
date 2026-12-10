-- The part of the platform a DEDICATED app project needs (design I-1: target "dedicated"). An app that went public lives in its own Supabase
-- project in the creator's account. Its users sign up in that project's own Auth, so there is no token app claim and no registry of apps, but
-- the JOIN RULE of the spec still holds (round 3, H2): signing up to the project is not joining the app. The project keeps a small roster of its
-- own (public.app_builder_app_members) with the same join methods as the shared database (anyone, invite_code, email_domain, approval), the same
-- refusals (anonymous sign-ins, unconfirmed addresses, banned accounts) and the creator's controls (suspend, unsuspend, remove = ban, forgive,
-- decide, members). What compiled policies, triggers and actions call is the same short list of app_builder.* names the shared database provides:
--
--   app_builder.uid()                     the caller (JWT sub)
--   app_builder.has_role(app, role)       a row in public.app_builder_app_roles (the app's own role table)
--   app_builder.in_app(app)               the wall: signed in, not anonymous, confirmed address, and a member under the join rule (not banned,
--                                         not suspended); compiled into a restrictive policy on every table, as in the shared database
--   app_builder.app_writable(app)         true (there is no write freeze in a project the creator owns)
--   app_builder.app_open(app)             true
--   app_builder.require(cond, code)       raises when cond is not true
--   app_builder.is_serializable()         true when the transaction runs SERIALIZABLE (the guards of compiled rules that depend on it refuse otherwise)
--
-- Not enforceable once the creator owns the project (the creator is the project's admin and can edit anything): the wall, the triggers and the
-- helpers can be changed or dropped by them. app_builder.verify_dedicated(app) reports every difference from what was applied, but only the
-- platform running it (through the Management API, after each apply and on a schedule) can make that a control; it is a detector, not a lock.
--
-- Applied once, by the project's admin role (postgres), before the first compiled script. Local harness only here; on a real project it goes
-- through the Management API. Idempotent.
begin;
create schema if not exists app_builder;
revoke all on schema app_builder from public;
grant usage on schema app_builder to public;

create table if not exists public.app_builder_app_roles (
  app_prefix pg_catalog.text not null check (app_prefix ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'),
  user_id pg_catalog.uuid not null references auth.users (id) on delete cascade,
  role pg_catalog.text not null check (role ~ '^[a-z][a-z0-9_]{0,30}$'),
  granted_at pg_catalog.timestamptz not null default pg_catalog.now(),
  primary key (app_prefix, user_id, role)
);
alter table public.app_builder_app_roles enable row level security;
revoke all on public.app_builder_app_roles from public, anon, authenticated, service_role;

create or replace function app_builder.claims() returns pg_catalog.jsonb
language sql stable set search_path = pg_catalog, pg_temp
return nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::pg_catalog.jsonb;

create or replace function app_builder.uid() returns pg_catalog.uuid
language sql stable set search_path = pg_catalog, pg_temp
return nullif(app_builder.claims() operator(pg_catalog.->>) 'sub', '')::pg_catalog.uuid;

create table if not exists public.app_builder_app_settings (
  app_prefix pg_catalog.text primary key check (app_prefix ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'),
  join_method pg_catalog.text not null check (join_method in ('anyone', 'invite_code', 'approval', 'email_domain')),
  join_config pg_catalog.jsonb not null default '{}'::pg_catalog.jsonb,
  creator pg_catalog.uuid references auth.users (id) on delete set null,
  code_hash pg_catalog.bytea,
  code_expires_at pg_catalog.timestamptz
);
create table if not exists public.app_builder_app_members (
  app_prefix pg_catalog.text not null references public.app_builder_app_settings (app_prefix) on delete cascade,
  user_id pg_catalog.uuid not null references auth.users (id) on delete cascade,
  status pg_catalog.text not null check (status in ('pending', 'active', 'suspended', 'banned')),
  changed_at pg_catalog.timestamptz not null default pg_catalog.now(),
  primary key (app_prefix, user_id)
);
create table if not exists public.app_builder_app_attempts (
  user_id pg_catalog.uuid not null,
  app_prefix pg_catalog.text not null,
  at pg_catalog.timestamptz not null default pg_catalog.clock_timestamp()
);
create index if not exists app_builder_app_attempts_idx on public.app_builder_app_attempts (user_id, app_prefix, at);
create table if not exists public.app_builder_app_snapshots (
  app_prefix pg_catalog.text primary key,
  snap pg_catalog.text[] not null,
  taken_at pg_catalog.timestamptz not null default pg_catalog.now()
);
alter table public.app_builder_app_settings enable row level security;
alter table public.app_builder_app_members enable row level security;
alter table public.app_builder_app_attempts enable row level security;
alter table public.app_builder_app_snapshots enable row level security;
revoke all on public.app_builder_app_settings, public.app_builder_app_members, public.app_builder_app_attempts, public.app_builder_app_snapshots
  from public, anon, authenticated, service_role;

-- True for anonymous sign-ins: the token claim, or the account itself (round 3, H2).
create or replace function app_builder.is_anonymous(p_uid pg_catalog.uuid) returns pg_catalog.bool
language sql stable security definer set search_path = pg_catalog, pg_temp
return coalesce((app_builder.claims() operator(pg_catalog.->>) 'is_anonymous') operator(pg_catalog.=) 'true', false)
    or coalesce((select x.is_anonymous from auth.users x where x.id operator(pg_catalog.=) p_uid), false);

-- The wall (H2): a signed-in, non-anonymous caller with a confirmed address who is a member under the app's join rule. "anyone" needs no roster
-- row, but a banned or suspended row still locks the account out.
create or replace function app_builder.in_app(p pg_catalog.text) returns pg_catalog.bool
language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select app_builder.uid() is not null
     and not app_builder.is_anonymous(app_builder.uid())
     and exists (select 1 from auth.users x where x.id operator(pg_catalog.=) app_builder.uid() and x.email_confirmed_at is not null)
     and exists (select 1 from public.app_builder_app_settings s where s.app_prefix operator(pg_catalog.=) p)
     and not exists (select 1 from public.app_builder_app_members m
                      where m.app_prefix operator(pg_catalog.=) p and m.user_id operator(pg_catalog.=) app_builder.uid()
                        and m.status operator(pg_catalog.<>) 'active')
     and ((select s.join_method from public.app_builder_app_settings s where s.app_prefix operator(pg_catalog.=) p) operator(pg_catalog.=) 'anyone'
          or exists (select 1 from public.app_builder_app_members m
                      where m.app_prefix operator(pg_catalog.=) p and m.user_id operator(pg_catalog.=) app_builder.uid() and m.status operator(pg_catalog.=) 'active'));
end;

create or replace function app_builder.has_role(p pg_catalog.text, r pg_catalog.text) returns pg_catalog.bool
language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select app_builder.in_app(p)
     and exists (select 1 from public.app_builder_app_roles x
                  where x.app_prefix operator(pg_catalog.=) p
                    and x.user_id operator(pg_catalog.=) app_builder.uid()
                    and x.role operator(pg_catalog.=) r);
end;

create or replace function app_builder.app_open(p pg_catalog.text) returns pg_catalog.bool
language sql immutable set search_path = pg_catalog, pg_temp
return true;

create or replace function app_builder.app_writable(p pg_catalog.text) returns pg_catalog.bool
language sql immutable set search_path = pg_catalog, pg_temp
return true;

-- R6: fail closed. Every rule that depends on SERIALIZABLE (action guards, limit triggers, commit-time invariant checks) asks this first and refuses
-- with 'not_serializable' (not a 40001, so PostgREST does not retry it) when the transaction runs at another level: a plain SET ROLE, service_role, the
-- platform admin connection or a creator's own SQL no longer slips past a race protection silently. Trusted platform paths open their transactions
-- as serializable (the pipeline sets default_transaction_isolation on its admin connection).
create or replace function app_builder.is_serializable() returns pg_catalog.bool
language sql stable set search_path = pg_catalog, pg_temp
return pg_catalog.current_setting('transaction_isolation') operator(pg_catalog.=) 'serializable';

create or replace function app_builder.require(cond pg_catalog.bool, code pg_catalog.text) returns void
language plpgsql stable set search_path = pg_catalog, pg_temp
as $fn$
begin
  if cond is not true then
    raise exception using errcode = 'P0001', message = pg_catalog.left(code, 60);
  end if;
end;
$fn$;

-- ---------------------------------------------------------------------------
-- The roster (round 3, H2 / M5). Admin functions are for the project's admin role (not callable by the API roles); the RPCs are for members.
-- ---------------------------------------------------------------------------
create or replace function app_builder.configure_dedicated(p pg_catalog.text, p_join pg_catalog.jsonb) returns void
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $fn$
begin
  insert into public.app_builder_app_settings (app_prefix, join_method, join_config)
  values (p, p_join operator(pg_catalog.->>) 'method', p_join operator(pg_catalog.-) 'method')
  on conflict (app_prefix) do update set join_method = excluded.join_method, join_config = excluded.join_config;
end;
$fn$;

create or replace function app_builder.admin_set_creator(p pg_catalog.text, p_user pg_catalog.uuid) returns void
language sql volatile security definer set search_path = pg_catalog, pg_temp
begin atomic
  update public.app_builder_app_settings set creator = p_user where app_prefix operator(pg_catalog.=) p;
end;

create or replace function app_builder.normalise_code(p_code pg_catalog.text) returns pg_catalog.text
language sql immutable set search_path = pg_catalog, pg_temp
return pg_catalog.upper(pg_catalog.regexp_replace(coalesce(p_code, ''), '[-[:space:]]', '', 'g'));

create or replace function app_builder.code_hash(p pg_catalog.text, p_code pg_catalog.text) returns pg_catalog.bytea
language sql immutable set search_path = pg_catalog, pg_temp
return pg_catalog.sha256(pg_catalog.convert_to(p operator(pg_catalog.||) ':' operator(pg_catalog.||) app_builder.normalise_code(p_code), 'UTF8'));

-- One code at a time (a new one replaces the old); 12 characters from 31 symbols, only the hash is kept.
create or replace function app_builder.issue_invite_code(p pg_catalog.text, p_expires_at pg_catalog.timestamptz default null) returns pg_catalog.text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $fn$
declare
  c_alphabet constant pg_catalog.text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_hex pg_catalog.text := pg_catalog.replace(pg_catalog.gen_random_uuid()::pg_catalog.text operator(pg_catalog.||) pg_catalog.gen_random_uuid()::pg_catalog.text, '-', '');
  v_code pg_catalog.text := '';
  v_i pg_catalog.int4;
begin
  if not exists (select 1 from public.app_builder_app_settings s where s.app_prefix operator(pg_catalog.=) p) then
    raise exception 'issue_invite_code: unknown app';
  end if;
  for v_i in 0 .. 11 loop
    v_code := v_code operator(pg_catalog.||) pg_catalog.substr(c_alphabet, 1 operator(pg_catalog.+) (pg_catalog.get_byte(pg_catalog.decode(pg_catalog.substr(v_hex, case when v_i < 6 then 1 operator(pg_catalog.+) 2 * v_i else 33 operator(pg_catalog.+) 2 * (v_i - 6) end, 2), 'hex'), 0) operator(pg_catalog.%) 31), 1);
  end loop;
  update public.app_builder_app_settings set code_hash = app_builder.code_hash(p, v_code), code_expires_at = p_expires_at where app_prefix operator(pg_catalog.=) p;
  return pg_catalog.substr(v_code, 1, 4) operator(pg_catalog.||) '-' operator(pg_catalog.||) pg_catalog.substr(v_code, 5, 4) operator(pg_catalog.||) '-' operator(pg_catalog.||) pg_catalog.substr(v_code, 9, 4);
end;
$fn$;

create or replace function public.app_builder_join(p_prefix pg_catalog.text, p_proof pg_catalog.jsonb default '{}'::pg_catalog.jsonb) returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '2s'
as $fn$
declare
  v_uid pg_catalog.uuid := app_builder.uid();
  v_set public.app_builder_app_settings%rowtype;
  v_status pg_catalog.text;
  v_proof pg_catalog.jsonb := coalesce(p_proof, '{}'::pg_catalog.jsonb);
  v_ok pg_catalog.bool := false;
  v_domain pg_catalog.text;
begin
  if v_uid is null then return pg_catalog.jsonb_build_object('ok', false, 'error', 'not_signed_in'); end if;
  if app_builder.is_anonymous(v_uid) then return pg_catalog.jsonb_build_object('ok', false, 'error', 'anonymous'); end if;
  if not exists (select 1 from auth.users x where x.id operator(pg_catalog.=) v_uid and x.email_confirmed_at is not null) then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'unconfirmed');
  end if;
  select * into v_set from public.app_builder_app_settings s where s.app_prefix operator(pg_catalog.=) p_prefix;
  if not found or pg_catalog.pg_column_size(v_proof) > 4096 then return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected'); end if;
  select m.status into v_status from public.app_builder_app_members m where m.app_prefix operator(pg_catalog.=) p_prefix and m.user_id operator(pg_catalog.=) v_uid;
  if v_status operator(pg_catalog.=) 'banned' then return pg_catalog.jsonb_build_object('ok', false, 'error', 'banned'); end if;
  if v_status operator(pg_catalog.=) 'suspended' then return pg_catalog.jsonb_build_object('ok', false, 'error', 'suspended'); end if;
  if v_status operator(pg_catalog.=) 'active' then return pg_catalog.jsonb_build_object('ok', true); end if;
  if v_status operator(pg_catalog.=) 'pending' then return pg_catalog.jsonb_build_object('ok', false, 'error', 'pending_approval'); end if;
  -- an account that keeps getting the proof wrong is slowed (5 wrong answers per 10 minutes, per account)
  if (select pg_catalog.count(*) from public.app_builder_app_attempts a
       where a.user_id operator(pg_catalog.=) v_uid and a.app_prefix operator(pg_catalog.=) p_prefix
         and a.at operator(pg_catalog.>) (pg_catalog.clock_timestamp() operator(pg_catalog.-) pg_catalog.make_interval(mins => 10))) >= 5 then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;
  if v_set.join_method operator(pg_catalog.=) 'approval' then
    -- N-G: the approval queue holds at most 100 requests per app (the shared database uses the same cap); a person already in it is not counted twice
    if (select pg_catalog.count(*) from public.app_builder_app_members m where m.app_prefix operator(pg_catalog.=) p_prefix and m.status operator(pg_catalog.=) 'pending') >= 100 then
      return pg_catalog.jsonb_build_object('ok', false, 'error', 'queue_full');
    end if;
    insert into public.app_builder_app_members (app_prefix, user_id, status) values (p_prefix, v_uid, 'pending') on conflict do nothing;
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'pending_approval');
  end if;
  if v_set.join_method operator(pg_catalog.=) 'anyone' then
    v_ok := true;
  elsif v_set.join_method operator(pg_catalog.=) 'invite_code' then
    v_ok := pg_catalog.jsonb_typeof(v_proof operator(pg_catalog.->) 'code') operator(pg_catalog.=) 'string'
            and v_set.code_hash is not null
            and (v_set.code_expires_at is null or v_set.code_expires_at > pg_catalog.now())
            and v_set.code_hash operator(pg_catalog.=) app_builder.code_hash(p_prefix, v_proof operator(pg_catalog.->>) 'code');
  elsif v_set.join_method operator(pg_catalog.=) 'email_domain' then
    select pg_catalog.split_part(pg_catalog.lower(x.email), '@', 2) into v_domain from auth.users x where x.id operator(pg_catalog.=) v_uid;
    v_ok := coalesce(v_domain, '') operator(pg_catalog.<>) '' and (v_set.join_config operator(pg_catalog.->) 'domains') operator(pg_catalog.?) v_domain;
  end if;
  if v_ok is not true then
    -- N-G: failed attempts older than 7 days are dropped (the log would otherwise grow by one row per wrong proof for ever)
    delete from public.app_builder_app_attempts a where a.at operator(pg_catalog.<) (pg_catalog.clock_timestamp() operator(pg_catalog.-) pg_catalog.make_interval(days => 7));
    insert into public.app_builder_app_attempts (user_id, app_prefix) values (v_uid, p_prefix);
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  insert into public.app_builder_app_members (app_prefix, user_id, status) values (p_prefix, v_uid, 'active') on conflict do nothing;
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

-- the creator's controls; every one refuses anybody else without saying why
create or replace function app_builder.is_creator(p pg_catalog.text) returns pg_catalog.bool
language sql stable security definer set search_path = pg_catalog, pg_temp
return exists (select 1 from public.app_builder_app_settings s where s.app_prefix operator(pg_catalog.=) p and s.creator operator(pg_catalog.=) app_builder.uid())
   and not app_builder.is_anonymous(app_builder.uid());

create or replace function app_builder.set_member_status(p pg_catalog.text, p_user pg_catalog.uuid, p_from pg_catalog.text[], p_to pg_catalog.text) returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $fn$
begin
  if (app_builder.is_creator(p)) is not true or p_user is null then return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected'); end if;
  if exists (select 1 from public.app_builder_app_settings s where s.app_prefix operator(pg_catalog.=) p and s.creator operator(pg_catalog.=) p_user) then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'creator_cannot_leave');
  end if;
  if p_to operator(pg_catalog.=) 'banned' then
    insert into public.app_builder_app_members (app_prefix, user_id, status) values (p, p_user, 'banned')
    on conflict (app_prefix, user_id) do update set status = 'banned', changed_at = pg_catalog.now();
    delete from public.app_builder_app_roles r where r.app_prefix operator(pg_catalog.=) p and r.user_id operator(pg_catalog.=) p_user;
    return pg_catalog.jsonb_build_object('ok', true, 'banned', true);
  end if;
  update public.app_builder_app_members set status = p_to, changed_at = pg_catalog.now()
   where app_prefix operator(pg_catalog.=) p and user_id operator(pg_catalog.=) p_user and status = any (p_from);
  return pg_catalog.jsonb_build_object('ok', found);
end;
$fn$;

create or replace function public.app_builder_suspend(p_prefix pg_catalog.text, p_user_id pg_catalog.uuid) returns pg_catalog.jsonb
language sql volatile security definer set search_path = pg_catalog, pg_temp
return app_builder.set_member_status(p_prefix, p_user_id, array['active'], 'suspended');
create or replace function public.app_builder_unsuspend(p_prefix pg_catalog.text, p_user_id pg_catalog.uuid) returns pg_catalog.jsonb
language sql volatile security definer set search_path = pg_catalog, pg_temp
return app_builder.set_member_status(p_prefix, p_user_id, array['suspended'], 'active');
create or replace function public.app_builder_remove_member(p_prefix pg_catalog.text, p_user_id pg_catalog.uuid) returns pg_catalog.jsonb
language sql volatile security definer set search_path = pg_catalog, pg_temp
return app_builder.set_member_status(p_prefix, p_user_id, array['active', 'suspended', 'pending'], 'banned');

create or replace function public.app_builder_forgive(p_prefix pg_catalog.text, p_user_id pg_catalog.uuid) returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $fn$
begin
  if (app_builder.is_creator(p_prefix)) is not true or p_user_id is null then return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected'); end if;
  delete from public.app_builder_app_members m where m.app_prefix operator(pg_catalog.=) p_prefix and m.user_id operator(pg_catalog.=) p_user_id and m.status operator(pg_catalog.=) 'banned';
  delete from public.app_builder_app_attempts a where a.app_prefix operator(pg_catalog.=) p_prefix and a.user_id operator(pg_catalog.=) p_user_id;
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

-- approval: the creator or a holder of the approver role; a banned or suspended account is never approved (L1)
create or replace function public.app_builder_decide(p_prefix pg_catalog.text, p_user_id pg_catalog.uuid, p_approve pg_catalog.bool) returns pg_catalog.jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $fn$
declare
  v_set public.app_builder_app_settings%rowtype;
begin
  select * into v_set from public.app_builder_app_settings s where s.app_prefix operator(pg_catalog.=) p_prefix;
  if not found or p_user_id is null or v_set.join_method operator(pg_catalog.<>) 'approval'
     or not (app_builder.is_creator(p_prefix) or app_builder.has_role(p_prefix, v_set.join_config operator(pg_catalog.->>) 'approverRole'))
     or not exists (select 1 from public.app_builder_app_members m where m.app_prefix operator(pg_catalog.=) p_prefix and m.user_id operator(pg_catalog.=) p_user_id and m.status operator(pg_catalog.=) 'pending') then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected');
  end if;
  if p_approve then
    update public.app_builder_app_members set status = 'active', changed_at = pg_catalog.now() where app_prefix operator(pg_catalog.=) p_prefix and user_id operator(pg_catalog.=) p_user_id and status operator(pg_catalog.=) 'pending';
  else
    delete from public.app_builder_app_members where app_prefix operator(pg_catalog.=) p_prefix and user_id operator(pg_catalog.=) p_user_id and status operator(pg_catalog.=) 'pending';
  end if;
  return pg_catalog.jsonb_build_object('ok', true);
end;
$fn$;

create or replace function public.app_builder_members(p_prefix pg_catalog.text) returns pg_catalog.jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $fn$
begin
  if (app_builder.is_creator(p_prefix)) is not true then return pg_catalog.jsonb_build_object('ok', false, 'error', 'rejected'); end if;
  return pg_catalog.jsonb_build_object('ok', true, 'members', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('user_id', m.user_id, 'status', m.status, 'since', m.changed_at))
    from public.app_builder_app_members m where m.app_prefix operator(pg_catalog.=) p_prefix), '[]'::pg_catalog.jsonb));
end;
$fn$;

-- ---------------------------------------------------------------------------
-- Content check after hand-over (M5): what the compiled script created is recorded at apply time (record_dedicated) and compared later
-- (verify_dedicated returns the differences; [] = unchanged). Run by the platform's admin connection, not by the API roles.
-- ---------------------------------------------------------------------------
create or replace function app_builder.snapshot_dedicated(p pg_catalog.text) returns pg_catalog.text[]
language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select coalesce(pg_catalog.array_agg(x.line order by x.line), array[]::pg_catalog.text[]) from (
    select 'table|' operator(pg_catalog.||) c.relname operator(pg_catalog.||) '|rls=' operator(pg_catalog.||) c.relrowsecurity::pg_catalog.text operator(pg_catalog.||) '|force=' operator(pg_catalog.||) c.relforcerowsecurity::pg_catalog.text
           operator(pg_catalog.||) '|owner=' operator(pg_catalog.||) pg_catalog.pg_get_userbyid(c.relowner) operator(pg_catalog.||) '|acl=' operator(pg_catalog.||) pg_catalog.md5(coalesce(c.relacl::pg_catalog.text, '')) as line
      from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid operator(pg_catalog.=) c.relnamespace
     where n.nspname operator(pg_catalog.=) 'public' and c.relkind in ('r', 'v') and pg_catalog.starts_with(c.relname, p operator(pg_catalog.||) '__')
    union all
    select 'policy|' operator(pg_catalog.||) c.relname operator(pg_catalog.||) '|' operator(pg_catalog.||) o.polname operator(pg_catalog.||) '|' operator(pg_catalog.||) o.polcmd::pg_catalog.text operator(pg_catalog.||) '|' operator(pg_catalog.||) o.polpermissive::pg_catalog.text
           operator(pg_catalog.||) '|' operator(pg_catalog.||) pg_catalog.md5(coalesce(pg_catalog.pg_get_expr(o.polqual, o.polrelid), '') operator(pg_catalog.||) '#' operator(pg_catalog.||) coalesce(pg_catalog.pg_get_expr(o.polwithcheck, o.polrelid), '') operator(pg_catalog.||) '#' operator(pg_catalog.||) o.polroles::pg_catalog.text)
      from pg_catalog.pg_policy o join pg_catalog.pg_class c on c.oid operator(pg_catalog.=) o.polrelid join pg_catalog.pg_namespace n on n.oid operator(pg_catalog.=) c.relnamespace
     where n.nspname operator(pg_catalog.=) 'public' and pg_catalog.starts_with(c.relname, p operator(pg_catalog.||) '__')
    union all
    select 'trigger|' operator(pg_catalog.||) c.relname operator(pg_catalog.||) '|' operator(pg_catalog.||) t.tgname operator(pg_catalog.||) '|' operator(pg_catalog.||) t.tgenabled::pg_catalog.text operator(pg_catalog.||) '|' operator(pg_catalog.||) pg_catalog.md5(pg_catalog.pg_get_triggerdef(t.oid))
      from pg_catalog.pg_trigger t join pg_catalog.pg_class c on c.oid operator(pg_catalog.=) t.tgrelid join pg_catalog.pg_namespace n on n.oid operator(pg_catalog.=) c.relnamespace
     where n.nspname operator(pg_catalog.=) 'public' and not t.tgisinternal and pg_catalog.starts_with(c.relname, p operator(pg_catalog.||) '__')
    union all
    select 'function|' operator(pg_catalog.||) n.nspname operator(pg_catalog.||) '.' operator(pg_catalog.||) f.proname operator(pg_catalog.||) '(' operator(pg_catalog.||) pg_catalog.pg_get_function_identity_arguments(f.oid) operator(pg_catalog.||) ')|owner=' operator(pg_catalog.||) pg_catalog.pg_get_userbyid(f.proowner)
           operator(pg_catalog.||) '|' operator(pg_catalog.||) pg_catalog.md5(pg_catalog.pg_get_functiondef(f.oid) operator(pg_catalog.||) coalesce(f.proacl::pg_catalog.text, ''))
      from pg_catalog.pg_proc f join pg_catalog.pg_namespace n on n.oid operator(pg_catalog.=) f.pronamespace
     where (n.nspname operator(pg_catalog.=) p) or (n.nspname operator(pg_catalog.=) 'public' and pg_catalog.starts_with(f.proname, p operator(pg_catalog.||) '__'))
  ) x;
end;

create or replace function app_builder.record_dedicated(p pg_catalog.text) returns void
language sql volatile security definer set search_path = pg_catalog, pg_temp
begin atomic
  insert into public.app_builder_app_snapshots (app_prefix, snap) values (p, app_builder.snapshot_dedicated(p))
  on conflict (app_prefix) do update set snap = excluded.snap, taken_at = pg_catalog.now();
end;

create or replace function app_builder.verify_dedicated(p pg_catalog.text) returns pg_catalog.jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp
begin atomic
  select coalesce(pg_catalog.jsonb_agg(d.msg order by d.msg), '[]'::pg_catalog.jsonb) from (
    select 'missing or changed: ' operator(pg_catalog.||) w.l as msg
      from public.app_builder_app_snapshots s, pg_catalog.unnest(s.snap) as w(l)
     where s.app_prefix operator(pg_catalog.=) p and w.l <> all (app_builder.snapshot_dedicated(p))
    union all
    select 'unexpected or changed: ' operator(pg_catalog.||) h.l
      from pg_catalog.unnest(app_builder.snapshot_dedicated(p)) as h(l)
     where not exists (select 1 from public.app_builder_app_snapshots s where s.app_prefix operator(pg_catalog.=) p and h.l = any (s.snap))
    union all
    select 'never recorded'
     where not exists (select 1 from public.app_builder_app_snapshots s where s.app_prefix operator(pg_catalog.=) p)
    union all
    select 'isolation: ' operator(pg_catalog.||) iso.n operator(pg_catalog.||) ' does not run serializable (alter role ... set default_transaction_isolation)'
      from (values ('anon'), ('authenticated')) iso(n) where not exists (select 1 from pg_catalog.pg_db_role_setting d join pg_catalog.pg_roles x on x.oid operator(pg_catalog.=) d.setrole
                    where x.rolname operator(pg_catalog.=) iso.n and d.setdatabase in (0, (select db.oid from pg_catalog.pg_database db where db.datname operator(pg_catalog.=) pg_catalog.current_database()))
                      and 'default_transaction_isolation=serializable' operator(pg_catalog.=) any (coalesce(d.setconfig, array[]::pg_catalog.text[])))
  ) d;
end;

revoke all on function app_builder.claims(), app_builder.uid(), app_builder.in_app(pg_catalog.text), app_builder.has_role(pg_catalog.text, pg_catalog.text),
  app_builder.app_open(pg_catalog.text), app_builder.app_writable(pg_catalog.text), app_builder.require(pg_catalog.bool, pg_catalog.text),
  app_builder.is_serializable(), app_builder.is_anonymous(pg_catalog.uuid)
  from public, anon, authenticated, service_role;
grant execute on function app_builder.claims(), app_builder.uid(), app_builder.in_app(pg_catalog.text), app_builder.has_role(pg_catalog.text, pg_catalog.text),
  app_builder.app_open(pg_catalog.text), app_builder.app_writable(pg_catalog.text), app_builder.require(pg_catalog.bool, pg_catalog.text),
  app_builder.is_serializable(), app_builder.is_anonymous(pg_catalog.uuid) to public;
-- platform-only (the project's admin role): never granted to the API roles
revoke all on function app_builder.configure_dedicated(pg_catalog.text, pg_catalog.jsonb), app_builder.admin_set_creator(pg_catalog.text, pg_catalog.uuid),
  app_builder.normalise_code(pg_catalog.text), app_builder.code_hash(pg_catalog.text, pg_catalog.text), app_builder.issue_invite_code(pg_catalog.text, pg_catalog.timestamptz),
  app_builder.is_creator(pg_catalog.text), app_builder.set_member_status(pg_catalog.text, pg_catalog.uuid, pg_catalog.text[], pg_catalog.text),
  app_builder.snapshot_dedicated(pg_catalog.text), app_builder.record_dedicated(pg_catalog.text), app_builder.verify_dedicated(pg_catalog.text)
  from public, anon, authenticated, service_role;
-- member RPCs
revoke all on function public.app_builder_join(pg_catalog.text, pg_catalog.jsonb), public.app_builder_suspend(pg_catalog.text, pg_catalog.uuid),
  public.app_builder_unsuspend(pg_catalog.text, pg_catalog.uuid), public.app_builder_remove_member(pg_catalog.text, pg_catalog.uuid),
  public.app_builder_forgive(pg_catalog.text, pg_catalog.uuid), public.app_builder_decide(pg_catalog.text, pg_catalog.uuid, pg_catalog.bool),
  public.app_builder_members(pg_catalog.text) from public, anon, authenticated, service_role;
grant execute on function public.app_builder_join(pg_catalog.text, pg_catalog.jsonb), public.app_builder_suspend(pg_catalog.text, pg_catalog.uuid),
  public.app_builder_unsuspend(pg_catalog.text, pg_catalog.uuid), public.app_builder_remove_member(pg_catalog.text, pg_catalog.uuid),
  public.app_builder_forgive(pg_catalog.text, pg_catalog.uuid), public.app_builder_decide(pg_catalog.text, pg_catalog.uuid, pg_catalog.bool),
  public.app_builder_members(pg_catalog.text) to authenticated;
-- R5: the API roles run every request SERIALIZABLE. PostgREST applies the impersonated role's setting to its transaction and re-runs a transaction
-- that fails with 40001, so concurrent calls that read and then write cannot both win (no advisory locks any more). verify reports a role without it.
alter role anon set default_transaction_isolation = 'serializable';
alter role authenticated set default_transaction_isolation = 'serializable';
notify pgrst, 'reload config';
commit;
