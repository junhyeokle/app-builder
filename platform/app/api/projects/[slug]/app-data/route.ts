import { NextResponse } from 'next/server';
import { appDataAdmin, appDataError, appDataRouteContext, NO_STORE } from '@/lib/app-data';

// The dashboard's overview of the app's own data: kinds with counts and
// fields, people who saved something (anonymous labels), new items per day.
// Owner-checked before the CLI runs (lib/app-data.ts).
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const checked = await appDataRouteContext(slug, 'read');
  if (!checked.ok) return checked.response;
  const res = await appDataAdmin(['overview', checked.ctx.slug]);
  if (!res.ok) {
    const { status, message } = appDataError(res.code);
    return NextResponse.json({ error: message }, { status, headers: NO_STORE });
  }
  return NextResponse.json(res.data, { headers: NO_STORE });
}
