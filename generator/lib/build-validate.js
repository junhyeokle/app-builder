// Shared build validation for every pipeline.
//
// Previously each pipeline ran these two commands itself, and generate.js and
// freeform.js ran them with stdio:'inherit' - which prints the compiler error
// to the console but does NOT capture it. That was fine while the only
// response to a failure was "give up and tell the user", but auto-repair
// needs the error text as its input, so validation has to hand it back.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { listSourceFiles } = require('./scaffold');

// The generator process has loaded its own secrets via dotenv (GEMINI_API_KEY,
// *_DATABASE_URL, EXPO_TOKEN, ...), and tsc / expo export run with project
// files the MODEL wrote - including whatever code Metro executes while
// bundling. Inheriting process.env handed all of those secrets to that code.
// So the children get an ALLOWLIST of what a compiler and bundler need, not
// a copy with known secrets removed: a denylist misses every credential
// whose name it did not anticipate (GOOGLE_APPLICATION_CREDENTIALS,
// SSH_AUTH_SOCK, SENTRY_DSN, ...). EXPO_PUBLIC_* is kept on purpose: those
// are public by definition (they are baked into the app bundle) and expo
// export needs them; Expo also reads them from the project's own .env.
// Other EXPO_* names are kept only when explicitly listed - EXPO_TOKEN in
// particular must never reach model-written code.
const ALLOWED_ENV_NAMES = new Set([
  'PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'TZ', 'SHELL', 'USER', 'LOGNAME',
  'NODE_ENV', 'NODE_OPTIONS', 'NODE_PATH', 'CI', 'FORCE_COLOR', 'NO_COLOR', 'TERM',
  'EXPO_NO_TELEMETRY', 'EXPO_OFFLINE', 'EXPO_DEBUG',
]);
const ALLOWED_ENV_PREFIXES = ['LC_', 'npm_config_', 'EXPO_PUBLIC_'];
function buildEnv(sourceEnv) {
  const env = {};
  for (const [name, value] of Object.entries(sourceEnv)) {
    if (ALLOWED_ENV_NAMES.has(name) || ALLOWED_ENV_PREFIXES.some((p) => name.startsWith(p))) {
      env[name] = value;
    }
  }
  return env;
}

// A hung compiler or bundler (a model-written infinite loop in a config or
// at module scope, a stuck watcher) used to block the pipeline forever.
const TSC_TIMEOUT_MS = 3 * 60 * 1000;
const EXPORT_TIMEOUT_MS = 8 * 60 * 1000;

function run(cmd, args, cwd, { stage, timeoutMs }) {
  try {
    execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildEnv(process.env),
      timeout: timeoutMs,
      // SIGKILL, not the default SIGTERM: a child that ignores SIGTERM would
      // otherwise keep the timeout from ever returning. This only kills the
      // direct child (npx) - grandchildren (tsc, metro workers) can outlive
      // it until runs move to a process-group job model.
      killSignal: 'SIGKILL',
    });
    return { ok: true };
  } catch (err) {
    if (err.code === 'ETIMEDOUT') {
      return { ok: false, error: `${stage} timed out after ${timeoutMs / 60000} minutes` };
    }
    // tsc writes diagnostics to stdout, expo/metro mostly to stderr.
    const out = `${err.stdout || ''}\n${err.stderr || ''}`.trim();
    return { ok: false, error: out || err.message };
  }
}

// The platform serves this static export under /preview/<slug>/, not at site
// root, so asset/route URLs must be prefixed or every request 404s and the
// preview is blank. This is app.json's expo.experiments.baseUrl, NOT the
// EXPO_BASE_URL env var (which only affects expo-router's client-side route
// matching, not the asset URLs Metro writes into index.html).
function setPreviewBaseUrl(projectDir, slug) {
  const appJsonPath = path.join(projectDir, 'app.json');
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  appJson.expo.experiments = { ...appJson.expo.experiments, baseUrl: `/preview/${slug}` };
  fs.writeFileSync(appJsonPath, JSON.stringify(appJson, null, 2));
}

// The export goes to a staging directory, NOT to dist/: dist/ is what the
// platform serves as the live preview (platform/app/preview), and exporting
// straight into it meant a cancelled export left a half-written preview of a
// working app, and a modification that built but was then rolled back (DB
// failure, cancel) left a preview of code that no longer exists. The staged
// output only replaces dist/ through publishPreview(), which callers run once
// the change is final. Under .expo/, which every generated project's
// .gitignore excludes, so git add/clean never see it.
const PREVIEW_STAGING = path.join('.expo', 'preview-next');
const PREVIEW_PREVIOUS = path.join('.expo', 'preview-prev');

// Swap the staged export in as dist/. Returns false if nothing was staged.
function publishPreview(projectDir) {
  const next = path.join(projectDir, PREVIEW_STAGING);
  if (!fs.existsSync(next)) return false;
  const dist = path.join(projectDir, 'dist');
  const prev = path.join(projectDir, PREVIEW_PREVIOUS);
  fs.rmSync(prev, { recursive: true, force: true });
  // Two renames rather than delete-then-rename, so dist/ is missing only
  // between them.
  if (fs.existsSync(dist)) fs.renameSync(dist, prev);
  fs.renameSync(next, dist);
  fs.rmSync(prev, { recursive: true, force: true });
  return true;
}

// Drop a staged export that will not be published (rollback, cancel).
function discardPreview(projectDir) {
  fs.rmSync(path.join(projectDir, PREVIEW_STAGING), { recursive: true, force: true });
}

// Device-package mistakes that compile and export cleanly but break ON THE
// PHONE, where nothing in this pipeline runs the app (checked on the
// TypeScript AST, so comments, strings and `import type` do not count):
// - the pre-SDK-54 function APIs still type-check as deprecated exports of
//   expo-file-system / expo-media-library but throw when called;
// - expo-media-library's requestPermissionsAsync() without `true` asks for
//   photo READ access, which the platform never declares (Google Play
//   policy, lib/scaffold.js ALWAYS_BLOCKED_PERMISSIONS), and then throws on
//   Android 13+.
// Web-side crashes are not pattern-checked any more: the packages that throw
// on the web get platform stand-ins there (app-template/platform-stubs), the
// root error boundary (platform-entry.js) catches the rest, and the load
// check below opens the exported app in a browser.
const LEGACY_DEVICE_APIS = {
  'expo-file-system': new Set(['getInfoAsync', 'readAsStringAsync', 'getContentUriAsync', 'writeAsStringAsync', 'deleteAsync', 'deleteLegacyDocumentDirectoryAndroid',
    'moveAsync', 'copyAsync', 'makeDirectoryAsync', 'readDirectoryAsync', 'getFreeDiskStorageAsync', 'getTotalDiskCapacityAsync', 'downloadAsync', 'uploadAsync',
    'createDownloadResumable', 'createUploadTask']),
  'expo-media-library': new Set(['isAvailableAsync', 'presentPermissionsPickerAsync', 'createAssetAsync', 'saveToLibraryAsync', 'addAssetsToAlbumAsync',
    'removeAssetsFromAlbumAsync', 'deleteAssetsAsync', 'getAssetInfoAsync', 'getAlbumsAsync', 'getAlbumAsync', 'createAlbumAsync', 'deleteAlbumsAsync',
    'getAssetsAsync', 'removeSubscription', 'getMomentsAsync', 'migrateAlbumIfNeededAsync', 'albumNeedsMigrationAsync', 'setAssetFavoriteAsync',
    'getAssetContentUriAsync']),
};
const TS_PATH = path.resolve(__dirname, '..', '..', 'app-template', 'node_modules', 'typescript');

function fileProblems(ts, rel, code) {
  const problems = [];
  const kind = /\.tsx$/.test(rel) ? ts.ScriptKind.TSX : /\.jsx?$/.test(rel) ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(rel, code, ts.ScriptTarget.Latest, true, kind);
  const namespaces = {}; // local namespace/default name -> package
  const mediaPermission = new Set(); // local names of expo-media-library's requestPermissionsAsync
  const line = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const legacy = (node, name, pkg) =>
    problems.push(`${rel}:${line(node)}: ${name} from '${pkg}' throws at run time in this SDK. Use the platform helpers in src/lib/platform/ or the current API (expo-file-system: new File(Paths.document, name) with .create()/.write()/.text(); expo-media-library: saveImageToGallery from '@/lib/platform/gallery').`);
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.importClause && !node.importClause.isTypeOnly) {
      const spec = node.moduleSpecifier.text;
      const clause = node.importClause;
      if (LEGACY_DEVICE_APIS[spec]) {
        if (clause.name) namespaces[clause.name.text] = spec;
        const nb = clause.namedBindings;
        if (nb && ts.isNamespaceImport(nb)) namespaces[nb.name.text] = spec;
        if (nb && ts.isNamedImports(nb)) {
          for (const el of nb.elements) {
            if (el.isTypeOnly) continue;
            const imported = (el.propertyName || el.name).text;
            if (LEGACY_DEVICE_APIS[spec].has(imported)) legacy(el, imported, spec);
            if (spec === 'expo-media-library' && imported === 'requestPermissionsAsync') mediaPermission.add(el.name.text);
          }
        }
      }
    } else if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && namespaces[node.expression.text]) {
      const pkg = namespaces[node.expression.text];
      if (LEGACY_DEVICE_APIS[pkg].has(node.name.text)) legacy(node, node.name.text, pkg);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isMediaPermission = (ts.isIdentifier(callee) && mediaPermission.has(callee.text)) ||
        (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && namespaces[callee.expression.text] === 'expo-media-library' && callee.name.text === 'requestPermissionsAsync');
      if (isMediaPermission && !(node.arguments[0] && node.arguments[0].kind === ts.SyntaxKind.TrueKeyword)) {
        problems.push(`${rel}:${line(node)}: expo-media-library's requestPermissionsAsync must be called as requestPermissionsAsync(true) (write-only). Reading the photo library is not available, and without true the call fails on Android 13+. Better: use saveImageToGallery from '@/lib/platform/gallery'.`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return problems;
}

function deviceApiProblems(projectDir) {
  const ts = require(TS_PATH);
  const problems = [];
  for (const file of listSourceFiles(path.join(projectDir, 'src'))) {
    const rel = path.relative(projectDir, file);
    if (rel.split(path.sep).join('/').startsWith('src/lib/platform/')) continue; // the platform's own helpers
    problems.push(...fileProblems(ts, rel, fs.readFileSync(file, 'utf8')));
  }
  return problems;
}

// The packages an Android bundle of the project contains - the installed
// app's real module graph (wrappers, helpers and re-exports included; files
// nothing imports excluded). Used by build-apk.js to decide permissions. A
// JS-only bundle with source maps, written to a temporary folder and removed.
// Returns { ok, packages } or { ok: false, error }.
const ANDROID_GRAPH_DIR = path.join('.expo', 'android-graph');
function androidBundlePackages(projectDir) {
  const out = path.join(projectDir, ANDROID_GRAPH_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  try {
    const exp = run('npx', ['expo', 'export', '-p', 'android', '--no-bytecode', '--source-maps', '--output-dir', ANDROID_GRAPH_DIR], projectDir, {
      stage: 'android-bundle',
      timeoutMs: EXPORT_TIMEOUT_MS,
    });
    if (!exp.ok) return { ok: false, error: exp.error };
    const packages = new Set();
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.name.endsWith('.map')) {
          for (const source of JSON.parse(fs.readFileSync(p, 'utf8')).sources || []) {
            const at = source.lastIndexOf('node_modules/');
            if (at === -1) continue;
            const parts = source.slice(at + 'node_modules/'.length).split('/');
            packages.add(parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]);
          }
        }
      }
    };
    walk(out);
    return { ok: true, packages: [...packages].sort() };
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

// Load check: opens the staged web export in a headless browser - the first
// route, then the app's other fixed routes while a time budget lasts - and
// fails when a route crashes (an uncaught error, or one the root error
// boundary in platform-entry.js caught), never finishes loading, or
// navigates away. Backend calls get a fixed empty answer (see
// lib/load-check.js, which also describes how the page is isolated).
// Needs Chrome or Chromium: APP_BUILDER_CHROME names the binary, otherwise
// the usual install paths are tried. Without one the check is skipped and
// the result says so (loadCheck: 'skipped: no browser'); with
// APP_BUILDER_REQUIRE_LOAD_CHECK=1 (set it in production) a missing or
// broken browser fails the build instead.
const LOAD_CHECK_TIMEOUT_MS = 120 * 1000;
const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
];
function findChrome() {
  const configured = process.env.APP_BUILDER_CHROME;
  if (configured) return fs.existsSync(configured) ? configured : null;
  return CHROME_CANDIDATES.find((p) => fs.existsSync(p)) || null;
}
const loadCheckRequired = () => process.env.APP_BUILDER_REQUIRE_LOAD_CHECK === '1';

// The app's fixed routes, '/' first: every screen file under src/app except
// layouts, special files (+not-found, +html) and dynamic segments ([id]),
// with (group) folders dropped from the path.
function staticRoutes(projectDir) {
  const appDir = path.join(projectDir, 'src', 'app');
  const found = new Set(['/']);
  const walk = (dir, parts) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') || entry.name.includes('[') || entry.name.startsWith('+')) continue;
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), /^\(.*\)$/.test(entry.name) ? parts : [...parts, entry.name]);
        continue;
      }
      const m = /^(.+)\.(tsx|ts|jsx|js)$/.exec(entry.name);
      if (!m || m[1] === '_layout' || /\.(web|native|ios|android)$/.test(m[1])) continue;
      const segs = m[1] === 'index' ? parts : [...parts, m[1]];
      found.add(`/${segs.join('/')}`);
    }
  };
  walk(appDir, []);
  return [...found];
}

// Returns { ok: true, loadCheck } or { ok: false, loadCheck, error, repairable? }.
// loadCheck is one of 'passed', 'passed (first screen blank)',
// 'skipped: no browser', 'skipped: <reason>', 'failed'.
function loadCheck(exportDir, slug, projectDir) {
  const chrome = findChrome();
  const skip = (reason) => {
    const loadCheck = `skipped: ${reason}`;
    console.log(`  LOAD CHECK ${loadCheck} - web-only crashes are not caught before the preview${loadCheckRequired() ? '' : ' (set APP_BUILDER_CHROME, or APP_BUILDER_REQUIRE_LOAD_CHECK=1 to fail instead)'}`);
    if (!loadCheckRequired()) return { ok: true, loadCheck };
    return {
      ok: false,
      loadCheck,
      repairable: false,
      error: `The load check is required (APP_BUILDER_REQUIRE_LOAD_CHECK=1) but could not run: ${reason}. Install Chrome or Chromium on the generator host, or set APP_BUILDER_CHROME.`,
    };
  };
  if (!chrome) return skip('no browser');
  const routes = projectDir ? staticRoutes(projectDir) : ['/'];
  // Projects from before platform-entry.js have no mount mark and no error
  // record; for them the check can only catch a page that hangs or leaves.
  let entry = 'plain';
  try {
    if (projectDir && JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8')).main === './platform-entry.js') entry = 'platform';
  } catch {
    /* keep plain */
  }
  let out;
  try {
    out = execFileSync(process.execPath, [path.join(__dirname, 'load-check.js'), exportDir, slug, chrome, JSON.stringify(routes), entry], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildEnv(process.env),
      timeout: LOAD_CHECK_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    });
  } catch (err) {
    out = err.stdout || '';
    if (err.code === 'ETIMEDOUT' && !out.trim()) {
      return { ok: false, loadCheck: 'failed', error: `The app was built but the preview never finished loading (the load check gave up after ${LOAD_CHECK_TIMEOUT_MS / 1000} seconds). Look for an endless loop at module scope or during the first render.` };
    }
  }
  let result;
  try {
    result = JSON.parse(String(out).trim().split('\n').pop());
  } catch {
    return skip('the load check harness printed no result');
  }
  if (result.skipped) return skip(String(result.skipped).slice(0, 200));
  const checked = result.routes?.checked || [];
  const unchecked = result.routes?.unchecked || [];
  // What the check saw but does not fail the build for (lib/load-check.js):
  // errors the stand-in backend provoked, redirects within the app.
  const warnings = Array.isArray(result.warnings) ? result.warnings.map((w) => String(w).slice(0, 400)).slice(0, 5) : [];
  for (const w of warnings) console.log(`  LOAD CHECK WARNING ${w}`);
  if (result.ok) {
    const loadCheck = `${result.blank ? 'passed (first screen blank)' : 'passed'}${warnings.length ? ` with ${warnings.length} warning(s)` : ''}`;
    console.log(`  load check ${loadCheck}: ${checked.length} route(s) opened${unchecked.length ? `, ${unchecked.length} not opened (time budget): ${unchecked.join(' ')}` : ''}`);
    return { ok: true, loadCheck, ...(warnings.length ? { warnings } : {}) };
  }
  return {
    ok: false,
    loadCheck: 'failed',
    ...(warnings.length ? { warnings } : {}),
    error: `The app was built but fails when it opens in the preview (web browser) at route ${result.route || '/'}:\n${result.error}\nFix the code that causes this. Phone-only features must not run at module scope or during render; check isAvailableHere(...) from '@/lib/platform/availability' (or Platform.OS === 'web') before using them, and show an inline message on the web. Data from the backend may be empty or fail - handle both.`,
  };
}

// Returns { ok: true, loadCheck } or { ok: false, stage, error, loadCheck?, repairable? }.
// Note what this does and does not prove: it proves the project compiles,
// exports and opens, not that it does what the user asked. A screen whose
// button does the wrong thing passes here - that is what the preview is for.
function validateBuild(projectDir, slug, { onStage } = {}) {
  if (onStage) onStage('typecheck');
  const deviceProblems = deviceApiProblems(projectDir);
  if (deviceProblems.length) return { ok: false, stage: 'typecheck', error: deviceProblems.join('\n') };
  const tsc = run('npx', ['tsc', '--noEmit'], projectDir, { stage: 'typecheck', timeoutMs: TSC_TIMEOUT_MS });
  if (!tsc.ok) return { ok: false, stage: 'typecheck', error: tsc.error };

  if (onStage) onStage('export');
  setPreviewBaseUrl(projectDir, slug);
  discardPreview(projectDir);
  const exp = run('npx', ['expo', 'export', '-p', 'web', '--output-dir', PREVIEW_STAGING], projectDir, {
    stage: 'export',
    timeoutMs: EXPORT_TIMEOUT_MS,
  });
  if (!exp.ok) return { ok: false, stage: 'export', error: exp.error };

  if (onStage) onStage('load');
  const load = loadCheck(path.join(projectDir, PREVIEW_STAGING), slug, projectDir);
  if (!load.ok) {
    discardPreview(projectDir);
    return { ok: false, stage: 'load', error: load.error, loadCheck: load.loadCheck, ...(load.repairable === false ? { repairable: false } : {}) };
  }

  return { ok: true, loadCheck: load.loadCheck };
}

module.exports = { validateBuild, deviceApiProblems, androidBundlePackages, findChrome, loadCheck, staticRoutes, setPreviewBaseUrl, buildEnv, publishPreview, discardPreview };
