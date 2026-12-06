import 'server-only';
import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';

// Server-only client with the service-role key: it bypasses RLS and column
// grants. It exists because platform_projects used to be writable by its own
// users straight through the Supabase API with the public anon key (ISS-0016):
// a user could set their row's status, claim an unused or deleted slug, or
// skip the chat lock without going through any route. Once the
// 2026-12-01_server_only_project_writes migration revokes those writes from
// `authenticated`, every insert/update/delete of a project row goes through
// this client - and only AFTER the calling route has authenticated the user
// and established ownership itself (an RLS-scoped select with the user's
// session), because nothing in the database checks it any more.
//
// `import 'server-only'` makes Next.js fail the build if a client component
// ever imports this module, so the key cannot end up in a browser bundle. The
// variable is deliberately NOT NEXT_PUBLIC_.
//
// Without the key this returns null. In development callers then fall back
// to the user's own session - today's behaviour, which keeps working only
// while the migration above is NOT applied - with one server warning. In
// production (NODE_ENV=production) that fallback would silently run a public
// service with user-writable rows and no daily limits, so it fails closed
// instead: projectWriter() returns null and the routes answer 503, unless
// the owner opts out explicitly with APP_BUILDER_ALLOW_NO_SERVICE_KEY=1.

let cached: SupabaseClient | null = null;
let warned = false;

export function getAdminClient(): SupabaseClient | null {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!key || !url) {
    if (!warned) {
      warned = true;
      console.warn(
        serviceKeyRequired()
          ? '[platform] SUPABASE_SERVICE_ROLE_KEY is not set in production: project writes, chat turns and APK ' +
              'builds are refused (503). Set the key, or APP_BUILDER_ALLOW_NO_SERVICE_KEY=1 to run without it.'
          : '[platform] SUPABASE_SERVICE_ROLE_KEY is not set: project rows are written with the user\'s own session ' +
              '(users can still edit their rows directly through the Supabase API), per-user daily usage limits are ' +
              'not enforced, and account deletion is unavailable. Set it before applying ' +
              'supabase/migrations/2026-12-01_server_only_project_writes.sql.'
      );
    }
    return null;
  }
  if (!cached) {
    cached = createSupabaseClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }
  return cached;
}

/** Whether the service-role key is configured (for pages that need it). */
export function hasAdminClient(): boolean {
  return getAdminClient() !== null;
}

/**
 * Whether running without the service-role key is refused: in production,
 * unless APP_BUILDER_ALLOW_NO_SERVICE_KEY=1. Development is unaffected.
 */
export function serviceKeyRequired(): boolean {
  return process.env.NODE_ENV === 'production' && process.env.APP_BUILDER_ALLOW_NO_SERVICE_KEY !== '1';
}

/** What a route answers (with 503) when the key is required but missing. */
export const SERVICE_UNAVAILABLE_MESSAGE =
  '지금은 서비스 설정 문제로 요청을 처리할 수 없어요. 잠시 후 다시 시도해주세요.';

/**
 * The client to WRITE project rows with: the admin client when the key is
 * set; else, in development, the caller's own session client (today's
 * behaviour); else null - the caller must answer 503 with
 * SERVICE_UNAVAILABLE_MESSAGE. Writes made through it must always be scoped
 * with `.eq('user_id', <authenticated id>)` as well as the slug - with the
 * admin client that filter is the only ownership check left.
 */
export function projectWriter(userClient: SupabaseClient): SupabaseClient | null {
  const admin = getAdminClient();
  if (admin) return admin;
  if (serviceKeyRequired()) {
    console.error('[platform] refused a project write: SUPABASE_SERVICE_ROLE_KEY is not set (production).');
    return null;
  }
  return userClient;
}
