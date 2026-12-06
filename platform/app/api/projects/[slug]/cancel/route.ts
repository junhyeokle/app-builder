import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { projectWriter } from '@/lib/supabase/admin';
import { isValidSlug } from '@/lib/generated-projects';
import { cancelGeneratorRun, chatLockStaleBefore } from '@/lib/generator-runs';

// Stop the generator run in flight for this project.
//
// Aborting the browser's fetch alone is not enough and never was: the chat
// route spawns a child process, and dropping the HTTP connection leaves that
// child (and, for freeform, the Gemini call and Expo build beneath it)
// running to completion on the server. The user would see the request stop
// while the machine kept working and the credits kept burning. So cancelling
// is a request of its own.
//
// Nothing about the project is rolled back here. The chat route writes the
// conversation and status only after a run finishes, so a cancelled run has
// persisted nothing - the project is left exactly as it was before the
// message was sent. The one exception is a run killed midway through
// freeform.js's file-writing step, which can leave a partly written project
// directory on disk; the next successful generation clears it (freeform.js
// starts with fs.rmSync on the destination), but the preview can look broken
// until then.
export async function POST(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!isValidSlug(slug)) return NextResponse.json({ error: 'Invalid project slug' }, { status: 400 });

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  // Ownership via RLS, same as every other route here: someone else's slug
  // returns no row, so it can never reach cancelGeneratorRun.
  const { data: project } = await supabase
    .from('platform_projects')
    .select('slug')
    .eq('slug', slug)
    .single();
  if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 });

  const cancelled = cancelGeneratorRun(slug);

  // progress_stage doubles as the chat route's per-project lock, and only the
  // request holding it may release it - that request is also the one that
  // writes the conversation, and releasing early would let a resend read the
  // conversation before that write lands. So this clears only a STALE lock
  // (a run lost to a server restart); a live one is released by its owner.
  // (Skipped when no writer is available: production without the key.)
  const writer = projectWriter(supabase);
  if (!cancelled && writer) {
    await writer
      .from('platform_projects')
      .update({ progress_stage: null })
      .eq('slug', slug)
      .eq('user_id', userData.user.id)
      .lt('updated_at', chatLockStaleBefore());
  }

  return NextResponse.json({ cancelled });
}
