import { NextResponse } from 'next/server';
import { appDataAdmin, appDataError, appDataRouteContext, NO_STORE } from '@/lib/app-data';

// One page of items of one kind. `table` is only a lookup key: the CLI
// resolves it in the app's own table list and refuses anything else.
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const checked = await appDataRouteContext(slug, 'read');
  if (!checked.ok) return checked.response;
  const url = new URL(request.url);
  const table = url.searchParams.get('table') ?? '';
  const page = Number(url.searchParams.get('page') ?? '0');
  if (!/^[a-z0-9_]{1,62}$/.test(table) || !Number.isInteger(page) || page < 0 || page > 5000) {
    return NextResponse.json({ error: '잘못된 요청이에요.' }, { status: 400, headers: NO_STORE });
  }
  const res = await appDataAdmin(['rows', checked.ctx.slug, table, `--page=${page}`, '--size=20']);
  if (!res.ok) {
    const { status, message } = appDataError(res.code);
    return NextResponse.json({ error: message }, { status, headers: NO_STORE });
  }
  return NextResponse.json(res.data, { headers: NO_STORE });
}
