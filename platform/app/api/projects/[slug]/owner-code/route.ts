import { NextResponse } from 'next/server';
import { appDataRouteContext, NO_STORE, refuseCrossSite } from '@/lib/app-data';
import { getOwnerCode } from '@/lib/relay';
import { sharedAppInfo } from '@/lib/shared-app';

// The owner code of this project's multi-user app, for its creator only: they
// type it in the app (profile -> owner sign-in, membership.claimOwner) to take
// the app's owner seat. POST with a JSON body from the platform's own page
// (refuseCrossSite), after the same ownership check as every dashboard route.
// The code is in this one response only: never logged, cached or stored.
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const checked = await appDataRouteContext(slug, 'action');
  if (!checked.ok) return checked.response;
  const info = await sharedAppInfo(checked.ctx.slug);
  if (!info || !info.hasOwnerRole) return NextResponse.json({ shared: false }, { headers: NO_STORE });
  if (info.ownerClaimed) return NextResponse.json({ shared: true, claimed: true }, { headers: NO_STORE });
  const res = await getOwnerCode(checked.ctx.slug);
  if (!res.ok) {
    return NextResponse.json({ error: '지금은 코드를 만들 수 없어요. 잠시 후 다시 시도해주세요.' }, { status: 503, headers: NO_STORE });
  }
  return NextResponse.json({ shared: true, claimed: false, code: res.code, validUntil: res.validUntil, noExpiry: res.noExpiry }, { headers: NO_STORE });
}
