import { NextResponse } from 'next/server';
import fs from 'fs';
import JSZip from 'jszip';
import { createClient } from '@/lib/supabase/server';
import { resolveProjectDir } from '@/lib/generated-projects';
import { archiveFileName, collectProjectArchive } from '@/lib/project-archive';

// Download the generated app as a .zip.
//
// Ownership is enforced by the select itself: platform_projects has RLS
// scoped to auth.uid() = user_id, so another user's slug returns no row.
// Same pattern as the code route - and unlike /preview/<slug>, which still
// has no ownership check at all (see PROBLEM.md #24).
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const { data: project } = await supabase
    .from('platform_projects')
    .select('slug, app_name')
    .eq('slug', slug)
    .single();
  if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 });

  const projectDir = resolveProjectDir(slug);
  if (!projectDir) return NextResponse.json({ error: 'Invalid project slug' }, { status: 400 });
  if (!fs.existsSync(projectDir)) {
    return NextResponse.json({ error: '아직 다운로드할 코드가 없습니다.' }, { status: 404 });
  }

  const entries = collectProjectArchive(projectDir);
  if (entries.length === 0) {
    return NextResponse.json({ error: '아직 다운로드할 코드가 없습니다.' }, { status: 404 });
  }

  // Everything nested under one folder so unzipping never scatters 200 files
  // into whatever directory the user happened to be in.
  const zip = new JSZip();
  const root = zip.folder(slug)!;
  for (const entry of entries) root.file(entry.path, entry.content);

  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const fileName = archiveFileName(project.app_name, slug);
  // Two filename parameters on purpose: app names here are usually Korean,
  // and a bare `filename=` may only carry ASCII. Browsers that understand
  // RFC 5987 take `filename*`; anything else falls back to the slug.
  const disposition =
    `attachment; filename="${slug}.zip"; ` +
    `filename*=UTF-8''${encodeURIComponent(fileName)}`;

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': disposition,
      'Content-Length': String(buffer.length),
      // The archive changes on every regeneration and is cheap to rebuild;
      // a cached copy would quietly hand back pre-modification code.
      'Cache-Control': 'no-store',
    },
  });
}
