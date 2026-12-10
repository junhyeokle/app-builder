import { NextResponse } from 'next/server';
import { deviceFeedOf, mayHaveDevice, readProjectSpec, removeProjectDevices, withIssuingLock } from '@/lib/device-link';
import { createClient } from '@/lib/supabase/server';
import { projectWriter, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/supabase/admin';
import { resolveProjectDir } from '@/lib/generated-projects';
import { removeProjectFiles } from '@/lib/project-store';
import { APK_BUILD_STALE_MS, CHAT_LOCK_STALE_MS, chatLockFreeFilter, expireStaleApkBuild, runInFlight } from '@/lib/generator-runs';

// Rename (V0.3). The project name used to be fixed at creation - a
// window.prompt before the user had said anything about the app, which is the
// worst moment to ask - and could then only be replaced by whatever the AI
// chose. The sidebar's "이름 변경" needs this.
export async function PATCH(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const body = await request.json().catch(() => null);
  const raw = typeof body?.app_name === 'string' ? body.app_name.trim() : null;
  if (!raw) return NextResponse.json({ error: '이름을 입력해주세요.' }, { status: 400 });
  // Bounded because this is rendered in the sidebar, the topbar and the
  // project list; an unbounded string is a layout problem, not a feature.
  if (raw.length > 60) return NextResponse.json({ error: '이름은 60자까지 가능합니다.' }, { status: 400 });

  // Only app_name. The slug is a filesystem path component and the status is
  // the pipeline's to write - neither is renameable from here.
  //
  // Restricted to the caller's own project by the user_id filter (the writer
  // may be the service-role client, which RLS does not restrict); a slug
  // belonging to someone else updates zero rows.
  const writer = projectWriter(supabase);
  if (!writer) return NextResponse.json({ error: SERVICE_UNAVAILABLE_MESSAGE }, { status: 503 });
  const { data, error } = await writer
    .from('platform_projects')
    .update({ app_name: raw })
    .eq('slug', slug)
    .eq('user_id', userData.user.id)
    .select('slug, app_name')
    .maybeSingle();

  if (error) {
    console.error(`rename of ${slug} failed:`, error.message);
    return NextResponse.json({ error: '이름을 바꾸지 못했어요. 잠시 후 다시 시도해주세요.' }, { status: 500 });
  }
  if (!data) return NextResponse.json({ error: '프로젝트를 찾을 수 없어요. 이미 삭제됐을 수 있어요.' }, { status: 404 });
  return NextResponse.json(data);
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: '로그인이 필요해요. 다시 로그인해주세요.' }, { status: 401 });

  // The slug is interpolated into a path that gets recursively removed below,
  // so validate it before touching the filesystem. Previously it went
  // straight into path.join() with no containment check at all, which let a
  // crafted slug (Next.js decodes "%2e%2e%2f" into "../") point rmSync at an
  // arbitrary directory - and the DB delete above silently matching zero rows
  // did not stop it.
  const projectDir = resolveProjectDir(slug);
  if (!projectDir) return NextResponse.json({ error: '잘못된 프로젝트 주소예요.' }, { status: 400 });

  // RLS (user_id = auth.uid()) restricts the DB delete to the caller's own
  // project, but on its own that did NOT make the file removal safe: a slug
  // belonging to someone else deleted zero rows without an error, and the
  // directory below was removed anyway. So the rows actually deleted are
  // returned, and the files go only if one of them was this project.
  //
  // Not while a chat turn or an APK build is running on it: both are still
  // writing into the directory (and the row) that this removes.
  const { data: current } = await supabase
    .from('platform_projects')
    .select('status, progress_stage, updated_at')
    .eq('slug', slug)
    .maybeSingle();
  if (!current) return NextResponse.json({ error: '프로젝트를 찾을 수 없어요. 이미 삭제됐을 수 있어요.' }, { status: 404 });
  const age = Date.now() - Date.parse(current.updated_at);
  const busy =
    (current.progress_stage !== null && (age < CHAT_LOCK_STALE_MS || runInFlight(slug))) ||
    (current.status === 'building_apk' && age < APK_BUILD_STALE_MS);
  if (busy) {
    return NextResponse.json({ error: '작업이 진행 중인 프로젝트는 삭제할 수 없어요. 끝난 뒤에 다시 시도해주세요.' }, { status: 409 });
  }

  // Conditional on the chat lock still being free and no APK build having
  // been claimed since the check above, so neither is deleted out from under.
  // The ownership check above was RLS-scoped; the delete itself goes through
  // the project writer, hence the user_id filter.
  const writer = projectWriter(supabase);
  if (!writer) return NextResponse.json({ error: SERVICE_UNAVAILABLE_MESSAGE }, { status: 503 });
  // A stale build (past APK_BUILD_STALE_MS, so not busy above) is marked
  // failed first; otherwise the status condition below would refuse it.
  if (current.status === 'building_apk') await expireStaleApkBuild(writer, userData.user.id, slug);

  // Device link: the app's devices go first (apps database, through
  // generator/scripts/device-admin.js). Slugs can be reused, and a leftover
  // device would be adopted by the next project with this slug. Only an app
  // whose feed records a provisioning (lib/device-link.ts mayHaveDevice) can
  // hold one: devices are created only by issueDevice, which records that
  // before it provisions. For those, a removal that cannot prove nothing is
  // left stops the deletion (503), so it can be retried. Other apps skip the
  // call - during an apps-database outage they are not held up by it. A spec
  // that could not be read counts as "may have one". All of it runs under
  // the user's device-issuing lock (lib/device-link.ts withIssuingLock): a
  // provision in flight finishes and records its mark first, and one that
  // starts later finds the row gone and creates nothing.
  const userId = userData.user.id;
  const refused = await withIssuingLock(userId, async () => {
    const { spec, found } = await readProjectSpec(writer, userId, slug);
    if ((!found || mayHaveDevice(deviceFeedOf(spec))) && !(await removeProjectDevices(slug))) {
      return NextResponse.json({ error: '연결된 기기를 정리하지 못해 삭제하지 않았어요. 잠시 후 다시 시도해주세요.' }, { status: 503 });
    }

    const { data: deleted, error } = await writer
      .from('platform_projects')
      .delete()
      .eq('slug', slug)
      .eq('user_id', userId)
      .neq('status', 'building_apk')
      .or(chatLockFreeFilter(slug))
      .select('slug');
    if (error) {
      console.error(`delete of ${slug} failed:`, error.message);
      return NextResponse.json({ error: '삭제하지 못했어요. 잠시 후 다시 시도해주세요.' }, { status: 500 });
    }
    if (!deleted || deleted.length === 0) {
      return NextResponse.json({ error: '작업이 진행 중인 프로젝트는 삭제할 수 없어요. 끝난 뒤에 다시 시도해주세요.' }, { status: 409 });
    }
    return null;
  });
  if (refused) return refused;

  removeProjectFiles(slug);

  return NextResponse.json({ ok: true });
}
