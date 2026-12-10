import { NextResponse } from 'next/server';
import { appDataRouteContext, NO_STORE, refuseCrossSite } from '@/lib/app-data';
import { resetOwnerSeat, sharedAppInfo } from '@/lib/shared-app';

// "사장님 자리 비우기": the creator empties the owner seat of this project's multi-user app, so the owner code
// (owner-code/) can be used again - e.g. after claiming it with the wrong test account. Creator only (the same ownership
// check as every dashboard route), POST from the platform's own page. The former owner stays an ordinary member.
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const checked = await appDataRouteContext(slug, 'action');
  if (!checked.ok) return checked.response;
  const info = await sharedAppInfo(checked.ctx.slug);
  if (!info || !info.hasOwnerRole) return NextResponse.json({ error: '이 앱에는 비울 자리가 없어요.' }, { status: 404, headers: NO_STORE });
  const res = await resetOwnerSeat(checked.ctx.slug);
  if (!res.ok) return NextResponse.json({ error: '지금은 자리를 비우지 못했어요. 잠시 후 다시 시도해주세요.' }, { status: 503, headers: NO_STORE });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
