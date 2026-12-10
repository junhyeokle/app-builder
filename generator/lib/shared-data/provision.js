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

module.exports = { provisionAndApply, teardown, AlreadyProvisioned, isProvisioned, connect };
