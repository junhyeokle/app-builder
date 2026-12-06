// EXPERIMENTAL freeform generation path - lives entirely separately from
// generate.js/analyze.js/modify.js (the reliable, template-based V0.1/V0.2
// pipeline, which this does NOT touch or depend on). See ROADMAP.md.
//
// Instead of copying a fixed scaffold and filling 3 slot files, this gives
// the model a bare Expo+TS project skeleton (deps/config only - no src/ at
// all) and asks it to design and write the ENTIRE app: navigation, auth,
// screens, data layer, SQL schema. The only things NOT left to the model's
// creativity are the two safety-critical conventions every app sharing this
// one Supabase project must follow regardless of shape: table name
// prefixing (avoid collisions) and per-project auth storage key (avoid
// session leakage across apps) - both documented bugs we already hit and
// fixed in the template path, so they're taught up front here instead.
// Whether the app needs authentication AT ALL is NOT hard-coded here - it's
// decided by the discovery conversation (freeform-analyze.js) and passed in
// as part of the description. Earlier versions forced auth unconditionally,
// which the user correctly called out as "still following the template in
// spirit" even with the file-structure template removed.
//
// Normal entry point is freeform-analyze.js (the discovery conversation),
// which calls this script once discovery is done with a synthesized,
// technically-detailed description. Calling this directly still works for
// quick manual testing but skips the discovery conversation entirely.
//
// Usage: node freeform.js <projectId> "<app description>" [--json]

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Client } = require('pg');
const { setProgress } = require('./lib/progress');
const { generateText, resolveModel, reportUsageOnExit, llmUsage } = require('./lib/llm');

// Keep this run's usage for RESULT_JSON and print LLM_USAGE_JSON on exit.
reportUsageOnExit();
const {
  linkNodeModules,
  resolveModelPath,
  isScaffoldJunk,
  writeAppIdentity,
  writeScaffoldIgnores,
  installDeviceLib,
  filterPlatformFiles,
  syncAndroidPermissions,
  syncPlatformSetup,
  writeDeviceConfig,
  raiseSignInModeForLogin,
} = require('./lib/scaffold');
const { validateContract, deviceFeedPromptSection } = require('./lib/device-feed');
const { userRequestSection, statedAppName } = require('./lib/user-request');
const { assertValidSlug } = require('./lib/slug');
const { assertSafeGeneratedSql, applyStatementsIdempotently, assertSafeWithExistingPolicies } = require('./lib/sql-guard');
const { tablesNotYetCreated, dropTablesCreatedByRun } = require('./lib/schema-rollback');
const { ENV_CONSTRAINTS } = require('./lib/env-constraints');
// Read from app-template/package.json, never written down here: the
// hardcoded list this replaced had drifted to 12 of the 29 installed
// packages, so expo-image and a dozen others were available and never
// offered. See lib/capabilities.js.
const { availablePackagesLine } = require('./lib/capabilities');
const { appLanguageRules } = require('./lib/app-language');
const { DB_RULES, perUserTableExample } = require('./lib/db-rules');
const { validateBuild, publishPreview } = require('./lib/build-validate');
const { validateWithRepair, buildRepairPrompt } = require('./lib/auto-repair');

const ROOT = path.resolve(__dirname, '..');
const SCAFFOLD_DIR = path.join(ROOT, 'app-template');
const OUT_BASE = process.env.GENERATED_PROJECTS_DIR || path.join(ROOT, '..', 'app-builder-generated-projects');

// Only bare project infrastructure - no app code (src/) at all. This is
// genuinely inert tooling/config, not part of what we're letting the model
// design freely.
const SKIP_DIRS = new Set(['node_modules', '.expo', 'dist', '.git', 'src', 'supabase']);

function copyBareSkeleton(destDir) {
  fs.mkdirSync(destDir, { recursive: true });

  function walk(relDir) {
    const srcDir = path.join(SCAFFOLD_DIR, relDir);
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (isScaffoldJunk(entry.name)) continue;
      const relPath = path.join(relDir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(relPath);
        continue;
      }
      if (entry.name === '.env') continue;
      const destPath = path.join(destDir, relPath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.copyFileSync(path.join(SCAFFOLD_DIR, relPath), destPath);
    }
  }
  walk('.');

  linkNodeModules(SCAFFOLD_DIR, destDir);
  // .easignore + .gitignore entries for agent/editor state (lib/scaffold.js).
  writeScaffoldIgnores(destDir);
}

function buildPrompt(projectId, description, tablePrefix, deviceContract = null, userRequest = null) {
  // With the user's own messages (freeform-analyze.js): those are the
  // specification, the discovery DESCRIPTION the decisions on top of it.
  const section = userRequestSection(userRequest);
  const request = section
    ? `${section}

DECISIONS from the requirements conversation (platform mappings, answers the user gave, the device contract, defaults marked "(AI default)"). They settle platform questions; they never remove or reword what the user wrote above:
---DECISIONS---
${description}
---END DECISIONS---`
    : `User's app request: "${description}"`;
  return `You are building a complete, working mobile app from scratch - a React Native (Expo, Expo Router, TypeScript) app with a Supabase backend. You have full creative freedom over the app's structure: how many screens, what navigation pattern, what data model(s), what UI - whatever best fits the user's idea. This is NOT a single-list-screen template; design whatever shape genuinely fits.

${request}

Hard requirements (non-negotiable infrastructure conventions - everything else, INCLUDING whether this app needs accounts/login at all, is your creative call driven by the description above):

1. ${DB_RULES.replaceAll('<PREFIX>', tablePrefix)}

2. If the app uses Supabase Auth at all, the client (wherever you create it, e.g. src/lib/supabase.ts) MUST use this exact pattern so each app's login session doesn't leak into other apps sharing this origin:

import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import 'react-native-url-polyfill/auto';

export const supabase = createClient(
  process.env.EXPO_PUBLIC_SUPABASE_URL!,
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { storage: AsyncStorage, storageKey: 'sb-${projectId}-auth-token', autoRefreshToken: true, persistSession: true, detectSessionInUrl: false } }
);

3. Only add real signup/login (Supabase Auth) if the description above actually calls for user accounts, personalized/private data, or multi-user ownership of content. If it doesn't need any of that (e.g. a single-player game, a public read-only tool, a personal utility with no sharing), do NOT add any signup/login screens or flows at all - keep it simple and skip auth entirely. Follow whatever the description above explicitly resolved about this; don't second-guess it.

4. Only use packages that are already installed in this project (${availablePackagesLine()}). Do not import anything else - if you need an icon, use @expo/vector-icons; do not invent dependencies that aren't in this list.

5. Use Expo Router (file-based routing under src/app/). Root layout at src/app/_layout.tsx.

6. The required shape for a per-user table:
${perUserTableExample(tablePrefix)}

${appLanguageRules()}

${ENV_CONSTRAINTS}
${deviceContract ? `\n${deviceFeedPromptSection(deviceContract)}\nsrc/lib/device.ts, src/lib/device-config.ts and src/lib/supabase.ts are installed by the platform - do not include them in "files".\n` : ''}
Respond with ONLY a single JSON object (no markdown fences, no commentary), in this exact shape:
{
  "appName": "<human readable app name>",
  "note": "<a sentence or two, in the same language as the request, explaining what you built and any notable design decisions>",
  "files": {
    "<relative file path, e.g. src/app/_layout.tsx>": "<full file content as a string>"
  },
  "schemaSql": "<the full SQL script creating every table/policy this app needs>"
}

Write every file the app actually needs (screens, components, lib/services, types) under "files". Do not include package.json, tsconfig.json, app.json, or anything outside src/ - those already exist.`;
}

// One generation-role call through the provider-neutral layer (lib/llm).
async function callModel(model, prompt) {
  const { text } = await generateText({
    model,
    role: 'generation',
    prompt,
    // 32768 as always on Gemini; on Claude thinking counts against
    // max_tokens, so the model's own ceiling (the call is streamed).
    maxOutputTokens: model.provider === 'gemini' ? 32768 : undefined,
    // Measured 2026-12-06: ten feature-heavy apps all hit the default
    // 10-minute ceiling while the one answer was still being written.
    // APP_BUILDER_GENERATION_TIMEOUT_MS raises it for a run.
    timeoutMs: Number(process.env.APP_BUILDER_GENERATION_TIMEOUT_MS) >= 60_000 ? Number(process.env.APP_BUILDER_GENERATION_TIMEOUT_MS) : undefined,
    onRetry: (waitMs) => console.log(`  (busy, retrying in ${waitMs / 1000}s...)`),
  });
  return text;
}

function parseJsonResponse(text) {
  const cleaned = text.trim().replace(/^```json\s*/i, '').replace(/^```\s*/, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    // A model may put a sentence before or after the object (seen with
    // Claude at high effort). Take the outermost {...} before giving up.
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start > 0 || (end !== -1 && end < cleaned.length - 1)) {
      if (start !== -1 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw err;
  }
}

async function applySchema(sql, tablePrefix) {
  // Generated apps' tables live in the GENERATED-APPS Supabase project
  // (project B), separate from the platform's own - see
  // platform/supabase/schema.sql for why.
  const client = new Client({ connectionString: process.env.APPS_DATABASE_URL });
  await client.connect();
  try {
    // Again with the policies the database already has on this project's
    // tables (a regeneration keeps them), so a new policy cannot close a
    // policy cycle with one of them - see existingPolicySql. Read-only, and
    // before anything is created.
    // Fails closed if the policies cannot be read (before anything is created).
    await assertSafeWithExistingPolicies(client, sql, tablePrefix);
    createdThisRun.tables = await tablesNotYetCreated(client, sql);
    createdThisRun.prefix = tablePrefix;
    // Statement-at-a-time so an already-existing policy/table does not abort
    // the whole schema - see lib/sql-guard.js for why that matters.
    return await applyStatementsIdempotently(client, sql);
  } finally {
    await client.end();
  }
}

// Tables this run created, dropped again if the generation then fails (see
// lib/schema-rollback.js). Empty until the schema is applied.
const createdThisRun = { tables: [], prefix: null };

// Set once the generation is committed; from then on it is final, and a
// late cancel must not drop the tables the committed app uses.
let finished = false;

// Runs the rollback once, however many failure paths reach it.
let exiting = null;
function exitFailed() {
  exiting ??= (async () => {
    if (createdThisRun.prefix && !finished) {
      await dropTablesCreatedByRun(process.env.APPS_DATABASE_URL, createdThisRun.tables, createdThisRun.prefix);
    }
    process.exit(1);
  })();
  return exiting;
}

// Cancel (platform lib/generator-runs.ts) sends SIGTERM to the process group
// and SIGKILL 20s later (KILL_GRACE_MS), so the rollback has that long.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (finished) {
      console.error(`Received ${signal} - the generation is already committed, finishing.`);
      return;
    }
    console.error(`Received ${signal} - rolling back.`);
    exitFailed();
  });
}

// Writes model files, minus platform files (lib/scaffold.js), then puts the
// device library back and adds the Android permissions the code needs.
function writeModelFiles(destDir, files, deviceContract, { log = false } = {}) {
  const { files: kept, dropped } = filterPlatformFiles(destDir, files, { deviceFeed: !!deviceContract });
  for (const rel of dropped) console.log(`  ignored model output for ${rel} (platform file)`);
  for (const [relPath, content] of Object.entries(kept)) {
    // Model-chosen path - must stay inside src/ (see resolveModelPath).
    const destPath = resolveModelPath(destDir, relPath);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, content);
    if (log) console.log(`  wrote ${relPath} (${content.length} bytes)`);
  }
  if (deviceContract) {
    installDeviceLib(destDir, SCAFFOLD_DIR);
    // The sign-in mode lives in a bundled source file (src/lib/device-config.ts),
    // so it reaches the web export and the EAS build alike.
    writeDeviceConfig(destDir, deviceContract.accounts ? 'accounts' : 'anonymous');
    // Discovery said "no accounts" but the code has a login anyway (the
    // prompt forbids it, nothing enforces it): raise, never lower.
    if (raiseSignInModeForLogin(destDir)) console.log('  device sign-in mode: accounts (the generated app has a login)');
  }
  for (const permission of syncAndroidPermissions(destDir)) console.log(`  app.json: added ${permission}`);
  // Platform-owned files (lib/scaffold.js): web stand-ins, root error
  // boundary, phone helpers, the template's dependencies.
  syncPlatformSetup(destDir, SCAFFOLD_DIR);
}

async function main() {
  const asJson = process.argv.at(-1) === '--json';
  const rawArgs = asJson ? process.argv.slice(2, -1) : process.argv.slice(2);
  // --device-feed=<contract json>: set by freeform-analyze.js when discovery
  // agreed on a device payload contract (lib/device-feed.js). Options are
  // read only AFTER the two positional arguments: the description is model
  // text and may itself start with "--device-feed=".
  const [projectId, description, ...options] = rawArgs;
  const feedArg = options.find((a) => a.startsWith('--device-feed='));
  // --user-request-file=<path>: the user's own messages (freeform-analyze.js,
  // lib/user-request.js), JSON { turns, omittedTurns }.
  const requestArg = options.find((a) => a.startsWith('--user-request-file='));

  if (!projectId || !description) {
    console.error('Usage: node freeform.js <projectId> "<app description>" [--device-feed=<contract json>] [--json]');
    process.exit(1);
  }
  let deviceContract = null;
  if (feedArg) {
    let raw;
    try {
      raw = JSON.parse(feedArg.slice('--device-feed='.length));
    } catch {
      console.error('--device-feed is not valid JSON');
      process.exit(1);
    }
    const { contract, errors } = validateContract(raw);
    if (!contract) {
      console.error(`--device-feed is not a usable contract: ${errors.join('; ')}`);
      process.exit(1);
    }
    deviceContract = contract;
  }
  let userRequest = null;
  if (requestArg) {
    try {
      const raw = JSON.parse(fs.readFileSync(requestArg.slice('--user-request-file='.length), 'utf8'));
      if (!Array.isArray(raw?.turns) || !raw.turns.every((t) => typeof t === 'string')) throw new Error('turns must be a list of strings');
      userRequest = { turns: raw.turns, omittedTurns: Number(raw.omittedTurns) || 0 };
    } catch (err) {
      console.error(`--user-request-file is not usable: ${err.message}`);
      process.exit(1);
    }
  }
  // projectId becomes a directory that is rmSync'd recursively below and the
  // SQL table prefix, so it must match the platform's slug shape first.
  try {
    assertValidSlug(projectId);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  // The model (APP_BUILDER_GENERATION_MODEL, validated) before any work.
  const model = resolveModel('generation');
  const tablePrefix = projectId.replace(/-/g, '_');
  const destDir = path.join(OUT_BASE, projectId);

  console.log(`[1/5] Calling ${model.displayName} for full freeform generation: "${description}"...`);
  await setProgress(projectId, "앱 구조를 설계하고 있어요...");
  const prompt = buildPrompt(projectId, description, tablePrefix, deviceContract, userRequest);
  const text = await callModel(model, prompt);

  let result;
  try {
    result = parseJsonResponse(text);
  } catch (err) {
    // Keep the whole reply: the 3000-character tail below has not been
    // enough to tell a stray sentence from broken JSON inside a file.
    try {
      const dump = path.join(process.env.APP_BUILDER_STATE_DIR || path.join(ROOT, '..', 'app-builder-generated-projects', '.state'), 'logs', `unparsed-${projectId}-${Date.now()}.txt`);
      fs.mkdirSync(path.dirname(dump), { recursive: true });
      fs.writeFileSync(dump, text);
      console.error('raw response saved to', dump);
    } catch { /* diagnosis only */ }
    console.error('Failed to parse model response as JSON:', err.message);
    console.error('--- raw response (last 3000 chars) ---');
    console.error(text.slice(-3000));
    process.exit(1);
  }

  console.log(`[2/5] Assembling project at ${path.relative(ROOT, destDir)}...`);
  await setProgress(projectId, "코드를 작성하고 있어요...");
  fs.rmSync(destDir, { recursive: true, force: true });
  copyBareSkeleton(destDir);
  // Same as generate.js: the scaffold's app.json is named "app-template"
  // (the login screen and the installed app show expo.name) and carries a
  // shared scheme / package - see writeAppIdentity.
  // The name the user gave ("앱 표시명: 침입 감지 모니터") is used verbatim.
  const statedName = statedAppName(userRequest);
  if (statedName) result.appName = statedName;
  writeAppIdentity(destDir, projectId, result.appName);

  writeModelFiles(destDir, result.files, deviceContract, { log: true });


  // Supabase URL/anon key live in app-template/.env (generator/.env only has
  // server-side secrets like GEMINI_API_KEY/DATABASE_URL), same as
  // generate.js's copyScaffold reads it directly from there rather than
  // from generator's own process.env.
  const scaffoldEnv = fs.readFileSync(path.join(SCAFFOLD_DIR, '.env'), 'utf8');
  const supabaseUrl = scaffoldEnv.match(/^EXPO_PUBLIC_SUPABASE_URL=(.*)$/m)?.[1];
  const supabaseAnonKey = scaffoldEnv.match(/^EXPO_PUBLIC_SUPABASE_ANON_KEY=(.*)$/m)?.[1];
  fs.writeFileSync(
    path.join(destDir, '.env'),
    `EXPO_PUBLIC_SUPABASE_URL=${supabaseUrl}\n` +
      `EXPO_PUBLIC_SUPABASE_ANON_KEY=${supabaseAnonKey}\n` +
      `EXPO_PUBLIC_PROJECT_SLUG=${projectId}\n`
  );

  console.log(`[3/5] Applying schema to Supabase (prefix: ${tablePrefix}__)...`);
  await setProgress(projectId, "데이터베이스를 준비하고 있어요...");
  try {
    // The model wrote this SQL and it runs on a privileged connection, so it
    // is checked against an allow-list of statement shapes first - see
    // lib/sql-guard.js.
    const statementCount = assertSafeGeneratedSql(result.schemaSql, tablePrefix);
    if (statementCount === 0) {
      // The correct outcome for an app that needs no backend at all, which
      // freeform is explicitly allowed to decide (a local-only notepad, a
      // single-player game). Don't open a connection for nothing.
      console.log('  no tables needed for this app - skipped.');
    } else {
      await applySchema(result.schemaSql, tablePrefix);
      console.log(`  schema applied (${statementCount} statements).`);
    }
    // Written only once it passed the guard: schema.sql is the project's
    // record of its tables, read again by later modifications.
    fs.mkdirSync(path.join(destDir, 'supabase'), { recursive: true });
    fs.writeFileSync(path.join(destDir, 'supabase', 'schema.sql'), result.schemaSql);
  } catch (err) {
    console.error('SCHEMA APPLY FAILED:', err.message);
    console.log(
      '  (Freeform is experimental - this is exactly the kind of failure the build-validation safety net exists to catch and report honestly, not hide.)'
    );
    await exitFailed();
  }

  console.log('[4/5] Running build validation (tsc + expo export)...');
  await setProgress(projectId, '빌드를 확인하고 있어요...');
  const repairOutcome = await validateWithRepair({
    slug: projectId,
    pipeline: 'freeform',
    currentFiles: result.files,
    validate: () => validateBuild(destDir, projectId),
    applyFiles: (repaired) => writeModelFiles(destDir, repaired, deviceContract),
    repair: async (errorText) => {
      const onDisk = {};
      for (const relPath of Object.keys(result.files)) {
        const abs = path.join(destDir, relPath);
        if (fs.existsSync(abs)) onDisk[relPath] = fs.readFileSync(abs, 'utf8');
      }
      const raw = await callModel(
        model,
        buildRepairPrompt({
          errorText,
          files: onDisk,
          extraRules: `- The app being built is: ${description.slice(0, 1200)}\n${appLanguageRules()}\n${ENV_CONSTRAINTS}${deviceContract ? `\n${deviceFeedPromptSection(deviceContract)}` : ''}`,
        })
      );
      return parseJsonResponse(raw).files || null;
    },
    onAttempt: async (n) => {
      console.log(`  build failed - attempting automatic repair (${n})...`);
      await setProgress(projectId, '문제를 발견해서 고치고 있어요...');
    },
  });
  // Whether the preview was opened in a browser before publishing, for the
  // build log and the platform ('passed', 'skipped: no browser', ...).
  console.log(`  load check: ${repairOutcome.loadCheck || 'not run'}`);
  if (!repairOutcome.ok) {
    console.error('[5/5] BUILD VALIDATION FAILED after automatic repair attempts:');
    console.error((repairOutcome.error || '').slice(-2000));
    await exitFailed();
  }
  // Validation exported to a staging dir; this generation is final now.
  publishPreview(destDir);
  if (repairOutcome.attempts > 0) {
    console.log(`  (recovered automatically after ${repairOutcome.attempts} repair attempt(s))`);
  }

  execFileSync('git', ['init', '-q'], { cwd: destDir });
  execFileSync('git', ['add', '-A'], { cwd: destDir });
  execFileSync(
    'git',
    ['-c', 'user.email=bot@appbuilder.local', '-c', 'user.name=App Builder Bot', 'commit', '-q', '-m', 'Freeform initial generation'],
    { cwd: destDir }
  );
  finished = true;

  console.log(`\nSUCCESS (freeform). "${result.appName}" generated at: ${destDir}`);
  console.log(`Note: ${result.note}`);
  if (asJson) {
    console.log(
      'RESULT_JSON:' +
        JSON.stringify({
          type: 'freeform_success',
          appName: result.appName,
          note: result.note,
          // The platform provisions the device and shows the guide from this.
          deviceFeed: deviceContract ? { contract: deviceContract } : null,
          loadCheck: repairOutcome.loadCheck || 'not run',
          llmUsage: llmUsage(),
        })
    );
  }
}

main().catch(async (err) => {
  console.error(err);
  await exitFailed();
});
