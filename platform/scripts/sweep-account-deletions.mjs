// Finish account deletions that were interrupted after the auth user was
// deleted (crash, failed file removal), from the tombstones
// app/api/account/route.ts writes. The account route runs the same sweep at
// the start of every deletion request (lib/account-deletion.ts
// sweepAccountDeletions); this script is for the operator - after a crash,
// or from cron - without waiting for the next deletion.
//
// Usage, from platform/:
//   node --env-file=.env.local scripts/sweep-account-deletions.mjs
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY; honours
// GENERATED_PROJECTS_DIR and APP_BUILDER_STATE_DIR like the server.
//
// Per tombstone: auth user gone -> remove the listed projects' directories,
// state files and devices (generator/scripts/device-admin.js remove, as
// lib/device-link.ts does), then the tombstone; user still exists -> the deletion
// never happened, drop the tombstone; lookup error -> leave it.
// A tombstone younger than 10 minutes is skipped: it may belong to a
// deletion still in progress in the server (which can take up to about a
// minute), and this script cannot see the server's in-memory "deleting"
// marker the way the server's own sweep does.
//
// The paths and the slug check must match lib/generated-projects.ts and
// lib/account-deletion.ts.

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function paths(env = process.env, cwd = process.cwd()) {
  const projects = env.GENERATED_PROJECTS_DIR || path.join(cwd, '..', '..', 'app-builder-generated-projects');
  const state = env.APP_BUILDER_STATE_DIR || path.join(projects, '.state');
  return {
    projects,
    state,
    legacy: path.join(cwd, '..', 'generator'),
    tombstones: path.join(state, 'account-deletions'),
    orphans: path.join(state, 'orphan-devices'),
  };
}

function removeProjectFiles(slug, p) {
  if (typeof slug !== 'string' || slug.length > 40 || !SLUG.test(slug)) return;
  const base = path.resolve(p.projects);
  const dir = path.resolve(base, slug);
  if (!dir.startsWith(base + path.sep)) return;
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [sessions, specs] of [
    [path.join(p.state, 'sessions'), path.join(p.state, 'specs')],
    [path.join(p.legacy, '.sessions'), path.join(p.legacy, 'specs')],
  ]) {
    for (const file of [
      path.join(sessions, `${slug}.json`),
      path.join(sessions, `freeform-${slug}.json`),
      path.join(specs, `${slug}.json`),
    ]) {
      fs.rmSync(file, { force: true });
    }
  }
  fs.rmSync(path.join(p.state, 'logs', `apk-${slug}.log`), { force: true });
}

// Device link: every device of the project. True only when removed or when
// the device tables / schema do not exist (Postgres 42P01 / 3F000 on
// device-admin's stderr: no row can exist) - the same rule as
// lib/device-link.ts removeProjectDevices. A missing script or
// configuration, permission denied or a timeout is a failure: the tombstone
// stays for the next sweep. The device key is never involved, and the child
// gets only the environment it needs (as lib/device-link.ts childEnv).
const NOTHING_STORED_PG_CODES = new Set(['42P01', '3F000']);
const CHILD_ENV_NAMES = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ', 'NODE_ENV', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
const CHILD_ENV_PREFIXES = ['APPS_', 'PG'];
export function removeDevices(slug, p) {
  const script = path.join(p.legacy, 'scripts', 'device-admin.js');
  if (!fs.existsSync(script)) return false;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name, value]) => value !== undefined && name !== 'APP_BUILDER_DEVICE_KEY' && (CHILD_ENV_NAMES.includes(name) || CHILD_ENV_PREFIXES.some((pre) => name.startsWith(pre)))
    )
  );
  let stdout = '';
  let stderr = '';
  try {
    stdout = execFileSync('node', ['scripts/device-admin.js', 'remove', slug], { cwd: p.legacy, env, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    stdout = String(err.stdout ?? '');
    stderr = String(err.stderr ?? '');
  }
  const line = stdout.split('\n').reverse().find((l) => l.startsWith('RESULT_JSON:'));
  let result = null;
  try {
    result = line ? JSON.parse(line.slice('RESULT_JSON:'.length)) : null;
  } catch {
    result = null;
  }
  if (result?.ok === true) return true;
  const pg = /device-admin failed \(([0-9A-Z]{5})\)/.exec(stderr)?.[1];
  return result?.error === 'internal' && !!pg && NOTHING_STORED_PG_CODES.has(pg);
}

export const MIN_TOMBSTONE_AGE_MS = 10 * 60 * 1000;

export async function sweep(admin, p, log = console, now = Date.now(), removeProjectDevices = removeDevices) {
  const result = { finished: 0, discarded: 0, failed: 0, skipped: 0 };
  // Devices left behind by a provisioning whose project vanished
  // (lib/device-link.ts recordOrphanDevice): retried until removed.
  let orphans = [];
  try {
    orphans = fs.readdirSync(p.orphans).filter((name) => name.endsWith('.json'));
  } catch {
    orphans = [];
  }
  for (const name of orphans) {
    const slug = name.slice(0, -'.json'.length);
    if (!SLUG.test(slug)) continue;
    if (removeProjectDevices(slug, p)) fs.rmSync(path.join(p.orphans, name), { force: true });
    else {
      log.error(`orphan device of ${slug} not removed`);
      result.failed++;
    }
  }
  let names;
  try {
    names = fs.readdirSync(p.tombstones).filter((name) => name.endsWith('.json'));
  } catch {
    return result;
  }
  for (const name of names) {
    const file = path.join(p.tombstones, name);
    let tomb;
    try {
      tomb = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!UUID.test(tomb.userId) || name !== `${tomb.userId}.json` || !Array.isArray(tomb.slugs)) throw new Error('bad');
    } catch {
      log.error(`unreadable tombstone ${name}`);
      result.failed++;
      continue;
    }
    // An unparseable createdAt counts as old: nothing can be in progress
    // for a tombstone this process cannot date.
    const age = now - Date.parse(tomb.createdAt);
    if (age < MIN_TOMBSTONE_AGE_MS) {
      result.skipped++;
      continue;
    }
    const { data, error } = await admin.auth.admin.getUserById(tomb.userId);
    if (data?.user) {
      fs.rmSync(file, { force: true });
      result.discarded++;
      continue;
    }
    if (!error || error.status !== 404) {
      log.error(`lookup of ${tomb.userId} failed: ${error?.message}`);
      result.failed++;
      continue;
    }
    // deviceSlugs: the projects that may hold a device; absent in older
    // tombstones, where every slug counts.
    const deviceSlugs = Array.isArray(tomb.deviceSlugs) ? tomb.deviceSlugs : tomb.slugs;
    let ok = true;
    for (const slug of tomb.slugs) {
      try {
        removeProjectFiles(slug, p);
      } catch (err) {
        log.error(`files of ${slug} not removed: ${err.message}`);
        ok = false;
      }
      if (typeof slug === 'string' && SLUG.test(slug) && deviceSlugs.includes(slug) && !removeProjectDevices(slug, p)) {
        log.error(`devices of ${slug} not removed`);
        ok = false;
      }
    }
    if (ok) {
      fs.rmSync(file, { force: true });
      result.finished++;
    } else {
      result.failed++;
    }
  }
  return result;
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.');
    process.exit(2);
  }
  const { createClient } = await import('@supabase/supabase-js');
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const result = await sweep(admin, paths());
  console.log(JSON.stringify(result));
  process.exit(result.failed ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
