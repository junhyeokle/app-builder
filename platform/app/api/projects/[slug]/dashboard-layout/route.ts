import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { projectWriter, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/supabase/admin';
import { appDataRouteContext, NO_STORE, refuseCrossSite } from '@/lib/app-data';
import { cleanLayout, saveDashboardLayout } from '@/lib/dashboard-spec';

// The creator's arrangement of their dashboard ("대시보드 구성 바꾸기"):
// section order and hidden sections, by section id. Owner only.
// Body: { layout: { order: string[], hidden: string[] } }
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const checked = await appDataRouteContext(slug, 'action');
  if (!checked.ok) return checked.response;
  const body = (await request.json().catch(() => null)) as { layout?: unknown } | null;
  const layout = cleanLayout(body?.layout);
  if (!layout) return NextResponse.json({ error: '잘못된 요청이에요.' }, { status: 400, headers: NO_STORE });
  const writer = projectWriter(await createClient());
  if (!writer) return NextResponse.json({ error: SERVICE_UNAVAILABLE_MESSAGE }, { status: 503, headers: NO_STORE });
  const saved = await saveDashboardLayout(writer, checked.ctx.userId, checked.ctx.slug, layout);
  if (!saved) {
    return NextResponse.json({ error: '구성을 저장하지 못했어요. 앱을 고치는 중이면 끝난 뒤에 다시 해 주세요.' }, { status: 409, headers: NO_STORE });
  }
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
