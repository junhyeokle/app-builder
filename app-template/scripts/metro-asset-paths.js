// Metro asset-data plugin (registered in metro.config.js).
//
// A generated project's node_modules is a symlink to this template's
// node_modules (generator/lib/scaffold.js linkNodeModules), and Metro works
// with real paths. So an asset from a package - expo-router's back icon,
// @expo/vector-icons fonts - sits OUTSIDE the project root, at
// "../../<platform repo folder>/app-template/node_modules/...", and Expo's
// web export turns each "../" into "_": every preview asset URL and file
// under dist/ carried the host's folder names
// ("assets/__<repo folder>/app-template/node_modules/...").
//
// For an export (httpServerLocation "...?export_path=<base>/assets/<dir>")
// this replaces everything from the first "../" up to and including the
// first "node_modules/" with "node_modules/". Expo derives both the URL in
// the bundle and the output path in dist/ from this same value, so they stay
// in agreement. Other paths outside the project go under "external/".
// Paths inside the project, and the dev server's
// "?unstable_path=" form, are left alone. With a real node_modules (EAS
// Build installs one) there is no "../" and this changes nothing.
module.exports = function stripHostPathFromAssets(asset) {
  const marker = '?export_path=';
  const at = asset.httpServerLocation.indexOf(marker);
  if (at === -1) return asset;
  const head = asset.httpServerLocation.slice(0, at + marker.length);
  const exportPath = asset.httpServerLocation.slice(at + marker.length);
  let rewritten = exportPath.replace(/(?:\.\.\/)+(?:[^?#]*?\/)?node_modules\//, 'node_modules/');
  // Anything else outside the project (no such asset today): keep only the
  // last two directory names under a fixed "external/" prefix. Web asset
  // file names carry a content hash, so this does not merge different files.
  if (rewritten.includes('../')) {
    rewritten = rewritten.replace(/(?:\.\.\/)+(?:[^?#]*?\/)?([^/?#]+\/[^/?#]+|[^/?#]+)$/, 'external/$1');
  }
  if (rewritten !== exportPath) asset.httpServerLocation = head + rewritten;
  return asset;
};
