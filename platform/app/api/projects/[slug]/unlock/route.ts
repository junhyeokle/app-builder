import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { projectWriter, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/supabase/admin';
import { isValidSlug } from '@/lib/generated-projects';
import { unlockProject } from '@/lib/generator-runs';

// "잠금 풀기": the project's creator releases a lock that has outlived its
// work - a chat turn or build whose server-side run died, or an APK build
// that never reported back. Offered by the workspace only when a turn was
// refused because of the lock and the lock is older than UNLOCK_AFTER_MS
// (lib/generator-runs.ts lockRefusal); the server checks the age again. A
// generator still running for the project is stopped first (as a cancel),
// an APK build is stopped and marked failed. See unlockProject.
export async function POST(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!isValidSlug(slug)) return NextResponse.json({ error: '잘못된 프로젝트 주소예요.' }, { status: 400 });

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: '로그인이 필요해요.' }, { status: 401 });

  // Ownership via RLS: someone else's slug returns no row. Every write in
  // unlockProject is also filtered on user_id (the writer bypasses RLS).
  const { data: project } = await supabase.from('platform_projects').select('slug').eq('slug', slug).maybeSingle();
  if (!project) return NextResponse.json({ error: '프로젝트를 찾지 못했어요.' }, { status: 404 });
  const writer = projectWriter(supabase);
  if (!writer) return NextResponse.json({ error: SERVICE_UNAVAILABLE_MESSAGE }, { status: 503 });

  const outcome = await unlockProject(writer, userData.user.id, slug);
  if (!outcome.ok) return NextResponse.json({ error: outcome.message }, { status: outcome.status });
  return NextResponse.json({ released: outcome.released });
}
