// LOCAL ONLY. Proves the v2 migration's undo file restores the catalogue exactly (security re-review N3):
// snapshot -> apply -> provision + compile + tear down one app -> undo -> snapshot -> diff (must be empty) -> apply again.
//   node scripts/shared-data-undo-check.js <spec json>
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { startHarness } = require('../apps-db/harness/harness');

const MIG = path.join(__dirname, '..', 'apps-db', 'migrations', '2026-12-07_app_data_v2.sql');
const UNDO = path.join(__dirname, '..', 'apps-db', 'migrations', '2026-12-07_app_data_v2.undo.sql');

const SNAPSHOT = `
select 'role ' || r.rolname || ' super=' || r.rolsuper || ' login=' || r.rolcanlogin || ' inherit=' || r.rolinherit || ' createrole=' || r.rolcreaterole || ' bypassrls=' || r.rolbypassrls as line from pg_roles r where r.rolname !~ '^pg_'
union all select 'setting ' || coalesce(r.rolname, '*') || ' db=' || s.setdatabase || ' ' || array_to_string(s.setconfig, ',') from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole
union all select 'member ' || pg_get_userbyid(m.roleid) || ' -> ' || pg_get_userbyid(m.member) || ' admin=' || m.admin_option || ' inherit=' || m.inherit_option || ' set=' || m.set_option from pg_auth_members m
union all select 'database ' || d.datname || ' acl=' || coalesce(d.datacl::text, '') from pg_database d where d.datname = current_database()
union all select 'schema ' || n.nspname || ' owner=' || pg_get_userbyid(n.nspowner) || ' acl=' || coalesce(n.nspacl::text, '') from pg_namespace n where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
union all select 'relation ' || n.nspname || '.' || c.relname || ' ' || c.relkind::text || ' acl=' || coalesce(c.relacl::text, '') from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
union all select 'function ' || p.oid::regprocedure::text || ' acl=' || coalesce(p.proacl::text, '') || ' md5=' || md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and p.prokind = 'f'
union all select 'default-acl ' || pg_get_userbyid(a.defaclrole) || ' ' || coalesce(n.nspname, '*') || ' ' || a.defaclobjtype::text || ' ' || a.defaclacl::text from pg_default_acl a left join pg_namespace n on n.oid = a.defaclnamespace
union all select 'policy ' || schemaname || '.' || tablename || ' ' || policyname from pg_policies
order by 1`;

async function main() {
  const h = await startHarness({});
  try {
    const su = new Client({ connectionString: h.superUrl });
    const admin = new Client({ connectionString: h.adminUrl });
    await su.connect();
    await admin.connect();
    // something that existed before the migration: an older private-per-user app
    await admin.query(require('../lib/db-rules').perUserTableExample('oldapp').replaceAll('oldapp__example', 'oldapp__notes'));
    const snap = async () => (await su.query(SNAPSHOT)).rows.map((r) => r.line);
    const before = await snap();
    await admin.query(fs.readFileSync(MIG, 'utf8'));
    const applied = await snap();
    console.log(`apply: ${applied.length - before.length} catalogue line(s) added`);
    // one app through its whole life on top of it
    await require('../lib/data-spec/action-validator').init();
    const { checkSpec } = require('../lib/shared-data/spec-writer');
    const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    spec.app = 'undo_app';
    const r = checkSpec(spec, { prefix: 'undo_app', projectId: 'undo-app' });
    if (!r.ok) throw new Error(`spec: ${JSON.stringify(r.errors.slice(0, 3))}`);
    await admin.query("set default_transaction_isolation = 'serializable'");
    await admin.query("select app_builder.provision_app('undo_app', 'undo-app', 'undo-app', null)");
    await require('../lib/data-spec/apply').applyCompiled(admin, r.compiled);
    await admin.query("select app_builder.issue_app_credential('undo_app')");
    await admin.query("select app_builder.teardown_app('undo_app')");
    console.log('one app provisioned, compiled, credentialed and torn down');
    await admin.query(fs.readFileSync(UNDO, 'utf8'));
    const after = await snap();
    const gone = before.filter((l) => !after.includes(l));
    const extra = after.filter((l) => !before.includes(l));
    console.log(`diff after undo: ${gone.length} missing, ${extra.length} extra`);
    [...gone.map((l) => `- ${l}`), ...extra.map((l) => `+ ${l}`)].slice(0, 40).forEach((l) => console.log(`  ${l}`));
    await admin.query(fs.readFileSync(MIG, 'utf8'));
    const again = await snap();
    const same = again.length === applied.length && again.every((l, i) => l === applied[i]);
    console.log(`apply again: ${same ? 'identical to the first apply' : 'DIFFERENT from the first apply'}`);
    console.log(gone.length === 0 && extra.length === 0 && same ? 'RESULT: PASS' : 'RESULT: FAIL');
    if (!(gone.length === 0 && extra.length === 0 && same)) process.exitCode = 1;
    await su.end();
    await admin.end();
  } finally {
    await h.stop();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
