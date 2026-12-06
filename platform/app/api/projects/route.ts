import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createProject } from '@/lib/project-store';

// Never `*`: last_error holds raw generator output (server paths) and spec the
// internal requirements; neither belongs in a browser response.
const PROJECT_LIST_COLUMNS = 'slug, app_name, status, mode, apk_url, preview_version, created_at';

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const { name, mode } = await request.json().catch(() => ({ name: undefined, mode: undefined }));

  // The slug is generated server-side (lib/project-store.ts), never taken
  // from the request.
  const result = await createProject(supabase, userData.user.id, {
    name: typeof name === 'string' ? name.trim().slice(0, 60) || null : null,
    // Freeform is the product path (app/page.tsx creates only freeform);
    // the template pipeline only when a caller asks for it by name.
    mode: mode === 'template' ? 'template' : 'freeform',
    columns: PROJECT_LIST_COLUMNS,
  });
  if (!result.ok) return NextResponse.json({ error: result.message }, { status: result.status });
  return NextResponse.json(result.project);
}

export async function GET() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('platform_projects')
    .select(PROJECT_LIST_COLUMNS)
    .order('created_at', { ascending: false });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}
