// Round-3 attack probe (docs/research/heavy-test-2026-12-06/review-spec-3.md). Every check here is an ATTACK written without the compiler's own
// model of copies, limits, membership or races: it runs the attack against the real database and looks at what the attacker got. Each check
// failed on the code that was reviewed (the report lists which); none of them uses the matrix oracle.
// LOCAL ONLY (Docker postgres:17 harness, no .env, no model calls).
//   node scripts/data-spec-r3-probe.js
const { bootEnv, claims, compileFor } = require('../lib/data-spec/test-env');
const { init, validateActionBody } = require('../lib/data-spec/action-validator');
const { validateSpec } = require('../lib/data-spec/validate');
const { arcade } = require('../lib/data-spec/specs/arcade');
const { makeProbe } = require('../lib/data-spec/probe-util');

const { check, info, section, finish } = makeProbe();
const started = Date.now();
const line = (who, can, what, which, text, extra = {}) => ({ who, can, what, which, text, source: 'user', ...extra });
const tryq = (p) => p.then((r) => ({ ok: true, rows: r.rows, n: r.rowCount }), (e) => ({ ok: false, err: e.message }));

const { lockbox } = require('../lib/data-spec/specs/lockbox');

// L1: approval join with a moderator role
const approval = (app) => ({
  specVersion: 1, app, roles: [{ name: 'mod', label: 'mod', grantedBy: { code: true } }], join: { method: 'approval', approverRole: 'mod' },
  tables: [{ name: 'posts', label: 'p', owner: 'who', columns: [{ name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } }, { name: 'body', label: 'b', type: 'text', max: 100 }] }],
  access: [line('member', ['read', 'create'], 'posts', { all: true }, 'all read, create')],
});

(async () => {
  await init();
  const env = await bootEnv({ log: () => {} });
  try {
    await env.applyMigration();
    const R = (sql, args, c, tok) => tryq(env.request(c || env.api, tok, (q) => q(sql, args)));

    // ---------------------------------------------------------------- H1
    section('H1: a copied column must not read a row the writer may not read');
    {
      const creator = await env.addUser('creator');
      await env.provision('cpy', 'cpy', creator);
      await env.apply(compileFor(lockbox('cpy')));
      const a = await env.addUser('alice'); const b = await env.addUser('bob');
      await env.enrol(a, 'cpy'); await env.enrol(b, 'cpy');
      const s = await R(`insert into public."cpy__secrets" (pin) values ('ALICE-PIN-1234') returning id`, [], env.api, claims(a, 'cpy'));
      const own = await R(`insert into public."cpy__notes" (secret_id) values ($1) returning pin`, [s.rows[0].id], env.api, claims(a, 'cpy'));
      check(own.ok && own.rows[0].pin === 'ALICE-PIN-1234', 'H1: the owner of the secret still gets the copy for their own note', JSON.stringify(own.rows || own.err));
      const leak = await R(`insert into public."cpy__notes" (secret_id) values ($1) returning pin`, [s.rows[0].id], env.api, claims(b, 'cpy'));
      check(!leak.ok || (leak.rows[0] && leak.rows[0].pin !== 'ALICE-PIN-1234'), 'H1: Bob pointing a note at Alice\'s secret does not get her pin', JSON.stringify(leak.rows || leak.err));
      check(!leak.ok, 'H1: and the insert is refused, not stored with an empty copy', JSON.stringify(leak.rows || leak.err));
      const stored = (await env.admin.query(`select count(*)::int c from public."cpy__notes" where who = $1`, [b])).rows[0].c;
      check(stored === 0, 'H1: no note of Bob\'s exists afterwards', String(stored));
      // an update that re-points the note must not leak either
      const mine = await R(`insert into public."cpy__secrets" (pin) values ('BOB-OWN') returning id`, [], env.api, claims(b, 'cpy'));
      const n2 = await R(`insert into public."cpy__notes" (secret_id) values ($1) returning id`, [mine.rows[0].id], env.api, claims(b, 'cpy'));
      const re = await R(`update public."cpy__notes" set secret_id = $1 where id = $2 returning pin`, [s.rows[0].id, n2.rows && n2.rows[0].id], env.api, claims(b, 'cpy'));
      check(!re.ok || !re.rows.length || re.rows[0].pin !== 'ALICE-PIN-1234', 'H1: re-pointing an existing note at Alice\'s secret does not copy her pin either', JSON.stringify(re.rows || re.err));
      // dedicated: same
      const d = await env.openDatabase('r3_h1');
      await d.apply(compileFor(lockbox('dcpy'), { target: 'dedicated' }));
      const da = await d.addUser('a'); const db = await d.addUser('b');
      const dj = (u) => d.request(d.api, claims(u), (q) => q(`select public.app_builder_join('dcpy', '{}'::jsonb)`));
      await tryq(dj(da)); await tryq(dj(db));
      const ds = await tryq(d.request(d.api, claims(da), (q) => q(`insert into public."dcpy__secrets" (pin) values ('A-DED') returning id`)));
      const dl = await tryq(d.request(d.api, claims(db), (q) => q(`insert into public."dcpy__notes" (secret_id) values ($1) returning pin`, [ds.rows && ds.rows[0].id])));
      check(!dl.ok, 'H1 (dedicated): the same attack is refused', JSON.stringify(dl.rows || dl.err));
    }

    // ---------------------------------------------------------------- M1, M2, L3
    section('M1 / M2 / L3: limits cannot be bought back by deleting; check-then-act actions are serialised');
    {
      const creator = await env.addUser('creator2');
      await env.provision('arc', 'arc', creator);
      await env.apply(compileFor(arcade('arc')));
      const code = (await env.admin.query(`select app_builder.issue_invite_code('arc') c`)).rows[0].c;
      const p1 = await env.addUser('p1');
      await env.enrol(p1, 'arc', code);
      const tok = claims(p1, 'arc');
      const RP = (sql, args, c) => R(sql, args, c, tok);
      let created = 0;
      for (let i = 0; i < 12; i++) {
        const r = await RP(`insert into public."arc__scores" (points, level) values ($1, 1) returning id`, [1000 + i]);
        if (r.ok) created++;
        else await RP(`delete from public."arc__scores" where id = (select id from public."arc__scores" where player = $1 order by created_at limit 1)`, [p1]);
      }
      check(created <= 5, `M1: 12 attempts with a delete after each refusal create at most 5 scores in a day (limit 5), created ${created}`);
      let cyc = 0;
      for (let i = 0; i < 20; i++) {
        await RP(`delete from public."arc__scores" where id = (select id from public."arc__scores" where player = $1 order by created_at limit 1)`, [p1]);
        const r = await RP(`insert into public."arc__scores" (points, level) values (999999, 99)`, []);
        if (r.ok) cyc++;
      }
      check(cyc === 0, `M1: 20 delete-then-insert cycles after the limit was reached succeed 0 times (got ${cyc})`);
      const conns = [];
      for (let i = 0; i < 10; i++) conns.push(await env.connect(env.h.authenticatorUrl));
      await RP(`select public."arc__start_game"('p1')`, []);
      const results = await Promise.all(conns.map((c) => RP(`select public."arc__claim_bonus"()`, [], c)));
      const coins = Number((await env.admin.query(`select coins from public."arc__wallet" where player = $1`, [p1])).rows[0].coins);
      check(results.filter((r) => r.ok).length === 1 && coins === 10, `M2: 10 concurrent claim_bonus pay once (ok ${results.filter((r) => r.ok).length}, coins ${coins})`);
      const hr = await Promise.all(conns.map((c) => RP(`select public."arc__spend_heart"()`, [], c)));
      const w = (await env.admin.query(`select hearts_stored from public."arc__wallet" where player = $1`, [p1])).rows[0];
      const errs = [...new Set(hr.filter((r) => !r.ok).map((r) => r.err))];
      check(hr.filter((r) => r.ok).length === 5 && Number(w.hearts_stored) === 0 && errs.every((e) => /no_hearts/.test(e)),
        `L3: 10 concurrent spend_heart from 5 hearts: exactly 5 succeed, the rest say no_hearts, none is lost to another error (ok ${hr.filter((r) => r.ok).length}, hearts ${w.hearts_stored}, errors ${JSON.stringify(errs)})`);
      const co = await Promise.all(conns.map((c) => RP(`insert into public."arc__scores" (points, level) values (1, 1)`, [], c)));
      info('M1 control', `concurrent score inserts after the limit was reached: ${co.filter((r) => r.ok).length} accepted`);
    }

    // ---------------------------------------------------------------- M3
    section('M3: fake join keys do not get past the cost bound');
    {
      const T = 'public.ax__scores';
      const refused = {
        self_eq_cross4: `begin atomic select count(*) from ${T} a, ${T} b, ${T} c, ${T} d where a.id = a.id; end`,
        lowcard_join4: `begin atomic select count(*) from ${T} a join ${T} b on a.level = b.level join ${T} c on b.level = c.level join ${T} d on c.level = d.level; end`,
        nested_sublinks: `begin atomic select (select count(*) from ${T} a, ${T} b where a.id = a.id and exists (select 1 from ${T} c, ${T} d where c.id = c.id)); end`,
        rec_in_update_sublink: `begin atomic update ${T} set level = 1 where exists (with recursive r(n) as (select 1 union all select n+1 from r) select 1 from r); end`,
        rec_in_insert_cte: `begin atomic insert into ${T} (points, level) with recursive r(n) as (select 1) select n, n from r; end`,
      };
      for (const [k, body] of Object.entries(refused)) {
        let r;
        try { r = validateActionBody({ app: 'ax', tables: ['scores'], args: [], body, returns: undefined }); } catch (e) { r = { ok: false }; }
        check(r.ok !== true, `M3: refused: ${k}`);
      }
      const fine = {
        parent_join: `begin atomic select count(*) from ${T} a join public.ax__wallet w on w.id = a.id; end`,
        single_table: `begin atomic select count(*) from ${T} a where a.level > 1; end`,
      };
      for (const [k, body] of Object.entries(fine)) {
        let r;
        try { r = validateActionBody({ app: 'ax', tables: ['scores', 'wallet'], args: [], body, returns: undefined }); } catch (e) { r = { ok: false, errors: [{ code: e.message }] }; }
        check(r.ok === true, `M3: an honest query is still accepted: ${k}`, JSON.stringify(r.errors || ''));
      }
    }

    // ---------------------------------------------------------------- H2, M5
    section('H2 / M5: the dedicated project enforces the join rule, the roster and has a content check');
    {
      const d = await env.openDatabase('r3_h2');
      await d.apply(compileFor(arcade('darc'), { target: 'dedicated' }));
      const creator = await d.addUser('creator');
      await d.admin.query(`select app_builder.admin_set_creator('darc', $1)`, [creator]).catch((e) => info('admin_set_creator', e.message));
      const anonU = await d.addUser('anonu', { anonymous: true, confirmed: false });
      const unconf = await d.addUser('unconf', { confirmed: false });
      const outsider = await d.addUser('outsider');
      const insider = await d.addUser('insider');
      const tokOf = (u, extra = {}) => ({ role: 'authenticated', sub: u, aud: 'authenticated', ...extra });
      const D = (u, sql, args, extra) => tryq(d.request(d.api, tokOf(u, extra), (q) => q(sql, args)));
      const code = (await d.admin.query(`select app_builder.issue_invite_code('darc') c`).catch(() => ({ rows: [{ c: null }] }))).rows[0].c;
      for (const [who, u, extra] of [['anonymous', anonU, { is_anonymous: true }], ['unconfirmed', unconf, {}], ['signed-up outsider without the code', outsider, {}]]) {
        const st = await D(u, `select public."darc__start_game"('x')`, [], extra);
        const bn = await D(u, `select public."darc__claim_bonus"()`, [], extra);
        const rd = await D(u, `select count(*)::int c from public."darc__scores"`, [], extra);
        check(!st.ok && !bn.ok && (!rd.ok || rd.rows[0].c === 0), `H2: a ${who} cannot call actions or read the scoreboard of an invite-only app`, `${st.ok || st.err} / ${bn.ok || bn.err} / ${JSON.stringify(rd.rows || rd.err)}`);
      }
      const ja = await D(anonU, `select public.app_builder_join('darc', $1::jsonb)`, [JSON.stringify({ code })], { is_anonymous: true });
      check(ja.ok && ja.rows[0].app_builder_join && ja.rows[0].app_builder_join.ok === false, 'H2: an anonymous sign-in cannot join (answer ok:false)', JSON.stringify(ja.rows || ja.err));
      const ju = await D(unconf, `select public.app_builder_join('darc', $1::jsonb)`, [JSON.stringify({ code })]);
      check(ju.ok && ju.rows[0].app_builder_join && ju.rows[0].app_builder_join.ok === false, 'H2: an unconfirmed account cannot join', JSON.stringify(ju.rows || ju.err));
      const jw = await D(outsider, `select public.app_builder_join('darc', $1::jsonb)`, [JSON.stringify({ code: 'AAAA-AAAA-AAAA' })]);
      check(jw.ok && jw.rows[0].app_builder_join && jw.rows[0].app_builder_join.ok === false, 'H2: a wrong code does not join', JSON.stringify(jw.rows || jw.err));
      const jr = await D(insider, `select public.app_builder_join('darc', $1::jsonb)`, [JSON.stringify({ code })]);
      check(jr.ok && jr.rows[0].app_builder_join && jr.rows[0].app_builder_join.ok === true, 'H2: the right code joins', JSON.stringify(jr.rows || jr.err));
      const st2 = await D(insider, `select public."darc__start_game"('x')`, []);
      check(st2.ok, 'H2: after joining, the member can play', JSON.stringify(st2.rows || st2.err));
      // roster controls (M5)
      const sus = await D(creator, `select public.app_builder_suspend('darc', $1)`, [insider]);
      const st3 = await D(insider, `select public."darc__claim_bonus"()`, []);
      check(sus.ok && !st3.ok, 'M5: the creator suspends a member and the member is locked out at once', JSON.stringify(st3.rows || st3.err));
      const mine = await D(insider, `select public.app_builder_suspend('darc', $1)`, [creator]);
      check(!mine.ok || (mine.rows[0].app_builder_suspend && mine.rows[0].app_builder_suspend.ok === false), 'M5: a member cannot suspend anyone', JSON.stringify(mine.rows || mine.err));
      await D(creator, `select public.app_builder_unsuspend('darc', $1)`, [insider]);
      const st4 = await D(insider, `select public."darc__claim_bonus"()`, []);
      check(st4.ok, 'M5: unsuspend restores access', JSON.stringify(st4.rows || st4.err));
      await D(creator, `select public.app_builder_remove_member('darc', $1)`, [insider]);
      const st5 = await D(insider, `select public."darc__claim_bonus"()`, []);
      const rj = await D(insider, `select public.app_builder_join('darc', $1::jsonb)`, [JSON.stringify({ code })]);
      check(!st5.ok && rj.ok && rj.rows[0].app_builder_join.ok === false && rj.rows[0].app_builder_join.error === 'banned', 'M5: removing a member bans them: locked out, and the code does not bring them back', JSON.stringify(rj.rows || rj.err));
      await D(creator, `select public.app_builder_forgive('darc', $1)`, [insider]);
      const rj2 = await D(insider, `select public.app_builder_join('darc', $1::jsonb)`, [JSON.stringify({ code })]);
      check(rj2.ok && rj2.rows[0].app_builder_join.ok === true, 'M5: forgive lets them join again with the code', JSON.stringify(rj2.rows || rj2.err));
      // content check after hand-over
      const v0 = await tryq(d.admin.query(`select app_builder.verify_dedicated('darc') v`));
      check(v0.ok && v0.rows[0].v.length === 0, 'M5: verify_dedicated is clean right after apply', JSON.stringify(v0.rows || v0.err));
      await d.admin.query(`alter table public."darc__wallet" disable row level security`);
      const v1 = await tryq(d.admin.query(`select app_builder.verify_dedicated('darc') v`));
      check(v1.ok && v1.rows[0].v.length > 0, 'M5: verify_dedicated notices a table whose row level security was switched off', JSON.stringify(v1.rows || v1.err));
      await d.admin.query(`alter table public."darc__wallet" enable row level security`);
      await d.admin.query(`drop policy "wallet_ins_1" on public."darc__wallet"`);
      const v2 = await tryq(d.admin.query(`select app_builder.verify_dedicated('darc') v`));
      check(v2.ok && v2.rows[0].v.length > 0, 'M5: verify_dedicated notices a dropped policy', JSON.stringify(v2.rows || v2.err));
      // helpers: the owner-rights helpers do not hand out other people's data
      await d.admin.query(`insert into "darc".limit_log ("tbl", "owner", "at") values ('scores', $1, now())`, [creator]);
      const cnt = await D(insider, `select "darc".cnt_scores_1($1, now() - interval '1 day') c`, [creator]);
      check(!cnt.ok && /permission denied/.test(cnt.err), 'M5: a member cannot execute the counting helper at all (it would tell them about another person)', JSON.stringify(cnt.rows || cnt.err));
      const before = (await d.admin.query(`select count(*)::int c from "darc".limit_log`)).rows[0].c;
      const rec = await D(insider, `select "darc".rec_scores_1($1, now())`, [creator]);
      const after = (await d.admin.query(`select count(*)::int c from "darc".limit_log`)).rows[0].c;
      check(!rec.ok && after === before, 'M5: a member cannot execute the recording helper (cannot burn another person\'s limit)', `${before} -> ${after} ${rec.err || ''}`);
      const raw = await D(insider, `select count(*)::int c from "darc".limit_log`, []);
      check(!raw.ok, 'M5: the creation log itself is not readable by a member', JSON.stringify(raw.rows || raw.err));
    }

    // ---------------------------------------------------------------- L1, L2
    section('L1 / L2: a banned account cannot be approved; a few spare accounts cannot lock honest joiners out');
    {
      const creator = await env.addUser('creator3');
      await env.provision('appr', 'appr', creator);
      await env.apply(compileFor(approval('appr')));
      const mod = await env.addUser('mod'); const evil = await env.addUser('evil');
      await env.admin.query(`select app_builder.admin_set_status('appr', $1, 'active')`, [mod]).catch(() => {});
      await env.admin.query(`insert into public.app_builder_app_users (app_prefix, user_id, status, seat) values ('appr', $1, 'active', 'member') on conflict do nothing`, [mod]);
      await env.admin.query(`select app_builder.admin_grant_role('appr', $1, 'mod')`, [mod]);
      await env.admin.query(`insert into public.app_builder_app_users (app_prefix, user_id, status, seat) values ('appr', $1, 'active', 'member') on conflict do nothing`, [creator]);
      const req = await env.enrol(evil, 'appr');
      check(req && req.error === 'pending_approval', 'L1: the request is pending', JSON.stringify(req));
      await env.admin.query(`insert into app_builder.bans (app_prefix, user_id) values ('appr', $1) on conflict do nothing`, [evil]).catch((e) => info('ban insert', e.message));
      const dec = await env.rpc(mod, 'app_builder_decide', { p_prefix: 'appr', p_user_id: evil, p_approve: true }, 'appr');
      const inRoster = (await env.admin.query(`select count(*)::int c from public.app_builder_app_users where app_prefix = 'appr' and user_id = $1`, [evil])).rows[0].c;
      check(inRoster === 0, 'L1: approving a banned account does not put it on the roster', JSON.stringify(dec));

      // L2
      const c2 = await env.addUser('creator4');
      await env.provision('inv', 'inv', c2);
      await env.apply(compileFor(arcade('inv')));
      const goodCode = (await env.admin.query(`select app_builder.issue_invite_code('inv') c`)).rows[0].c;
      await env.admin.query(`select app_builder.admin_set_limits('inv', null, 50, 100000)`);
      for (let i = 0; i < 10; i++) {
        const u = await env.addUser(`grief${i}`);
        for (let j = 0; j < 5; j++) await env.enrol(u, 'inv', 'AAAA-BBBB-CCCC');
      }
      const honest = await env.addUser('honest');
      const hr = await env.enrol(honest, 'inv', goodCode);
      check(hr && hr.ok === true, 'L2: ten spare accounts failing five times each do not lock an honest joiner with the right code out', JSON.stringify(hr));
    }
  } catch (e) {
    console.error('SCRIPT ERROR', e);
    check(false, `script error: ${e.message}`);
  } finally {
    await env.stop();
    process.exitCode = finish(started);
  }
})();
