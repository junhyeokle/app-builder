import { NextResponse } from 'next/server';
import { appDataAdmin, appDataError, appDataRouteContext, NO_STORE, refuseCrossSite } from '@/lib/app-data';
import { appendDashboardLog } from '@/lib/app-dashboard-state';
import { fieldName, kindName } from '@/lib/app-data-words';
import { createClient } from '@/lib/supabase/server';
import { projectWriter } from '@/lib/supabase/admin';
import { readProjectSpec } from '@/lib/device-link';

// One item, owner only: what deleting it would also change ("impact"),
// delete it, or change some of its plain fields. One item per request. The
// CLI re-checks everything (the app's own tables, existing editable columns,
// value types, the old value still being there).
//
// Body: { action: 'impact' | 'delete' | 'update', table, id,
//         changes?: [{ column, value, expect }] }

const shortValue = (v: unknown) => {
  const s = typeof v === 'boolean' ? (v ? '예' : '아니요') : v === null || v === undefined ? '(비어 있음)' : String(v);
  return s.length > 40 ? `${s.slice(0, 40)}…` : s;
};

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = body?.action;
  const kind = action === 'impact' ? 'read' : 'action';
  const checked = await appDataRouteContext(slug, kind);
  if (!checked.ok) return checked.response;
  const bad = () => NextResponse.json({ error: '잘못된 요청이에요.' }, { status: 400, headers: NO_STORE });

  const table = typeof body?.table === 'string' ? body.table : '';
  const id = typeof body?.id === 'string' ? body.id : '';
  if (!/^[a-z0-9_]{1,62}$/.test(table) || !id || id.length > 200) return bad();

  let args: string[];
  let changes: { column: string; value: unknown; expect: unknown }[] = [];
  if (action === 'impact') args = ['impact', checked.ctx.slug, table, id];
  else if (action === 'delete') args = ['delete-row', checked.ctx.slug, table, id];
  else if (action === 'update') {
    if (!Array.isArray(body?.changes) || body.changes.length === 0 || body.changes.length > 20) return bad();
    changes = (body.changes as Record<string, unknown>[]).map((c) => ({ column: String(c?.column ?? ''), value: c?.value, expect: c?.expect ?? null }));
    if (changes.some((c) => !/^[a-z_][a-z0-9_]{0,62}$/.test(c.column))) return bad();
    args = ['update-row', checked.ctx.slug, table, id, JSON.stringify(changes)];
  } else return bad();

  const res = await appDataAdmin(args);
  if (!res.ok) {
    const { status, message } = appDataError(res.code);
    return NextResponse.json({ error: message }, { status, headers: NO_STORE });
  }
  if (action === 'impact') return NextResponse.json(res.data, { headers: NO_STORE });

  // The app's own name for this kind (its dashboard spec), else the built-in word.
  const writer = projectWriter(await createClient());
  const stored = writer ? (await readProjectSpec(writer, checked.ctx.userId, checked.ctx.slug)).spec : null;
  const labels = (stored?.dashboard as { labels?: Record<string, unknown> } | undefined)?.labels;
  const noun = typeof labels?.[table] === 'string' ? (labels[table] as string) : kindName(table);
  const text =
    action === 'delete'
      ? `‘${noun}’ 항목 1개를 지웠어요.`
      : `‘${noun}’ 항목 1개를 고쳤어요: ${changes.map((c) => `${fieldName(c.column)} ${shortValue(c.expect)} → ${shortValue(c.value)}`).join(', ')}`;
  const state = await appendDashboardLog(checked.ctx.slug, text).catch(() => null);
  return NextResponse.json({ ok: true, message: action === 'delete' ? '지웠어요.' : '고쳤어요.', log: state?.log ?? null, logSaved: !!state }, { headers: NO_STORE });
}
