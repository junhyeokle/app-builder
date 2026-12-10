import path from 'path';

// Single source of truth for where generated projects live, and for turning a
// URL slug into a path under it.
//
// This was previously computed inline in two routes with DIFFERENT formulas:
// the preview route used process.cwd() + '../..' (correct - cwd is platform/)
// while the delete route used process.cwd() + '..' (one level short, pointing
// at a directory that does not exist). The delete route's fs.existsSync()
// therefore always failed and it silently never removed any files - deleted
// projects left their ~570MB directories behind forever, which is most of how
// 12GB accumulated on disk.
export const GENERATED_PROJECTS_DIR =
  process.env.GENERATED_PROJECTS_DIR || path.join(process.cwd(), '..', '..', 'app-builder-generated-projects');

// Lowercase alphanumeric words joined by single hyphens, at most 40 chars -
// the shape randomSlug() produces. The generator uses the slug as a directory
// name AND, with '-' turned into '_', as a SQL table prefix, so:
//   - no underscores ("a-b" and "a_b" would share a prefix), dots or
//     separators;
//   - no doubled, leading or trailing hyphen ("proj-a--b" becomes the prefix
//     "proj_a__b", inside proj-a's own "proj_a__<table>" namespace);
//   - 40 chars leaves room for "__<table>" under Postgres's 63-byte
//     identifier limit.
// Must stay in sync with generator/lib/slug.js and the
// platform_projects_slug_shape constraint in supabase/schema.sql.
const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SLUG_MAX_LENGTH = 40;

export function isValidSlug(slug: string): boolean {
  return typeof slug === 'string' && slug.length <= SLUG_MAX_LENGTH && SLUG_PATTERN.test(slug);
}

// A slug arrives from the URL and is interpolated into a filesystem path that
// gets read from and, in the delete route, recursively REMOVED. Next.js
// decodes route params, so "%2e%2e%2f" reaches the handler as "../" - nothing
// about a dynamic segment guarantees it is a single harmless path component.
// Returns the absolute project directory, or null if the slug is not a plain
// slug (the caller should treat null as a 400).
export function resolveProjectDir(slug: string): string | null {
  if (!isValidSlug(slug)) return null;
  const base = path.resolve(GENERATED_PROJECTS_DIR);
  const dir = path.resolve(base, slug);
  // Belt and braces: the pattern above already excludes separators and dots,
  // but assert containment too so the guarantee does not rest on one regex.
  if (!dir.startsWith(base + path.sep)) return null;
  return dir;
}

// Operational state - discovery sessions, template specs, APK build logs -
// kept outside the source repo. The default is a hidden directory under the
// generated-projects root, which no slug can name (slugs have no dots), so the
// preview/code/download routes cannot reach it. Must match
// generator/lib/state-paths.js, which writes most of it.
export const STATE_DIR =
  process.env.APP_BUILDER_STATE_DIR || path.join(GENERATED_PROJECTS_DIR, '.state');

// Where sessions and specs were written before they moved out of the repo.
// The generator still reads from here as a fallback, so cleanup covers it too.
const LEGACY_GENERATOR_DIR = path.join(process.cwd(), '..', 'generator');

/** The APK build log for this project, or null for an invalid slug. */
export function apkLogPath(slug: string): string | null {
  if (!isValidSlug(slug)) return null;
  return path.join(STATE_DIR, 'logs', `apk-${slug}.log`);
}

/**
 * Every state file this project may have, in the current and the legacy
 * location, or null for an invalid slug. For cleanup when a project is
 * deleted.
 */
export function projectStateFiles(slug: string): string[] | null {
  if (!isValidSlug(slug)) return null;
  const files: string[] = [];
  for (const [sessions, specs] of [
    [path.join(STATE_DIR, 'sessions'), path.join(STATE_DIR, 'specs')],
    [path.join(LEGACY_GENERATOR_DIR, '.sessions'), path.join(LEGACY_GENERATOR_DIR, 'specs')],
  ]) {
    files.push(
      path.join(sessions, `${slug}.json`),
      path.join(sessions, `freeform-${slug}.json`),
      path.join(sessions, `freeform-${slug}.gaps.json`),
      path.join(specs, `${slug}.json`)
    );
  }
  files.push(path.join(STATE_DIR, 'logs', `apk-${slug}.log`));
  // The dashboard's pause flag and change history (lib/app-dashboard.ts).
  files.push(dashboardStatePath(slug)!);
  return files;
}

/** The dashboard's state file for this project, or null for an invalid slug. */
export function dashboardStatePath(slug: string): string | null {
  if (!isValidSlug(slug)) return null;
  return path.join(STATE_DIR, 'dashboard', `${slug}.json`);
}
