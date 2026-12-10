// The UI kit's preview app (app-template/src/ui/examples.tsx KitPreview) as a small standalone Expo project.
//
//   node scripts/ui-kit-preview.js export   -> static web export in platform/public/kit-preview/
//                                              (open /kit-preview/index.html#screen=home&mood=travel&scheme=dark)
//   node scripts/ui-kit-preview.js start [port]  -> Expo dev server for Expo Go / the simulator (default port 8099)
//
// The project is assembled in a temporary folder from app-template's kit (src/ui, assets/ui) and runs on
// app-template's node_modules, so the preview always shows the kit the generator hands to apps.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const TEMPLATE = path.join(ROOT, 'app-template');
const OUT = path.join(ROOT, 'platform', 'public', 'kit-preview');
const BASE_URL = '/kit-preview';

function assemble(dir, { baseUrl }) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.cpSync(path.join(TEMPLATE, 'src', 'ui'), path.join(dir, 'src', 'ui'), { recursive: true });
  fs.cpSync(path.join(TEMPLATE, 'assets', 'ui'), path.join(dir, 'assets', 'ui'), { recursive: true });
  fs.symlinkSync(path.join(TEMPLATE, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  const tpl = JSON.parse(fs.readFileSync(path.join(TEMPLATE, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'kit-preview', private: true, main: 'index.js', dependencies: tpl.dependencies }, null, 2));
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({
    expo: {
      name: 'kit-preview', slug: 'kit-preview', orientation: 'portrait', userInterfaceStyle: 'automatic',
      web: { output: 'single', bundler: 'metro' },
      ...(baseUrl ? { experiments: { baseUrl } } : {}),
    },
  }, null, 2));
  // The template's asset plugin keeps host folder names out of exported asset paths.
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(path.join(TEMPLATE, 'scripts', 'metro-asset-paths.js'), path.join(dir, 'scripts', 'metro-asset-paths.js'));
  fs.writeFileSync(path.join(dir, 'metro.config.js'), `const { getDefaultConfig } = require('expo/metro-config');
const config = getDefaultConfig(__dirname);
config.transformer.assetPlugins = [...(config.transformer.assetPlugins ?? []), require.resolve('./scripts/metro-asset-paths.js')];
if (!config.resolver.assetExts.includes('woff2')) config.resolver.assetExts.push('woff2');
module.exports = config;
`);
  fs.writeFileSync(path.join(dir, 'index.js'), `import { registerRootComponent } from 'expo';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { KitPreview } from './src/ui/examples';

function App() {
  return React.createElement(SafeAreaProvider, null, React.createElement(KitPreview));
}
registerRootComponent(App);
`);
}

function main() {
  const [cmd = 'export', portArg] = process.argv.slice(2);
  const dir = path.join(os.tmpdir(), `ui-kit-preview-${cmd}`);
  if (cmd === 'export') {
    assemble(dir, { baseUrl: BASE_URL });
    execFileSync('npx', ['expo', 'export', '-p', 'web', '--output-dir', 'dist', '--clear'], { cwd: dir, stdio: 'inherit', env: { ...process.env, EXPO_NO_TELEMETRY: '1' } });
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.cpSync(path.join(dir, 'dist'), OUT, { recursive: true });
    console.log(`kit preview exported to ${path.relative(ROOT, OUT)} (open ${BASE_URL}/index.html#screen=home&mood=travel&scheme=light)`);
  } else if (cmd === 'start') {
    assemble(dir, { baseUrl: null });
    const port = portArg || '8099';
    const child = spawn('npx', ['expo', 'start', '--port', port, '--clear'], { cwd: dir, stdio: 'inherit', env: { ...process.env, EXPO_NO_TELEMETRY: '1' } });
    child.on('exit', (code) => process.exit(code ?? 0));
  } else {
    console.error('Usage: node scripts/ui-kit-preview.js export | start [port]');
    process.exit(1);
  }
}

main();
