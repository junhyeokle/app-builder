import 'server-only';
import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { projectWriter, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/supabase/admin';
import { isValidSlug } from '@/lib/generated-projects';
import { ACCOUNT_DELETING_MESSAGE, isAccountDeleting } from '@/lib/account-marker';
import { allowDeviceRequest, deviceFeedOf, DEVICE_RATE_MESSAGE, NO_FEED_MESSAGE, readProjectSpec, type DeviceFeed } from '@/lib/device-link';

export type DeviceRouteContext = {
  userId: string;
  slug: string;
  /** The project writer (service-role client when configured), for spec reads/writes. */
  writer: SupabaseClient;
  feed: DeviceFeed;
  /** progress_stage of the row: non-null while a chat turn holds the project. */
  progressStage: string | null;
};

/**
 * The checks every /api/projects/[slug]/device/* route makes, in the same
 * order as the other project routes: slug shape, signed in, not being
 * deleted, ownership through RLS with the user's own session, a writer, a
 * per-user request budget, and a device feed on the project.
 */
export async function deviceRouteContext(
  slug: string,
  kind: 'status' | 'action'
): Promise<{ ok: true; ctx: DeviceRouteContext } | { ok: false; response: NextResponse }> {
  const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => ({
    ok: false as const,
    response: NextResponse.json({ error, ...extra }, { status }),
  });
  if (!isValidSlug(slug)) return fail(400, '잘못된 프로젝트 주소예요.');

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return fail(401, '로그인이 필요해요. 다시 로그인해주세요.');
  const userId = userData.user.id;
  if (isAccountDeleting(userId)) return fail(409, ACCOUNT_DELETING_MESSAGE);

  const { data: project } = await supabase.from('platform_projects').select('slug, progress_stage').eq('slug', slug).maybeSingle();
  if (!project) return fail(404, '프로젝트를 찾을 수 없어요.');

  const writer = projectWriter(supabase);
  if (!writer) return fail(503, SERVICE_UNAVAILABLE_MESSAGE);
  if (!allowDeviceRequest(userId, kind)) return fail(429, DEVICE_RATE_MESSAGE);

  const { spec, found } = await readProjectSpec(writer, userId, slug);
  if (!found) return fail(404, '프로젝트를 찾을 수 없어요.');
  const feed = deviceFeedOf(spec);
  if (!feed) return fail(404, NO_FEED_MESSAGE, { noFeed: true });

  return { ok: true, ctx: { userId, slug, writer, feed, progressStage: (project.progress_stage as string | null) ?? null } };
}
