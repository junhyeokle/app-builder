import { NextResponse } from 'next/server';
import fs from 'fs';
import { createClient } from '@/lib/supabase/server';
import { resolveProjectDir } from '@/lib/generated-projects';
import { collectProjectSource } from '@/lib/project-source';

// Read-only source browser behind the workspace's "코드" panel (V0.3).
//
// This hands out the full text of generated source, so unlike the preview
// route (which serves an already-public static build) it checks ownership.
// The check is the select itself: platform_projects has RLS scoped to
// auth.uid() = user_id, so a slug belonging to someone else simply returns
// no row. See platform/supabase/schema.sql.
//
// Which files are readable, and why, is in lib/project-source.ts.
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const { data: project } = await supabase
    .from('platform_projects')
    .select('slug')
    .eq('slug', slug)
    .single();
  if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 });

  const projectDir = resolveProjectDir(slug);
  if (!projectDir) return NextResponse.json({ error: 'Invalid project slug' }, { status: 400 });
  if (!fs.existsSync(projectDir)) return NextResponse.json({ files: [] });

  return NextResponse.json({ files: collectProjectSource(projectDir) });
}
