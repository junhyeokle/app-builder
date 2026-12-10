// LOCAL ONLY. When an account is bound to its app (re-review of N1), on a stand-in of B WITH e-mail confirmation (as B has it):
//   1. sign-up through the relay binds nothing; the first CONFIRMED sign-in binds (a failed bind at sign-up can no longer strand an address)
//   2. two apps sign the same address up at once: both get the ordinary answer; after confirmation, concurrent sign-ins: exactly one app wins
//   3. squatting: an address signed up through app X but never confirmed is not X's; once confirmed, the first sign-in (through Y) binds Y
//   4. an account of an older private app (made without the relay) is refused, with the wrong-password answer
//   node scripts/shared-data-binding-check.js <spec json>
const { startLocalStack } = require('../lib/shared-data/local-stack');

const ok = (label, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); if (!cond) process.exitCode = 1; };

async function main() {
  const stack = await startLocalStack({ requireConfirmation: true });
  try {
    Object.assign(process.env, stack.env);
    const shared = require('../lib/shared-data');
    const X = await shared.prepare({ slug: 'bind-x', prefix: 'bind_x', description: '', specFile: process.argv[2], login: 'email' });
    await shared.apply(X);
    const Y = await shared.prepare({ slug: 'bind-y', prefix: 'bind_y', description: '', specFile: process.argv[2], login: 'email' });
    await shared.apply(Y);
    const relay = async (p, body) => { const r = await fetch(`${stack.relayUrl}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
    const as = (A) => ({ app: A.prefix, credential: A.credential });
    const { Client } = require('pg');
    const db = new Client({ connectionString: stack.superUrl });
    await db.connect();
    const homeOf = async (email) => (await db.query('select a.home_app from app_builder.accounts a join auth.users u on u.id = a.user_id where lower(u.email) = $1', [email])).rows[0]?.home_app || null;
    const pw = 'pw-bind-12345';
    const wrongAnswer = JSON.stringify((await relay('/v1/auth/signin', { ...as(X), email: 'nobody@example.com', password: pw })).json);

    // 1
    const e1 = `one-${Date.now()}@example.com`;
    const s1 = await relay('/v1/auth/signup', { ...as(X), email: e1, password: pw });
    ok('1. sign-up through X: "check your mail", and nothing is bound yet', s1.json.ok && s1.json.needsConfirmation && (await homeOf(e1)) === null, `home=${await homeOf(e1)}`);
    const early = await relay('/v1/auth/signin', { ...as(X), email: e1, password: pw });
    ok('1. sign-in before confirming: the generic bad_login', JSON.stringify(early.json) === wrongAnswer, JSON.stringify(early.json));
    await stack.confirmEmail(e1);
    const first = await relay('/v1/auth/signin', { ...as(X), email: e1, password: pw });
    ok('1. first confirmed sign-in through X: works and binds X', first.json.ok && (await homeOf(e1)) === X.prefix, `home=${await homeOf(e1)}`);
    const other = await relay('/v1/auth/signin', { ...as(Y), email: e1, password: pw });
    // owner decision 2026-12-11: an account of another app is told so (email_unavailable) - only after its correct password
    ok('1. the same account through Y afterwards: refused as "used by another app" (email_unavailable), not as a wrong password', other.json.ok === false && other.json.error === 'email_unavailable', JSON.stringify(other.json));

    // 2
    const e2 = `two-${Date.now()}@example.com`;
    const [a2, b2] = await Promise.all([relay('/v1/auth/signup', { ...as(X), email: e2, password: pw }), relay('/v1/auth/signup', { ...as(Y), email: e2, password: pw })]);
    ok('2. two apps sign the same address up at once: both get the ordinary answer', a2.json.ok && a2.json.needsConfirmation && b2.json.ok && b2.json.needsConfirmation, `${JSON.stringify(a2.json)} ${JSON.stringify(b2.json)}`);
    await stack.confirmEmail(e2);
    const [x2, y2] = await Promise.all([relay('/v1/auth/signin', { ...as(X), email: e2, password: pw }), relay('/v1/auth/signin', { ...as(Y), email: e2, password: pw })]);
    const winners = [x2, y2].filter((r) => r.json.ok).length;
    ok('2. concurrent first sign-ins through X and Y: exactly one wins, the other is told the address is used by another app', winners === 1 && [x2, y2].some((r) => r.json.ok === false && r.json.error === 'email_unavailable'), `home=${await homeOf(e2)} x=${JSON.stringify(x2.json).slice(0, 60)} y=${JSON.stringify(y2.json).slice(0, 60)}`);

    // 3
    const e3 = `victim-${Date.now()}@example.com`;
    await relay('/v1/auth/signup', { ...as(X), email: e3, password: pw });        // app X signs the victim's address up (never confirmed)
    ok('3. an unconfirmed sign-up through X does not tie the address to X', (await homeOf(e3)) === null);
    await stack.confirmEmail(e3);                                                // the owner of the mailbox confirms
    const y3 = await relay('/v1/auth/signin', { ...as(Y), email: e3, password: pw });
    ok('3. after confirmation the first sign-in (through Y) binds Y, not X', y3.json.ok && (await homeOf(e3)) === Y.prefix, `home=${await homeOf(e3)}`);

    // 4
    const e4 = `legacy-${Date.now()}@example.com`;
    await fetch(`${stack.url}/auth/v1/signup`, { method: 'POST', headers: { apikey: stack.anonKey, 'content-type': 'application/json' }, body: JSON.stringify({ email: e4, password: pw }) });
    await stack.confirmEmail(e4);
    const l4 = await relay('/v1/auth/signin', { ...as(X), email: e4, password: pw });
    ok('4. an older app\'s account (made without the relay) is refused with the generic bad_login', JSON.stringify(l4.json) === wrongAnswer && (await homeOf(e4)) === null);
    await db.end();
  } finally {
    await stack.stop();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
