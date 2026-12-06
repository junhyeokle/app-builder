import fs from 'fs';
import path from 'path';

// Which files go into the .zip a user downloads for their generated app.
//
// Deliberately NOT lib/project-source.ts. That one backs the read-only code
// VIEWER, so it is narrow on purpose: four allowed roots, 200 files, text
// only, truncated at 1.5MB. A download has the opposite goal - the result
// has to be a project someone can actually unzip, `npm install` and run, so
// it needs package.json, tsconfig.json, app.json, eas.json, assets, the lot.
//
// So this is an exclude-list rather than an include-list, and the excludes
// are the three kinds of thing that should never be in the archive:
//
//   - Reproducible build output (node_modules, dist, .expo). node_modules in
//     particular is a SYMLINK to the shared template (see
//     generator/lib/scaffold.js) - archiving it would either follow the link
//     and write ~567MB of someone else's tree, or store a dangling link
//     pointing at a path on this machine.
//   - Our own history. .git holds commits made by the generator's snapshot/
//     rollback machinery, with this machine's paths and author identity in
//     them; the user wants their code, not our build journal.
//   - Editor and agent scratch directories that the scaffold happens to
//     carry (.vscode, .claude, .omc) and OS litter (.DS_Store).
//
// `.env` IS included, which is a deliberate call rather than an oversight.
// It holds only EXPO_PUBLIC_* values, and "public" there is literal: Expo
// inlines them into the JS bundle, so they are already readable in the APK
// and in the web preview this platform serves at /preview/<slug>. Stripping
// the file would therefore protect nothing while guaranteeing the downloaded
// project fails to start. Worth knowing: the anon key in it belongs to the
// SHARED generated-apps Supabase project, so a download hands out a key that
// reaches every generated app's tables - RLS is what keeps the rows apart.
// When apps get their own backends, this comment should stop being true.
const SKIP_DIRS = new Set(['node_modules', '.git', '.expo', 'dist', '.vscode', '.claude', '.omc']);
const SKIP_FILES = new Set(['.DS_Store']);

// Generated projects are small once build output is gone (measured: ~200
// files, and most of the 9MB in one was dist/ and .git/). These caps exist so
// a pathological project cannot pin the server building a zip in memory.
const MAX_FILES = 2000;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;

export type ArchiveEntry = { path: string; content: Buffer };

export function collectProjectArchive(projectDir: string): ArchiveEntry[] {
  const entries: ArchiveEntry[] = [];
  let totalBytes = 0;

  function walk(relDir: string) {
    const absDir = path.join(projectDir, relDir);
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entries.length >= MAX_FILES || totalBytes >= MAX_TOTAL_BYTES) return;

      const relPath = relDir ? path.join(relDir, entry.name) : entry.name;
      const absPath = path.join(projectDir, relPath);

      // lstat, not stat: a symlink to a directory reports isDirectory() under
      // stat and would be walked through. node_modules is exactly that.
      const stat = fs.lstatSync(absPath);
      if (stat.isSymbolicLink()) continue;

      if (stat.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(relPath);
        continue;
      }
      if (!stat.isFile()) continue;
      if (SKIP_FILES.has(entry.name)) continue;

      totalBytes += stat.size;
      if (totalBytes > MAX_TOTAL_BYTES) return;
      // Buffer, not utf8: assets/ holds PNGs and fonts, and reading those as
      // text would corrupt them on the way into the zip.
      entries.push({ path: relPath.split(path.sep).join('/'), content: fs.readFileSync(absPath) });
    }
  }

  walk('');
  return entries;
}

// The name the browser saves the download as. The app name is user- and
// model-supplied, so everything outside a conservative set is replaced
// rather than trusted in a Content-Disposition header.
export function archiveFileName(appName: string | null, slug: string): string {
  const base = (appName ?? '').trim();
  const safe = base
    .replace(/[^\p{L}\p{N}\-_ ]/gu, '')
    .replace(/\s+/g, '-')
    .slice(0, 50);
  return `${safe || slug}.zip`;
}
