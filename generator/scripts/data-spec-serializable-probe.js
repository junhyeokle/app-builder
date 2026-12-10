// Cost of SERIALIZABLE + commit-time invariants (round 5). LOCAL ONLY: Docker harness (throwaway zz-wall-* container), no hosted database,
// no model calls, no .env. The races themselves are attacked by scripts/data-spec-concurrency-probe.js; this script only measures.
//   node scripts/data-spec-serializable-probe.js [20|100|all]        env LOAD_SCALE=n multiplies the iterations
// Modes (the same compiled SQL; the switch is env.h.setIsolation, which the harness honours the way PostgREST does, verified against v12.2.12):
//   read committed   the API roles without the setting (what the platform would be without this round; there are no locks any more)
//   serializable     the shipped setting; for the cafe the commit-time invariant triggers are in place
//   ser, no inv      serializable with the cafe's invariant triggers dropped: isolates what the commit-time checks cost
// Load shapes:
//   20 users       every user fires requests back to back (no think time): the worst case a 20-seat trial app can see
//   100 members    100 enrolled members (the trial cap), a share of them active at once (ACTIVE = 10 and 25 members, i.e. 10% and 25%), each tapping
//                  every ~150 ms (a person acts every few seconds; the shorter gap makes the load heavier than real); everyone is active once, in waves
const { bootEnv, claims, compileFor } = require('../lib/data-spec/test-env');
const { init } = require('../lib/data-spec/action-validator');
const { cafe } = require('../lib/data-spec/specs/cafe');
const { bazaar } = require('../lib/data-spec/specs/bazaar');

const WHAT = process.argv[2] || 'all';
const SCALE = Number(process.env.LOAD_SCALE || 1);
const tryq = (p) => p.then((r) => ({ ok: true, rows: r.rows }), (e) => ({ ok: false, err: `${e.code || ''} ${e.message}`.slice(0, 110), code: e.code }));
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : 0; };
const out = (k, v) => console.log(`${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await init();
  const env = await bootEnv({ log: () => {} });
  const conns = [];
  let seq = 0;
  try {
    await env.applyMigration();
    for (let i = 0; i < 30; i++) conns.push(await env.connect(env.h.authenticatorUrl));
    const R = (c, tok, sql, args) => tryq(env.request(c, tok, (q) => q(sql, args)));
    const ownerSql = async (app, sql, args) => { await env.admin.query('begin'); try { await env.admin.query(`set local role "app_${app}_owner"`); const r = await env.admin.query(sql, args); await env.admin.query('commit'); return r; } catch (e) { await env.admin.query('rollback'); throw e; } };
    const MODES = { rc: null, ser: 'serializable', noinv: 'serializable' };

    // one measured run: build a fresh app, enrol `members`, run `drive`, report
    const run = async ({ name, mode, make, members, staff = 0, shape, drive, dropInvariants = false, code = false }) => {
      await env.h.setIsolation(MODES[mode]);
      const app = `m${++seq}`;
      await env.provision(app, app, await env.addUser(`c${app}`));
      await env.admin.query(`select app_builder.admin_set_limits($1, $2, null, 100000)`, [app, Math.max(members, 20)]);
      await env.apply(compileFor(make(app)));
      const invCode = code ? (await env.admin.query(`select app_builder.issue_invite_code($1) c`, [app])).rows[0].c : undefined;
      const us = [];
      for (let i = 0; i < members; i++) { const u = await env.addUser(`l${app}${i}`); await env.enrol(u, app, invCode); us.push(u); }
      for (const u of us.slice(0, staff)) await env.admin.query(`select app_builder.admin_grant_role($1, $2, 'staff')`, [app, u]);
      if (dropInvariants) {
        const trg = (await env.su.query(`select c.relname, t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname like 'trg\\_inv\\_%' and c.relname like $1`, [`${app}\\_\\_%`])).rows;
        for (const t of trg) await env.su.query(`drop trigger "${t.tgname}" on public."${t.relname}"`);
      }
      const ctx = await shape.setup(app, ownerSql);
      env.h.stats.retries = 0; env.h.stats.maxRetries = 0; env.h.stats.requests = 0; env.h.stats.gaveUp = 0;
      const lat = []; const errs = {}; let n = 0;
      const timed = async (c, tok, sql, args) => {
        const t0 = process.hrtime.bigint();
        const r = await R(c, tok, sql, args);
        lat.push(Number(process.hrtime.bigint() - t0) / 1e6); n++;
        if (!r.ok) errs[r.err.slice(0, 60)] = (errs[r.err.slice(0, 60)] || 0) + 1;
        return r;
      };
      const t0 = Date.now();
      await drive({ app, us, conns, timed, ctx, claims: (u) => claims(u, app), ownerSql });
      const secs = (Date.now() - t0) / 1000;
      const label = { rc: 'read committed', ser: 'serializable', noinv: 'serializable, invariant triggers dropped' }[mode];
      out(`${name} [${label}]`, { requests: n, seconds: +secs.toFixed(1), reqPerSec: +(n / secs).toFixed(1), medianMs: +pct(lat, 0.5).toFixed(1), p95Ms: +pct(lat, 0.95).toFixed(1), maxMs: +pct(lat, 1).toFixed(1),
        retries40001: env.h.stats.retries, retriedShare: `${(100 * env.h.stats.retries / Math.max(1, n + env.h.stats.retries)).toFixed(1)}%`, maxRetriesOneRequest: env.h.stats.maxRetries, gaveUp: env.h.stats.gaveUp, errors: errs });
      if (shape.after) out(`  ${name} state check`, await shape.after(app, ctx, us));
    };

    // ------------------------------------------------------------ shapes
    const cafeShape = {
      setup: async (app, ownerSql) => { await ownerSql(app, `insert into public."${app}__menu" (name, price) values ('latte', 5000), ('mocha', 5500), ('tea', 4000)`); return {}; },
      // a customer's visit: look at the menu, order two items, confirm, look at the orders
      customer: async ({ app, c, tok, timed, i, think, visits = 2 }) => {
        const menu = await timed(c, tok, `select id, name, price from public."${app}__menu"`, []);
        for (let k = 0; k < visits; k++) {
          const o = await timed(c, tok, `insert into public."${app}__orders" default values returning id`, []);
          if (!o.ok) continue;
          await sleep(think);
          for (let j = 0; j < 2; j++) { await timed(c, tok, `insert into public."${app}__order_items" (order_id, menu_id, qty) values ($1,$2,$3)`, [o.rows[0].id, menu.rows[(i + j) % menu.rows.length].id, 1 + j]); await sleep(think); }
          await timed(c, tok, `select public."${app}__confirm_order"($1)`, [o.rows[0].id]);
          await sleep(think);
          await timed(c, tok, `select id, status, total from public."${app}__orders"`, []);
        }
      },
      // staff: take confirmed orders through the status chain and stamp the picked-up ones
      staff: async ({ app, c, tok, timed, rounds, think }) => {
        for (let k = 0; k < rounds; k++) {
          const q = await timed(c, tok, `select id, status from public."${app}__orders" where status in ('확정','만드는중','준비완료') limit 3`, []);
          for (const o of q.rows || []) {
            const next = { '확정': '만드는중', '만드는중': '준비완료', '준비완료': '픽업' }[o.status];
            const up = await timed(c, tok, `update public."${app}__orders" set status = $2 where id = $1`, [o.id, next]);
            if (up.ok && next === '픽업') await timed(c, tok, `select public."${app}__add_stamp"($1)`, [o.id]);
          }
          await sleep(think);
        }
      },
      after: async (app) => (await env.admin.query(`select (select count(*) from public."${app}__orders")::int orders, (select count(*) from public."${app}__orders" o where o.total is not null and o.total <> (select coalesce(sum(qty * unit_price), 0) from public."${app}__order_items" i where i.order_id = o.id))::int totals_wrong`)).rows[0],
    };
    const drive20 = (shape, iterations) => async ({ app, us, conns: cs, timed, claims: cl }) => {
      await Promise.all(us.map((u, i) => (i < 2 ? shape.staff({ app, c: cs[i], tok: cl(u), timed, rounds: iterations * 2, think: 30 }) : shape.customer({ app, c: cs[i], tok: cl(u), timed, i, think: 0, visits: iterations }))));
    };
    // waves of `active` members at once; the staff (4) poll for the whole run
    const drive100 = (shape, active, think) => async ({ app, us, conns: cs, timed, claims: cl }) => {
      let done = false;
      const staffJobs = us.slice(0, 4).map((u, i) => (async () => { while (!done) await shape.staff({ app, c: cs[i], tok: cl(u), timed, rounds: 1, think: 100 }); })());
      const customers = us.slice(4);
      for (let w = 0; w < customers.length; w += active) {
        await Promise.all(customers.slice(w, w + active).map((u, k) => shape.customer({ app, c: cs[4 + k], tok: cl(u), timed, i: w + k, think })));
      }
      done = true;
      await Promise.all(staffJobs);
    };

    const bazaarShape = {
      setup: async () => ({}),
      user: async ({ app, c, tok, timed, i }) => {
        for (let k = 0; k < 8 * SCALE; k++) {
          await timed(c, tok, `select id, title, price, status from public."${app}__listings" order by created_at desc limit 20`, []);
          if (k < 2) await timed(c, tok, `insert into public."${app}__listings" (title, price) values ($1, $2)`, [`item ${i}-${k}`, 1000 + k]);
          const other = await timed(c, tok, `select id from public."${app}__listings" order by random() limit 1`, []);
          if (other.ok && other.rows.length) {
            const ch = await timed(c, tok, `insert into public."${app}__chats" (listing) values ($1) returning id`, [other.rows[0].id]);
            if (ch.ok) for (let m = 0; m < 2; m++) await timed(c, tok, `insert into public."${app}__messages" (chat, body) values ($1, 'hello')`, [ch.rows[0].id]);
          }
          await timed(c, tok, `select id, done from public."${app}__chats"`, []);
        }
      },
    };

    if (WHAT === '20' || WHAT === 'all') {
      console.log('\n=== 20 users, back to back (no think time) ===');
      for (const mode of ['rc', 'ser', 'noinv']) {
        await run({ name: 'cafe 20 users', mode, make: cafe, members: 20, staff: 2, shape: cafeShape, drive: drive20(cafeShape, 15 * SCALE), dropInvariants: mode === 'noinv' });
      }
      for (const mode of ['rc', 'ser']) {
        await run({ name: 'bazaar 20 users', mode, make: bazaar, members: 20, shape: bazaarShape, code: true,
          drive: async ({ app, us, conns: cs, timed, claims: cl }) => { await Promise.all(us.map((u, i) => bazaarShape.user({ app, c: cs[i], tok: cl(u), timed, i }))); } });
      }
    }
    if (WHAT === '100' || WHAT === 'all') {
      console.log('\n=== 100 members (the trial cap) ===');
      for (const active of [10, 25]) {
        for (const mode of ['rc', 'ser', 'noinv']) {
          await run({ name: `cafe 100 members, ${active} active at once (${active}%)`, mode, make: cafe, members: 100, staff: 4, shape: cafeShape, drive: drive100(cafeShape, active, 150), dropInvariants: mode === 'noinv' });
        }
      }
    }
  } catch (e) {
    console.error('SCRIPT ERROR', e);
    process.exitCode = 1;
  } finally {
    for (const c of conns) await c.end().catch(() => {});
    await env.stop();
  }
})();
