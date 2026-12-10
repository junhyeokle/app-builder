// Does the shared apps project (B) accept a token the relay signs with
// APPS_JWT_SECRET (HS256)? Two harmless reads of a table that does not exist,
// through B's REST API:
//   1. a token signed with APPS_JWT_SECRET  -> accepted if PostgREST answers
//      "relation not found" (404 / 42P01 / PGRST205); rejected if 401
//   2. the same token signed with a random key -> must be 401 (control)
// No row is read or written; the token's sub is a random uuid that is no user.
// Prints status codes and PostgREST error codes only, never the secret or token.
//   node scripts/relay-jwt-probe.js
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { signHs256 } = require('../../relay/core');

async function main() {
  const secret = process.env.APPS_JWT_SECRET || '';
  if (!secret) { console.log('APPS_JWT_SECRET is not set - nothing to test yet'); process.exit(2); }
  const env = fs.readFileSync(path.join(__dirname, '..', '..', 'app-template', '.env'), 'utf8');
  const url = (process.env.APPS_SUPABASE_URL || env.match(/^EXPO_PUBLIC_SUPABASE_URL=(.*)$/m)?.[1] || '').trim().replace(/\/$/, '');
  const anon = (process.env.APPS_SUPABASE_ANON_KEY || env.match(/^EXPO_PUBLIC_SUPABASE_ANON_KEY=(.*)$/m)?.[1] || '').trim();
  const now = Math.floor(Date.now() / 1000);
  const claims = { aud: 'authenticated', role: 'authenticated', sub: crypto.randomUUID(), app: 'relay_probe', iat: now, exp: now + 120, iss: 'app-builder-relay' };
  const call = async (label, token) => {
    const r = await fetch(`${url}/rest/v1/relay_probe__does_not_exist?select=id&limit=0`, { headers: { apikey: anon, authorization: `Bearer ${token}` } });
    let body = {};
    try { body = await r.json(); } catch { /* not json */ }
    console.log(`${label}: HTTP ${r.status} code=${body.code || '-'} ${String(body.message || '').slice(0, 120)}`);
    return { status: r.status, code: body.code };
  };
  console.log(`B: ${new URL(url).host}`);
  const good = await call('signed with APPS_JWT_SECRET', signHs256(claims, secret));
  const bad = await call('control, random key        ', signHs256(claims, crypto.randomBytes(32).toString('hex')));
  const accepted = good.status !== 401 && good.status !== 403 && bad.status === 401;
  console.log(accepted ? 'RESULT: ACCEPTED - B verifies tokens signed with APPS_JWT_SECRET (the relay can sign app tokens)' : 'RESULT: REJECTED or inconclusive - see the lines above');
  process.exit(accepted ? 0 : 1);
}

main().catch((e) => { console.error(`probe failed: ${e.message}`); process.exit(1); });
