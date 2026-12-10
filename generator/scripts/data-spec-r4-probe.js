// Round-4 attack probe (docs/research/heavy-test-2026-12-06/review-spec-4.md). Like the round-3 probe, every check is an attack run against the real
// database or the real validator; none of them uses the matrix oracle. Each check failed on commit f921d27 (the report lists which).
// LOCAL ONLY (Docker postgres:17 harness, no .env, no model calls).
//   node scripts/data-spec-r4-probe.js          (R4_SKIP_MUTANTS=1 skips the three same_oracle mutants, which take a few minutes)
const { bootEnv, claims, compileFor } = require('../lib/data-spec/test-env');
const { init, validateActionBody } = require('../lib/data-spec/action-validator');
const { validateSpec } = require('../lib/data-spec/validate');
const { cafe } = require('../lib/data-spec/specs/cafe');
const { arcade } = require('../lib/data-spec/specs/arcade');
const { bazaar } = require('../lib/data-spec/specs/bazaar');
const { ledger } = require('../lib/data-spec/specs/ledger');
const { makeProbe } = require('../lib/data-spec/probe-util');

const { check, info, section, finish } = makeProbe();
const started = Date.now();
const line = (who, can, what, which, text, extra = {}) => ({ who, can, what, which, text, source: 'user', ...extra });
const tryq = (p) => p.then((r) => ({ ok: true, rows: r.rows, n: r.rowCount }), (e) => ({ ok: false, err: e.message }));
const clone = (x) => JSON.parse(JSON.stringify(x));

// N-A: secrets readable by their owner only; notes copy the pin; an ELEVATED action that only inserts a note
const lockboxAction = (app, elevated) => ({
  specVersion: 1, app, roles: [], join: { method: 'anyone' },
  tables: [
    { name: 'secrets', label: 's', owner: 'who', columns: [
      { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } },
      { name: 'pin', label: 'p', type: 'text', max: 50 }] },
    { name: 'notes', label: 'n', owner: 'who', columns: [
      { name: 'who', label: 'w', type: 'user', required: true, serverSet: { kind: 'uid' } },
      { name: 'secret_id', label: 'r', type: 'ref', ref: { table: 'secrets', onDelete: 'cascade' } },
      { name: 'pin', label: 'p', type: 'text', max: 50, serverSet: { kind: 'copy', from: { table: 'secrets', via: 'secret_id', column: 'pin' } } }] },
  ],
  access: [
    line('member', ['read', 'create'], 'secrets', { own: true }, 'own secrets'),
    line('member', ['read', 'create'], 'notes', { own: true }, 'own notes'),
  ],
  actions: [
    { name: 'attach', who: ['member'], elevated, args: [{ name: 'p_secret', type: 'ref' }], text: 'make a note for a secret',
      body: `begin atomic\n  insert into public.${app}__notes (secret_id) values (p_secret);\nend` },
  ],
});

// N-B: a shared slot that one caller may take; the body reads, then writes, and no line of it names the caller
const slots = (app) => ({
  specVersion: 1, app, roles: [], join: { method: 'anyone' },
  tables: [{ name: 'slots', label: 's', columns: [
    { name: 'label', label: 'l', type: 'text', max: 20 },
    { name: 'taken', label: 't', type: 'bool', default: false, serverSet: { kind: 'action_only' } },
    { name: 'claims', label: 'c', type: 'int', default: 0, serverSet: { kind: 'action_only' } }] }],
  access: [line('member', ['read'], 'slots', { all: true }, 'everybody sees the slots')],
  actions: [
    { name: 'take_slot', who: ['member'], elevated: true, args: [{ name: 'p_slot', type: 'ref' }], text: 'take a free slot',
      body: `begin atomic\n  select app_builder.require(exists (select 1 from public.${app}__slots s where s.id = p_slot and s.taken = false), 'taken');\n  update public.${app}__slots set taken = true, claims = claims + 1 where id = p_slot;\nend` },
  ],
});

// N-G: approval join in a dedicated project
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

    // ---------------------------------------------------------------- N-A
    section('N-A: an elevated action cannot copy a column from a row its caller may not read');
    for (const target of ['shared', 'dedicated']) {
      const app = target === 'shared' ? 'lbx' : 'dlbx';
      const spec = lockboxAction(app, true);
      const v = validateSpec(spec);
      check(v.ok, `N-A (${target}): the spec with the elevated attach action is valid`, JSON.stringify(v.errors));
      let run; let a; let b;
      if (target === 'shared') {
        await env.provision(app, app, await env.addUser('lc'));
        await env.apply(compileFor(spec));
        a = await env.addUser('alice'); b = await env.addUser('bob');
        await env.enrol(a, app); await env.enrol(b, app);
        run = (u, sql, args) => R(sql, args, env.api, claims(u, app));
      } else {
        const d = await env.openDatabase('r4_na');
        await d.apply(compileFor(spec, { target: 'dedicated' }));
        a = await d.addUser('alice'); b = await d.addUser('bob');
        for (const u of [a, b]) await tryq(d.request(d.api, claims(u), (q) => q(`select public.app_builder_join('${app}', '{}'::jsonb)`)));
        run = (u, sql, args) => tryq(d.request(d.api, claims(u), (q) => q(sql, args)));
        env.__d = d;
      }
      const s = await run(a, `insert into public."${app}__secrets" (pin) values ('ALICE-PIN-1234') returning id`, []);
      const own = await run(a, `select public."${app}__attach"($1)`, [s.rows[0].id]);
      const ownNote = await run(a, `select pin from public."${app}__notes"`, []);
      check(own.ok && ownNote.rows.length === 1 && ownNote.rows[0].pin === 'ALICE-PIN-1234', `N-A (${target}): Alice attaching a note to her own secret still gets the copy`, JSON.stringify(own.err || ownNote.rows));
      const leak = await run(b, `select public."${app}__attach"($1)`, [s.rows[0].id]);
      const bobNotes = await run(b, `select pin from public."${app}__notes"`, []);
      check(!leak.ok && bobNotes.rows.length === 0, `N-A (${target}): Bob calling attach(Alice's secret) is refused and leaves no note`, JSON.stringify(leak.err || bobNotes.rows));
      check(!bobNotes.rows.some((r) => r.pin === 'ALICE-PIN-1234'), `N-A (${target}): Bob can read nothing of Alice's pin`);
    }

    // ---------------------------------------------------------------- N-B
    section('N-B (round 5): no action takes a lock and the spec has no serialize key; the database (SERIALIZABLE roles) serialises racing calls');
    {
      const spec = slots('sl');
      check(spec.actions.every((a) => a.serialize === undefined), 'N-B: the spec has no serialize key');
      const v = validateSpec(spec);
      check(v.ok, 'N-B: the spec validates', JSON.stringify(v.errors));
      const withKey = clone(spec); withKey.actions[0].serialize = 'app';
      check(!validateSpec(withKey).ok && validateSpec(withKey).errors.some((e) => e.code === 'unknown_key'), 'N-B: a serialize key is refused (unknown key): the author has no say in how calls are ordered');
      const sql = compileFor(spec).sql + compileFor(cafe('cx')).sql + compileFor(arcade('ax')).sql;
      check(!/lock_actor|pg_advisory/.test(sql), 'N-B: no compiled script calls lock_actor or takes an advisory lock');
      await env.provision('sl', 'sl', await env.addUser('slc'));
      await env.apply(compileFor(spec));
      const users = [];
      for (let i = 0; i < 10; i++) { const u = await env.addUser(`slu${i}`); await env.enrol(u, 'sl'); users.push(u); }
      const slot = (await env.admin.query(`insert into public."sl__slots" (label) values ('only one') returning id`)).rows[0].id;
      const conns = [];
      for (let i = 0; i < 10; i++) conns.push(await env.connect(env.h.authenticatorUrl));
      const res = await Promise.all(users.map((u, i) => R(`select public."sl__take_slot"($1)`, [slot], conns[i], claims(u, 'sl'))));
      const claimsN = Number((await env.admin.query(`select claims from public."sl__slots" where id = $1`, [slot])).rows[0].claims);
      check(res.filter((r) => r.ok).length === 1 && claimsN === 1, `N-B: 10 different callers racing for one slot: exactly one wins (ok ${res.filter((r) => r.ok).length}, claims ${claimsN})`);
    }

    // ---------------------------------------------------------------- N-C
    section('N-C: every range item of a statement must be connected to the others by a key');
    {
      const M = 'public.bz__messages';
      const tables = ['messages', 'chats', 'listings', 'blocks', 'ratings'];
      const refColumns = ['chat', 'listing'];
      const body = (b) => `begin atomic ${b} end`;
      const refused = {
        cubic_one_key: `select count(*) from ${M} a, ${M} b, ${M} c, ${M} d where a.id = b.id;`,
        join_plus_unkeyed_comma: `select count(*) from ${M} a join ${M} b on a.id = b.id, ${M} c;`,
        update_from_two_one_key: `update ${M} set body = 'x' from ${M} b, ${M} c where ${M}.id = b.id;`,
        self_join_4way_ref_on: `select count(*) from ${M} a join ${M} b on a.chat = b.chat join ${M} c on b.chat = c.chat join ${M} d on c.chat = d.chat;`,
        self_join_4way_ref_where: `select count(*) from ${M} a, ${M} b, ${M} c, ${M} d where a.chat = b.chat and b.chat = c.chat and c.chat = d.chat;`,
        two_islands: `select count(*) from ${M} a, ${M} b, ${M} c, ${M} d where a.id = b.id and c.id = d.id;`,
        join_using: `select count(*) from ${M} a join ${M} b using (chat);`,
        ref_eq_ref_pair: `select count(*) from ${M} a join ${M} b on a.chat = b.chat;`,
      };
      for (const [k, b] of Object.entries(refused)) {
        let r; try { r = validateActionBody({ app: 'bz', tables, args: [], body: body(b), refColumns }); } catch (e) { r = { ok: false }; }
        check(r.ok !== true, `N-C: refused: ${k}`);
      }
      const accepted = {
        parent_join: `select count(*) from ${M} a join public.bz__chats c on c.id = a.chat;`,
        three_chain: `select count(*) from ${M} a join public.bz__chats c on c.id = a.chat join public.bz__listings l on l.id = c.listing;`,
        id_eq_id: `select count(*) from ${M} a join ${M} b on a.id = b.id;`,
        single: `select count(*) from ${M} a where a.chat is not null;`,
        update_from_keyed: `update ${M} set body = 'x' from public.bz__chats c where c.id = ${M}.chat;`,
      };
      for (const [k, b] of Object.entries(accepted)) {
        let r; try { r = validateActionBody({ app: 'bz', tables, args: [], body: body(b), refColumns }); } catch (e) { r = { ok: false, errors: [{ code: e.message }] }; }
        check(r.ok === true, `N-C: an honest query is still accepted: ${k}`, JSON.stringify(r.errors || ''));
      }
    }

    // ---------------------------------------------------------------- N-E
    section('N-E: a total stored by an action is computed after the rows it sums are closed');
    {
      const bad = clone(cafe('cb'));
      const ci = bad.actions.find((a) => a.name === 'confirm_order');
      ci.body = ci.body.replace(/, status = '확정'/, '');
      const bare = clone(bad); delete bare.invariants;                       // round 5: with the invariant declared the freeze is no longer needed (the database checks the total at commit)
      const v = validateSpec(bare);
      check(!v.ok && v.errors.some((e) => e.code === 'derived_value_not_frozen') && v.errors.some((e) => e.code === 'computed_value_needs_invariant'), 'N-E: without an invariant the validator refuses confirm_order when the item rule stays open after the total is stored (and asks for the invariant)', JSON.stringify((v.errors || []).map((e) => e.code)));
      check(validateSpec(bad).ok, 'N-E (round 5): the same open item rule is accepted once the total is a declared invariant');
      check(validateSpec(cafe('cg')).ok, 'N-E: the shipped cafe spec (confirm closes the item rule) validates');
      await env.provision('cf', 'cf', await env.addUser('cfc'));
      await env.apply(compileFor(cafe('cf')));
      const cust = await env.addUser('cust'); await env.enrol(cust, 'cf');
      const latte = (await env.admin.query(`insert into public."cf__menu" (name, price) values ('latte', 5000) returning id`)).rows[0].id;
      const T = claims(cust, 'cf');
      const o = await R(`insert into public."cf__orders" default values returning id`, [], env.api, T);
      const i1 = await R(`insert into public."cf__order_items" (order_id, menu_id, qty) values ($1, $2, 1)`, [o.rows[0].id, latte], env.api, T);
      const conf = await R(`select public."cf__confirm_order"($1) t`, [o.rows[0].id], env.api, T);
      check(i1.ok && conf.ok && Number(conf.rows[0].t) === 5000, 'N-E: one latte, confirm_order stores 5000', JSON.stringify(conf.rows || conf.err));
      const late = await R(`insert into public."cf__order_items" (order_id, menu_id, qty) values ($1, $2, 20)`, [o.rows[0].id, latte], env.api, T);
      const owed = Number((await env.admin.query(`select coalesce(sum(i.qty * i.unit_price), 0) s from public."cf__order_items" i where i.order_id = $1`, [o.rows[0].id])).rows[0].s);
      const total = Number((await env.admin.query(`select total from public."cf__orders" where id = $1`, [o.rows[0].id])).rows[0].total);
      check(!late.ok && owed === total, `N-E: adding 20 more lattes after confirm_order is refused; stored total ${total} equals what is owed ${owed}`, JSON.stringify(late.err || ''));
    }

    // ---------------------------------------------------------------- N-F
    section('N-F: a rating always names the chat\'s seller, never a third member');
    {
      await env.provision('bzr', 'bzr', await env.addUser('bzc'));
      await env.apply(compileFor(bazaar('bzr')));
      const [A, B, C] = [await env.addUser('sa'), await env.addUser('sb'), await env.addUser('sc')];
      const bcode = (await env.admin.query(`select app_builder.issue_invite_code('bzr') c`)).rows[0].c;
      for (const u of [A, B, C]) await env.enrol(u, 'bzr', bcode);
      const l0 = await R(`insert into public."bzr__listings" (title, price) values ('bike', 1000) returning id`, [], env.api, claims(A, 'bzr'));
      const listing = l0.rows && l0.rows[0].id;
      const c0 = await R(`insert into public."bzr__chats" (listing) values ($1) returning id`, [listing], env.api, claims(B, 'bzr'));
      info('N-F setup', JSON.stringify([l0.err, c0.err]));
      const chat = c0.rows && c0.rows[0].id;
      await R(`update public."bzr__chats" set done = true where id = $1`, [chat], env.api, claims(A, 'bzr'));
      const forged = await R(`insert into public."bzr__ratings" (chat, ratee, score) values ($1, $2, 1) returning ratee`, [chat, C], env.api, claims(B, 'bzr'));
      check(forged.ok && forged.rows[0].ratee === A, 'N-F: the buyer writes the third member as ratee: the row names the seller', JSON.stringify(forged.rows || forged.err));
      const seller = await R(`insert into public."bzr__ratings" (chat, score) values ($1, 5) returning id`, [chat], env.api, claims(A, 'bzr'));
      check(!seller.ok, 'N-F: the seller cannot rate through the same chat (nobody rates themselves)', JSON.stringify(seller.rows || seller.err));
      const third = await R(`insert into public."bzr__ratings" (chat, score) values ($1, 5) returning id`, [chat], env.api, claims(C, 'bzr'));
      check(!third.ok, 'N-F: a member who is not in the chat cannot rate it');
    }

    // ---------------------------------------------------------------- N-G
    section('N-G: the dedicated approval queue and the failed-attempt log are bounded');
    {
      const d = await env.openDatabase('r4_ng');
      await d.apply(compileFor(approval('dap'), { target: 'dedicated' }));
      const creator = await d.addUser('creator');
      await d.admin.query(`select app_builder.admin_set_creator('dap', $1)`, [creator]);
      const join = (u, proof = {}) => tryq(d.request(d.api, claims(u), (q) => q(`select public.app_builder_join('dap', $1::jsonb) r`, [JSON.stringify(proof)])));
      for (let i = 0; i < 100; i++) await join(await d.addUser(`req${i}`));
      const pending = (await d.admin.query(`select count(*)::int c from public.app_builder_app_members where app_prefix = 'dap' and status = 'pending'`)).rows[0].c;
      const last = await join(await d.addUser('req_last'));
      const pending2 = (await d.admin.query(`select count(*)::int c from public.app_builder_app_members where app_prefix = 'dap' and status = 'pending'`)).rows[0].c;
      check(pending === 100 && pending2 === 100 && last.ok && last.rows[0].r.error === 'queue_full', `N-G: the 101st approval request is refused (queue_full); pending ${pending} then ${pending2}`, JSON.stringify(last.rows || last.err));
      const d2 = await env.openDatabase('r4_ng2');
      const { arcade: arc } = require('../lib/data-spec/specs/arcade');
      await d2.apply(compileFor(arc('dpr'), { target: 'dedicated' }));
      const cr = await d2.addUser('cr2');
      await d2.admin.query(`select app_builder.admin_set_creator('dpr', $1)`, [cr]);
      const u = await d2.addUser('wrong');
      await d2.admin.query(`insert into public.app_builder_app_attempts (user_id, app_prefix, at) values ($1, 'dpr', now() - interval '8 days')`, [u]);
      await tryq(d2.request(d2.api, claims(u), (q) => q(`select public.app_builder_join('dpr', '{"code":"AAAA-BBBB-CCCC"}'::jsonb)`)));
      const rows = (await d2.admin.query(`select count(*)::int c, count(*) filter (where at < now() - interval '7 days')::int old from public.app_builder_app_attempts where app_prefix = 'dpr'`)).rows[0];
      check(rows.old === 0 && rows.c === 1, `N-G: a failed attempt prunes attempts older than 7 days (rows ${rows.c}, older than 7 days ${rows.old})`);
    }

    // ---------------------------------------------------------------- N-D
    section('N-D: the three mutants the reviewer proved non-equivalent are killed (they were labelled same_oracle)');
    if (process.env.R4_SKIP_MUTANTS) info('skipped (R4_SKIP_MUTANTS)');
    else {
      const { runMutants } = require('../lib/data-spec/mutants');
      const want = [['bazaar', bazaar, /^verb_plus\[ratings#\d+:update\]$/, 'ratings update added'], ['bazaar', bazaar, /^verb_plus\[ratings#\d+:delete\]$/, 'ratings delete added'],
        ['ledger', ledger, /^drop_child\[entries#\d+:and\.2\.which\.1\]$/, 'ledger entries: private-account branch dropped']];
      for (const [name, make, re, label] of want) {
        const saved = process.env.DATA_SPEC_MUTANT;
        process.env.DATA_SPEC_MUTANT = re.source.replace(/^\^|\$$/g, '');
        const other = name === 'bazaar' ? ledger : bazaar;
        const m = await runMutants(env, make, { tag: `r4${name.slice(0, 2)}`, otherSpec: other('r4oth'), log: () => {} });
        if (saved === undefined) delete process.env.DATA_SPEC_MUTANT; else process.env.DATA_SPEC_MUTANT = saved;
        const hit = (m.killedIds || []).filter((id) => re.test(id));
        const eq = m.equivalent.filter((e) => re.test(e.id));
        check(hit.length >= 1 && eq.length === 0 && m.survivors.length === 0, `N-D: ${label}: killed by the matrix (killed ${hit.length}, labelled equivalent ${eq.length}, survivors ${m.survivors.length})`, JSON.stringify({ killed: m.killedIds, eq: eq.map((e) => e.id), inv: m.invalid }));
      }
    }
  } catch (e) {
    console.error('SCRIPT ERROR', e);
    check(false, `script error: ${e.message}`);
  } finally {
    await env.stop();
    process.exitCode = finish(started);
  }
})();
