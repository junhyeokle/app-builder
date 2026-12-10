import { NextResponse } from 'next/server';
import { appDataRouteContext, NO_STORE, refuseCrossSite } from '@/lib/app-data';
import { setPaused } from '@/lib/app-dashboard-state';

// Pause / resume the app's web link (lib/app-dashboard-state.ts). Owner only.
// Body: { paused: boolean }
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const checked = await appDataRouteContext(slug, 'action');
  if (!checked.ok) return checked.response;
  const body = (await request.json().catch(() => null)) as { paused?: unknown } | null;
  if (typeof body?.paused !== 'boolean') return NextResponse.json({ error: '잘못된 요청이에요.' }, { status: 400, headers: NO_STORE });
  const state = await setPaused(checked.ctx.slug, body.paused).catch(() => null);
  if (!state) return NextResponse.json({ error: '바꾸지 못했어요. 잠시 후 다시 시도해주세요.' }, { status: 500, headers: NO_STORE });
  return NextResponse.json({ pausedAt: state.pausedAt, log: state.log }, { headers: NO_STORE });
}
