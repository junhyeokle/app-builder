// Puts a shared-data app into the shared apps database (B), the way the v2
// migration expects (apps-db/migrations/2026-12-07_app_data_v2.sql):
//   1. app_builder.provision_app(prefix, slug, projectId, NULL)   - no creator:
//      app accounts live in B, the creator's platform account in A; the owner
//      seat is bound later by the owner code (relay/core.js claimOwner ->
//      app_builder.admin_grant_role)
//   2. the compiled script (lib/data-spec/compile.js, target 'shared') through
//      applyCompiled, on a connection whose transactions run SERIALIZABLE
//   3. app_builder.issue_app_credential(prefix) - the per-app credential the
//      relay asks for; it is written into the app's env (it ships in the app
//      bundle: it identifies the app, the user's login is the secret part)
// A failure after step 1 tears the app down again (app_builder.teardown_app).
// Refuses to touch a prefix that is already provisioned (a regeneration would
// need a spec-diff migration, which is not built): the caller says so plainly.
const { Client } = require('pg');
const { applyCompiled } = require('../data-spec/apply');

class AlreadyProvisioned extends Error {
  constructor(prefix) { super(`app "${prefix}" already has shared data in the database; changing its data is not supported yet`); this.code = 'already_provisioned'; }
}

async function connect(url) {
  if (!url) throw new Error('APPS_DATABASE_URL is not set');
  const c = new Client({ connectionString: url });
  c.on('error', () => {});
  await c.connect();
  await c.query("set default_transaction_isolation = 'serializable'");
  return c;
}

async function migrationPresent(c) {
  const r = await c.query("select to_regprocedure('app_builder.provision_app(text,text,text,uuid)') is not null as ok");
  return r.rows[0].ok === true;
}

async function isProvisioned(c, prefix) {
  return (await c.query('select 1 from public.app_builder_apps where app_prefix = $1', [prefix])).rowCount > 0;
}

/** -> { credential } */
async function provisionAndApply({ databaseUrl, prefix, slug, projectId, compiled, log = () => {} }) {
  const c = await connect(databaseUrl);
  try {
    if (!(await migrationPresent(c))) throw new Error('the shared apps database does not have the app-data migration (2026-12-07_app_data_v2.sql) yet');
    if (await isProvisioned(c, prefix)) throw new AlreadyProvisioned(prefix);
    await c.query('select app_builder.provision_app($1, $2, $3, null)', [prefix, slug, projectId]);
    try {
      await applyCompiled(c, compiled);
      const credential = (await c.query('select app_builder.issue_app_credential($1) as s', [prefix])).rows[0].s;
      // PostgREST learns about the new tables (hosted Supabase also does this by its own DDL watch)
      await c.query("notify pgrst, 'reload schema'");
      log(`  shared data applied: ${compiled.tableNames.length} table(s) under ${prefix}__`);
      return { credential };
    } catch (err) {
      await c.query('rollback').catch(() => {});
      await c.query('select app_builder.teardown_app($1)', [prefix]).catch((e) => log(`  teardown after a failed apply also failed: ${e.message}`));
      throw err;
    }
  } finally {
    await c.end().catch(() => {});
  }
}

/** Removes the app's shared data (a generation that failed after the apply). */
async function teardown({ databaseUrl, prefix }) {
  const c = await connect(databaseUrl);
  try {
    if (await isProvisioned(c, prefix)) await c.query('select app_builder.teardown_app($1)', [prefix]);
  } finally {
    await c.end().catch(() => {});
  }
}

// ---- the creator's tools on the dashboard (platform-only connection; the platform has checked the creator first) ----------------

class NotProvisioned extends Error {
  constructor(prefix) { super(`app "${prefix}" has no shared data in the database`); this.code = 'not_provisioned'; }
}

// The registry row of THIS project's app, locked for the transaction; refuses a prefix that belongs to another project.
async function ownRow(c, { prefix, slug, projectId }) {
  const row = (await c.query('select app_slug, project_id from public.app_builder_apps where app_prefix = $1 for update', [prefix])).rows[0];
  if (!row) throw new NotProvisioned(prefix);
  if (row.app_slug !== slug || row.project_id !== projectId) throw Object.assign(new Error('the app belongs to another project'), { code: 'not_this_project' });
  return row;
}

async function inTx(databaseUrl, fn) {
  const c = await connect(databaseUrl);
  try {
    if (!(await migrationPresent(c))) throw Object.assign(new Error('the shared apps database does not have the app-data migration yet'), { code: 'no_migration' });
    await c.query('begin');
    try {
      const out = await fn(c);
      await c.query('commit');
      return out;
    } catch (err) {
      await c.query('rollback').catch(() => {});
      throw err;
    }
  } finally {
    await c.end().catch(() => {});
  }
}

/**
 * "사장님 자리 비우기": the app has no creator seat and nobody holds the owner role any more, so the owner code works again
 * (relay/core.js claimOwner refuses only while creator_id is set). The former owner stays an ordinary member; nothing else changes.
 */
const resetOwner = ({ databaseUrl, prefix, slug, projectId }) => inTx(databaseUrl, async (c) => {
  await ownRow(c, { prefix, slug, projectId });
  const roles = await c.query("delete from public.app_builder_app_roles where app_prefix = $1 and role = 'owner'", [prefix]);
  await c.query("update public.app_builder_app_users set seat = 'member' where app_prefix = $1 and seat = 'creator'", [prefix]);
  await c.query('update public.app_builder_apps set creator_id = null where app_prefix = $1', [prefix]);
  return { cleared: roles.rowCount > 0 };
});

/** The login method only (join_config.login, what the relay reads on every call): no table, row, member or role is touched. */
const setLogin = ({ databaseUrl, prefix, slug, projectId, login }) => inTx(databaseUrl, async (c) => {
  if (!['none', 'simple', 'email', 'id'].includes(login)) throw Object.assign(new Error('unknown login method'), { code: 'bad_login_method' });
  await ownRow(c, { prefix, slug, projectId });
  await c.query("update public.app_builder_apps set join_config = coalesce(join_config, '{}'::jsonb) || jsonb_build_object('login', $2::text) where app_prefix = $1", [prefix, login]);
  return { login };
});

/**
 * "데이터 다시 만들기": ONE transaction that drops this app's objects and data (app_builder.teardown_app: exact-name ownership
 * through app_builder.owns_name, the owner role, the app's own schema, and the registry's dry-run gate - the same checks a failed
 * generation's teardown uses), provisions the prefix again and applies the newly compiled spec. Kept: the app credential the
 * built app carries (so the app keeps working without a rebuild) and which accounts belong to this app (one account, one app).
 * Cleared: every row, member, role, invite code and the creator seat (the owner code works again). Any failure rolls all of it back.
 */
const reprovision = ({ databaseUrl, prefix, slug, projectId, compiled, log = () => {} }) => inTx(databaseUrl, async (c) => {
  if (compiled.app !== prefix) throw Object.assign(new Error('the compiled spec names another app'), { code: 'app_mismatch' });
  await ownRow(c, { prefix, slug, projectId });
  const cred = (await c.query('select secret_hash, issued_at from app_builder.app_credentials where app_prefix = $1', [prefix])).rows[0];
  const accounts = (await c.query('select user_id, created_at from app_builder.accounts where home_app = $1', [prefix])).rows;
  await c.query('select app_builder.teardown_app($1)', [prefix]);
  await c.query('select app_builder.provision_app($1, $2, $3, null)', [prefix, slug, projectId]);
  if (cred) await c.query('insert into app_builder.app_credentials (app_prefix, secret_hash, issued_at) values ($1, $2, $3)', [prefix, cred.secret_hash, cred.issued_at]);
  for (const a of accounts) await c.query('insert into app_builder.accounts (user_id, home_app, created_at) values ($1, $2, $3) on conflict (user_id) do nothing', [a.user_id, prefix, a.created_at]);
  // the compiled script runs inside this transaction (its own BEGIN only warns); applyCompiled re-checks the stored actions and COMMITS
  await applyCompiled(c, compiled);
  await c.query("notify pgrst, 'reload schema'");
  log(`  shared data remade: ${compiled.tableNames.length} table(s) under ${prefix}__`);
  return { tables: compiled.tableNames, credentialKept: !!cred };
});

module.exports = { provisionAndApply, teardown, AlreadyProvisioned, NotProvisioned, isProvisioned, connect, resetOwner, setLogin, reprovision };
