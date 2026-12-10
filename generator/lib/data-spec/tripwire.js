// Tripwire for review S6 (X5): "no SQL path reaches the API role" is a claim
// about what is EXPOSED, and it is only true while nothing new is exposed.
// This module inspects the catalogue of a database that has the v2 migration
// and the compiled apps, and returns findings; an empty list means the claim
// holds as configured. It is run by the probe, and is meant to be run in CI and
// against the real project (read-only queries) before every deploy.
//
// What counts as a path: a function an API role can EXECUTE that
//   - is in an exposed schema (PostgREST db-schemas) and is not one of the
//     known roster RPCs, or
//   - is written in a language other than sql / plpgsql, or
//   - runs dynamic SQL (plpgsql EXECUTE), wherever it lives, or
//   - is not owned by a platform role / app owner role (an unknown author).
// Everything the app_builder schema exposes to PUBLIC (identity helpers, wall
// functions) is listed explicitly; a new one makes the tripwire fail until it
// is reviewed and added here.
const { EXPOSED_SCHEMAS } = require('../../apps-db/harness/harness');

const ROSTER_RPCS = ['app_builder_decide', 'app_builder_enrol', 'app_builder_grant_role', 'app_builder_leave', 'app_builder_remove_member',
  'app_builder_forgive', 'app_builder_members', 'app_builder_reset_limits', 'app_builder_rotate_code', 'app_builder_join_attempts', 'app_builder_revoke_role', 'app_builder_suspend', 'app_builder_unsuspend'];
const PLATFORM_PUBLIC_HELPERS = ['app_builder.app', 'app_builder.app_open', 'app_builder.app_writable', 'app_builder.claims', 'app_builder.enqueue',
  'app_builder.has_role', 'app_builder.in_app', 'app_builder.owns_name', 'app_builder.require', 'app_builder.is_serializable', 'app_builder.uid'];

// ignoreSchemas: harness-only schemas (the probe passes supautils_sim, a stand-in of the old draft's tests that is not part of the design)
async function sqlPathTripwire(client, { exposedSchemas = EXPOSED_SCHEMAS, ignoreSchemas = [] } = {}) {
  const findings = [];
  const rows = (await client.query(`
    select n.nspname, p.proname, l.lanname, pg_get_userbyid(p.proowner) owner, p.prosrc,
           has_function_privilege('anon', p.oid, 'execute') anon_x, has_function_privilege('authenticated', p.oid, 'execute') auth_x,
           has_function_privilege('service_role', p.oid, 'execute') svc_x,
           (select count(*) from pg_depend d where d.objid = p.oid and d.deptype = 'e')::int ext
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
     where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_toast'
       and p.prokind in ('f', 'p')`)).rows;
  for (const f of rows) {
    if (ignoreSchemas.includes(f.nspname)) continue;
    if (f.ext > 0) continue;                                  // extension-owned: reviewed with the extension list on the real project
    const reachable = f.anon_x || f.auth_x || f.svc_x;
    if (!reachable) continue;
    const name = `${f.nspname}.${f.proname}`;
    const roles = [f.anon_x && 'anon', f.auth_x && 'authenticated', f.svc_x && 'service_role'].filter(Boolean).join('+');
    const exposed = exposedSchemas.includes(f.nspname);
    if (!['sql', 'plpgsql'].includes(f.lanname)) findings.push(`${name} (${roles}): language ${f.lanname}`);
    if (f.lanname === 'plpgsql' && /\bexecute\b/i.test(f.prosrc.replace(/--[^\n]*/g, '').replace(/'(?:[^']|'')*'/g, "''"))) findings.push(`${name} (${roles}): runs dynamic SQL (EXECUTE)`);
    if (exposed && !ROSTER_RPCS.includes(f.proname)) findings.push(`${name} (${roles}): an unknown function in an exposed schema`);
    if (f.nspname === 'app_builder' && !PLATFORM_PUBLIC_HELPERS.includes(name)) findings.push(`${name} (${roles}): an app_builder function that is not a reviewed helper is executable`);
    if (f.svc_x && f.nspname !== 'auth' && !PLATFORM_PUBLIC_HELPERS.includes(name)) findings.push(`${name}: service_role can execute it`);
    if (f.nspname !== 'app_builder' && !exposed && f.owner && !/^app_[a-z0-9_]+_owner$/.test(f.owner) && f.nspname !== 'auth') findings.push(`${name} (${roles}): owned by ${f.owner}, neither a platform nor an app role`);
  }
  // exposed schemas must be exactly the ones the design lists
  if (JSON.stringify([...exposedSchemas].sort()) !== JSON.stringify(['graphql_public', 'public'])) findings.push(`exposed schemas are ${exposedSchemas.join(',')}, expected public and graphql_public`);
  // API roles must not be able to create anything anywhere an app lives
  const create = (await client.query(`select r, has_schema_privilege(r, 'public', 'create') c, has_database_privilege(r, current_database(), 'temp') t
                                         from unnest(array['anon', 'authenticated', 'service_role']) r`)).rows;
  for (const r of create) {
    if (r.c) findings.push(`${r.r} can CREATE in schema public`);
    if (r.t) findings.push(`${r.r} has TEMP on the database`);
  }
  return findings;
}

module.exports = { sqlPathTripwire, ROSTER_RPCS, PLATFORM_PUBLIC_HELPERS };
