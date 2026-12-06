import 'server-only';
import { createHmac } from 'crypto';
import { getAdminClient, SERVICE_UNAVAILABLE_MESSAGE, serviceKeyRequired } from '@/lib/supabase/admin';

// Per-user cost and abuse limits (ISS-0005). Every chat turn starts a model
// call (a generation can be a Gemini Pro call with 32k output tokens plus
// repairs) and every APK build an EAS build, and sign-up is open, so without
// these one account could spend the owner's credits without bound.
//
// Configured through env; an unset or malformed value uses the default. Daily
// limits are a rolling 24-hour window, so there is no time-zone question and
// no midnight burst.
//
//   APP_BUILDER_MAX_QUESTIONS_PER_DAY        chat turns on a project that has no
//                                            app yet (each is a discovery model
//                                            call)                       default 60
//   APP_BUILDER_MAX_GENERATIONS_PER_DAY      turns that actually build an app
//                                            (claimed before every pre-build
//                                            turn, given back if it ends as a
//                                            question)                   default 10
//   APP_BUILDER_MAX_MODIFICATIONS_PER_DAY    chat turns on a built app    default 30
//   APP_BUILDER_MAX_APK_BUILDS_PER_DAY       APK builds started           default 3
//   APP_BUILDER_MAX_PROJECTS_PER_USER        projects one account holds   default 20
//   APP_BUILDER_MAX_CONCURRENT_GENERATIONS   chat turns running at once on
//                                            this server, all users       default 3
//   APP_BUILDER_MAX_CONCURRENT_TURNS_PER_USER  ...of which one user       default 1
//   APP_BUILDER_MAX_GLOBAL_PAID_TURNS_PER_DAY  generations + modifications,
//                                            all users together            default 300
//   APP_BUILDER_MAX_GLOBAL_APK_BUILDS_PER_DAY  APK builds, all users       default 20
//
// The daily limits need the platform_usage_events table
// (supabase/migrations/2026-12-01_usage_events.sql), the service-role key -
// users must not be able to read or delete their own usage - and
// APP_BUILDER_USAGE_KEY_SALT (see usageKey). Without the key they are not
// enforced in development (one warning) and refuse the work in production
// (lib/supabase/admin.ts serviceKeyRequired). The project cap and the
// concurrency caps work either way.

export type UsageKind = 'question' | 'generation' | 'modification' | 'apk_build';

/** The signed-in user, as far as usage is concerned. */
export type UsageUser = { id: string; email?: string | null };

const DAY_MS = 24 * 60 * 60 * 1000;

const DAILY: Record<UsageKind, { env: string; fallback: number; label: string }> = {
  question: { env: 'APP_BUILDER_MAX_QUESTIONS_PER_DAY', fallback: 60, label: '앱 만들기 대화는' },
  generation: { env: 'APP_BUILDER_MAX_GENERATIONS_PER_DAY', fallback: 10, label: '앱 생성은' },
  modification: { env: 'APP_BUILDER_MAX_MODIFICATIONS_PER_DAY', fallback: 30, label: '앱 수정은' },
  apk_build: { env: 'APP_BUILDER_MAX_APK_BUILDS_PER_DAY', fallback: 3, label: 'APK 빌드는' },
};

function envLimit(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    console.warn(`[platform] ${name}=${JSON.stringify(raw)} is not a non-negative integer; using ${fallback}.`);
    return fallback;
  }
  return value;
}

export function maxProjectsPerUser(): number {
  return envLimit('APP_BUILDER_MAX_PROJECTS_PER_USER', 20);
}

export function maxConcurrentGenerations(): number {
  return envLimit('APP_BUILDER_MAX_CONCURRENT_GENERATIONS', 3);
}

export function maxConcurrentTurnsPerUser(): number {
  return envLimit('APP_BUILDER_MAX_CONCURRENT_TURNS_PER_USER', 1);
}

export const TOO_MANY_PROJECTS_MESSAGE = (max: number) =>
  `프로젝트는 한 계정에 ${max}개까지 만들 수 있어요. 쓰지 않는 프로젝트를 삭제한 뒤 다시 시도해주세요.`;

export const SERVER_BUSY_MESSAGE =
  '지금 앱을 만들고 있는 사람이 많아서 요청을 시작하지 못했어요. 1~2분 뒤에 다시 보내주세요.';

export const USER_BUSY_MESSAGE =
  '다른 프로젝트에서 보낸 요청을 아직 처리하고 있어요. 그 요청이 끝난 뒤에 다시 보내주세요.';

// Server-wide daily caps: a backstop on total spend whatever the per-user
// limits, e.g. many accounts at once. Each covers a group of kinds.
const GLOBAL: { kinds: UsageKind[]; env: string; fallback: number; message: string }[] = [
  {
    kinds: ['generation', 'modification'],
    env: 'APP_BUILDER_MAX_GLOBAL_PAID_TURNS_PER_DAY',
    fallback: 300,
    message: '오늘은 서비스 전체 사용량이 한도에 도달해서 앱 생성과 수정을 시작할 수 없어요. 몇 시간 뒤에 다시 시도해주세요.',
  },
  {
    kinds: ['apk_build'],
    env: 'APP_BUILDER_MAX_GLOBAL_APK_BUILDS_PER_DAY',
    fallback: 20,
    message: '오늘은 서비스 전체 APK 빌드 한도에 도달했어요. 몇 시간 뒤에 다시 시도해주세요.',
  },
];

const USAGE_UNAVAILABLE_MESSAGE = '사용량을 확인하지 못해서 요청을 시작하지 않았어요. 잠시 후 다시 시도해주세요.';

/**
 * The key usage is counted by: an HMAC-SHA256 of the normalised e-mail
 * address with a server-side salt (APP_BUILDER_USAGE_KEY_SALT, any long
 * random string; changing it resets everyone's counts). Not the user id:
 * deleting the account and signing up again with the same address would
 * otherwise start every daily limit from zero. The usage table keeps this key
 * after the account is deleted, but not the address itself - without the
 * salt the hash cannot be matched to an address.
 *
 * Normalised: trimmed, lower-cased, and a "+tag" in the local part removed
 * ("Me+x@Mail.com" counts as "me@mail.com"). An account without an e-mail
 * address is counted by its id. Returns null when the salt is missing or
 * shorter than USAGE_KEY_SALT_MIN_LENGTH characters (a short salt makes the
 * hashes of common addresses guessable).
 */
export const USAGE_KEY_SALT_MIN_LENGTH = 32;

export function usageKey(user: UsageUser): string | null {
  const salt = process.env.APP_BUILDER_USAGE_KEY_SALT;
  if (!salt || salt.length < USAGE_KEY_SALT_MIN_LENGTH) return null;
  const email = (user.email ?? '').trim().toLowerCase();
  const at = email.lastIndexOf('@');
  const subject =
    at > 0 ? `email:${email.slice(0, at).replace(/\+.*$/, '')}${email.slice(at)}` : `id:${user.id}`;
  return createHmac('sha256', salt).update(subject).digest('hex');
}

export type UsageClaim =
  | { ok: true; eventId: number | null }
  | { ok: false; status: 429 | 503; message: string };

let warnedNoKey = false;
// The salt problem last logged ('missing' / 'short'): one error per problem,
// not one per request.
let warnedSalt: string | null = null;

type Ledger = { admin: NonNullable<ReturnType<typeof getAdminClient>>; key: string };

async function countInWindow(l: Ledger, kind: UsageKind): Promise<number | null> {
  const { count, error } = await l.admin
    .from('platform_usage_events')
    .select('id', { count: 'exact', head: true })
    .eq('usage_key', l.key)
    .eq('kind', kind)
    .gte('created_at', new Date(Date.now() - DAY_MS).toISOString());
  if (error || count === null) {
    console.error(`[platform] usage count for ${kind} failed:`, error?.message);
    return null;
  }
  return count;
}

async function limitReached(l: Ledger, kind: UsageKind, limit: number): Promise<Extract<UsageClaim, { ok: false }>> {
  // When the oldest event in the window ages out, one slot frees up.
  const { data: oldest } = await l.admin
    .from('platform_usage_events')
    .select('created_at')
    .eq('usage_key', l.key)
    .eq('kind', kind)
    .gte('created_at', new Date(Date.now() - DAY_MS).toISOString())
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  const left = oldest ? Date.parse(oldest.created_at as string) + DAY_MS - Date.now() : 0;
  const minutes = Math.max(1, Math.ceil(left / 60000));
  const when = !oldest ? '잠시 뒤에' : minutes < 60 ? `약 ${minutes}분 뒤에` : `약 ${Math.ceil(minutes / 60)}시간 뒤에`;
  return {
    ok: false,
    status: 429,
    message: `${DAILY[kind].label} 24시간에 ${limit}번까지 할 수 있어요. 한도를 모두 사용해서 지금은 시작할 수 없어요. ${when} 다시 시도해주세요.`,
  };
}

/**
 * The ledger to count in: null to skip the daily limits (development without
 * the key), or a refusal (production without the key, or no salt).
 */
function prepare(user: UsageUser): Ledger | null | Extract<UsageClaim, { ok: false }> {
  const admin = getAdminClient();
  if (!admin) {
    if (serviceKeyRequired()) {
      console.error('[platform] refused paid work: SUPABASE_SERVICE_ROLE_KEY is not set (production).');
      return { ok: false, status: 503, message: SERVICE_UNAVAILABLE_MESSAGE };
    }
    if (!warnedNoKey) {
      warnedNoKey = true;
      console.warn('[platform] per-user daily limits are NOT enforced: SUPABASE_SERVICE_ROLE_KEY is not set.');
    }
    return null;
  }
  const key = usageKey(user);
  if (!key) {
    const problem = process.env.APP_BUILDER_USAGE_KEY_SALT ? 'short' : 'missing';
    if (warnedSalt !== problem) {
      warnedSalt = problem;
      console.error(
        `[platform] APP_BUILDER_USAGE_KEY_SALT is ${problem === 'short' ? 'shorter than' : 'not set; it needs'} ` +
          `${USAGE_KEY_SALT_MIN_LENGTH} characters: paid work is refused (503) until it is set (e.g. openssl rand -hex 32).`
      );
    }
    return { ok: false, status: 503, message: USAGE_UNAVAILABLE_MESSAGE };
  }
  return { admin, key };
}

async function insertEvent(l: Ledger, user: UsageUser, kind: UsageKind, slug: string): Promise<number | null> {
  const { data, error } = await l.admin
    .from('platform_usage_events')
    .insert({ user_id: user.id, usage_key: l.key, kind, project_slug: slug })
    .select('id')
    .single();
  if (error || !data) {
    console.error(`[platform] usage event for ${kind}/${slug} not recorded:`, error?.message);
    return null;
  }
  return data.id as number;
}

/**
 * Record one paid action for this user and decide whether it may start.
 * Called right before the work is started - so an attempt that fails or is
 * cancelled still counts, the cost having been incurred.
 *
 * Insert first, then count everything in the window including this event: of
 * two racing requests at the limit, each counts after its own insert has
 * committed, so at least one sees both and neither can slip past the limit
 * (at worst both are refused). A refused attempt's event is removed again.
 *
 * Fails closed: if the key is set but the table cannot be written (migration
 * not applied, database down), the work does not start.
 */
export async function claimUsage(user: UsageUser, kind: UsageKind, slug: string): Promise<UsageClaim> {
  const l = prepare(user);
  if (!l) return { ok: true, eventId: null };
  if ('ok' in l) return l;

  const limit = envLimit(DAILY[kind].env, DAILY[kind].fallback);
  const eventId = await insertEvent(l, user, kind, slug);
  if (eventId === null) return { ok: false, status: 503, message: USAGE_UNAVAILABLE_MESSAGE };

  const count = await countInWindow(l, kind);
  if (count === null) {
    await releaseUsage(eventId);
    return { ok: false, status: 503, message: USAGE_UNAVAILABLE_MESSAGE };
  }
  if (count > limit) {
    await releaseUsage(eventId);
    return limitReached(l, kind, limit);
  }

  // Same insert-then-count rule for the server-wide cap of this kind's group.
  const global = GLOBAL.find((g) => g.kinds.includes(kind));
  if (global) {
    const { count: total, error } = await l.admin
      .from('platform_usage_events')
      .select('id', { count: 'exact', head: true })
      .in('kind', global.kinds)
      .gte('created_at', new Date(Date.now() - DAY_MS).toISOString());
    if (error || total === null) {
      console.error(`[platform] global usage count failed:`, error?.message);
      await releaseUsage(eventId);
      return { ok: false, status: 503, message: USAGE_UNAVAILABLE_MESSAGE };
    }
    if (total > envLimit(global.env, global.fallback)) {
      console.warn(`[platform] server-wide daily cap ${global.env} reached.`);
      await releaseUsage(eventId);
      return { ok: false, status: 429, message: global.message };
    }
  }
  return { ok: true, eventId };
}

/**
 * Remove a claimed event when the paid work did NOT start after all (the APK
 * claim lost a race, the generator process could not be spawned, a
 * pre-build turn's generation claim when the turn ended as a question). A
 * run that started and then failed or was cancelled keeps its event. No-op
 * without the key.
 */
export async function releaseUsage(eventId: number | null): Promise<void> {
  if (eventId === null) return;
  const admin = getAdminClient();
  if (!admin) return;
  const { error } = await admin.from('platform_usage_events').delete().eq('id', eventId);
  if (error) console.error(`[platform] usage event ${eventId} not released:`, error.message);
}
