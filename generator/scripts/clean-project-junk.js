// Removes agent / editor state that early scaffolds copied from app-template
// into generated projects (.omc/ with agent replay logs, .claude/, AGENTS.md,
// CLAUDE.md) and commits the removal in each project's own git repo. New
// scaffolds skip these (lib/scaffold.js SCAFFOLD_JUNK) and build-apk.js keeps
// them out of an EAS upload with .easignore; this cleans up the projects
// that already have them committed.
//
// Dry run by default: lists what would be removed and changes nothing.
// With --apply: deletes those paths, adds the ignore entries
// (writeScaffoldIgnores) and commits exactly those paths - nothing else that
// happens to be staged in the project. Run it while no generation,
// modification or APK build is in flight for these projects.
//
// Usage: node scripts/clean-project-junk.js [generated-projects-root] [--apply]
//   root defaults to GENERATED_PROJECTS_DIR, else ../app-builder-generated-projects
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { isValidSlug } = require('../lib/slug');
const { writeScaffoldIgnores } = require('../lib/scaffold');

const JUNK = ['.omc', '.claude', 'AGENTS.md', 'CLAUDE.md'];
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const unknown = args.filter((a) => a.startsWith('--') && a !== '--apply');
if (unknown.length > 0) {
  console.error(`Unknown option(s): ${unknown.join(' ')}`);
  process.exit(2);
}
const root = path.resolve(
  args.find((a) => !a.startsWith('--')) ||
    process.env.GENERATED_PROJECTS_DIR ||
    path.join(__dirname, '..', '..', '..', 'app-builder-generated-projects')
);
if (!fs.existsSync(root)) {
  console.error(`No such directory: ${root}`);
  process.exit(2);
}

const git = (cwd, gitArgs) => execFileSync('git', gitArgs, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const lexists = (p) => {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

console.log(`${apply ? 'APPLY' : 'DRY RUN (pass --apply to change anything)'} - ${root}`);
let affected = 0;
let failed = 0;
// Only slug-named directories: skips .state and anything else that is not a project.
for (const slug of fs.readdirSync(root).sort()) {
  const dir = path.join(root, slug);
  if (!isValidSlug(slug) || !fs.lstatSync(dir).isDirectory()) continue;
  // The project's OWN repo only: without one, git would walk up to an
  // enclosing repo; a broken .git makes git fail - both count as "no repo".
  let isRepo = false;
  try {
    isRepo = fs.realpathSync(git(dir, ['rev-parse', '--show-toplevel']).trim()) === fs.realpathSync(dir);
  } catch {
    isRepo = false;
  }
  const onDisk = JUNK.filter((name) => lexists(path.join(dir, name)));
  const tracked = isRepo ? git(dir, ['ls-files', '-z', '--', ...JUNK]).split('\0').filter(Boolean) : [];
  const trackedTop = JUNK.filter((name) => tracked.some((f) => f === name || f.startsWith(`${name}/`)));
  if (onDisk.length === 0 && trackedTop.length === 0) continue;
  affected++;
  console.log(
    `  ${slug}: on disk [${onDisk.join(', ')}], tracked in git [${trackedTop.join(', ')}] (${tracked.length} file(s))` +
      (isRepo ? '' : ' - no git repo')
  );
  if (!apply) continue;
  try {
    for (const name of onDisk) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    if (!isRepo) {
      console.log('    removed (not a git repo, nothing to commit)');
      continue;
    }
    writeScaffoldIgnores(dir);
    git(dir, ['add', '--', '.gitignore', '.easignore']);
    if (trackedTop.length > 0) git(dir, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...trackedTop]);
    // Only paths HEAD has can be named in the commit: a path that is merely
    // staged (or a repo with no commit yet) makes "git commit -- <path>"
    // fail with "pathspec did not match". Un-staging it above is enough.
    let inHead = [];
    try {
      git(dir, ['rev-parse', '--verify', '-q', 'HEAD']);
      inHead = trackedTop.filter((name) => git(dir, ['ls-tree', '-r', '--name-only', 'HEAD', '--', name]).trim() !== '');
    } catch {
      inHead = [];
    }
    const paths = ['.gitignore', '.easignore', ...inHead];
    try {
      git(dir, ['diff', '--cached', '--quiet', '--', ...paths]);
      console.log('    removed (nothing to commit)');
      continue;
    } catch {
      // exit 1: there are staged changes to these paths - commit them below.
    }
    // A path list limits the commit to these paths, whatever else is staged.
    git(dir, [
      '-c', 'user.email=bot@appbuilder.local', '-c', 'user.name=App Builder Bot',
      'commit', '-q', '-m', 'Remove local agent state copied from the template',
      '--', ...paths,
    ]);
    console.log(`    removed and committed (${git(dir, ['rev-parse', '--short', 'HEAD']).trim()})`);
  } catch (err) {
    failed++;
    console.log(`    FAILED: ${(err.stderr || err.message).toString().trim().split('\n')[0]}`);
  }
}
console.log(`${affected} project(s) ${apply ? 'cleaned' : 'would be cleaned'}${failed ? `, ${failed} failed` : ''}.`);
process.exit(failed === 0 ? 0 : 1);
