import { NextResponse } from 'next/server';
import { appDataRouteContext, NO_STORE } from '@/lib/app-data';
import { sharedAppInfo } from '@/lib/shared-app';

// Whether this app is a multi-user app, and its roles / member counts / owner
// seat (lib/shared-app.ts). Owner only; read-only. Not a multi-user app (or
// the facts cannot be read): { shared: false }.
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const checked = await appDataRouteContext(slug, 'read');
  if (!checked.ok) return checked.response;
  const info = await sharedAppInfo(checked.ctx.slug);
  return NextResponse.json(info ? { shared: true, ...info } : { shared: false }, { headers: NO_STORE });
}
