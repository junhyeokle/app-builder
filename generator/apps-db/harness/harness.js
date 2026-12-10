// Local test harness for the app wall: a throwaway postgres:17 container with
// the Supabase stand-in (supabase-standin.sql) loaded. Nothing here touches a
// real database: it never reads .env, and the container listens on
// 127.0.0.1 only, on a random port, under a random "zz-wall-" name, and is
// removed by stop() (and on process exit).
//
//   const h = await startHarness();
//   h.superUrl         superuser - used ONLY to build the stand-in
//   h.adminUrl         "postgres": non-superuser, CREATEROLE, BYPASSRLS
//   h.authenticatorUrl what PostgREST logs in as
//   h.roleUrl(role, password)
//   await h.request(client, claims, async (q) => ...)  one simulated API request
//   await h.rpc(client, claims, name, args)            one simulated RPC call
//   await h.stop()
//
// PostgREST emulation (see README.md for its limits): each request is one
// transaction on an authenticator connection that runs
//   set_config('role', <anon|authenticated>, true)
//   set_config('request.jwt.claims', <claims json>, true)
// before the query, like PostgREST does; RPCs are allowed only for functions
// in the exposed schemas (public, graphql_public) and are refused like
// PGRST106 otherwise.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { Client } = require('pg');

const IMAGE = 'postgres:17-alpine';
const EXPOSED_SCHEMAS = ['public', 'graphql_public'];

function docker(args, input) {
  const r = spawnSync('docker', args, { encoding: 'utf8', input, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`docker ${args[0]} failed: ${(r.stderr || r.stdout || '').trim().slice(0, 400)}`);
  return r.stdout.trim();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitReady(url, deadlineMs) {
  const end = Date.now() + deadlineMs;
  let lastErr = null;
  let streak = 0;
  // The image starts a temporary server for init, stops it, then starts the
  // real one; require a few consecutive successes to be past that restart.
  while (Date.now() < end) {
    const c = new Client({ connectionString: url });
    try {
      await c.connect();
      await c.query('select 1');
      await c.end();
      streak++;
      if (streak >= 3) return;
    } catch (err) {
      lastErr = err;
      streak = 0;
      try { await c.end(); } catch { /* ignore */ }
    }
    await sleep(300);
  }
  throw new Error(`database did not become ready: ${lastErr && lastErr.message}`);
}

async function startHarness({ log = () => {} } = {}) {
  const name = `zz-wall-${crypto.randomBytes(5).toString('hex')}`;
  const superPw = crypto.randomBytes(18).toString('hex');
  const adminPw = crypto.randomBytes(18).toString('hex');
  const authPw = crypto.randomBytes(18).toString('hex');
  docker([
    'run', '-d', '--rm', '--pull', 'never', '--name', name,
    '-e', `POSTGRES_PASSWORD=${superPw}`,
    '-e', 'POSTGRES_USER=supabase_admin',
    '-e', 'POSTGRES_DB=postgres',
    '-p', '127.0.0.1::5432',
    IMAGE,
  ]);
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8' });
  };
  const onExit = () => { if (!stopped) spawnSync('docker', ['rm', '-f', name]); };
  process.once('exit', onExit);
  process.once('SIGINT', () => { onExit(); process.exit(130); });

  try {
    const mapped = docker(['port', name, '5432/tcp']).split('\n')[0];
    const port = Number(mapped.split(':').pop());
    if (!/^127\.0\.0\.1:/.test(mapped)) throw new Error(`container port not bound to 127.0.0.1: ${mapped}`);
    const url = (user, pw) => `postgres://${encodeURIComponent(user)}:${encodeURIComponent(pw)}@127.0.0.1:${port}/postgres`;
    const superUrl = url('supabase_admin', superPw);
    await waitReady(superUrl, 60000);
    log(`container ${name} ready on 127.0.0.1:${port}`);

    const standin = fs.readFileSync(path.join(__dirname, 'supabase-standin.sql'), 'utf8');
    docker(['exec', '-i', name, 'psql', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'postgres', '-f', '-'], standin);
    const su = new Client({ connectionString: superUrl });
    await su.connect();
    await su.query(`select format('alter role postgres password %L', $1::text) q`, [adminPw]).then((r) => su.query(r.rows[0].q));
    await su.query(`select format('alter role authenticator password %L', $1::text) q`, [authPw]).then((r) => su.query(r.rows[0].q));
    await su.end();
    log('stand-in loaded');

    const harness = {
      name,
      port,
      superUrl,
      adminUrl: url('postgres', adminPw),
      authenticatorUrl: url('authenticator', authPw),
      roleUrl: (role, pw) => url(role, pw),
      stop,
      // Like PostgREST (verified against postgrest v12.2.12, see the round-5 isolation report): the isolation level comes from the impersonated
      // role's own setting (ALTER ROLE ... SET default_transaction_isolation, read from pg_db_role_setting, cached until setIsolation), and a
      // transaction that fails with 40001 (at a statement or at COMMIT) is run again. stats.retries / stats.maxRetries count the re-runs.
      stats: { requests: 0, retries: 0, maxRetries: 0, gaveUp: 0 },
      roleIsolation: {},
      async setIsolation(level) {
        const c = new Client({ connectionString: superUrl });
        await c.connect();
        try {
          for (const r of ['anon', 'authenticated']) {
            await c.query(level ? `alter role ${r} set default_transaction_isolation = '${level}'` : `alter role ${r} reset default_transaction_isolation`);
          }
        } finally { await c.end(); }
        harness.roleIsolation = {};
      },
      // the isolation level PostgREST would give a request of this role (its ALTER ROLE ... SET value; '' = the connection's default)
      async isolationOf(client, role) {
        if (harness.roleIsolation[role] === undefined) {
          const r = await client.query(`select (select split_part(c, '=', 2) from pg_catalog.pg_db_role_setting d, pg_catalog.unnest(d.setconfig) c where d.setrole = (select oid from pg_catalog.pg_roles where rolname = $1) and c like 'default_transaction_isolation=%' limit 1) as iso`, [role]);
          harness.roleIsolation[role] = r.rows[0].iso || '';
        }
        return harness.roleIsolation[role];
      },
      async request(client, claims, fn, { maxRetries = 200 } = {}) {
        const role = claims && claims.role === 'authenticated' ? 'authenticated' : 'anon';
        const jwt = claims ? JSON.stringify(claims) : JSON.stringify({ role: 'anon' });
        const iso = await harness.isolationOf(client, role);
        harness.stats.requests++;
        for (let attempt = 0; ; attempt++) {
          await client.query(iso ? `begin isolation level ${iso}` : 'begin');
          try {
            await client.query(`select set_config('role', $1, true), set_config('request.jwt.claims', $2, true)`, [role, jwt]);
            const out = await fn((text, values) => client.query(text, values));
            await client.query('commit');
            harness.stats.maxRetries = Math.max(harness.stats.maxRetries, attempt);
            return out;
          } catch (err) {
            await client.query('rollback').catch(() => {});
            if (err.code === '40001') {
              if (attempt >= maxRetries) { harness.stats.gaveUp++; throw err; }
              harness.stats.retries++;
              await new Promise((res) => setTimeout(res, Math.min(50, 1 + attempt)));
              continue;
            }
            throw err;
          }
        }
      },
      async rpc(client, claims, qualifiedName, args = {}) {
        const [schema, fname] = qualifiedName.includes('.') ? qualifiedName.split('.') : ['public', qualifiedName];
        if (!EXPOSED_SCHEMAS.includes(schema)) {
          const e = new Error(`The schema must be one of the following: ${EXPOSED_SCHEMAS.join(', ')}`);
          e.code = 'PGRST106';
          throw e;
        }
        if (!/^[a-z0-9_]+$/.test(fname)) throw new Error('bad function name');
        const keys = Object.keys(args);
        keys.forEach((k) => { if (!/^[a-z0-9_]+$/.test(k)) throw new Error('bad argument name'); });
        const sql = `select ${schema}.${fname}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
        return harness.request(client, claims, async (q) => (await q(sql, keys.map((k) => args[k]))).rows[0].r);
      },
    };
    return harness;
  } catch (err) {
    await stop();
    throw err;
  }
}

module.exports = { startHarness, EXPOSED_SCHEMAS };
