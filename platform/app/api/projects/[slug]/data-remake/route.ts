import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { projectWriter, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/supabase/admin';
import { lockRefusal, releaseProjectLock, takeProjectLock } from '@/lib/generator-runs';
import { appDataRouteContext, NO_STORE, refuseCrossSite } from '@/lib/app-data';
import { remakeSharedData, sharedAppInfo } from '@/lib/shared-app';

// "데이터 다시 만들기": this project's multi-user app gets its tables, roles and join settings made again from its data spec
// (with the data changes the creator asked for in the chat since). Every saved test row, member, role and the owner seat
// are gone; other apps are untouched (generator/lib/shared-data/provision.js reprovision: one transaction, this prefix only).
// Creator only, POST { confirm: true } - the page asks first, in the page.
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const checked = await appDataRouteContext(slug, 'action');
  if (!checked.ok) return checked.response;
  let confirm: unknown;
  try {
    confirm = ((await request.json()) as { confirm?: unknown })?.confirm;
  } catch {
    confirm = undefined;
  }
  if (confirm !== true) return NextResponse.json({ error: '확인을 먼저 눌러 주세요.' }, { status: 400, headers: NO_STORE });
  const info = await sharedAppInfo(checked.ctx.slug);
  if (!info) return NextResponse.json({ error: '이 앱은 여러 사람이 함께 쓰는 앱이 아니에요.' }, { status: 404, headers: NO_STORE });
  // The project lock (the chat route's): never alongside a chat turn, a build or an APK build, which read and write the
  // same project files - the hosted data and the project's spec/client would end up out of step.
  const writer = projectWriter(await createClient());
  if (!writer) return NextResponse.json({ error: SERVICE_UNAVAILABLE_MESSAGE }, { status: 503, headers: NO_STORE });
  const { userId } = checked.ctx;
  const lockedAt = await takeProjectLock(writer, userId, checked.ctx.slug, '데이터를 다시 만들고 있어요...');
  if (!lockedAt) {
    return NextResponse.json(
      await lockRefusal(writer, userId, checked.ctx.slug, '이 프로젝트에서 다른 작업이 진행 중이에요. 끝난 뒤에 다시 시도해 주세요.'),
      { status: 409, headers: NO_STORE }
    );
  }
  let res: Awaited<ReturnType<typeof remakeSharedData>>;
  try {
    res = await remakeSharedData(checked.ctx.slug);
  } finally {
    await releaseProjectLock(writer, userId, checked.ctx.slug, lockedAt);
  }
  if (!res.ok) {
    const message = res.code === 'spec_invalid'
      ? '요청하신 데이터 변경을 규칙에 맞게 만들지 못했어요. 데이터는 그대로예요. 변경 내용을 조금 바꿔서 다시 요청해 주세요.'
      : '지금은 데이터를 다시 만들지 못했어요. 데이터는 그대로예요. 잠시 후 다시 시도해주세요.';
    return NextResponse.json({ error: message }, { status: res.code === 'spec_invalid' ? 422 : 503, headers: NO_STORE });
  }
  return NextResponse.json({ ok: true, changed: res.data.changed === true, tables: Array.isArray(res.data.tables) ? res.data.tables.length : 0 }, { headers: NO_STORE });
}
