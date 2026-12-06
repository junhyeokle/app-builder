import { NextResponse } from 'next/server';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { createClient } from '@/lib/supabase/server';
import { apkLogPath, isValidSlug } from '@/lib/generated-projects';
import { chatLockFreeFilter, expireStaleApkBuild } from '@/lib/generator-runs';
import { projectWriter, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/supabase/admin';
import { ACCOUNT_DELETING_MESSAGE, isAccountDeleting } from '@/lib/account-marker';
import { claimUsage, releaseUsage } from '@/lib/usage-limits';

const GENERATOR_DIR = path.join(process.cwd(), '..', 'generator');

// Turbopack statically analyses spawn()'s argument list and tries to resolve
// anything it can fold there as a module path, which failed `next build`
// outright: "Module not found: Can't resolve 'build-apk-and-record.js'".
// A literal, path.join(GENERATOR_DIR, name), and an env var with a fallback
// all still failed - it folds those and resolves the known branch anyway.
//
// What works is the shape chat/route.ts already used (which is why that route
// always built): the script name arrives as a PARAMETER and the path is left
// relative, with cwd doing the resolving. That leaves nothing foldable in the
// argv at all.
//
// Output goes to a per-project log file in the state directory (outside the
// web root and the repo), overwritten by each build. With stdio 'ignore' a
// failed or stuck build left nothing to diagnose it from.
//
// The log can hold build output for the user's app, so it is private to the
// server's user: directory 0700, file 0600 (also tightened if they exist).
//
// `onStartError` handles an asynchronous spawn failure ('error' event, e.g.
// ENOENT/EAGAIN): without a listener Node throws it as an uncaught
// exception and the row stays 'building_apk' until it goes stale.
function spawnDetachedGeneratorScript(
  scriptName: string,
  slug: string,
  claimToken: string,
  onStartError: (err: Error) => void
) {
  const logPath = apkLogPath(slug);
  if (!logPath) throw new Error('Invalid project slug');
  fs.mkdirSync(path.dirname(logPath), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(logPath), 0o700);
  const fd = fs.openSync(logPath, 'w', 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    const child = spawn('node', [scriptName, slug, claimToken], {
      cwd: GENERATOR_DIR,
      detached: true,
      stdio: ['ignore', fd, fd],
    });
    child.on('error', onStartError);
    child.unref();
  } finally {
    // The child holds its own copy of the descriptor.
    fs.closeSync(fd);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  // The slug goes on a generator command line and from there into a
  // directory name, EAS commands and a package name.
  if (!isValidSlug(slug)) return NextResponse.json({ error: 'Invalid project slug' }, { status: 400 });

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const userId = userData.user.id;
  if (isAccountDeleting(userId)) return NextResponse.json({ error: ACCOUNT_DELETING_MESSAGE }, { status: 409 });

  // Ownership: RLS-scoped read with the user's own session. Every write below
  // goes through projectWriter (the service-role client once the key is set),
  // which RLS does not restrict, so each is also filtered on user_id.
  const { data: project } = await supabase.from('platform_projects').select('status').eq('slug', slug).single();
  if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  const writer = projectWriter(supabase);
  if (!writer) return NextResponse.json({ error: SERVICE_UNAVAILABLE_MESSAGE }, { status: 503 });

  // A build whose process died without reporting is retryable once it is
  // past APK_BUILD_STALE_MS.
  if (project.status === 'building_apk' && (await expireStaleApkBuild(writer, userId, slug))) {
    project.status = 'apk_failed';
  }

  // Only a project whose app has actually built can be packaged. Without
  // this, a second click (or a direct POST) during 'building_apk' started a
  // parallel EAS build, and a project still 'chatting' or 'failed' had no
  // app to build at all.
  const BUILDABLE_STATUSES = ['ready', 'ready_with_apk', 'apk_failed'];
  if (!BUILDABLE_STATUSES.includes(project.status)) {
    return NextResponse.json({ error: 'Project is not in a buildable state' }, { status: 409 });
  }

  // Recorded BEFORE the spawn: the child writes its own final status, and if
  // it finished (or failed) first, this update landing afterwards would leave
  // the project stuck at 'building_apk' - which blocks chat.
  //
  // Conditional on the status still being buildable, and authoritative: the
  // read above can race with a second request, so only the request whose
  // update actually flipped the row gets to spawn a build.
  //
  // Also conditional on no chat turn holding the project's lock: the build
  // commits the project directory, which would snapshot a half-written
  // modification, and this write would replace the lock's token.
  //
  // updated_at marks when this build started (what the staleness check above
  // measures) and is the build's own token: build-apk-and-record.js only
  // writes its result while the row still carries it.
  //
  // The daily APK quota (lib/usage-limits.ts) is claimed first, and given
  // back if this request turns out not to start a build.
  const usage = await claimUsage({ id: userId, email: userData.user.email }, 'apk_build', slug);
  if (!usage.ok) return NextResponse.json({ error: usage.message }, { status: usage.status });

  const claimToken = new Date().toISOString();
  const { data: claimed, error: claimError } = await writer
    .from('platform_projects')
    .update({ status: 'building_apk', updated_at: claimToken })
    .eq('slug', slug)
    .eq('user_id', userId)
    .in('status', BUILDABLE_STATUSES)
    .or(chatLockFreeFilter())
    .select('slug');
  if (claimError) {
    console.error(`APK claim for ${slug} failed:`, claimError.message);
    await releaseUsage(usage.eventId);
    return NextResponse.json({ error: 'APK build could not start' }, { status: 500 });
  }
  if (!claimed || claimed.length !== 1) {
    await releaseUsage(usage.eventId);
    return NextResponse.json({ error: 'Project is busy or not in a buildable state' }, { status: 409 });
  }

  // Build takes several minutes - fire-and-forget. build-apk-and-record.js
  // writes the result (status + apk_url) back to this project's row itself
  // once done, since it can't own this HTTP response that long.
  // Nothing was started, so do not leave the row claimed or the quota used.
  // Conditional on our claim token, so it can only undo this request's claim.
  const undoClaim = async (err: Error) => {
    await releaseUsage(usage.eventId);
    await writer
      .from('platform_projects')
      .update({ status: 'apk_failed', last_error: `APK build could not start: ${err.message}` })
      .eq('slug', slug)
      .eq('user_id', userId)
      .eq('status', 'building_apk')
      .eq('updated_at', claimToken);
  };
  try {
    // Account deletion may have started during the awaits above; checked in
    // the same synchronous step as the spawn, so a build either started
    // before the marker (and shows as 'building_apk', which deletion
    // refuses) or never starts.
    if (isAccountDeleting(userId)) throw new Error('account is being deleted');
    spawnDetachedGeneratorScript('build-apk-and-record.js', slug, claimToken, (err) => {
      console.error(`APK build for ${slug} could not start:`, err.message);
      undoClaim(err).catch((undoErr: Error) => console.error(`APK claim undo for ${slug} failed:`, undoErr.message));
    });
  } catch (err) {
    await undoClaim(err as Error);
    return NextResponse.json({ error: 'APK build could not start' }, { status: 500 });
  }

  return NextResponse.json({ status: 'building_apk' });
}
