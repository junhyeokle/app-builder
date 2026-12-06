// Audit stage B: read-only catalog/count queries. No row contents, no writes.
// Usage: node db-readonly.js <repoRoot>
const path = require('path');
const repo = process.argv[2];
const gen = path.join(repo, 'generator');
require(path.join(gen, 'node_modules', 'dotenv')).config({ path: path.join(gen, '.env'), quiet: true });
const { Client } = require(path.join(gen, 'node_modules', 'pg'));

async function withDb(label, url, fn) {
  const c = new Client({ connectionString: url, statement_timeout: 15000 });
  await c.connect();
  try {
    await c.query('begin transaction read only');
    console.log(`\n################ ${label}`);
    await fn((sql, params) => c.query(sql, params).then((r) => r.rows));
  } finally {
    await c.query('rollback').catch(() => {});
    await c.end();
  }
}
const show = (title, rows) => {
  console.log(`\n== ${title} (${rows.length})`);
  for (const r of rows) console.log('  ' + JSON.stringify(r));
};

const common = async (q) => {
  show('session role', await q(`select current_user, session_user,
    (select rolsuper from pg_roles where rolname = current_user) as super,
    (select rolbypassrls from pg_roles where rolname = current_user) as bypassrls,
    current_setting('server_version') as pg`));
  show('privileges of this role on sensitive relations', await q(`select
    has_table_privilege(current_user, 'auth.users', 'select') as auth_users_select,
    has_schema_privilege(current_user, 'public', 'create') as public_create,
    has_schema_privilege(current_user, 'auth', 'usage') as auth_usage`));
  show('extensions', await q(`select extname from pg_extension order by 1`));
  show('auth.users count', await q(`select count(*)::int as users,
    count(*) filter (where email_confirmed_at is null)::int as unconfirmed from auth.users`));
  show('public tables: rls flag, policy count, live rows (estimate)', await q(`
    select c.relname as tbl, c.relrowsecurity as rls, c.relforcerowsecurity as force,
      (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies,
      coalesce(s.n_live_tup, 0)::int as est_rows
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    left join pg_stat_user_tables s on s.relid = c.oid
    where n.nspname = 'public' and c.relkind = 'r' order by 1`));
  show('public policies', await q(`select tablename as tbl, policyname as name, cmd, roles::text as roles,
      qual, with_check from pg_policies where schemaname = 'public' order by 1, 3, 2`));
  show('table grants to anon/authenticated (public schema)', await q(`
    select table_name as tbl, grantee, string_agg(privilege_type, ',' order by privilege_type) as privs
    from information_schema.role_table_grants
    where table_schema = 'public' and grantee in ('anon', 'authenticated') group by 1, 2 order by 1, 2`));
  show('functions in public', await q(`select p.proname, p.prosecdef as security_definer from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`));
};

(async () => {
  await withDb('PLATFORM project (A)', process.env.PLATFORM_DATABASE_URL, async (q) => {
    await common(q);
    show('platform_projects columns', await q(`select column_name, data_type, is_nullable, column_default
      from information_schema.columns where table_schema='public' and table_name='platform_projects' order by ordinal_position`));
    show('platform_projects by mode/status', await q(`select mode, status, count(*)::int as n,
      count(distinct user_id)::int as owners from platform_projects group by 1, 2 order by 1, 2`));
    show('platform_projects slugs (identifiers only)', await q(`select slug, mode, status,
      (apk_url is not null) as has_apk, (last_error is not null) as has_error, (spec is not null) as has_spec,
      jsonb_array_length(messages) as msgs, (progress_stage is not null) as stage_set,
      to_char(created_at, 'MM-DD') as created, to_char(updated_at, 'MM-DD HH24:MI') as updated
      from platform_projects order by created_at`));
    show('distinct owners', await q(`select count(distinct user_id)::int as owners from platform_projects`));
    show('constraints/indexes', await q(`select indexname from pg_indexes where schemaname='public' and tablename='platform_projects'`));
    show('triggers on platform_projects', await q(`select tgname from pg_trigger t join pg_class c on c.oid=t.tgrelid
      where c.relname='platform_projects' and not t.tgisinternal`));
  });
  await withDb('GENERATED-APPS project (B)', process.env.APPS_DATABASE_URL, async (q) => {
    await common(q);
    show('table prefixes', await q(`select split_part(c.relname, '__', 1) as prefix, count(*)::int as tables
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relkind='r' group by 1 order by 1`));
    show('columns per table', await q(`select table_name as tbl, string_agg(column_name || ':' || data_type, ', ' order by ordinal_position) as cols
      from information_schema.columns where table_schema='public' group by 1 order by 1`));
  });
})().catch((e) => {
  // Never print the connection string.
  console.error('DB_QUERY_FAILED:', String(e.message).replace(/postgres(ql)?:\/\/\S+/g, '<redacted-url>'));
  process.exit(1);
});
