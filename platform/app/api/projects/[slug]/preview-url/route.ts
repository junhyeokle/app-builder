import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getPreviewConfig, mintPreviewToken, previewOriginFor, warnIfPreviewSharesOrigin } from '@/lib/preview-origin';

// Where the workspace iframe loads the preview from. With PREVIEW_ORIGIN set
// this mints a short-lived signed link on the preview origin (this project's
// own, with a {slug} pattern), for the project's owner only; otherwise it is
// the same-origin path. See lib/preview-origin.ts.
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: '로그인이 필요해요.' }, { status: 401 });

  // RLS scopes platform_projects to auth.uid() = user_id: someone else's slug
  // returns no row.
  const { data: project } = await supabase.from('platform_projects').select('slug').eq('slug', slug).maybeSingle();
  if (!project) return NextResponse.json({ error: '프로젝트를 찾지 못했어요.' }, { status: 404 });

  const config = getPreviewConfig();
  warnIfPreviewSharesOrigin(config);
  const noStore = { 'Cache-Control': 'private, no-store' };
  if (config.mode === 'shared') {
    return NextResponse.json({ url: `/preview/${slug}`, expiresAt: null }, { headers: noStore });
  }
  if (config.mode === 'misconfigured') {
    return NextResponse.json({ error: '지금은 미리보기를 열 수 없어요. 잠시 후 다시 시도해 주세요.' }, { status: 503 });
  }

  const origin = previewOriginFor(config, slug);
  if (!origin) return NextResponse.json({ error: '지금은 미리보기를 열 수 없어요. 잠시 후 다시 시도해 주세요.' }, { status: 503 });
  const { token, expiresAt } = mintPreviewToken(config.secret, slug);
  return NextResponse.json(
    { url: `${origin}/preview/${slug}/${token}`, expiresAt: expiresAt * 1000 },
    { headers: noStore }
  );
}
