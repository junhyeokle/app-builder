import fs from 'fs';
import path from 'path';

// Collects the generated source a project's "코드" panel shows (V0.3).
//
// Separate from the route so it can be tested directly: the route around it
// is auth + ownership + JSON, and the part worth testing is which files this
// does and does not hand out.
//
// Everything it reads was written by a model, so nothing here trusts the
// contents of the project directory:
//   - Only an ALLOW-list of roots is walked, so .env (Gemini key, both
//     Supabase connection strings, the EAS token) is unreachable by
//     construction rather than by remembering to exclude it.
//   - Symlinks are skipped without being followed. node_modules inside a
//     generated project IS a symlink into the scaffold (see
//     generator/lib/scaffold.js), and a symlink anywhere under src/ would
//     otherwise read whatever it points at.
//   - Every resolved path is asserted to still be inside the project dir.
//   - File count, per-file size and total size are capped so a pathological
//     project cannot exhaust memory on the server.

// Walked recursively, or served directly when the entry names a file.
export const ALLOWED_ROOTS = ['src', 'supabase/schema.sql', 'app.json', 'package.json'];

// Text-only. Anything else (images, fonts, lockfiles) is not source a user
// would read in this panel.
const TEXT_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.json', '.css', '.sql', '.md']);

const MAX_FILES = 200;
const MAX_FILE_BYTES = 200 * 1024;
const MAX_TOTAL_BYTES = 1536 * 1024;

const SKIP_DIRS = new Set(['node_modules', 'dist', '.expo', '.git', 'build']);

export type CodeFile = { path: string; content: string };

function collect(projectDir: string, relPath: string, out: CodeFile[], budget: { bytes: number }) {
  if (out.length >= MAX_FILES || budget.bytes <= 0) return;

  const abs = path.resolve(projectDir, relPath);
  if (abs !== projectDir && !abs.startsWith(projectDir + path.sep)) return;

  // lstat, not stat: a symlink must be identified rather than silently
  // resolved to whatever it targets.
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(abs);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return;

  if (stat.isDirectory()) {
    if (SKIP_DIRS.has(path.basename(abs))) return;
    for (const entry of fs.readdirSync(abs).sort()) {
      collect(projectDir, path.join(relPath, entry), out, budget);
    }
    return;
  }

  if (!stat.isFile()) return;
  if (!TEXT_EXTENSIONS.has(path.extname(abs).toLowerCase())) return;
  if (stat.size > MAX_FILE_BYTES || stat.size > budget.bytes) return;

  out.push({ path: relPath.split(path.sep).join('/'), content: fs.readFileSync(abs, 'utf8') });
  budget.bytes -= stat.size;
}

// Lower sorts first: the entry screen, then the other screens, then the rest
// of src/, then the config files at the project root.
function rank(filePath: string): number {
  if (filePath === 'src/app/index.tsx') return 0;
  if (filePath.startsWith('src/app/') && !filePath.includes('_layout')) return 1;
  if (filePath.startsWith('src/app/')) return 2;
  if (filePath.startsWith('src/')) return 3;
  return 4;
}

export function collectProjectSource(projectDir: string): CodeFile[] {
  const files: CodeFile[] = [];
  const budget = { bytes: MAX_TOTAL_BYTES };
  for (const root of ALLOWED_ROOTS) {
    collect(projectDir, root, files, budget);
  }

  // Ordered so the panel opens on the app's main screen. Without this the
  // first file alphabetically is src/app/_layout.tsx (Expo Router plumbing
  // the generator copies in unchanged) or src/components/themed-text.tsx -
  // scaffold either way, not the thing the user asked for.
  files.sort((a, b) => rank(a.path) - rank(b.path) || a.path.localeCompare(b.path));

  return files;
}
