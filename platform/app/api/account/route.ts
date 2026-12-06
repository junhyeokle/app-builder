import { NextResponse } from 'next/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient } from '@/lib/supabase/admin';
import {
  removeListedProjectDevices,
  removeListedProjectFiles,
  removeTombstone,
  sweepAccountDeletions,
  writeTombstone,
} from '@/lib/account-deletion';
import { markAccountDeleting, unmarkAccountDeleting } from '@/lib/account-marker';
import { APK_BUILD_STALE_MS, activeTurnCount, cancelUserRuns, waitForUserRuns } from '@/lib/generator-runs';
import { ACCOUNT_DELETE_CONFIRM_PHRASE as CONFIRM_PHRASE } from '@/lib/account';
import { acquireIssuingLock, deviceFeedOf, mayHaveDevice } from '@/lib/device-link';

// Account deletion (ISS-0013). Order, so that a failure never leaves a
// half-deleted account and nothing keeps running for an account that is gone:
//
//  1. Confirm: the typed phrase AND the current password (a same-origin
//     script riding the session cookie cannot know it). Then sweep earlier
//     interrupted deletions (lib/account-deletion.ts).
//  2. Mark the account as being deleted (lib/account-marker.ts): from here
//     no route starts new work for it - chat, APK and project creation check
//     the marker right where they start work.
//  3. Cancel its generator runs and wait until every child process has
//     really exited and every chat turn has finished writing. Timeout:
//     unmark, 409, nothing deleted.
//  4. Refuse (unmark, 409) if an APK build is in flight - it runs detached
//     on EAS and cannot be stopped from here.
//  5. Write a tombstone listing the project slugs, then delete the auth
//     user; its platform_projects rows go with it (on delete cascade), its
//     usage events stay without the user id (on delete set null - see
//     lib/usage-limits.ts usageKey). If that reports an error: unmark, 500,
//     nothing removed here; the tombstone stays for the sweep to settle.
//  6. Remove the projects' directories, state files and devices (device
//     link, generator/scripts/device-admin.js remove), then the tombstone.
//     A crash or failed removal here leaves the tombstone, which
//     sweepAccountDeletions() finishes (at the start of every request here,
//     and `node scripts/sweep-account-deletions.mjs`).
//
// Needs the service-role key: deleting an auth user is an admin operation.
// Without it this answers 503 and changes nothing.
//
// Not covered: tables a generated app created in the apps database (project
// B) and the accounts of that app's own end users - deleting a single
// project does not remove those either.

// A cancelled generator gets KILL_GRACE_MS (20 s) to clean up before it is
// killed; then the turn writes its result.
const RUN_EXIT_WAIT_MS = 45_000;
const POLL_MS = 200;

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

export async function DELETE(request: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return fail(401, '로그인이 필요해요. 다시 로그인해주세요.');
  const userId = userData.user.id;
  const email = userData.user.email;

  const body = await request.json().catch(() => null);
  if (body?.confirm !== CONFIRM_PHRASE) return fail(400, `확인 문구 "${CONFIRM_PHRASE}"를 정확히 입력해주세요.`);
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!password) return fail(400, '현재 비밀번호를 입력해주세요.');

  const admin = getAdminClient();
  if (!admin) return fail(503, '지금은 계정 삭제를 할 수 없어요. 관리자에게 문의해주세요.');

  // Password check on a throw-away client that keeps no session, so the
  // browser's own session is untouched. The password is never logged.
  if (!email) return fail(400, '이 계정은 비밀번호로 확인할 수 없어서 삭제할 수 없어요. 관리자에게 문의해주세요.');
  const verifier = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { error: passwordError } = await verifier.auth.signInWithPassword({ email, password });
  if (passwordError) {
    return passwordError.status === 429
      ? fail(429, '시도가 너무 많아요. 잠시 후 다시 시도해주세요.')
      : fail(403, '비밀번호가 올바르지 않아요.');
  }
  // Revoke only the session this check created.
  await verifier.auth.signOut({ scope: 'local' }).catch(() => undefined);

  // Finish deletions an earlier crash interrupted (other accounts' too) -
  // only after the password check, so a script riding the session cookie
  // cannot make the server do it.
  await sweepAccountDeletions(admin).catch((err: Error) =>
    console.error('[platform] account deletion sweep failed:', err.message)
  );

  if (!markAccountDeleting(userId)) return fail(409, '이미 계정을 삭제하고 있어요. 잠시 후 다시 확인해주세요.');
  let releaseIssuing: (() => void) | null = null;
  try {
    // 3. Stop running work and wait for it to be really gone.
    cancelUserRuns(userId);
    const deadline = Date.now() + RUN_EXIT_WAIT_MS;
    let stopped = await waitForUserRuns(userId, RUN_EXIT_WAIT_MS);
    while (stopped && activeTurnCount(userId) > 0) {
      if (Date.now() >= deadline) {
        stopped = false;
        break;
      }
      // A turn that had not spawned yet sees the marker and ends; one that
      // spawned in the meantime is cancelled here.
      cancelUserRuns(userId);
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      stopped = await waitForUserRuns(userId, Math.max(0, deadline - Date.now()));
    }
    if (!stopped) return fail(409, '진행 중인 작업을 멈추지 못했어요. 잠시 후 다시 시도해주세요.');

    // 4. Under the user's device-issuing lock (lib/device-link.ts) until the
    // end: a provision already past its route's gate finishes and records
    // its mark before the rows are read, and one queued behind finds the
    // rows gone and creates nothing.
    releaseIssuing = await acquireIssuingLock(userId);
    const { data: rows, error: readError } = await admin
      .from('platform_projects')
      .select('slug, status, updated_at, spec')
      .eq('user_id', userId);
    if (readError || !rows) {
      console.error('[platform] account deletion: project read failed:', readError?.message);
      return fail(500, '계정을 삭제하지 못했어요. 잠시 후 다시 시도해주세요.');
    }
    const building = rows.some(
      (row) => row.status === 'building_apk' && Date.now() - Date.parse(row.updated_at as string) < APK_BUILD_STALE_MS
    );
    if (building) return fail(409, 'APK 빌드가 진행 중이에요. 빌드가 끝난 뒤에 다시 시도해주세요.');
    const slugs = rows.map((row) => row.slug as string);
    // Only these can hold a device (lib/device-link.ts mayHaveDevice).
    const deviceSlugs = rows.filter((row) => mayHaveDevice(deviceFeedOf(row.spec))).map((row) => row.slug as string);

    // 5.
    try {
      writeTombstone(userId, slugs, deviceSlugs);
    } catch (err) {
      console.error('[platform] account deletion: tombstone not written:', (err as Error).message);
      return fail(500, '계정을 삭제하지 못했어요. 잠시 후 다시 시도해주세요.');
    }
    const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
    if (deleteError) {
      // The tombstone stays: an error does not prove the user was NOT
      // deleted (e.g. a timeout after the delete landed). The sweep checks:
      // user still there -> tombstone dropped; gone -> files removed.
      console.error('[platform] account deletion: auth user delete failed:', deleteError.message);
      return fail(500, '계정을 삭제하지 못했어요. 잠시 후 다시 시도해주세요.');
    }

    // 6.
    const failed = [...removeListedProjectFiles(slugs), ...(await removeListedProjectDevices(deviceSlugs))];
    if (failed.length === 0) removeTombstone(userId);
    else console.error(`[platform] account deletion: tombstone for ${userId} kept for the sweep (${failed.length} left)`);

    // Clear this browser's session cookies. The server-side session went
    // with the user, so an error here changes nothing.
    await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
    return NextResponse.json({ ok: true });
  } finally {
    releaseIssuing?.();
    unmarkAccountDeleting(userId);
  }
}
