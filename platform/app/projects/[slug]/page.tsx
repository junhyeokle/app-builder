import fs from 'fs';
import path from 'path';
import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { expireStaleApkBuild } from '@/lib/generator-runs';
import { getAdminClient, projectWriter } from '@/lib/supabase/admin';
import { isMissingModelColumn, modelColumnMissing, noteModelColumnMissing } from '@/lib/project-model';
import { deviceFeedOf, publicFeed, readProjectSpec, REASON_SERVER_SETUP } from '@/lib/device-link';
import { resolveProjectDir } from '@/lib/generated-projects';
import { validateSheet } from '@/lib/design-sheet';
import { hasKitPreview, KIT_PREVIEW_PATH, loadMoods } from '@/lib/sheet-moods';
import { describeFailure } from '@/lib/user-errors';
import { ProjectWorkspace } from './project-workspace';
import { PROJECT_LIST_COLUMNS, PROJECT_PAGE_SIZE } from './project-list';

// Only what the workspace renders. This row is serialised into the page, and
// `*` used to ship last_error (raw generator output with server paths) and
// the stored spec to the browser. Keep in sync with the Project type in
// project-workspace.tsx.
const WORKSPACE_COLUMNS = 'slug, app_name, status, mode, apk_url, messages, preview_version';

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { slug } = await params;
  // `?ask=`: a message the dashboard prefills in the chat box (e.g. after a login-method change). Only typed in, never
  // sent: the creator reads it and sends it themselves, since a modification costs.
  const ask = (await searchParams).ask;
  const initialDraft = typeof ask === 'string' ? ask.slice(0, 500) : '';
  const supabase = await createClient();

  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) notFound();

  // A build whose process died without reporting would otherwise show as
  // building forever, with no way to retry. Scoped to the signed-in user:
  // the writer may be the service-role client, which RLS does not restrict.
  // Skipped when no writer is available (production without the key).
  const writer = projectWriter(supabase);
  if (writer) await expireStaleApkBuild(writer, userData.user.id, slug);

  // V0.3: the workspace now carries its own project sidebar, so the list is
  // fetched here alongside the open project. Both queries are scoped by RLS
  // (auth.uid() = user_id), so this cannot list someone else's projects.
  const [{ data: project }, { data: projects }] = await Promise.all([
    supabase.from('platform_projects').select(WORKSPACE_COLUMNS).eq('slug', slug).single(),
    supabase
      .from('platform_projects')
      .select(PROJECT_LIST_COLUMNS)
      .order('created_at', { ascending: false })
      .order('slug', { ascending: false })
      .limit(PROJECT_PAGE_SIZE + 1),
  ]);

  if (!project) notFound();

  // The project's stored generation model, read on its own so that a
  // database without the column yet (migration not applied) still renders
  // the workspace; lib/project-model.ts.
  let generationModel: string | null = null;
  if (!modelColumnMissing()) {
    const { data, error } = await supabase.from('platform_projects').select('generation_model').eq('slug', slug).maybeSingle();
    if (isMissingModelColumn(error)) noteModelColumnMissing();
    else if (typeof data?.generation_model === 'string') generationModel = data.generation_model;
  }

  // The device feed (device link) lives in spec, which signed-in users may
  // not read, so it comes through the writer, scoped to the user. Only its
  // public part reaches the page. When it cannot be read (no service-role
  // key) but the project is a device app - the generator writes
  // src/lib/device-config.ts only for those - the panel still shows, with
  // the reason, instead of disappearing.
  const spec = writer ? (await readProjectSpec(writer, userData.user.id, slug)).spec : null;
  const deviceFeed = deviceFeedOf(spec);
  const projectDir = deviceFeed ? null : resolveProjectDir(slug);
  const deviceUnavailable =
    projectDir && fs.existsSync(path.join(projectDir, 'src', 'lib', 'device-config.ts'))
      ? getAdminClient()
        ? '이 앱의 기기 설정 기록을 찾지 못했어요.'
        : REASON_SERVER_SETUP
      : null;

  // The start screen's blank project is deliberately NOT listed. "/" reuses
  // one rather than creating a new row each visit (see app/page.tsx), so it
  // exists as soon as someone lands on the start screen - and listing it put
  // an entry called "새 프로젝트" in the sidebar right under a button of the
  // same name, for something the user had not made yet. It appears once it
  // has a conversation, which is the point at which it is a real project.
  // One extra row was asked for only to know whether older projects exist.
  const firstPage = (projects ?? []).slice(0, PROJECT_PAGE_SIZE);
  const lastRow = firstPage[firstPage.length - 1];
  const moreAfter =
    (projects?.length ?? 0) > PROJECT_PAGE_SIZE && lastRow ? { created_at: lastRow.created_at, slug: lastRow.slug } : null;
  const listed = firstPage
    .filter((p) => p.app_name || p.first_request)
    .map(({ slug, app_name, status, mode, first_request }) => ({ slug, app_name, status, mode, first_request }));

  // The design sheet (설계서), from the same server-only spec: editable while
  // planned, read-only once the app exists. Only the checked sheet and its
  // version reach the page, never the rest of the spec.
  const moods = loadMoods();
  const sheet = validateSheet(spec?.sheet, { moods }).sheet;
  const sheetVersion = typeof spec?.sheetVersion === 'number' && Number.isInteger(spec.sheetVersion) ? spec.sheetVersion : 1;

  // A failed APK build: why, as the creator's message (lib/user-errors.ts) -
  // never the raw last_error, which signed-in users may not read and which
  // holds server output. Read through the writer, scoped to the user.
  let apkFailure: { message: string; detail?: string } | null = null;
  if (project.status === 'apk_failed' && writer) {
    const { data } = await writer.from('platform_projects').select('last_error').eq('slug', slug).eq('user_id', userData.user.id).maybeSingle();
    const { message, detail } = describeFailure(data?.last_error ?? '', 'apk');
    apkFailure = detail ? { message, detail } : { message };
  }

  const email = userData.user?.email ?? '';
  return (
    <ProjectWorkspace
      initialProject={project}
      projects={listed}
      moreAfter={moreAfter}
      accountLabel={email ? email.split('@')[0] : '내 계정'}
      storedModel={generationModel}
      userKey={userData.user.id}
      deviceFeed={deviceFeed ? publicFeed(deviceFeed) : null}
      deviceUnavailable={deviceUnavailable}
      sheet={sheet ? { sheet, version: sheetVersion } : null}
      moods={moods}
      kitPreview={hasKitPreview() ? KIT_PREVIEW_PATH : null}
      apkFailure={apkFailure}
      initialDraft={initialDraft}
    />
  );
}
