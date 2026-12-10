-- Undoes 2026-12-07_app_data_v2.sql completely (security re-review N3). Run as the same admin role ("postgres") that applied it,
-- after every app is torn down (select app_builder.teardown_app(app_prefix) from public.app_builder_apps). One transaction.
-- What the migration creates, and what this removes:
--   role app_builder_member (its settings, its grants to authenticator and to the applying role, USAGE on schema public)
--   schema app_builder (all its tables and functions, among them accounts, bind_account, admin_set_creator)
--   public.app_builder_apps / _app_users / _app_roles
--   the 13 roster functions public.app_builder_enrol, _leave, _grant_role, _revoke_role, _suspend, _unsuspend, _decide,
--   _remove_member, _forgive, _members, _reset_limits, _rotate_code, _join_attempts
-- The migration changes no setting or privilege of anon, authenticated, service_role or the database, so nothing else is reverted.
-- Proof: generator/scripts/shared-data-undo-check.js (apply -> undo -> catalogue diff against the snapshot taken before -> apply).
begin;
set local search_path = pg_catalog, pg_temp;

do $undo$
declare
  r pg_catalog.record;
begin
  if to_regclass('public.app_builder_apps') is not null and exists (select 1 from public.app_builder_apps) then
    raise exception 'apps are still provisioned: select app_builder.teardown_app(app_prefix) from public.app_builder_apps; first';
  end if;
  for r in select p.oid::pg_catalog.regprocedure::pg_catalog.text sig from pg_catalog.pg_proc p
            where p.pronamespace operator(pg_catalog.=) 'public'::pg_catalog.regnamespace
              and p.proname::pg_catalog.text operator(pg_catalog.=) any (array['app_builder_enrol', 'app_builder_leave', 'app_builder_grant_role',
                'app_builder_revoke_role', 'app_builder_suspend', 'app_builder_unsuspend', 'app_builder_decide', 'app_builder_remove_member',
                'app_builder_forgive', 'app_builder_members', 'app_builder_reset_limits', 'app_builder_rotate_code', 'app_builder_join_attempts'])
  loop
    execute pg_catalog.format('drop function %s', r.sig);
  end loop;
end;
$undo$;

drop schema if exists app_builder cascade;          -- its functions read the public tables below, so it goes first
drop table if exists public.app_builder_app_roles;
drop table if exists public.app_builder_app_users;
drop table if exists public.app_builder_apps;

do $role$
begin
  if exists (select 1 from pg_catalog.pg_roles r where r.rolname operator(pg_catalog.=) 'app_builder_member') then
    revoke usage on schema public from app_builder_member;   -- its only privilege left (app tables and roster functions are gone)
    revoke app_builder_member from authenticator;
    execute pg_catalog.format('revoke app_builder_member from %I', current_user);
    drop role app_builder_member;
  end if;
end;
$role$;

commit;
notify pgrst, 'reload config';
notify pgrst, 'reload schema';
