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

module.exports = { linkNodeModules };
