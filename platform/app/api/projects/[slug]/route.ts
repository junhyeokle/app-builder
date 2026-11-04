import { NextResponse } from 'next/server';
import fs from 'fs';
import { createClient } from '@/lib/supabase/server';
import { resolveProjectDir } from '@/lib/generated-projects';

export async function DELETE(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  // The slug is interpolated into a path that gets recursively removed below,
  // so validate it before touching the filesystem. Previously it went
  // straight into path.join() with no containment check at all, which let a
  // crafted slug (Next.js decodes "%2e%2e%2f" into "../") point rmSync at an
  // arbitrary directory - and the DB delete above silently matching zero rows
  // did not stop it.
  const projectDir = resolveProjectDir(slug);
  if (!projectDir) return NextResponse.json({ error: 'Invalid project slug' }, { status: 400 });

  // RLS (user_id = auth.uid()) ensures this only deletes the caller's own project.
  const { error } = await supabase.from('platform_projects').delete().eq('slug', slug);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  if (fs.existsSync(projectDir)) {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }

  return NextResponse.json({ ok: true });
}
