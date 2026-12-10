import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { projectWriter, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/supabase/admin';
import { appDataAdmin, appDataError, appDataRouteContext, NO_STORE } from '@/lib/app-data';
import { ensureDashboardSpec } from '@/lib/dashboard-spec';

// This app's own dashboard sections (lib/dashboard-spec.ts) with their
// numbers and items. The spec is read (or proposed) server-side and handed
// to the CLI from storage, never from the request; the CLI validates it
// against the app's catalog again before any query.
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const checked = await appDataRouteContext(slug, 'read');
  if (!checked.ok) return checked.response;
  const writer = projectWriter(await createClient());
  if (!writer) return NextResponse.json({ error: SERVICE_UNAVAILABLE_MESSAGE }, { status: 503, headers: NO_STORE });

  const ensured = await ensureDashboardSpec(writer, checked.ctx.userId, checked.ctx.slug);
  if (!ensured.ok) {
    const { status, message } = appDataError(ensured.code);
    return NextResponse.json({ error: message }, { status, headers: NO_STORE });
  }
  const dashboard = ensured.dashboard;
  if (!dashboard) return NextResponse.json({ spec: null, layout: null, sections: [] }, { headers: NO_STORE });

  const res = await appDataAdmin(['widgets', checked.ctx.slug, JSON.stringify({ version: dashboard.version, source: dashboard.source, labels: dashboard.labels, fields: dashboard.fields, sections: dashboard.sections })]);
  if (!res.ok) {
    const { status, message } = appDataError(res.code);
    return NextResponse.json({ error: message }, { status, headers: NO_STORE });
  }
  return NextResponse.json(
    { spec: res.data.spec ?? null, layout: dashboard.layout ?? null, madeAt: dashboard.madeAt, sections: res.data.sections ?? [] },
    { headers: NO_STORE }
  );
}
