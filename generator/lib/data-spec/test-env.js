// Shared set-up for the two data-spec probes (scripts/app-data-regression.js,
// scripts/data-spec-probe.js). LOCAL ONLY: it starts the throwaway Docker
// postgres:17 harness (apps-db/harness), applies the v2 migration as the
// non-superuser admin, and gives helpers for users, enrolment, claims and
// rolled-back "API requests". Nothing here reads .env or touches a real
// database; the container is removed by env.stop() and on process exit.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');
const { startHarness } = require('../../apps-db/harness/harness');
const { compile } = require('./compile');

const MIGRATION = path.join(__dirname, '..', '..', 'apps-db', 'migrations', '2026-12-07_app_data_v2.sql');

// compile bound to the platform's provisioning record (what the pipeline will do): prefix and project id come from here, not from the spec
const compileFor = (spec, opts = {}) => compile(spec, { prefix: spec.app, projectId: `proj-${spec.app}`, ...opts });

const claims = (uid, app) => (uid ? { role: 'authenticated', sub: uid, aud: 'authenticated', ...(app ? { app } : {}) } : null);

async function bootEnv({ log = () => {} } = {}) {
  const h = await startHarness({ log });
  const clients = [];
  const connect = async (url) => { const c = new Client({ connectionString: url }); c.on('error', () => {}); await c.connect(); clients.push(c); return c; };
  const admin = await connect(h.adminUrl);
  const su = await connect(h.superUrl);
  const api = await connect(h.authenticatorUrl);                // one pooled PostgREST connection
  const migrationSql = fs.readFileSync(MIGRATION, 'utf8');

  const env = {
    h, admin, su, api, connect, migrationSql,
    stop: async () => { for (const c of clients) await c.end().catch(() => {}); await h.stop(); },
    applyMigration: () => env.runAdmin(migrationSql),
    // runs SQL as the admin connection inside its own transaction; rolls back on error
    async runAdmin(sql) {
      try { await admin.query(sql); } catch (e) { await admin.query('rollback').catch(() => {}); throw e; }
    },
    async addUser(label, { email, confirmed = true, anonymous = false } = {}) {
      const id = crypto.randomUUID();
      await su.query(`insert into auth.users (id, email, email_confirmed_at, is_anonymous) values ($1, $2, $3, $4)`, [id, email || `${label}-${id.slice(0, 6)}@example.test`, confirmed ? new Date() : null, anonymous]);
      return id;
    },
    // the project id is the platform's record of who owns the prefix; compile() needs it (S8)
    projectOf: (prefix) => `proj-${prefix}`,
    async provision(prefix, slug = prefix.replace(/_/g, '-'), creator = null) {
      await admin.query(`select app_builder.provision_app($1, $2, $3, $4)`, [prefix, slug, `proj-${prefix}`, creator]);
    },
    // one simulated API request that is ALWAYS rolled back (matrix cells must not change state)
    async asRolledBack(client, tokenClaims, fn) {
      const role = tokenClaims && tokenClaims.role === 'authenticated' ? 'authenticated' : 'anon';
      const jwt = JSON.stringify(tokenClaims || { role: 'anon' });
      await client.query('begin');
      try {
        await client.query(`select set_config('role', $1, true), set_config('request.jwt.claims', $2, true)`, [role, jwt]);
        return await fn((text, values) => client.query(text, values));
      } finally {
        await client.query('rollback').catch(() => {});
      }
    },
    // one simulated request that commits (enrolment RPCs etc.)
    request: (client, tokenClaims, fn) => h.request(client, tokenClaims, fn),
    async rpc(uid, name, args, app) { try { return await h.rpc(api, claims(uid, app), name, args); } catch (e) { return { error: e.code || 'ERR', message: e.message }; } },
    // tokenApp: the app claim of the presented token (defaults to the app being joined; S3 tests pass another)
    async enrol(uid, prefix, code, tokenApp = prefix) { return env.rpc(uid, 'app_builder_enrol', { p_prefix: prefix, p_proof: code === undefined ? {} : { code } }, tokenApp); },
  };
  return env;
}

module.exports = { bootEnv, claims, compileFor, MIGRATION };
