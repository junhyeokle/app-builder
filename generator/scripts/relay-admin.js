// The relay for the platform route on the laptop (platform/app/api/relay/...):
// the route spawns this per request; the logic is relay/core.js, the same code
// the standalone relay service (relay/server.js) runs.
//
//   signup | signin | refresh | signout | claim | device | id
//                 stdin: the request body of the relay endpoint (relay/core.js, relay/server.js)
//                 -> RESULT_JSON: core's answer ({ok, user, handle, member, token?, ...} | {ok:false, error, status})
//   owner-code <slug>
//                 -> RESULT_JSON {ok, code, validUntil}: the creator's owner code
//                 for this project's shared-data app (the platform shows it to
//                 the project's signed-in creator only; never logged)
//
// Inputs that carry a password or handle come on stdin, never argv (argv is visible to every
// process on the host). Environment: APPS_DATABASE_URL, APPS_JWT_SECRET,
// APPS_SUPABASE_URL / APPS_SUPABASE_ANON_KEY (else app-template/.env, as
// device-admin.js). Nothing but RESULT_JSON is printed; no secret is logged.
// The development switch (core.devMode) is taken only from the environment the parent (platform/lib/relay.ts) passed,
// never from generator/.env: a line there must not turn it on for the platform's relay calls.
const devSwitchFromParent = Object.prototype.hasOwnProperty.call(process.env, 'APP_BUILDER_DEV_MODE');
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
if (!devSwitchFromParent) delete process.env.APP_BUILDER_DEV_MODE;
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const core = require('../../relay/core');
const { assertValidSlug } = require('../lib/slug');

const emit = (r, code = 0) => { console.log(`RESULT_JSON:${JSON.stringify(r)}`); process.exitCode = code; };

function appsAuth() {
  let url = process.env.APPS_SUPABASE_URL;
  let anonKey = process.env.APPS_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    const env = fs.readFileSync(path.join(__dirname, '..', '..', 'app-template', '.env'), 'utf8');
    url = url || env.match(/^EXPO_PUBLIC_SUPABASE_URL=(.*)$/m)?.[1];
    anonKey = anonKey || env.match(/^EXPO_PUBLIC_SUPABASE_ANON_KEY=(.*)$/m)?.[1];
  }
  return { url: String(url || '').trim().replace(/\/$/, ''), anonKey: String(anonKey || '').trim() };
}

async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const c of process.stdin) { size += c.length; if (size > 16384) throw new Error('input too large'); chunks.push(c); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  const jwtSecret = process.env.APPS_JWT_SECRET || '';
  if (cmd === 'owner-code') {
    assertValidSlug(arg);
    if (jwtSecret.length < 32) return emit({ ok: false, error: 'config' }, 1);
    const prefix = arg.replace(/-/g, '_');
    const end = (Math.floor(Date.now() / 86400000) + 2) * 86400000;
    // development switch (core.devMode): the code does not expire
    if (core.devMode()) return emit({ ok: true, code: core.ownerCodeFor(jwtSecret, prefix), validUntil: new Date(Date.UTC(2099, 11, 31)).toISOString(), noExpiry: true });
    return emit({ ok: true, code: core.ownerCodeFor(jwtSecret, prefix), validUntil: new Date(end).toISOString() });
  }
  if (!core.COMMANDS[cmd]) return emit({ ok: false, error: 'usage' }, 2);
  if (!process.env.APPS_DATABASE_URL) return emit({ ok: false, error: 'unavailable', status: 503 }, 1);
  let input;
  try { input = await readStdin(); } catch { return emit({ ok: false, error: 'bad_request', status: 400 }, 1); }
  if (!input || typeof input !== 'object') return emit({ ok: false, error: 'bad_request', status: 400 }, 1);
  const db = new Client({ connectionString: process.env.APPS_DATABASE_URL });
  db.on('error', () => {});
  await db.connect();
  try {
    const out = await core.COMMANDS[cmd]({ db, auth: appsAuth(), jwtSecret }, input);
    emit(out, out.ok ? 0 : 1);
  } finally {
    await db.end().catch(() => {});
  }
}

main().catch(() => emit({ ok: false, error: 'unavailable', status: 503 }, 1));
