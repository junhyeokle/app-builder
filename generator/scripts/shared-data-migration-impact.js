// LOCAL ONLY. What the v2 migration does to apps that already exist on B (the
// private-per-user pattern of lib/db-rules.js): a stand-in B gets such an app
// BEFORE the migration (tables + auth.uid() policies, created by "postgres" as
// freeform.js does), then the migration, then the old app's own access path -
// supabase-js with the user's session through real PostgREST - is exercised:
// own rows CRUD, another user's rows invisible, and concurrent writes under the
// new role default (SERIALIZABLE) to see what a client gets on a conflict.
//   node scripts/shared-data-migration-impact.js
const { createClient } = require('../../app-template/node_modules/@supabase/supabase-js');
const { startLocalStack } = require('../lib/shared-data/local-stack');
const { perUserTableExample } = require('../lib/db-rules');

const ok = (label, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); if (!cond) process.exitCode = 1; };

async function main() {
  const oldSql = `${perUserTableExample('oldapp').replace('__example', '__notes').replaceAll('public.oldapp__example', 'public.oldapp__notes')
    .replace('created_at timestamptz not null default now()', 'created_at timestamptz not null default now(),\n  body text not null default \'\',\n  counter int not null default 0')}`;
  const stack = await startLocalStack({ beforeMigration: async (admin) => { await admin.query(oldSql); } });
  try {
    const iso = await (async () => {
      const { Client } = require('pg');
      const c = new Client({ connectionString: stack.superUrl });
      await c.connect();
      const r = await c.query(`select r.rolname, coalesce((select c from unnest(s.setconfig) c where c like 'default_transaction_isolation%'), '(none)') iso
        from pg_roles r left join pg_db_role_setting s on s.setrole = r.oid where r.rolname in ('anon','authenticated') order by 1`);
      const temp = await c.query(`select has_database_privilege('authenticated', current_database(), 'TEMP') t`);
      await c.end();
      return { roles: r.rows.map((x) => `${x.rolname}: ${x.iso}`).join(', '), temp: temp.rows[0].t };
    })();
    console.log(`after the migration: ${iso.roles}; authenticated may create TEMP: ${iso.temp}`);
    const mk = () => createClient(stack.url, stack.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const u1 = mk();
    const u2 = mk();
    const s1 = await u1.auth.signUp({ email: `old1-${Date.now()}@example.com`, password: 'pw-123456-a' });
    const s2 = await u2.auth.signUp({ email: `old2-${Date.now()}@example.com`, password: 'pw-123456-b' });
    ok('two users signed up', !s1.error && !s2.error);
    const uid1 = s1.data.user.id;
    const ins = await u1.from('oldapp__notes').insert({ user_id: uid1, body: '메모' }).select().single();
    ok('old app: user 1 inserts own row', !ins.error, ins.error && ins.error.message);
    const id = ins.data && ins.data.id;
    const sel = await u1.from('oldapp__notes').select('*');
    ok('old app: user 1 reads own rows', !sel.error && sel.data.length === 1);
    const upd = await u1.from('oldapp__notes').update({ body: '고침' }).eq('id', id).select().single();
    ok('old app: user 1 updates own row', !upd.error && upd.data.body === '고침', upd.error && upd.error.message);
    const other = await u2.from('oldapp__notes').select('*');
    ok('old app: user 2 sees none of user 1\'s rows', !other.error && other.data.length === 0);
    const forge = await u2.from('oldapp__notes').insert({ user_id: uid1, body: 'x' });
    ok('old app: user 2 cannot insert as user 1', !!forge.error, forge.error && forge.error.code);

    // concurrency: 30 parallel read-modify-write updates of one row by its owner (SERIALIZABLE now)
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => u1.from('oldapp__notes').update({ body: `v${i}` }).eq('id', id).select()));
    const errs = results.filter((r) => r.error);
    const codes = [...new Set(errs.map((r) => r.error.code))];
    console.log(`concurrent single-row updates: ${results.length - errs.length} ok, ${errs.length} error(s)${codes.length ? ` codes=${codes.join(',')}` : ''}`);
    const inserts = await Promise.all(Array.from({ length: 30 }, (_, i) => u1.from('oldapp__notes').insert({ user_id: uid1, body: `n${i}` })));
    const ierrs = inserts.filter((r) => r.error);
    console.log(`concurrent inserts: ${inserts.length - ierrs.length} ok, ${ierrs.length} error(s)${ierrs.length ? ` codes=${[...new Set(ierrs.map((r) => r.error.code))].join(',')}` : ''}`);
    const del = await u1.from('oldapp__notes').delete().eq('id', id);
    ok('old app: user 1 deletes own row', !del.error);
  } finally {
    await stack.stop();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
