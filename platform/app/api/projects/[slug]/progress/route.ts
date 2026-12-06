import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { isValidSlug } from '@/lib/generated-projects';

// Lightweight polling endpoint - the frontend hits this every second or so
// while a chat POST is in flight (which can take anywhere from a few
// seconds to a couple minutes for freeform) to show a human-readable stage
// ("코드를 작성하고 있어요...") instead of one undifferentiated spinner.
// The generator scripts (generator/lib/progress.js) write this value
// directly to the DB as a side channel; it's cosmetic only and never
// affects the actual generation result.
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!isValidSlug(slug)) return NextResponse.json({ error: 'Invalid project slug' }, { status: 400 });

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  // RLS-scoped: someone else's project and a missing one both come back empty.
  const { data } = await supabase.from('platform_projects').select('progress_stage').eq('slug', slug).maybeSingle();
  if (!data) return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  return NextResponse.json({ progress_stage: data.progress_stage ?? null });
}
