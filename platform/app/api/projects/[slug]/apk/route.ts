import { NextResponse } from 'next/server';
import { spawn } from 'child_process';
import path from 'path';
import { createClient } from '@/lib/supabase/server';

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
function spawnDetachedGeneratorScript(scriptName: string, slug: string) {
  const child = spawn('node', [scriptName, slug], {
    cwd: GENERATOR_DIR,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const { data: project } = await supabase.from('platform_projects').select('*').eq('slug', slug).single();
  if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 });

  // Build takes several minutes - fire-and-forget. build-apk-and-record.js
  // writes the result (status + apk_url) back to this project's row itself
  // once done, since it can't own this HTTP response that long.
  //
  spawnDetachedGeneratorScript('build-apk-and-record.js', slug);

  await supabase.from('platform_projects').update({ status: 'building_apk' }).eq('slug', slug);

  return NextResponse.json({ status: 'building_apk' });
}
