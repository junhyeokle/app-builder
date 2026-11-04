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

// A slug arrives from the URL and is interpolated into a filesystem path that
// gets read from and, in the delete route, recursively REMOVED. Next.js
// decodes route params, so "%2e%2e%2f" reaches the handler as "../" - nothing
// about a dynamic segment guarantees it is a single harmless path component.
// Returns the absolute project directory, or null if the slug is not a plain
// slug (the caller should treat null as a 400).
export function resolveProjectDir(slug: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(slug)) return null;
  const base = path.resolve(GENERATED_PROJECTS_DIR);
  const dir = path.resolve(base, slug);
  // Belt and braces: the pattern above already excludes separators and dots,
  // but assert containment too so the guarantee does not rest on one regex.
  if (!dir.startsWith(base + path.sep)) return null;
  return dir;
}
