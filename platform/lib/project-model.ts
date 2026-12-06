import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

// platform_projects.generation_model: the generation model the creator last
// chose for a project (migration 2026-12-02_project_generation_model.sql).
// Until that migration is applied the column does not exist; the feature
// still works - the browser remembers the choice per project - so a
// missing column is detected once, warned about once, and the column is
// then left alone (no write, no read) for the life of the process.

let missing = false;

/** Whether an error says the generation_model column is not there (or not readable). */
export function isMissingModelColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  // 42703: undefined column (Postgres); PGRST204: column not in PostgREST's
  // schema cache; 42501 naming the column: it exists but is not granted.
  if (error.code === '42703' || error.code === 'PGRST204') return true;
  return /generation_model/.test(error.message ?? '');
}

export function modelColumnMissing(): boolean {
  return missing;
}

export function noteModelColumnMissing(): void {
  if (missing) return;
  missing = true;
  console.warn(
    '[platform] platform_projects.generation_model is not available: the chosen model is not stored with the ' +
      'project (the browser keeps it). Apply supabase/migrations/2026-12-02_project_generation_model.sql.'
  );
}

/** Store the project's chosen generation model. Never throws; a missing column is tolerated. */
export async function saveProjectModel(db: SupabaseClient, slug: string, userId: string, modelId: string): Promise<void> {
  if (missing) return;
  const { error } = await db
    .from('platform_projects')
    .update({ generation_model: modelId })
    .eq('slug', slug)
    .eq('user_id', userId);
  if (isMissingModelColumn(error)) noteModelColumnMissing();
  else if (error) console.error(`[platform] generation_model of ${slug} not saved:`, error.message);
}
