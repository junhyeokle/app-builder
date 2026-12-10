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
const { applyCompiled } = require('./apply');

const MIGRATION = path.join(__dirname, '..', '..', 'apps-db', 'migrations', '2026-12-07_app_data_v2.sql');
const STANDIN = path.join(__dirname, '..', '..', 'apps-db', 'harness', 'supabase-standin.sql');
const DEDICATED_BASE = path.join(__dirname, '..', '..', 'apps-db', 'dedicated', 'base.sql');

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

  // what a connection set needs to act as one database (the platform database, or a dedicated app database)
  const dbMethods = ({ admin, su }) => ({
    // the pipeline's apply: script, stored-definition check of every action, commit
    apply: (compiled) => applyCompiled(admin, compiled),
    // runs SQL as the admin connection inside its own transaction; rolls back on error
    async runAdmin(sql) {
      try { await admin.query(sql); } catch (e) { await admin.query('rollback').catch(() => {}); throw e; }
    },
    async addUser(label, { email, confirmed = true, anonymous = false } = {}) {
      const id = crypto.randomUUID();
      await su.query(`insert into auth.users (id, email, email_confirmed_at, is_anonymous) values ($1, $2, $3, $4)`, [id, email || `${label}-${id.slice(0, 6)}@example.test`, confirmed ? new Date() : null, anonymous]);
      return id;
    },
    // one simulated API request that is ALWAYS rolled back (matrix cells must not change state)
    async asRolledBack(client, tokenClaims, fn) {
      const role = tokenClaims && tokenClaims.role === 'authenticated' ? 'authenticated' : 'anon';
      const jwt = JSON.stringify(tokenClaims || { role: 'anon' });
      const iso = await h.isolationOf(client, role);
      await client.query(iso ? `begin isolation level ${iso}` : 'begin');
      try {
        await client.query(`select set_config('role', $1, true), set_config('request.jwt.claims', $2, true)`, [role, jwt]);
        return await fn((text, values) => client.query(text, values));
      } finally {
        await client.query('rollback').catch(() => {});
      }
    },
    // one simulated request that commits
    request: (client, tokenClaims, fn) => h.request(client, tokenClaims, fn),
  });

  const env = {
    h, admin, su, api, connect, migrationSql,
    ...dbMethods({ admin, su }),
    stop: async () => { for (const c of clients) await c.end().catch(() => {}); await h.stop(); },
    applyMigration: () => env.runAdmin(migrationSql),
    // the project id is the platform's record of who owns the prefix; compile() needs it (S8)
    projectOf: (prefix) => `proj-${prefix}`,
    async provision(prefix, slug = prefix.replace(/_/g, '-'), creator = null) {
      await admin.query(`select app_builder.provision_app($1, $2, $3, $4)`, [prefix, slug, `proj-${prefix}`, creator]);
      // the per-hour new-member limit (N5) would make fixtures that enrol many actors at once fail; the tests of that limit set it back
      await admin.query(`select app_builder.admin_set_limits($1, null, null, 100000)`, [prefix]);
    },
    async rpc(uid, name, args, app) { try { return await h.rpc(api, claims(uid, app), name, args); } catch (e) { return { error: e.code || 'ERR', message: e.message }; } },
    // tokenApp: the app claim of the presented token (defaults to the app being joined; S3 tests pass another)
    async enrol(uid, prefix, code, tokenApp = prefix) { return env.rpc(uid, 'app_builder_enrol', { p_prefix: prefix, p_proof: code === undefined ? {} : { code } }, tokenApp); },
    // A second database in the same container, loaded with the Supabase stand-in and apps-db/dedicated/base.sql but NOT the platform
    // migration: what an app's own Supabase project looks like after the app was handed over (target "dedicated").
    async openDatabase(name) {
      if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('bad database name');
      await su.query(`create database "${name}" owner postgres`);
      const inDb = (url) => url.replace(/\/postgres$/, `/${name}`);
      const dsu = await connect(inDb(h.superUrl));
      // the stand-in's cluster-wide part (roles, passwords, the database owner) already exists: only the per-database objects are created
      const standin = fs.readFileSync(STANDIN, 'utf8').split('\n')
        .filter((line) => !/^\\set /.test(line) && !/^(create role|alter role|alter database)\b/.test(line) && !/^grant anon, authenticated, service_role to /.test(line)).join('\n');
      await dsu.query(standin);
      const dadmin = await connect(inDb(h.adminUrl));
      const dapi = await connect(inDb(h.authenticatorUrl));
      await dadmin.query(fs.readFileSync(DEDICATED_BASE, 'utf8'));
      return { h, admin: dadmin, su: dsu, api: dapi, connect, database: name, authenticatorUrl: inDb(h.authenticatorUrl), ...dbMethods({ admin: dadmin, su: dsu }),
        provision: async () => {},                                // a dedicated project has no registry to provision in
      };
    },
  };
  return env;
}

module.exports = { bootEnv, claims, compileFor, MIGRATION };
