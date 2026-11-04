// Shared scaffolding helpers for both generation pipelines (generate.js's
// template path and freeform.js's free-design path).
const fs = require('fs');
const path = require('path');

// Every generated project needs the same ~567MB / 36k-file node_modules, and
// copying it per project cost ~17.5s and 567MB each (measured): 22 projects
// had accumulated 12GB, ~96% of it identical copies. A symlink to the
// template's node_modules is instant and costs one inode.
//
// Verified before switching: both build-validation steps that matter
// (`tsc --noEmit` and `expo export -p web`) resolve through the symlink fine.
// EAS Build is unaffected because node_modules never gets uploaded - but note
// that required changing app-template/.gitignore from "node_modules/" to
// "node_modules", since a trailing-slash pattern does not match a symlink and
// git would otherwise archive a link pointing at the dev machine's filesystem.
function linkNodeModules(scaffoldDir, destDir) {
  const target = path.resolve(scaffoldDir, 'node_modules');
  const linkPath = path.join(destDir, 'node_modules');
  if (!fs.existsSync(target)) {
    throw new Error(
      `Template node_modules missing at ${target} - run \`npm install\` in app-template first.`
    );
  }
  fs.rmSync(linkPath, { recursive: true, force: true });
  // Absolute target so the link keeps resolving no matter which directory a
  // later build step runs from.
  fs.symlinkSync(target, linkPath, 'dir');
}

// Every pipeline writes files at paths the MODEL chose: generate.js parses
// them out of "===FILE: <path>===" markers, freeform.js and modify.js take
// them as keys of a `files` object. None of that is trustworthy input - a
// path like "../../generator/.env" or "/etc/something" would escape the
// project and overwrite real files, and the only thing stopping it was the
// prompt asking nicely.
//
// Returns the absolute destination, or throws.
function resolveInside(baseDir, relPath) {
  if (typeof relPath !== 'string' || relPath.trim() === '') {
    throw new Error(`Refusing empty file path from model output.`);
  }
  if (path.isAbsolute(relPath)) {
    throw new Error(`Refusing absolute path from model output: ${relPath}`);
  }
  const base = path.resolve(baseDir);
  const dest = path.resolve(base, relPath);
  // Compare against base + separator so a sibling like "<base>-evil" cannot
  // pass a naive startsWith(base) check.
  if (dest !== base && !dest.startsWith(base + path.sep)) {
    throw new Error(`Refusing path that escapes the project directory: ${relPath}`);
  }
  return dest;
}

module.exports = { linkNodeModules, resolveInside };
