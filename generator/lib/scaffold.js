// Shared scaffolding helpers for both generation pipelines (generate.js's
// template path and freeform.js's free-design path).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { appIdentifiers } = require('./slug');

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

// app-template is a working directory people (and coding agents) open, so
// it collects their local state: agent settings and session logs (.claude/,
// .omc/), editor settings (.vscode/), agent instructions (AGENTS.md,
// CLAUDE.md), Finder metadata. None of
// it belongs in a generated app, which is committed, uploaded to EAS Build
// and offered for download. Skipped by every scaffold copy, by name, at any
// depth.
const SCAFFOLD_JUNK = new Set(['.claude', '.omc', '.vscode', 'AGENTS.md', 'CLAUDE.md', '.DS_Store']);
const isScaffoldJunk = (name) => SCAFFOLD_JUNK.has(name);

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

// resolveInside only stops a path from leaving the project, but plenty of
// files INSIDE the project are just as dangerous for the model to write:
// metro.config.js / babel.config.js / app.config.js are executed by the
// build on this server, and node_modules is a symlink to the template's
// shared node_modules (see linkNodeModules), so writing through it would
// change every generated project at once. App code only ever belongs under
// src/, so that is the only place a model-chosen path may land.
//
// A lexical check is not enough on its own: if any directory on the way is
// a symlink, the write follows it. So the deepest part of the destination
// that already exists is resolved with realpath and must still be under the
// real src/ (or, before src/ exists, under the real project directory).
//
// Returns the absolute destination, or throws.
function resolveModelPath(baseDir, relPath) {
  const dest = resolveInside(baseDir, relPath);
  const base = path.resolve(baseDir);
  const segments = path.relative(base, dest).split(path.sep);
  if (segments[0] !== 'src' || segments.length < 2) {
    throw new Error(`Refusing model-written path outside src/: ${relPath}`);
  }
  // Case-insensitive: macOS's default APFS volume is, so "NODE_MODULES" or
  // ".GIT" would land in the very same directory.
  if (segments.some((s) => s.toLowerCase() === 'node_modules' || s.toLowerCase().startsWith('.git'))) {
    throw new Error(`Refusing model-written path through node_modules or git metadata: ${relPath}`);
  }

  // lstat, not exists: a dangling symlink "does not exist" to existsSync,
  // yet writeFileSync would follow it and create its target.
  const lexists = (p) => {
    try {
      fs.lstatSync(p);
      return true;
    } catch {
      return false;
    }
  };
  let existing = dest;
  while (!lexists(existing)) existing = path.dirname(existing);
  let realExisting;
  try {
    realExisting = fs.realpathSync(existing);
  } catch {
    throw new Error(`Refusing model-written path through a broken symlink: ${relPath}`);
  }

  const within = (p, root) => p === root || p.startsWith(root + path.sep);
  const realBase = fs.realpathSync(base);
  const srcDir = path.join(base, 'src');
  let allowedRoot = realBase;
  if (lexists(srcDir)) {
    let realSrc;
    try {
      realSrc = fs.realpathSync(srcDir);
    } catch {
      throw new Error(`Refusing model-written path: src/ is a broken symlink (${relPath})`);
    }
    // src/ itself being a link out of the project would make every check
    // below pass while writing somewhere else entirely.
    if (!within(realSrc, realBase)) {
      throw new Error(`Refusing model-written path: src/ resolves outside the project (${relPath})`);
    }
    allowedRoot = realSrc;
  }
  if (!within(realExisting, allowedRoot)) {
    throw new Error(`Refusing model-written path that resolves through a symlink outside src/: ${relPath}`);
  }
  return dest;
}

// The scaffold's app.json names every copy "app-template" with the deep-link
// scheme "apptemplate" and the Android package com.appbuilder.apptemplate,
// so generated apps shared all three (one link opened whichever app was
// installed; a second app could not be installed next to the first). Both
// pipelines call this right after copying the scaffold. appName is optional
// (kept as the scaffold's when the model gave none).
function writeAppIdentity(destDir, slug, appName) {
  const ids = appIdentifiers(slug);
  const appJsonPath = path.join(destDir, 'app.json');
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  if (typeof appName === 'string' && appName.trim()) appJson.expo.name = appName.trim().slice(0, 60);
  appJson.expo.scheme = ids.scheme;
  appJson.expo.android = { ...appJson.expo.android, package: ids.androidPackage };
  appJson.expo.ios = { ...appJson.expo.ios, bundleIdentifier: ids.iosBundleIdentifier };
  fs.writeFileSync(appJsonPath, JSON.stringify(appJson, null, 2));
}

// The copy paths skip SCAFFOLD_JUNK, but projects scaffolded before that
// have it committed in their own repo, and EAS Build uploads every tracked
// file - .gitignore cannot exclude a file that is already tracked. A
// .easignore can: EAS uses it INSTEAD of .gitignore for the upload, so it
// is the project's .gitignore plus the lines below. Those lines also go into
// .gitignore, so "git add -A" (build-apk.js, modification commits) never
// picks them up again.
//
// The baseline is the part of app-template/.gitignore that must never be
// missing, because build-apk.js commits with "git add -A" and EAS uploads
// what is committed: a .git moved aside by build-apk.js, node_modules (a symlink to the dev machine's
// template), .env holds the Supabase keys, .expo/ and dist/ are build output.
// A project whose .gitignore is gone (or never had one) still gets them.
// Each line is added only if that exact line is not there yet: idempotent.
const IGNORE_MARKER = '# App Builder: build output, secrets and local agent / editor state, never uploaded';
const BASELINE_IGNORES = ['.git.broken-*', 'node_modules', '.env', '.env*.local', '.expo/', 'dist/', 'web-build/', '*.jks', '*.p8', '*.p12', '*.key', '*.mobileprovision', '*.pem'];

function writeScaffoldIgnores(destDir) {
  const gitignorePath = path.join(destDir, '.gitignore');
  let gitignore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
  const present = new Set(gitignore.split(/\r?\n/).map((line) => line.trim()));
  // No slash on the junk names: a gitignore name matches a file or a
  // directory at any depth.
  const missing = [...BASELINE_IGNORES, ...SCAFFOLD_JUNK].filter((line) => !present.has(line));
  if (missing.length > 0) {
    gitignore = `${gitignore.trimEnd()}${gitignore.trim() ? '\n\n' : ''}${IGNORE_MARKER}\n${missing.join('\n')}\n`;
    fs.writeFileSync(gitignorePath, gitignore);
  }
  fs.writeFileSync(path.join(destDir, '.easignore'), gitignore);
}

// Every git command the generator runs inside a project must act on THAT
// project's repo. A .git without HEAD (several old projects have one) is not
// a repo to git, which then walks up to an enclosing directory: "git add -A"
// fails, or commits into whatever repo contains the projects directory, and
// modification-guard's "git clean" / "git checkout" would act there too.
// Such a .git is moved aside (kept, not deleted; ignored via
// BASELINE_IGNORES) and a fresh repo initialised. Call before writing.
// Environment for every git command run on a project: inherited GIT_*
// variables removed (GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ... would point
// git at a different repository than the project's), and the C locale so an
// error can be recognised by its text (this machine's git answers in Korean).
function gitEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('GIT_')) env[key] = value;
  env.LC_ALL = 'C';
  env.LANGUAGE = 'C';
  return env;
}

function ensureOwnRepo(dir) {
  const gitPath = path.join(dir, '.git');
  let exists = true;
  try {
    fs.lstatSync(gitPath);
  } catch {
    exists = false;
  }
  if (exists) {
    try {
      // Asked about THIS .git explicitly, so git cannot walk up past it.
      execFileSync('git', ['--git-dir', gitPath, '--work-tree', dir, 'rev-parse', '--git-dir'], {
        cwd: dir,
        env: gitEnv(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return;
    } catch (err) {
      const stderr = String(err.stderr || '').trim();
      // Only a .git git itself calls "not a git repository" is moved aside.
      // Anything else (dubious ownership, git missing, permissions) is a real
      // problem with a possibly healthy repo: stop, change nothing.
      if (!/not a git repository/i.test(stderr)) {
        throw new Error(`git cannot use ${gitPath}: ${stderr || err.message}`);
      }
    }
    const aside = path.join(dir, `.git.broken-${Date.now()}`);
    console.log(`  ${gitPath} is not a usable repository - moved to ${path.basename(aside)}`);
    fs.renameSync(gitPath, aside);
  }
  execFileSync('git', ['init', '-q'], { cwd: dir, env: gitEnv(), stdio: 'ignore' });
  // Keep a moved-aside directory out of every commit even before the
  // project's .gitignore has the line (modification-guard commits a baseline
  // right after this). Repo-local, changes no project file.
  fs.appendFileSync(path.join(dir, '.git', 'info', 'exclude'), '\n.git.broken-*\n');
}

// --- platform files (device feed) ----------------------------------------------
//
// Files the platform writes into a project and the model may never replace.
// src/lib/device.ts carries the whole device link (anonymous sign-in,
// connection code, Realtime); src/lib/supabase.ts is the client it signs in
// through. They are installed ONLY into projects with a device feed: the
// generation and modification rules say "a project that contains
// src/lib/device.ts shows device values", so the file's presence is the
// marker, and an app without a device has no use for it. The template
// pipeline (generate.js) skips device.ts for the same reason.
//
// Protection is by content: a file whose first line carries PLATFORM_MARKER
// is never overwritten by model output (filterPlatformFiles), and
// installDeviceLib() rewrites both from app-template after every model write.
const DEVICE_LIB_FILES = ['src/lib/device.ts', 'src/lib/supabase.ts'];
const PLATFORM_MARKER = '@app-builder-platform-file';

// The project's device settings: the sign-in mode and a per-project id.
// Written by the platform (writeDeviceConfig), protected like the library
// files, and part of the source bundle, so it reaches the web export and
// the EAS build alike (a .env value does not: .env is not uploaded to EAS).
const DEVICE_CONFIG_FILE = 'src/lib/device-config.ts';
const PROTECTED_DEVICE_FILES = [...DEVICE_LIB_FILES, DEVICE_CONFIG_FILE];

// Files Metro picks INSTEAD of a platform file for '@/lib/device' or
// '@/lib/supabase': exactly the platform-suffixed variants
// (device.web.ts, supabase.native.tsx ...; metro-resolver prefers
// <name>.<platform>.<ext> and <name>.native.<ext> over <name>.<ext>), plus a
// different-case spelling of a protected file (the same file on macOS, a
// different one on the Linux build machine). Nothing else: device.history.ts,
// device.types.ts or a src/lib/supabase/ folder are ordinary model files.
const PLATFORM_SHADOW = /^src\/lib\/(?:device|supabase|device-config)\.(?:web|native|ios|android)\.[cm]?[jt]sx?$/i;

function isPlatformShadow(norm) {
  if (PROTECTED_DEVICE_FILES.includes(norm)) return false;
  return PLATFORM_SHADOW.test(norm) || PROTECTED_DEVICE_FILES.some((f) => f.toLowerCase() === norm.toLowerCase());
}

/** Deletes shadows of the platform files left in src/lib (returns their paths). */
function removePlatformShadows(destDir) {
  const libDir = path.join(destDir, 'src', 'lib');
  const removed = [];
  let entries = [];
  try {
    entries = fs.readdirSync(libDir, { withFileTypes: true });
  } catch {
    return removed;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const norm = `src/lib/${entry.name}`;
    if (!isPlatformShadow(norm)) continue;
    fs.rmSync(path.join(libDir, entry.name), { force: true });
    removed.push(norm);
  }
  return removed;
}

const SIGN_IN_MODES = ['anonymous', 'accounts'];

/** Writes src/lib/device-config.ts (keeps the existing project id). */
function writeDeviceConfig(destDir, mode, { projectId } = {}) {
  if (!SIGN_IN_MODES.includes(mode)) throw new Error(`device sign-in mode must be one of ${SIGN_IN_MODES.join(', ')}`);
  const id = projectId || readDeviceConfig(destDir)?.projectId || require('crypto').randomBytes(8).toString('hex');
  const dest = path.join(destDir, DEVICE_CONFIG_FILE);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(
    dest,
    `// ${PLATFORM_MARKER} - written by the platform for this project; do not edit.
// How src/lib/device.ts signs users in: 'accounts' (the app has e-mail
// accounts; never sign in anonymously) or 'anonymous' (no accounts).
export const DEVICE_SIGN_IN: 'anonymous' | 'accounts' = ${JSON.stringify(mode)};
// Distinguishes this project from an earlier one that had the same slug.
export const DEVICE_PROJECT_ID = ${JSON.stringify(id)};
`
  );
}

/** { mode, projectId } from src/lib/device-config.ts, or null. */
function readDeviceConfig(destDir) {
  let text;
  try {
    text = fs.readFileSync(path.join(destDir, DEVICE_CONFIG_FILE), 'utf8');
  } catch {
    return null;
  }
  const mode = /DEVICE_SIGN_IN[^=]*=\s*['"](anonymous|accounts)['"]/.exec(text)?.[1];
  const projectId = /DEVICE_PROJECT_ID\s*=\s*['"]([0-9a-f]+)['"]/.exec(text)?.[1];
  return mode ? { mode, projectId: projectId || null } : null;
}

// The app's own code signs users in with an account (not anonymously):
// auth.signUp(...), auth?.signUp(...), auth['signUp'](...), or a method
// destructured from auth (const { signInWithPassword } = supabase.auth).
const LOGIN_METHOD = '(?:signInWithPassword|signInWithOtp|signInWithOAuth|signInWithIdToken|signUp)';
const ACCOUNT_LOGIN = new RegExp(
  [
    `\\bauth\\s*\\??\\.\\s*${LOGIN_METHOD}\\s*\\(`,
    `\\bauth\\s*(?:\\?\\.)?\\[\\s*['"\`]${LOGIN_METHOD}['"\`]\\s*\\]`,
    `\\{[^{}]*\\b${LOGIN_METHOD}\\b[^{}]*\\}\\s*=\\s*[\\w$.?]*\\bauth\\b`,
  ].join('|')
);

/**
 * Raises device-config.ts to 'accounts' when the app's own code (anything in
 * src/ except the platform's device.ts) has an account login: device.ts must
 * then never sign in anonymously, or it would pass the login gate. Never
 * lowers the mode. Returns true when it raised it.
 */
function raiseSignInModeForLogin(destDir) {
  if (readDeviceConfig(destDir)?.mode !== 'anonymous') return false;
  const own = listSourceFiles(path.join(destDir, 'src')).filter((f) => path.relative(destDir, f).split(path.sep).join('/') !== 'src/lib/device.ts');
  if (!own.some((f) => ACCOUNT_LOGIN.test(fs.readFileSync(f, 'utf8')))) return false;
  writeDeviceConfig(destDir, 'accounts');
  return true;
}

function installDeviceLib(destDir, scaffoldDir) {
  removePlatformShadows(destDir);
  for (const rel of DEVICE_LIB_FILES) {
    const dest = path.join(destDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(scaffoldDir, rel), dest);
  }
  // A project from before the config existed: no accounts was the only mode.
  const config = readDeviceConfig(destDir);
  if (!config) writeDeviceConfig(destDir, 'anonymous');
}

const posixPath = (rel) => path.posix.normalize(String(rel).replace(/\\/g, '/')).replace(/^\.\//, '');

/**
 * Model output minus platform files: a path is dropped when it is one of
 * DEVICE_LIB_FILES or would shadow one in Metro (device.web.ts, ...) and the
 * project has a device feed (deviceFeed true), or when the file on disk
 * carries PLATFORM_MARKER. Returns { files, dropped }.
 */
function filterPlatformFiles(destDir, files, { deviceFeed = false } = {}) {
  const kept = {};
  const dropped = [];
  for (const [rel, content] of Object.entries(files || {})) {
    const norm = posixPath(rel);
    let platform = deviceFeed && (PROTECTED_DEVICE_FILES.includes(norm) || isPlatformShadow(norm));
    // The phone helpers (src/lib/platform/) are the platform's: no file in
    // that folder may be written by a model, including .web/.native shadows.
    if (norm.toLowerCase().startsWith(`${PHONE_HELPERS_DIR.toLowerCase()}/`)) platform = true;
    // The UI kit (src/ui/) is the platform's too: the model imports it, never writes into it.
    // A file next to the folder (src/ui.tsx, src/ui.web.ts) would shadow it for '@/ui'.
    if (norm.toLowerCase().startsWith(`${UI_KIT_DIR.toLowerCase()}/`) || /^src\/ui(?:\.(?:web|native|ios|android))?\.[cm]?[jt]sx?$/i.test(norm)) platform = true;
    if (!platform) {
      try {
        const onDisk = fs.readFileSync(path.join(destDir, norm), 'utf8');
        platform = onDisk.split('\n', 1)[0].includes(PLATFORM_MARKER);
      } catch {
        // not on disk: not a platform file
      }
    }
    if (platform) dropped.push(norm);
    else kept[rel] = content;
  }
  return { files: kept, dropped };
}

/** Does this project have the device library (i.e. a device feed)? */
function hasDeviceLib(destDir) {
  try {
    return fs.readFileSync(path.join(destDir, DEVICE_LIB_FILES[0]), 'utf8').split('\n', 1)[0].includes(PLATFORM_MARKER);
  } catch {
    return false;
  }
}

// Android permissions the platform may add to app.json, by what the code uses.
// Only these: a model never names a permission.
const CODE_PERMISSIONS = [{ uses: /\bVibration\s*\.\s*(?:vibrate|cancel)\b/, permission: 'android.permission.VIBRATE' }];

function listSourceFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) out.push(...listSourceFiles(p));
    else if (/\.(?:tsx?|jsx?)$/.test(entry.name)) out.push(p);
  }
  return out;
}

/**
 * Adds to app.json's expo.android.permissions every permission the code in
 * src/ needs (CODE_PERMISSIONS), keeping existing entries; never removes one.
 * Returns the permissions added.
 */
function syncAndroidPermissions(destDir) {
  const sources = listSourceFiles(path.join(destDir, 'src')).map((f) => fs.readFileSync(f, 'utf8'));
  const needed = CODE_PERMISSIONS.filter((p) => sources.some((src) => p.uses.test(src))).map((p) => p.permission);
  if (needed.length === 0) return [];
  const appJsonPath = path.join(destDir, 'app.json');
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  const android = appJson.expo.android || {};
  const current = Array.isArray(android.permissions) ? android.permissions : [];
  const added = needed.filter((p) => !current.includes(p));
  if (added.length === 0) return [];
  appJson.expo.android = { ...android, permissions: [...current, ...added] };
  fs.writeFileSync(appJsonPath, JSON.stringify(appJson, null, 2));
  return added;
}

// The device packages in app-template are shared by every generated app, and
// each one's Android library manifest declares its permissions, so without
// this EVERY APK would declare camera, location, biometrics, notifications and
// activity recognition whether or not it uses them. A permission is kept only
// when the app's own src/ uses the package (and, where noted, the API) that
// needs it; the rest go into expo.android.blockedPermissions (removed from the
// merged manifest).
const DEVICE_PACKAGE_PERMISSIONS = {
  'expo-audio': ['android.permission.MODIFY_AUDIO_SETTINGS'],
  'expo-camera': ['android.permission.CAMERA'],
  'expo-image-picker': ['android.permission.CAMERA'],
  'expo-location': ['android.permission.ACCESS_COARSE_LOCATION', 'android.permission.ACCESS_FINE_LOCATION'],
  'expo-sensors': ['android.permission.ACTIVITY_RECOGNITION'],
  // SCHEDULE_EXACT_ALARM is deliberately not added (owner decision pending):
  // Google Play allows it only for apps whose core function is an alarm or a
  // calendar, and on Android 14+ the user must grant it in system settings.
  // Without it expo-notifications falls back to an inexact alarm, so the
  // prompts promise reminders "around" a time (lib/env-constraints.js).
  'expo-notifications': ['android.permission.POST_NOTIFICATIONS', 'android.permission.RECEIVE_BOOT_COMPLETED'],
  'expo-local-authentication': ['android.permission.USE_BIOMETRIC', 'android.permission.USE_FINGERPRINT'],
  'expo-haptics': ['android.permission.VIBRATE'],
};
// Never offered, so never declared. The microphone: no recording feature.
// Photo-library READ access: the only gallery feature is saving an image
// (requestPermissionsAsync(true), write-only), and Google Play's Photo and
// Video Permissions policy allows READ_MEDIA_* only for apps whose core
// purpose needs broad access to the user's photos.
const ALWAYS_BLOCKED_PERMISSIONS = [
  'android.permission.RECORD_AUDIO',
  'android.permission.READ_MEDIA_IMAGES',
  'android.permission.READ_MEDIA_VIDEO',
  'android.permission.READ_MEDIA_AUDIO',
  'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
  'android.permission.ACCESS_MEDIA_LOCATION',
];
// Plugins whose settings the platform owns (Korean permission texts, no
// background modes, no microphone, the notification icon) - copied from
// app-template/app.json, and only for packages the app uses: a plugin that
// names a package missing from the project's own package.json fails the EAS
// build ("Failed to resolve plugin"), because EAS installs from the
// project's package-lock.json, not from the shared node_modules.
const DEVICE_PLUGINS = ['expo-audio', 'expo-camera', 'expo-image-picker', 'expo-location', 'expo-sensors', 'expo-local-authentication', 'expo-media-library',
  'expo-notifications', 'expo-sharing'];

function importsPackage(src, pkg) {
  const name = pkg.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
  return new RegExp(`(?:\\bfrom\\s*|\\bimport\\s*\\(?\\s*|\\brequire\\s*\\(\\s*)['"]${name}(?:/[^'"]*)?['"]`).test(src);
}

/**
 * Gives the project the template's dependencies and package-lock.json.
 * Generated projects run on app-template's node_modules (a symlink, see
 * linkNodeModules), so the template's lock IS what their preview and build
 * validation ran on; EAS Build, however, installs from the project's own
 * lock. A project made before a package was added to the template would
 * otherwise build an APK without it (or with older versions than it was
 * validated against). Returns true when anything changed.
 */
function syncTemplateDependencies(destDir, scaffoldDir) {
  const pkgPath = path.join(destDir, 'package.json');
  const lockPath = path.join(destDir, 'package-lock.json');
  const tplPkg = JSON.parse(fs.readFileSync(path.join(scaffoldDir, 'package.json'), 'utf8'));
  const tplLock = fs.readFileSync(path.join(scaffoldDir, 'package-lock.json'), 'utf8');
  const pkg = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, 'utf8')) : { ...tplPkg };
  const same = (a, b) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
  const lockSame = fs.existsSync(lockPath) && fs.readFileSync(lockPath, 'utf8') === tplLock;
  if (same(pkg.dependencies, tplPkg.dependencies) && same(pkg.devDependencies, tplPkg.devDependencies) && pkg.main === tplPkg.main && lockSame) return false;
  pkg.main = tplPkg.main; // platform-entry.js: the root error boundary
  pkg.dependencies = tplPkg.dependencies;
  pkg.devDependencies = tplPkg.devDependencies;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  fs.writeFileSync(lockPath, tplLock);
  return true;
}

// Platform-owned files outside src/ (the model can only write under src/):
// the Metro config with the web stand-ins, the stand-ins themselves, the
// entry point with the root error boundary. Copied from the template into
// every project, so projects made before they existed get them too.
const PLATFORM_ROOT_FILES = ['metro.config.js', 'scripts/metro-asset-paths.js', 'platform-entry.js'];
const PLATFORM_ROOT_DIRS = ['platform-stubs'];
// Platform-owned phone helpers (photo picking, gallery save, generated
// sounds, reminders, availability) - one verified implementation the prompts
// tell the model to use instead of the raw APIs. filterPlatformFiles keeps
// the model out of this folder.
const PHONE_HELPERS_DIR = 'src/lib/platform';
// Platform-owned UI kit: parts, moods, font loading (src/ui, imported as '@/ui') and
// its font files and sample photos (assets/ui). Both folders are flat.
const UI_KIT_DIR = 'src/ui';
const UI_ASSETS_DIR = 'assets/ui';
const PLATFORM_DIRS = [...PLATFORM_ROOT_DIRS, PHONE_HELPERS_DIR, UI_KIT_DIR, UI_ASSETS_DIR];

function copyIfChanged(from, to) {
  const next = fs.readFileSync(from);
  try {
    if (fs.readFileSync(to).equals(next)) return false;
  } catch {
    // missing
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, next);
  return true;
}

/**
 * Puts the platform's own files into the project: dependencies and lock
 * (syncTemplateDependencies), the root files and folders above, the
 * phone helpers and the UI kit (a stale or shadowing file in those folders
 * is removed). Run after every model write and before an APK build. Returns the
 * project-relative paths it changed.
 */
function syncPlatformSetup(destDir, scaffoldDir) {
  const changed = [];
  if (syncTemplateDependencies(destDir, scaffoldDir)) changed.push('package.json', 'package-lock.json');
  const files = [...PLATFORM_ROOT_FILES];
  for (const dir of PLATFORM_DIRS) {
    for (const name of fs.readdirSync(path.join(scaffoldDir, dir))) files.push(`${dir}/${name}`);
  }
  for (const rel of files) if (copyIfChanged(path.join(scaffoldDir, rel), resolveInside(destDir, rel))) changed.push(rel);
  for (const dir of PLATFORM_DIRS) {
    const own = new Set(fs.readdirSync(path.join(scaffoldDir, dir)));
    for (const name of fs.readdirSync(path.join(destDir, dir))) {
      if (!own.has(name)) {
        fs.rmSync(path.join(destDir, dir, name), { recursive: true, force: true });
        changed.push(`${dir}/${name}`);
      }
    }
  }
  return changed;
}

// Phone settings that are off for every app (portrait only, no microphone,
// no background sound, inexact reminders) and that an app may switch on by
// declaring them in its manifest ("needs": [...], freeform.js). Only what the
// installed packages can really do; kept in app.json as
// expo.extra.platformNeeds so the APK build (syncDeviceConfig) sees them too.
// Not offered because no installed package can do it: background location or
// any background task (expo-task-manager is not installed), speech
// recognition, video recording with sound.
const APP_NEEDS = {
  rotate: 'the screen turns with the phone (portrait and landscape)',
  landscape: 'always landscape (a wide game board, a video-style screen)',
  microphone: 'record sound with expo-audio (useAudioRecorder); the phone asks the person first',
  'background-audio': 'sound keeps playing when the app goes to the background (music, sleep sounds); setAudioModeAsync({ shouldPlayInBackground: true })',
  'exact-alarm': 'reminders at the exact minute on Android (alarm and calendar apps only: Google Play allows nothing else, and on Android 14+ the person allows it in settings)',
};
const MICROPHONE_TEXT = '소리를 녹음하기 위해 마이크를 사용해요.';
const EXACT_ALARM = 'android.permission.SCHEDULE_EXACT_ALARM';

/** The known needs from a manifest's "needs" (anything else is dropped), sorted. */
function cleanAppNeeds(needs) {
  return Array.isArray(needs) ? [...new Set(needs.filter((n) => typeof n === 'string' && Object.hasOwn(APP_NEEDS, n)))].sort() : [];
}

/**
 * Writes the app's declared needs into app.json: the orientation at once
 * (portrait unless rotate / landscape), the list in expo.extra.platformNeeds
 * for syncDeviceConfig. Returns the needs kept.
 */
function writeAppNeeds(destDir, needs) {
  const kept = cleanAppNeeds(needs);
  const appJsonPath = path.join(destDir, 'app.json');
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  appJson.expo.orientation = kept.includes('landscape') ? 'landscape' : kept.includes('rotate') ? 'default' : 'portrait';
  appJson.expo.extra = { ...appJson.expo.extra, platformNeeds: kept };
  fs.writeFileSync(appJsonPath, JSON.stringify(appJson, null, 2));
  return kept;
}

/**
 * Makes app.json's device setup match the packages the INSTALLED APP's code
 * actually contains - `nativePackages`, read from an Android bundle of the
 * project (build-validate.js androidBundlePackages), so a package reached
 * through any wrapper or helper file counts and one only named in an
 * unreachable file does not:
 * - the platform's plugin settings (from the template) for each such device
 *   package; any asset a setting names is copied from the template when
 *   missing;
 * - expo.android.blockedPermissions: every device permission whose package
 *   is not in the bundle, plus ALWAYS_BLOCKED_PERMISSIONS. A package in the
 *   bundle keeps all of its permissions (when in doubt, keep).
 * Platform-owned - a model never writes app.json. Returns the blocked list.
 */
function syncDeviceConfig(destDir, scaffoldDir, nativePackages) {
  const inBundle = new Set(nativePackages);
  const deps = JSON.parse(fs.readFileSync(path.join(destDir, 'package.json'), 'utf8')).dependencies || {};
  const used = (pkg) => !!deps[pkg] && inBundle.has(pkg);
  const appJsonPath = path.join(destDir, 'app.json');
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  const android = appJson.expo.android || {};
  const appNeeds = cleanAppNeeds(appJson.expo.extra?.platformNeeds);
  const microphone = appNeeds.includes('microphone') && used('expo-audio');
  // An exact-alarm permission is only ever there because of the need, so it goes when the need does.
  const ownPermissions = (Array.isArray(android.permissions) ? android.permissions : []).filter((p) => p !== EXACT_ALARM);
  const needed = new Set(ownPermissions);
  for (const [pkg, perms] of Object.entries(DEVICE_PACKAGE_PERMISSIONS)) if (used(pkg)) perms.forEach((p) => needed.add(p));
  if (microphone) needed.add('android.permission.RECORD_AUDIO');
  if (appNeeds.includes('exact-alarm') && used('expo-notifications')) needed.add(EXACT_ALARM);
  const always = ALWAYS_BLOCKED_PERMISSIONS.filter((p) => !(microphone && p === 'android.permission.RECORD_AUDIO'));
  const all = new Set([...Object.values(DEVICE_PACKAGE_PERMISSIONS).flat(), ...always]);
  const blocked = [...all].filter((p) => !needed.has(p) || always.includes(p)).sort();
  const permissions = [...ownPermissions, ...(needed.has(EXACT_ALARM) ? [EXACT_ALARM] : [])];

  const pluginName = (p) => (Array.isArray(p) ? p[0] : p);
  const template = JSON.parse(fs.readFileSync(path.join(scaffoldDir, 'app.json'), 'utf8')).expo.plugins || [];
  const platformPlugins = template
    .filter((p) => DEVICE_PLUGINS.includes(pluginName(p)) && used(pluginName(p)))
    .map((p) => {
      // The app's declared needs switch on what the template keeps off.
      if (pluginName(p) !== 'expo-audio' || !Array.isArray(p)) return p;
      const settings = { ...p[1] };
      if (microphone) Object.assign(settings, { microphonePermission: MICROPHONE_TEXT, recordAudioAndroid: true });
      if (appNeeds.includes('background-audio')) settings.enableBackgroundPlayback = true;
      return [p[0], settings];
    });
  for (const p of platformPlugins) {
    for (const value of Object.values(Array.isArray(p) ? p[1] || {} : {})) {
      if (typeof value !== 'string' || !value.startsWith('./assets/')) continue;
      const dest = resolveInside(destDir, value);
      if (!fs.existsSync(dest)) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(scaffoldDir, value), dest);
      }
    }
  }
  const own = (appJson.expo.plugins || []).filter((p) => !DEVICE_PLUGINS.includes(pluginName(p)));
  appJson.expo.plugins = [...own, ...platformPlugins];
  const { permissions: _old, ...rest } = android;
  appJson.expo.android = { ...rest, ...(permissions.length ? { permissions } : {}), blockedPermissions: blocked };
  fs.writeFileSync(appJsonPath, JSON.stringify(appJson, null, 2));
  return blocked;
}

module.exports = {
  DEVICE_LIB_FILES,
  PLATFORM_MARKER,
  removePlatformShadows,
  DEVICE_CONFIG_FILE,
  writeDeviceConfig,
  readDeviceConfig,
  raiseSignInModeForLogin,
  installDeviceLib,
  filterPlatformFiles,
  hasDeviceLib,
  syncAndroidPermissions,
  syncDeviceConfig,
  APP_NEEDS,
  writeAppNeeds,
  syncPlatformSetup,
  syncTemplateDependencies,
  PHONE_HELPERS_DIR,
  UI_KIT_DIR,
  importsPackage,
  listSourceFiles,
  linkNodeModules,
  resolveInside,
  resolveModelPath,
  isScaffoldJunk,
  writeAppIdentity,
  writeScaffoldIgnores,
  ensureOwnRepo,
  gitEnv,
  SCAFFOLD_JUNK,
};
