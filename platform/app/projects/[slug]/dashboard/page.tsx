import fs from 'fs';
import path from 'path';
import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { projectWriter } from '@/lib/supabase/admin';
import { resolveProjectDir } from '@/lib/generated-projects';
import { CHAT_LOCK_STALE_MS } from '@/lib/generator-runs';
import { toUserMessage } from '@/lib/user-errors';
import { getPreviewConfig } from '@/lib/preview-origin';
import { readDashboardState } from '@/lib/app-dashboard-state';
import { DashboardView, type AppState } from './dashboard-view';

/** Whether a chat turn's lock is recent enough to still be running (as the delete route judges it). */
function isRecent(updatedAt: string): boolean {
  return Date.now() - Date.parse(updatedAt) < CHAT_LOCK_STALE_MS;
}

// The app's dashboard: where the creator comes back to after building.
// Everything shown comes from real state: the project row, the built preview
// on disk, the preview link configuration, the dashboard's own state file and
// (fetched by the page) the app's data through /api/projects/[slug]/app-data.
export default async function DashboardPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) notFound();

  // RLS: someone else's slug returns no row.
  const { data: project } = await supabase
    .from('platform_projects')
    .select('slug, app_name, status, preview_version, progress_stage, updated_at')
    .eq('slug', slug)
    .maybeSingle();
  if (!project) notFound();

  // last_error is not readable by signed-in users: read through the writer,
  // scoped to the owner, and only its plain-language translation is sent.
  let failReason: string | null = null;
  if (project.status === 'failed') {
    const writer = projectWriter(supabase);
    const { data } = writer
      ? await writer.from('platform_projects').select('last_error').eq('slug', slug).eq('user_id', userData.user.id).maybeSingle()
      : { data: null };
    failReason = toUserMessage(data?.last_error ?? '');
  }

  const projectDir = resolveProjectDir(slug);
  let builtAt: string | null = null;
  try {
    if (projectDir) builtAt = fs.statSync(path.join(projectDir, 'dist', 'index.html')).mtime.toISOString();
  } catch {
    builtAt = null;
  }

  const building = project.progress_stage !== null && isRecent(project.updated_at);
  const status = String(project.status);
  const app: AppState = {
    phase: building ? 'building' : status === 'failed' ? 'failed' : builtAt ? 'built' : 'not_built',
    failReason,
    builtAt,
    version: typeof project.preview_version === 'number' && project.preview_version > 0 ? project.preview_version : null,
    apk: status === 'building_apk' ? 'building' : status === 'apk_failed' ? 'failed' : status === 'ready_with_apk' ? 'ready' : null,
  };

  const config = getPreviewConfig();
  const previewMode = config.mode === 'separate' ? 'separate' : config.mode === 'shared' ? 'shared' : 'unavailable';
  const { state, corrupt } = readDashboardState(slug);

  return (
    <DashboardView
      slug={slug}
      initialName={(project.app_name as string | null) ?? null}
      app={app}
      previewMode={previewMode}
      initialPausedAt={state.pausedAt}
      initialLog={state.log}
      stateBroken={corrupt}
    />
  );
}
