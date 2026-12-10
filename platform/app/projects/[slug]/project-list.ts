// Shared by the page (first page of the sidebar list) and the sidebar
// ("더 보기" and the display names). No 'use client': the server page imports it.

export const PROJECT_PAGE_SIZE = 30;

// `first_request` is just the first message's text, picked out of the
// messages jsonb by the database, so the whole conversation of every listed
// project does not travel to the browser.
export const PROJECT_LIST_COLUMNS = 'slug, app_name, status, mode, created_at, first_request:messages->0->>text';

/** Where the next "더 보기" page starts: just after this row, in (created_at, slug) order, newest first. */
export type ListCursor = { created_at: string; slug: string };

const NAME_MAX = 18;
// The rename field's own limit; `full` names are not cut to NAME_MAX.
const RENAME_MAX = 60;

/**
 * What the sidebar calls a project: its name, or, when it has none, a short
 * version of what the creator first asked for.
 */
export function displayName(appName: string | null, firstRequest: string | null | undefined, full = false): string {
  if (appName) return appName;
  let t = (firstRequest ?? '').split(/[.!?\n]/)[0].replace(/\s+/g, ' ').trim();
  t = t
    .replace(/\s*(을|를)?\s*(만들어\s*(주세요|줘요?|주실래요)|만들고\s*싶어요|만들고\s*싶습니다|만들래요|필요해요)$/, '')
    .replace(/\s*(이|가)\s*필요해요$/, '')
    .trim();
  if (!t) return '새 프로젝트';
  const max = full ? RENAME_MAX : NAME_MAX;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
