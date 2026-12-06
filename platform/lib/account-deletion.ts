import 'server-only';
import fs from 'fs';
import path from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { STATE_DIR } from '@/lib/generated-projects';
import { removeProjectFiles } from '@/lib/project-store';
import { isAccountDeleting } from '@/lib/account-marker';
import { removeProjectDevices, retryOrphanDevices } from '@/lib/device-link';

// State for account deletion (app/api/account/route.ts).
//
// 1. The "deleting" marker (lib/account-marker.ts). While an account is
//    being deleted, nothing may start new work for it: the chat route
//    checks it in the same synchronous
//    step that spawns the generator, the APK route right before it spawns a
//    build, project creation before it inserts. An in-memory set, like the
//    run registry in lib/generator-runs.ts, and sound for the same reason:
//    one long-lived server process runs every route and every generator.
//    A Supabase ban (auth.admin.updateUserById ban_duration) was the other
//    option and is not used: it stops new sign-ins and token refreshes, but
//    an access token already issued stays valid until it expires (up to an
//    hour), and whether getUser() refuses a banned user's live token is
//    GoTrue behaviour this code cannot check - the marker is enforced by
//    this code itself, right where work starts.
//
// 2. Tombstones. Written before the auth user is deleted, listing the
//    account's project slugs, removed once their files are gone. If the
//    process dies (or a removal fails) after the user is deleted, the slugs
//    would otherwise be lost and the directories orphaned for good;
//    sweepAccountDeletions() finishes them. It runs at the start of every
//    account deletion request and as `node scripts/sweep-account-deletions.mjs`.

// Must match scripts/sweep-account-deletions.mjs.
export const TOMBSTONE_DIR = path.join(STATE_DIR, 'account-deletions');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// deviceSlugs: the projects that may hold a device (device-link.ts
// mayHaveDevice). Absent in tombstones written before it existed: then every
// slug is treated as one.
type Tombstone = { userId: string; slugs: string[]; deviceSlugs?: string[]; createdAt: string };

function tombstonePath(userId: string): string {
  // The id names a file, so it must be exactly a UUID (auth user ids are).
  if (!UUID.test(userId)) throw new Error('Unexpected user id shape');
  return path.join(TOMBSTONE_DIR, `${userId}.json`);
}

/** Write (atomically) the list of slugs whose files must go once the user is deleted. */
export function writeTombstone(userId: string, slugs: string[], deviceSlugs: string[] = slugs): void {
  const file = tombstonePath(userId);
  fs.mkdirSync(TOMBSTONE_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  const body: Tombstone = { userId, slugs, deviceSlugs, createdAt: new Date().toISOString() };
  fs.writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function removeTombstone(userId: string): void {
  fs.rmSync(tombstonePath(userId), { force: true });
}

/** Remove every listed project's files. Returns the slugs that failed. */
export function removeListedProjectFiles(slugs: string[]): string[] {
  const failed: string[] = [];
  for (const slug of slugs) {
    try {
      removeProjectFiles(slug);
    } catch (err) {
      console.error(`[platform] account deletion: files of ${slug} not removed:`, (err as Error).message);
      failed.push(slug);
    }
  }
  return failed;
}

// Removals running at once for one account: enough that 20 projects do not
// take minutes, few enough to leave device-admin slots for everyone else.
const REMOVE_PARALLEL = 2;

/**
 * Remove the listed projects' devices from the apps database (device link:
 * a leftover device would be adopted by a later project with the same slug),
 * REMOVE_PARALLEL at a time. Returns the slugs that failed (removal is
 * strict: only missing device tables count as done).
 */
export async function removeListedProjectDevices(slugs: string[]): Promise<string[]> {
  const failed: string[] = [];
  const queue = [...slugs];
  const worker = async () => {
    for (let slug = queue.shift(); slug !== undefined; slug = queue.shift()) {
      if (!(await removeProjectDevices(slug))) failed.push(slug);
    }
  };
  await Promise.all(Array.from({ length: Math.min(REMOVE_PARALLEL, queue.length) }, worker));
  return failed;
}

export type SweepResult = { finished: number; discarded: number; failed: number };

/**
 * Finish deletions a crash or an error interrupted. Per tombstone:
 * - deletion still running in this process: skipped;
 * - auth user gone: remove the listed projects' files and devices, then the tombstone
 *   (kept if a removal failed, for the next sweep);
 * - auth user still exists: the deletion never reached deleteUser, nothing
 *   was removed, the tombstone is dropped (the user can simply retry);
 * - user lookup failed for another reason: left for the next sweep.
 */
export async function sweepAccountDeletions(admin: SupabaseClient): Promise<SweepResult> {
  const result: SweepResult = { finished: 0, discarded: 0, failed: 0 };
  // Devices left behind by a provisioning whose project vanished (lib/device-link.ts).
  result.failed += await retryOrphanDevices();
  let names: string[];
  try {
    names = fs.readdirSync(TOMBSTONE_DIR).filter((name) => name.endsWith('.json'));
  } catch {
    return result;
  }
  for (const name of names) {
    let tomb: Tombstone;
    try {
      tomb = JSON.parse(fs.readFileSync(path.join(TOMBSTONE_DIR, name), 'utf8'));
      if (!UUID.test(tomb.userId) || name !== `${tomb.userId}.json` || !Array.isArray(tomb.slugs)) throw new Error('bad');
    } catch {
      console.error(`[platform] account deletion sweep: unreadable tombstone ${name}`);
      result.failed++;
      continue;
    }
    if (isAccountDeleting(tomb.userId)) continue;

    const { data, error } = await admin.auth.admin.getUserById(tomb.userId);
    if (data?.user) {
      removeTombstone(tomb.userId);
      result.discarded++;
      continue;
    }
    if (!error || error.status !== 404) {
      console.error(`[platform] account deletion sweep: lookup of ${tomb.userId} failed:`, error?.message);
      result.failed++;
      continue;
    }
    const listed = tomb.slugs.filter((s): s is string => typeof s === 'string');
    const withDevices = Array.isArray(tomb.deviceSlugs) ? tomb.deviceSlugs.filter((s): s is string => typeof s === 'string' && listed.includes(s)) : listed;
    const failed = [...removeListedProjectFiles(listed), ...(await removeListedProjectDevices(withDevices))];
    if (failed.length === 0) {
      removeTombstone(tomb.userId);
      result.finished++;
    } else {
      result.failed++;
    }
  }
  return result;
}
