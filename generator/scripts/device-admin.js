// Device-link admin CLI for the platform (docs/research/device-link-design.md).
// The platform spawns it; it prints exactly one line
//   RESULT_JSON:{"ok":true, ...}            exit 0
//   RESULT_JSON:{"ok":false,"error":"<code>","message":"..."}   exit 1 (2 for usage errors)
//
//   provision   <slug> [label] [--code-ttl-hours=N]  -> deviceId, deviceKey, claimCode, claimCodeExpiresAt
//                                                       (key and code shown ONCE; code lifetime 1..24 h, default 24)
//   rotate-key  <slug> [--device=<id>]               -> deviceId, deviceKey (old key stops working)
//   rotate-code <slug> [--device=<id>] [--clear-viewers] [--code-ttl-hours=N]
//                                                    -> deviceId, claimCode, claimCodeExpiresAt, viewersRemoved
//                 (one transaction: device row locked FOR UPDATE, new code hash + expiry,
//                  viewers deleted when --clear-viewers, commit)
//   revoke      <slug> [--device=<id>]               -> deviceId, revoked
//   status      <slug>                               -> devices: [{deviceId, label, createdAt, lastSeenAt,
//                                                       revokedAt, claimCodeExpiresAt, claimCodeActive,
//                                                       todayCount, viewerCount, stateUpdatedAt}]
//   send-test   <slug> '<json object>' [--device=<id>]
//                 with APP_BUILDER_DEVICE_KEY set: through the public push RPC, exactly as
//                 the device would (key, rate limits, Realtime all exercised) -> via: "rpc"
//                 without it: the state row is written directly (privileged) -> via: "direct"
//   remove      <slug>                               -> removed (project deletion)
//   guide       <slug> '<contract json>'             -> sketch, curl, payloadExample, pushUrl
//                 needs APP_BUILDER_DEVICE_KEY (the key just issued; never stored)
//   info        <slug> '<contract json>'             -> pushUrl, payloadRules, payloadExample
//                 keyless: no key, no sketch / curl, no database; for showing the
//                 address and rules again (e.g. after a reload) without re-issuing a key
//   guide / info: an unusable contract -> error "invalid_contract"
//
// Secrets: the device key is read from the environment, never from argv
// (argv is visible to every process on the host). Database: APPS_DATABASE_URL.
// Public API URL and anon key for send-test/guide/info: APPS_SUPABASE_URL /
// APPS_SUPABASE_ANON_KEY if set, else app-template/.env (as freeform.js
// does). No value is ever printed except the newly issued key / code.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { assertValidSlug } = require('../lib/slug');
const devices = require('../lib/devices');
const { buildDeviceGuide, buildDeviceInfo } = require('../lib/device-guide');
const { validateContract } = require('../lib/device-feed');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function emit(result, exitCode) {
  console.log('RESULT_JSON:' + JSON.stringify(result));
  process.exitCode = exitCode;
}

class UsageError extends Error {}

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (const arg of argv) {
    const m = arg.match(/^--([a-z-]+)(?:=(.*))?$/);
    if (m) flags[m[1]] = m[2] ?? true;
    else positional.push(arg);
  }
  return { flags, positional };
}

function publicApiConfig() {
  let url = process.env.APPS_SUPABASE_URL;
  let anonKey = process.env.APPS_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    const envFile = path.join(__dirname, '..', '..', 'app-template', '.env');
    const text = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
    url = url || text.match(/^EXPO_PUBLIC_SUPABASE_URL=(.*)$/m)?.[1]?.trim();
    anonKey = anonKey || text.match(/^EXPO_PUBLIC_SUPABASE_ANON_KEY=(.*)$/m)?.[1]?.trim();
  }
  if (!url || !anonKey) throw new devices.DeviceAdminError('config', 'apps API URL / anon key not configured');
  return { url, anonKey };
}

function parseContractArg(text) {
  const contract = parseJsonArg(text, 'contract');
  const { errors } = validateContract(contract);
  if (errors.length) throw new devices.DeviceAdminError('invalid_contract', `invalid contract: ${errors.join('; ')}`);
  return contract;
}

function parseJsonArg(text, what) {
  try {
    return JSON.parse(text);
  } catch {
    throw new UsageError(`${what} is not valid JSON`);
  }
}

async function withClient(fn) {
  if (!process.env.APPS_DATABASE_URL) throw new devices.DeviceAdminError('config', 'APPS_DATABASE_URL is not set');
  const client = new Client({ connectionString: process.env.APPS_DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { flags, positional } = parseArgs(rest);
  const slug = positional[0];
  if (!command || !slug) throw new UsageError('usage: device-admin.js <provision|rotate-key|rotate-code|revoke|status|send-test|remove|guide|info> <slug> ...');
  try {
    assertValidSlug(slug);
  } catch (err) {
    throw new UsageError(err.message);
  }
  const deviceId = typeof flags.device === 'string' ? flags.device : null;
  if (deviceId && !UUID.test(deviceId)) throw new UsageError('--device must be a uuid');
  const deviceKey = process.env.APP_BUILDER_DEVICE_KEY || null;
  let ttlHours;
  if (flags['code-ttl-hours'] !== undefined) {
    if (!/^\d+$/.test(String(flags['code-ttl-hours']))) throw new UsageError('--code-ttl-hours must be a whole number of hours');
    ttlHours = Number(flags['code-ttl-hours']);
  }

  switch (command) {
    case 'provision':
      devices.codeTtlHours(ttlHours);
      return withClient((c) => devices.provision(c, slug, positional[1], { ttlHours }));
    case 'rotate-key':
      return withClient((c) => devices.rotateKey(c, slug, deviceId));
    case 'rotate-code':
      devices.codeTtlHours(ttlHours);
      return withClient((c) => devices.rotateCode(c, slug, deviceId, { clearViewers: flags['clear-viewers'] === true, ttlHours }));
    case 'revoke':
      return withClient((c) => devices.revoke(c, slug, deviceId));
    case 'status':
      return withClient(async (c) => ({ devices: await devices.status(c, slug) }));
    case 'send-test': {
      if (positional[1] === undefined) throw new UsageError("send-test needs a JSON object, e.g. '{\"status\":\"normal\"}'");
      const payload = parseJsonArg(positional[1], 'payload');
      const problem = devices.checkPayload(payload);
      if (problem) throw new devices.DeviceAdminError('invalid_payload', problem);
      if (deviceKey) {
        const { url, anonKey } = publicApiConfig();
        await withClient((c) => devices.assertKeyForApp(c, slug, deviceKey, deviceId));
        return devices.sendTestRpc({ apiUrl: url, anonKey, deviceKey, payload });
      }
      return withClient((c) => devices.sendTestDirect(c, slug, payload, deviceId));
    }
    case 'remove':
      return withClient((c) => devices.removeAll(c, slug));
    case 'guide': {
      if (positional[1] === undefined) throw new UsageError('guide needs the payload contract as JSON');
      if (!deviceKey) throw new devices.DeviceAdminError('config', 'APP_BUILDER_DEVICE_KEY is not set');
      const contract = parseContractArg(positional[1]);
      const { url, anonKey } = publicApiConfig();
      await withClient((c) => devices.assertKeyForApp(c, slug, deviceKey, deviceId));
      return buildDeviceGuide({ slug, apiUrl: url, anonKey, deviceKey, contract });
    }
    case 'info': {
      if (positional[1] === undefined) throw new UsageError('info needs the payload contract as JSON');
      const contract = parseContractArg(positional[1]);
      return buildDeviceInfo({ apiUrl: publicApiConfig().url, contract });
    }
    default:
      throw new UsageError(`unknown command "${command}"`);
  }
}

main()
  .then((out) => emit({ ok: true, ...out }, 0))
  .catch((err) => {
    if (err instanceof UsageError) return emit({ ok: false, error: 'usage', message: err.message }, 2);
    if (err instanceof devices.DeviceAdminError) return emit({ ok: false, error: err.code, message: err.message }, 1);
    // Anything else (database, network): a generic message - driver errors
    // can quote connection details.
    console.error(err && err.code ? `device-admin failed (${err.code})` : 'device-admin failed');
    return emit({ ok: false, error: 'internal', message: 'device operation failed' }, 1);
  });
