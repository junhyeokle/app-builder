// @app-builder-platform-file - the platform restores this file; do not edit.
// Expo's default Metro config plus:
// - one asset-data plugin that keeps the host's directory names out of
//   exported asset paths - see scripts/metro-asset-paths.js;
// - web stand-ins for phone-only packages (platform-stubs/): on the web
//   these packages throw when imported or touched, which blanked the whole
//   preview. Only the app's own imports are redirected, and only for the web
//   build; the phone build and every library's own import get the real
//   package.
// - 'app-builder/app-start', imported by platform-entry.js: on the phone,
//   the reminders helper when the app's code uses reminders (so a reminder
//   that fires while the app is open is shown from the first moment), and
//   an empty module otherwise (an app without reminders must not carry the
//   notifications package, which decides its Android permissions).
const fs = require('fs');
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// The UI kit's web build loads its font as .woff2 (src/ui/fonts.web.ts).
if (!config.resolver.assetExts.includes('woff2')) config.resolver.assetExts.push('woff2');
config.transformer.assetPlugins = [
  ...(config.transformer.assetPlugins ?? []),
  require.resolve('./scripts/metro-asset-paths.js'),
];

const STUB_DIR = path.join(__dirname, 'platform-stubs');
const WEB_STUBS = ['expo-file-system', 'expo-media-library', 'expo-local-authentication', 'expo-notifications', 'expo-sensors'];
const inNodeModules = (file) => /[\\/]node_modules[\\/]/.test(file || '');
const APP_START = 'app-builder/app-start';
const EMPTY = path.join(STUB_DIR, 'empty.js');
const REMINDERS = path.join(__dirname, 'src', 'lib', 'platform', 'reminders.ts');
let usesReminders = null;
function appUsesReminders() {
  if (usesReminders !== null) return usesReminders;
  usesReminders = false;
  const walk = (dir) => {
    for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (file !== path.dirname(REMINDERS)) walk(file);
      } else if (/\.(tsx?|jsx?)$/.test(entry.name) && /['"](?:expo-notifications|[^'"\n]*platform\/reminders)['"]/.test(fs.readFileSync(file, 'utf8'))) {
        usesReminders = true;
      }
    }
  };
  walk(path.join(__dirname, 'src'));
  return usesReminders;
}
const upstream = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === APP_START) {
    return { type: 'sourceFile', filePath: platform !== 'web' && appUsesReminders() ? REMINDERS : EMPTY };
  }
  if (platform === 'web' && !inNodeModules(context.originModulePath) && !(context.originModulePath || '').startsWith(STUB_DIR)) {
    const pkg = WEB_STUBS.find((name) => moduleName === name || moduleName.startsWith(`${name}/`));
    if (pkg) return { type: 'sourceFile', filePath: path.join(STUB_DIR, `${pkg}.js`) };
  }
  return upstream ? upstream(context, moduleName, platform) : context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
