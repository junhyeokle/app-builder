import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { projectWriter, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/supabase/admin';
import { lockRefusal, releaseProjectLock, takeProjectLock } from '@/lib/generator-runs';
import { appDataRouteContext, NO_STORE, refuseCrossSite } from '@/lib/app-data';
import { LOGIN_METHODS, setLoginMethod, sharedAppInfo, type LoginMethod } from '@/lib/shared-app';

// The login method of this project's multi-user app: one update of the app's registry row (what the relay reads) and the
// project's data files; no table, row, member or role is touched. Accounts made with the old method can no longer sign in
// with it, and the built login screen must be remade (the dashboard asks first and says so). Creator only, POST { login }.
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const checked = await appDataRouteContext(slug, 'action');
  if (!checked.ok) return checked.response;
  let login: unknown;
  try {
    login = ((await request.json()) as { login?: unknown })?.login;
  } catch {
    login = undefined;
  }
  if (typeof login !== 'string' || !LOGIN_METHODS.includes(login as LoginMethod)) {
    return NextResponse.json({ error: '로그인 방식을 다시 골라 주세요.' }, { status: 400, headers: NO_STORE });
  }
  const info = await sharedAppInfo(checked.ctx.slug);
  if (!info) return NextResponse.json({ error: '이 앱은 여러 사람이 함께 쓰는 앱이 아니에요.' }, { status: 404, headers: NO_STORE });
  // The project lock (the chat route's): never alongside a chat turn, a build or an APK build, which read and write the
  // same project files - the hosted data and the project's spec/client would end up out of step.
  const writer = projectWriter(await createClient());
  if (!writer) return NextResponse.json({ error: SERVICE_UNAVAILABLE_MESSAGE }, { status: 503, headers: NO_STORE });
  const { userId } = checked.ctx;
  const lockedAt = await takeProjectLock(writer, userId, checked.ctx.slug, '로그인 방식을 바꾸고 있어요...');
  if (!lockedAt) {
    return NextResponse.json(
      await lockRefusal(writer, userId, checked.ctx.slug, '이 프로젝트에서 다른 작업이 진행 중이에요. 끝난 뒤에 다시 시도해 주세요.'),
      { status: 409, headers: NO_STORE }
    );
  }
  let res: Awaited<ReturnType<typeof setLoginMethod>>;
  try {
    res = await setLoginMethod(checked.ctx.slug, login as LoginMethod);
  } finally {
    await releaseProjectLock(writer, userId, checked.ctx.slug, lockedAt);
  }
  if (!res.ok) {
    const message = res.code === 'bad_value' ? '이 앱에는 그 로그인 방식을 쓸 수 없어요.' : '지금은 로그인 방식을 바꾸지 못했어요. 잠시 후 다시 시도해주세요.';
    return NextResponse.json({ error: message }, { status: res.code === 'bad_value' ? 400 : 503, headers: NO_STORE });
  }
  return NextResponse.json({ ok: true, login }, { headers: NO_STORE });
}
