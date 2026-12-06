import 'server-only';
import fs from 'fs';
import { randomInt } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { projectStateFiles, resolveProjectDir } from '@/lib/generated-projects';
import { getAdminClient, projectWriter, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/supabase/admin';
import { ACCOUNT_DELETING_MESSAGE, isAccountDeleting } from '@/lib/account-marker';
import { maxProjectsPerUser, TOO_MANY_PROJECTS_MESSAGE } from '@/lib/usage-limits';

// Creating and removing projects, shared by "/" (app/page.tsx), POST
// /api/projects, DELETE /api/projects/[slug] and account deletion.

// 'proj-' + 12 chars from [a-z0-9]: about 62 bits from the OS CSPRNG, so a
// slug cannot be guessed or chosen, and it always matches the slug shape
// (lib/generated-projects.ts, 17 of 40 chars). The slug is never taken from
// the client: it names a directory on this host and the table prefix of the
// app's tables, so letting a user pick one let them claim a deleted
// project's leftovers (ISS-0016).
const SLUG_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const SLUG_RANDOM_CHARS = 12;
const CREATE_ATTEMPTS = 5;
// The exception text platform_create_project raises at the cap.
const PROJECT_LIMIT_ERROR = 'platform_project_limit';
// "Function not found": PostgREST's schema cache (PGRST202) or Postgres
// itself (42883) - the migration that creates it is not applied yet.
const MISSING_FUNCTION_CODES = new Set(['PGRST202', '42883']);
let warnedNoRpc = false;

export function randomSlug(): string {
  let suffix = '';
  for (let i = 0; i < SLUG_RANDOM_CHARS; i++) suffix += SLUG_ALPHABET[randomInt(SLUG_ALPHABET.length)];
  return 'proj-' + suffix;
}

/**
 * Whether anything is already on disk under this slug: a project directory
 * or a session/spec/log file. A new project must never start on top of
 * another project's leftovers - the generator would pick up the old
 * discovery session, spec or git history as its own.
 */
export function slugHasLeftovers(slug: string): boolean {
  const dir = resolveProjectDir(slug);
  if (!dir) return true;
  if (fs.existsSync(dir)) return true;
  return (projectStateFiles(slug) ?? []).some((file) => fs.existsSync(file));
}

export type CreateProjectResult<Row> =
  | { ok: true; project: Row }
  | { ok: false; status: 409 | 429 | 500 | 503; message: string };

/**
 * Create a project row for an authenticated user, with a server-generated
 * slug, within the per-user project cap.
 *
 * With the service-role key the cap is enforced by the database: the
 * platform_create_project function (migration
 * 2026-12-01_server_only_project_writes.sql) counts and inserts under a
 * per-user advisory lock, so parallel requests cannot overshoot it. The cap
 * value is passed from here (lib/usage-limits.ts), its one source. Without
 * the key (development), or with the key but before the function exists
 * (migration 2026-12-01_usage_events.sql not applied yet; one warning), the
 * count and the insert are separate steps through the writer - two
 * requests at once can then end one over the cap.
 */
export async function createProject<Row>(
  userClient: SupabaseClient,
  userId: string,
  options: { name?: string | null; mode: 'freeform' | 'template'; columns: string }
): Promise<CreateProjectResult<Row>> {
  const failed = { ok: false as const, status: 500 as const, message: '프로젝트를 만들지 못했어요. 잠시 후 다시 시도해주세요.' };
  if (isAccountDeleting(userId)) return { ok: false, status: 409, message: ACCOUNT_DELETING_MESSAGE };
  const writer = projectWriter(userClient);
  if (!writer) return { ok: false, status: 503, message: SERVICE_UNAVAILABLE_MESSAGE };
  let rpc = getAdminClient();
  const max = maxProjectsPerUser();

  // Count + insert as two steps (no key, or the function is missing).
  const countBelowCap = async (): Promise<CreateProjectResult<Row> | null> => {
    const { count, error: countError } = await writer
      .from('platform_projects')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);
    if (countError || count === null) {
      console.error('[platform] project count failed:', countError?.message);
      return failed;
    }
    if (count >= max) return { ok: false, status: 429, message: TOO_MANY_PROJECTS_MESSAGE(max) };
    return null;
  };
  if (!rpc) {
    const refused = await countBelowCap();
    if (refused) return refused;
  }

  for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt++) {
    const slug = randomSlug();
    if (slugHasLeftovers(slug)) continue;
    const { data, error } = rpc
      ? await rpc
          .rpc('platform_create_project', {
            p_user_id: userId,
            p_slug: slug,
            p_app_name: options.name || null,
            p_mode: options.mode,
            p_max_projects: max,
          })
          .select(options.columns)
          .single()
      : await writer
          .from('platform_projects')
          .insert({ user_id: userId, slug, status: 'chatting', app_name: options.name || null, mode: options.mode })
          .select(options.columns)
          .single();
    if (rpc && error?.code && MISSING_FUNCTION_CODES.has(error.code)) {
      if (!warnedNoRpc) {
        warnedNoRpc = true;
        console.warn(
          '[platform] platform_create_project is missing (apply supabase/migrations/2026-12-01_usage_events.sql): ' +
            'creating projects with a separate count and insert, which parallel requests can push one over the cap.'
        );
      }
      rpc = null;
      const refused = await countBelowCap();
      if (refused) return refused;
      attempt--;
      continue;
    }
    // 23505: the slug exists already (a row, not files) - draw another.
    if (error?.code === '23505') continue;
    if (error?.message?.includes(PROJECT_LIMIT_ERROR)) {
      return { ok: false, status: 429, message: TOO_MANY_PROJECTS_MESSAGE(max) };
    }
    if (error || !data) {
      console.error('[platform] project insert failed:', error?.message);
      return failed;
    }
    return { ok: true, project: data as Row };
  }
  console.error(`[platform] no free project slug after ${CREATE_ATTEMPTS} attempts`);
  return failed;
}

/**
 * Remove a project's generated directory and state files. Call ONLY after
 * the project's row was actually deleted for its owner (DELETE checks the
 * rows it deleted; account deletion only passes slugs it read as the user's
 * own) - removing files for a slug that is not the caller's was ISS-0003.
 * An invalid slug removes nothing.
 */
export function removeProjectFiles(slug: string): void {
  const projectDir = resolveProjectDir(slug);
  if (!projectDir) return;
  if (fs.existsSync(projectDir)) {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
  // Discovery session, spec and build log (lib/generated-projects.ts).
  for (const file of projectStateFiles(slug) ?? []) fs.rmSync(file, { force: true });
}
