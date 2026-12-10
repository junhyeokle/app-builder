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
const { generateText, resolveModel, reportUsageOnExit, llmUsage, callCeilingMs } = require('./lib/llm');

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
  APP_NEEDS,
  writeAppNeeds,
  writeDeviceConfig,
  raiseSignInModeForLogin,
} = require('./lib/scaffold');
const { validateContract, deviceFeedPromptSection } = require('./lib/device-feed');
const { userRequestSection, statedAppName } = require('./lib/user-request');
const { validateSheet } = require('./lib/design-sheet');
const { sheetPromptSection } = require('./lib/sheet-prompt');
const { NOTE_RULE, plainNote } = require('./lib/user-note');
// The platform UI kit (app-template/src/ui) and the one place a chosen look is pinned (lib/ui-kit.js).
const { uiKitPromptSection, uiDesignSection, applyChosenDesign } = require('./lib/ui-kit');
const { assertValidSlug } = require('./lib/slug');
const { assertSafeGeneratedSql, applyStatementsIdempotently, assertSafeWithExistingPolicies, splitStatements } = require('./lib/sql-guard');
const { tablesNotYetCreated, dropTablesCreatedByRun } = require('./lib/schema-rollback');
const { envConstraints } = require('./lib/env-constraints');
// Read from app-template/package.json, never written down here: the
// hardcoded list this replaced had drifted to 12 of the 29 installed
// packages, so expo-image and a dozen others were available and never
// offered. See lib/capabilities.js.
const { availablePackagesLine } = require('./lib/capabilities');
const { appLanguageRules } = require('./lib/app-language');
const { DB_RULES, perUserTableExample } = require('./lib/db-rules');
// Shared-data apps (several accounts act on the same data): lib/shared-data.
const sharedData = require('./lib/shared-data');
let sharedState = null;
let sharedApplied = false;
const { validateBuild, publishPreview } = require('./lib/build-validate');
const { validateWithRepair, buildRepairPrompt, filesNamedInErrors, repairFormat, readRepairAnswer, repairProgressText } = require('./lib/auto-repair');
const { createBuildStream, createBlockParser } = require('./lib/file-stream');
const { generationEffort } = require('./lib/effort-override');
const { generateAllFiles, finishedFilesBlocks, GenerationIncompleteError } = require('./lib/generation-pipeline');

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

// Rule 3 of the generation prompt: the account rules for the sheet's login
// method (null: no sheet or a sheet from before the login item - the model
// decides, on Supabase Auth). On the platform's data service the accounts are
// rule 1's, for the same method.
function accountRule(login, onDataService) {
  if (onDataService) return 'Accounts: exactly as rule 1 says for this app\'s login method - no other sign-up, log-in or password screen, and none at all if rule 1 says the app has no login.';
  if (login === 'none') return 'This app has NO login: build no sign-up, log-in, log-out, password or "my account" screen, never ask for an e-mail or password, and do not use Supabase Auth. Keep the app\'s data on this phone (AsyncStorage) and create no table (see rule 1).';
  if (login === 'email') return 'Accounts (the design sheet\'s login method, "이메일 확인 후 사용"): sign-up and log-in with e-mail and password through Supabase Auth, using the client of rule 2. After sign-up the person must open the confirmation mail before logging in (see the sign-up line under Environment constraints). Each person\'s data is their own (rule 1).';
  return "Only add real signup/login (Supabase Auth) if the user's request actually calls for user accounts, personalized/private data, or multi-user ownership of content. If it doesn't need any of that (e.g. a single-player game, a public read-only tool, a personal utility with no sharing), do NOT add any signup/login screens or flows at all - keep it simple and skip auth entirely. Follow whatever the request and its decisions explicitly resolved about this; don't second-guess it.";
}

// The prompt is three parts so the stable ones can be cached and reused by
// every call of one build (the first, each continuation, each repair):
//   system         the platform rules - the same bytes for the whole build
//   cachedPrefix   what the app is: the user's own words and the decisions
//   task           this call's job: the output format and what to write now
function buildPrompts(projectId, description, tablePrefix, deviceContract = null, userRequest = null, token, sheet = null, design = null) {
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
  const cachedPrefix = `You are building a complete, working mobile app from scratch - a React Native (Expo, Expo Router, TypeScript) app with a Supabase backend. You decide the app's structure: how many screens, what navigation pattern, what data model(s) - whatever best fits the user's idea. This is NOT a single-list-screen template; design whatever shape genuinely fits. The look starts from the platform's UI kit in one mood (see UI KIT in the rules); where the creator describes a look, colours or components of their own, follow them on top of it.

${request}${sheet ? `\n\n${sheetPromptSection(sheet, undefined, { shared: !!sharedState })}` : ''}${uiDesignSection(design) ? `\n\n${uiDesignSection(design)}` : ''}${sharedState ? `\n\nThe platform's data files of this app (read only):\n${sharedData.promptFilesSection(sharedState)}` : ''}`;
  // How people get in: the sheet's login method is the one source. One set of
  // account rules reaches the prompt - rule 1's (platform data service) or
  // rule 3's (this app's own Supabase Auth, or none).
  const login = sheet?.login?.method ?? null;
  const supabaseSignUp = !sharedState && (login === 'email' || login === null);
  const system = `Hard requirements (non-negotiable infrastructure conventions - everything else${login ? '' : ', INCLUDING whether this app needs accounts/login at all,'} is your creative call driven by the user's request in the first message):

1. ${sharedState ? sharedData.promptRules(sharedState) : DB_RULES.replaceAll('<PREFIX>', tablePrefix)}

${sharedState ? "2. This app has no Supabase client of its own: accounts go through auth from '@/lib/data/db' (rule 1). src/lib/supabase.ts is an empty platform stub - do not write it, import it or list it in the manifest." : `2. If the app uses Supabase Auth at all, the client (wherever you create it, e.g. src/lib/supabase.ts) MUST use this exact pattern so each app's login session doesn't leak into other apps sharing this origin:

import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import 'react-native-url-polyfill/auto';

export const supabase = createClient(
  process.env.EXPO_PUBLIC_SUPABASE_URL!,
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { storage: AsyncStorage, storageKey: 'sb-${projectId}-auth-token', autoRefreshToken: true, persistSession: true, detectSessionInUrl: false } }
);`}

3. ${accountRule(login, !!sharedState)}

4. Only use packages that are already installed in this project (${availablePackagesLine()}). Do not import anything else - icons come from lucide-react-native (the kit's icon set); do not invent dependencies that aren't in this list.

5. Use Expo Router (file-based routing under src/app/). Root layout at src/app/_layout.tsx.

${sharedState ? '' : `6. The required shape for a per-user table:
${perUserTableExample(tablePrefix)}`}

${appLanguageRules()}

${envConstraints({ supabaseSignUp })}

${uiKitPromptSection()}
${deviceContract ? `\n${deviceFeedPromptSection(deviceContract)}\nsrc/lib/device.ts, src/lib/device-config.ts and src/lib/supabase.ts are installed by the platform - do not include them in the manifest or write them.\n` : ''}`;
  const task = `${outputFormat(token)}

Write the app now: the manifest first, then the schema, then every file, then the note.`;
  return { system, cachedPrefix, task };
}

// How the model must answer (lib/file-stream.js reads it as it streams). The
// token is random per build, so a line inside a file can never be taken for a
// marker; a file's end line names the file, so a stray end line is not
// mistaken for it either.
const outputFormat = (token) => `OUTPUT FORMAT - answer with ONLY these blocks, in this order, with no markdown fences and no commentary between or outside them. This build's boundary token is ${token}: every marker line is exactly as shown below, with that token in it. A marker is a line of its own.

===${token}:MANIFEST===
{"appName": "<human readable app name>", "needs": [], "files": [{"path": "src/lib/types.ts", "exports": "<what other files import from it>", "size": "S"}]}
===${token}:END===
===${token}:SCHEMA===
<the full SQL script creating every table/policy this app needs; leave the block empty if it needs none>
===${token}:END===
===${token}:FILE: src/lib/types.ts===
<the full content of the file>
===${token}:END src/lib/types.ts===
===${token}:NOTE===
<the note the user reads when the app is ready. ${NOTE_RULE}>
===${token}:END===

About the manifest and the files:
- The manifest lists EVERY file you will write, before you write any, in the order you will write them: shared types, data layer and helpers first, then components, then the screens, with src/app/_layout.tsx among them. Each entry has "path", "exports" (what other files import from it) and "size": S (under 150 lines), M (under 400) or L (under 900). No file may be longer than 900 lines - split a bigger one into several files.
- Then one FILE block for each manifest entry, in manifest order, each with the COMPLETE content (never "rest unchanged", never elided code). A file's end line names that file: ===${token}:END path===. A file without its own end line is discarded, so finish every file you start.
- Write every file the app actually needs (screens, components, lib/services, types), all under src/. Do not include package.json, tsconfig.json, app.json, or anything outside src/ - those already exist.
- "needs": phone settings this app cannot work without; every app is portrait-only with none of them unless listed (leave [] otherwise): ${Object.entries(APP_NEEDS).map(([k, v]) => `"${k}" = ${v}`).join('; ')}.`;

// What a continuation call is asked: the same request (cached), the finished
// files as reference, and only the missing files to write.
// A cache entry lives 5 minutes from its last use. The finished files are
// worth a cache write (1.25x) only if the next call starts within that time,
// which is the case when the call just made was short: after a 17-minute
// first call the entry would be gone before anyone read it (measured: every
// continuation of the ten heavy apps read 0 from the cache).
const cacheFilesWithinMs = () => {
  const raw = process.env.APP_BUILDER_CACHE_FILES_WITHIN_MS;
  const v = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return Number.isFinite(v) && v >= 0 ? v : 4 * 60_000;
};

function buildContinuationPrompt(token, { missing, files, roundFiles, lastCallMs = 0, schemaSql, noteWritten, manifest }) {
  const cache = lastCallMs < cacheFilesWithinMs();
  // Reference text is cached, in blocks that only grow at the end (one per
  // earlier call), so each continuation reads the earlier ones from the cache.
  const texts = [
    `CONTINUATION REFERENCE. Your earlier answer to this request was cut off before it was finished. What it finished was saved and is final.

The manifest you announced:
${JSON.stringify(manifest)}
${schemaSql === null ? '' : `\nThe SQL schema (finished and saved):\n${schemaSql}\n`}
The files finished and saved are shown next, so that every import, prop, type, table and column name in the files you still write matches them exactly (a file whose body was left out for length shows only its exports):`,
    ...finishedFilesBlocks(roundFiles, files),
  ];
  const blocks = texts.map((text) => ({ text, cache }));
  const prompt = `${outputFormat(token)}

CONTINUATION. Do NOT write the manifest again, and do NOT write any finished file again - not even to improve it.

Write now - and only this - in this order:
${schemaSql === null ? `- the ===${token}:SCHEMA=== block first (the full SQL script for this app)\n` : ''}${missing.map((p) => `- ===${token}:FILE: ${p}===`).join('\n')}
${noteWritten ? '' : `- the ===${token}:NOTE=== block last\n`}A file that was cut off in the middle of the previous answer is to be written again from its first line. Every file complete, each ending with its own end line.`;
  return { blocks, prompt };
}

// Throttled: every write opens a database connection (lib/progress.js).
let lastFileProgressAt = 0;
function reportFileProgress(slug, label, { done, total }) {
  const now = Date.now();
  if (done < total && now - lastFileProgressAt < 5000) return;
  lastFileProgressAt = now;
  void setProgress(slug, `${label} (${done}/${total} 파일)`);
}

// Time and size limits of this run. The platform passes its own run limit
// down as APP_BUILDER_BUILD_BUDGET_MS (platform/lib/generator-runs.ts), so
// the two cannot drift apart.
function buildLimits() {
  const raw = Number(process.env.APP_BUILDER_BUILD_BUDGET_MS);
  const budgetMs = Number.isFinite(raw) && raw >= 1000 ? raw : 30 * 60_000;
  const startedAt = Date.now();
  // Time kept back for repairs: generation and continuations may not eat it,
  // so a heavy app that used all of its generation time can still be repaired
  // (validateWithRepair runs up to 4 rounds while the time left fits one).
  const reserveMs = Math.min(10 * 60_000, Math.floor(budgetMs / 4));
  const remainingMs = () => budgetMs - (Date.now() - startedAt);
  return {
    budgetMs,
    reserveMs,
    remainingMs,
    generationRemainingMs: () => remainingMs() - reserveMs,
    // A call is not started with less time left than this.
    minCallMs: Math.min(120_000, Math.floor(budgetMs / 4)),
  };
}

// Stall limits can be tightened for a test; unset = the layer's defaults.
function stallOverride() {
  const eventMs = Number(process.env.APP_BUILDER_STALL_EVENT_MS);
  const progressMs = Number(process.env.APP_BUILDER_STALL_PROGRESS_MS);
  const out = {};
  if (Number.isFinite(eventMs) && eventMs > 0) out.eventMs = eventMs;
  if (Number.isFinite(progressMs) && progressMs > 0) out.progressMs = progressMs;
  return Object.keys(out).length ? out : undefined;
}

// One generation-role call through the provider-neutral layer (lib/llm).
// Its time limit is the per-call ceiling for how much it may write, or the
// time left of the build budget when that is less; a call that cannot be
// given a minimum of time is not started.
// `keepMs`: time this call must leave over for the work after it (a repair
// call leaves room for the validation that follows it).
async function callModel(model, limits, { system, cachedPrefix, prompt, onText, maxOutputTokens, forGeneration = false, keepMs = 0 }) {
  const override = Number(process.env.APP_BUILDER_GENERATION_TIMEOUT_MS) >= 60_000 ? Number(process.env.APP_BUILDER_GENERATION_TIMEOUT_MS) : null;
  const ceiling = override ?? callCeilingMs('generation', model, maxOutputTokens);
  const remaining = (forGeneration ? limits.generationRemainingMs() : limits.remainingMs()) - keepMs;
  if (remaining < limits.minCallMs) throw new Error('the build time budget is used up');
  const { text } = await generateText({
    model,
    role: 'generation',
    system,
    cachedPrefix,
    cacheTtl: '1h',
    effort: generationEffort(),
    prompt,
    maxOutputTokens,
    timeoutMs: Math.max(1, Math.min(ceiling, remaining)),
    signal: buildAbort.signal,
    onText,
    stall: stallOverride(),
    onRetry: (waitMs) => console.log(`  (busy, retrying in ${waitMs / 1000}s...)`),
  });
  return text;
}

// Claude: its own ceiling (thinking counts against max_tokens, and the call is
// streamed). Gemini: what the model allows - 32,768 was a hard-coded cap that
// a heavy app does not fit under.
const generationTokens = (model) => (model.provider === 'gemini' ? model.maxOutputTokens : undefined);
// A repair answers with the corrected files only, so it needs less room.
const REPAIR_MAX_TOKENS = 48000;
const repairTokens = (model) => Math.min(REPAIR_MAX_TOKENS, model.maxOutputTokens);

// The last line of a failed run names the step that failed, for the
// platform's message to the creator (platform/lib/user-errors.ts):
// write | data | typecheck | export | load | time.
const failedStage = (stage) => console.error(`FAILED_STAGE: ${stage}`);

// SQL repair (the guard refused the model's schema): rounds, and how the
// model answers - the SCHEMA block of the build's own output format.
const SQL_REPAIR_ROUNDS = 2;
const sqlRepairPrompt = (token, sql, reason) => `The SQL schema you wrote for this app was REFUSED by the platform's safety check, and nothing was applied:
---REASON---
${reason}
---END REASON---

The refused SQL:
---SQL---
${sql}
---END SQL---

Write the whole SQL schema again so that it passes. The app's code is already written and uses these tables and columns: keep every table and column name exactly as they are, and change only what the reason names. Follow rule 1 (and rule 6) of the platform rules exactly: only this app's prefixed tables, row level security on every table, owner-only policies.

OUTPUT FORMAT - answer with ONLY this block, no markdown fences and no commentary. The boundary token is ${token}; each marker line is exactly as shown, on a line of its own:
===${token}:SCHEMA===
<the full corrected SQL script>
===${token}:END===`;

function readSchemaBlock(text, token) {
  let sql = null;
  const parser = createBlockParser((b) => {
    if (b.kind === 'schema' && !b.unterminated) sql = b.content;
  }, token);
  parser.push(String(text));
  parser.finish();
  return sql;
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
    if (sharedApplied && !finished) await sharedData.teardown(sharedState).catch((e) => console.error(`  shared data teardown failed: ${e.message}`));
    if (createdThisRun.prefix && !finished) {
      await dropTablesCreatedByRun(process.env.APPS_DATABASE_URL, createdThisRun.tables, createdThisRun.prefix);
    }
    process.exit(1);
  })();
  return exiting;
}

// Aborted on SIGTERM / SIGINT: every model call of the build listens to it,
// so a cancel stops the stream at once and the call is metered as aborted.
const buildAbort = new AbortController();

// Cancel (platform lib/generator-runs.ts) sends SIGTERM to the process group
// and SIGKILL 20s later (KILL_GRACE_MS), so the rollback has that long.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (finished) {
      console.error(`Received ${signal} - the generation is already committed, finishing.`);
      return;
    }
    console.error(`Received ${signal} - rolling back.`);
    buildAbort.abort(new Error(`Received ${signal}`));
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
  // The shared-data files (data spec client, sign-in client) are the platform's.
  if (sharedState) sharedData.writeFiles(destDir, sharedState);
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
  // --sheet-file=<path>: the creator's design sheet (freeform-analyze.js
  // --build, lib/design-sheet.js), checked again before it reaches the prompt.
  const sheetArg = options.find((a) => a.startsWith('--sheet-file='));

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
  let sheet = null;
  if (sheetArg) {
    try {
      const { sheet: checked, errors } = validateSheet(JSON.parse(fs.readFileSync(sheetArg.slice('--sheet-file='.length), 'utf8')));
      if (!checked) throw new Error(errors.join('; '));
      sheet = checked;
    } catch (err) {
      console.error(`--sheet-file is not usable: ${err.message}`);
      process.exit(1);
    }
  }
  // --ui-design=<json>: a look the user chose ({ mood, scheme?, accent?, layout? },
  // lib/ui-kit.js uiDesignSection); invalid values are dropped there.
  const designArg = options.find((a) => a.startsWith('--ui-design='));
  let design = null;
  if (designArg) {
    try {
      design = JSON.parse(designArg.slice('--ui-design='.length));
    } catch {
      console.error('--ui-design is not valid JSON');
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

  // Shared data (lib/shared-data): --shared-data=on|off forces it, otherwise
  // the design sheet's "sharing" decides (a classifier only for a sheet made
  // before that item existed); the data spec is written and compiled before the app.
  const sharedFlag = (options.find((a) => a.startsWith('--shared-data=')) || '').slice('--shared-data='.length) || undefined;
  const specFileArg = (options.find((a) => a.startsWith('--data-spec-file=')) || '').slice('--data-spec-file='.length) || null;
  let sharedDecision;
  try {
    sharedDecision = await sharedData.decide({ description, userRequest, flag: specFileArg ? 'on' : sharedFlag, sheet });
  } catch (err) {
    console.error(`SHARED DATA DECISION FAILED: ${err.message}`);
    await exitFailed();
  }
  console.log(`  shared data: ${sharedDecision.needsSharedData ? 'yes' : 'no'}${sharedDecision.privateData ? ' (private rows: login method needs the platform data service)' : ''} (${sharedDecision.reason})`);
  if (sharedDecision.needsSharedData) {
    await setProgress(projectId, sharedDecision.privateData ? '데이터를 저장할 곳을 설계하고 있어요...' : '함께 쓰는 데이터를 설계하고 있어요...');
    // The sheet's access lines are the creator-reviewed word on who sees what;
    // an app here only for its login method keeps every row private.
    const access = sheet?.sharing?.access?.length ? `\n\nWHO SEES AND CHANGES WHAT (from the creator's design sheet - follow it):\n${sheet.sharing.access.map((a) => `- ${a}`).join('\n')}` : '';
    const privateRule = sharedDecision.privateData ? '\n\nPRIVATE DATA: each person uses this app on their own. Every row belongs to the account that made it (an owner column) and only that account may read, change or delete it - no other member, no "anyone" line, no owner role.' : '';
    try {
      // Login: the sheet's method; a shared app without one signs up without a confirmation mail ('simple').
      sharedState = await sharedData.prepare({ slug: projectId, prefix: tablePrefix, description: `${description}${access}${privateRule}`, userRequest, specFile: specFileArg, login: sheet?.login?.method ?? (specFileArg ? undefined : 'simple'), log: (m) => console.log(m) });
    } catch (err) {
      console.error(`SHARED DATA SPEC FAILED: ${err.message}${err.specErrors ? `\n${err.specErrors.slice(0, 10).map((e) => `  ${e.path} ${e.code} ${e.message || ''}`).join('\n')}` : ''}`);
      await exitFailed();
    }
  }

  console.log(`[1/5] Calling ${model.displayName} for full freeform generation: "${description}"...`);
  await setProgress(projectId, "앱 구조를 설계하고 있어요...");
  const token = require('crypto').randomBytes(5).toString('hex');
  const { system, cachedPrefix: requestText, task } = buildPrompts(projectId, description, tablePrefix, deviceContract, userRequest, token, sheet, design);
  // The first call can run 15+ minutes, longer than the 5-minute cache life, so the rules and the
  // request - read again by every continuation and repair - are cached for an hour.
  const cachedPrefix = { text: requestText, ttl: '1h' };
  const limits = buildLimits();

  // Finished files are saved here as the answer streams in, outside the
  // project (its tsconfig would compile them) and outside destDir, which
  // keeps the previous version of this app until the new one is complete.
  // Kept when the build fails, removed once it is committed.
  const stagingDir = path.join(OUT_BASE, '.generation-staging', projectId);
  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.mkdirSync(stagingDir, { recursive: true });
  let stageLabel = '코드를 작성하고 있어요';
  const build = createBuildStream({
    dir: stagingDir,
    token,
    log: (message) => console.log(message),
    acceptPath(rel) {
      try {
        resolveModelPath(stagingDir, rel);
      } catch (err) {
        return { ok: false, reason: err.message };
      }
      if (filterPlatformFiles(stagingDir, { [rel]: '' }, { deviceFeed: !!deviceContract }).dropped.length > 0) {
        return { ok: false, reason: 'platform file' };
      }
      return { ok: true };
    },
    onProgress: (counts) => reportFileProgress(projectId, stageLabel, counts),
  });

  try {
    await generateAllFiles({
      build,
      initialPrompt: task,
      continuationPrompt: (args) => buildContinuationPrompt(token, args),
      remainingMs: limits.generationRemainingMs,
      minCallMs: limits.minCallMs,
      signal: buildAbort.signal,
      log: (message) => console.log(message),
      onStage: async ({ kind, round, done, total }) => {
        stageLabel = kind === 'first' ? '코드를 작성하고 있어요' : '남은 파일을 마저 작성하고 있어요';
        if (kind === 'continuation') {
          console.log(`  continuation ${round}: ${total - done} file(s) to write`);
          lastFileProgressAt = 0;
          await setProgress(projectId, `${stageLabel} (${done}/${total} 파일)`);
        }
      },
      callModel: ({ prompt, cachedBlocks, onText }) =>
        callModel(model, limits, { system, cachedPrefix: [cachedPrefix, ...cachedBlocks], prompt, onText, maxOutputTokens: generationTokens(model), forGeneration: true }),
    });
  } catch (err) {
    if (!(err instanceof GenerationIncompleteError)) throw err;
    console.error(`${err.message}. Built ${err.done} of ${err.total} files; ${err.missing.length} missing: ${err.missing.slice(0, 12).join(', ')}${err.missing.length > 12 ? ', ...' : ''}.`);
    console.error(`The finished files are kept in ${path.relative(ROOT, stagingDir)}.`);
    console.error(`앱이 커서 끝까지 만들지 못했어요 (${err.total}개 파일 중 ${err.done}개 작성). 다시 시도해 주세요.`);
    failedStage('write');
    await exitFailed();
  }

  const result = {
    appName: build.state.appName || projectId,
    note: plainNote(build.state.note, '요청하신 앱을 만들었어요.'),
    files: build.filesObject(),
    schemaSql: build.state.schemaSql,
  };

  console.log(`[2/5] Assembling project at ${path.relative(ROOT, destDir)}...`);
  await setProgress(projectId, `코드를 작성하고 있어요 (${Object.keys(result.files).length}/${Object.keys(result.files).length} 파일)`);
  fs.rmSync(destDir, { recursive: true, force: true });
  copyBareSkeleton(destDir);
  // Same as generate.js: the scaffold's app.json is named "app-template"
  // (the login screen and the installed app show expo.name) and carries a
  // shared scheme / package - see writeAppIdentity.
  // The name the user gave ("앱 표시명: 침입 감지 모니터") is used verbatim.
  const statedName = statedAppName(userRequest);
  if (statedName) result.appName = statedName;
  writeAppIdentity(destDir, projectId, result.appName);
  const needs = writeAppNeeds(destDir, build.state.manifest?.needs);
  if (needs.length) console.log(`  app.json: the app needs ${needs.join(', ')}`);

  writeModelFiles(destDir, result.files, deviceContract, { log: true });
  // The design the user chose holds in the app, whatever the model wrote (lib/ui-kit.js).
  for (const fix of applyChosenDesign(destDir, design)) console.log(`  root layout: set ${fix} (chosen design)`);


  // Supabase URL/anon key live in app-template/.env (generator/.env only has
  // server-side secrets like GEMINI_API_KEY/DATABASE_URL), same as
  // generate.js's copyScaffold reads it directly from there rather than
  // from generator's own process.env.
  const scaffoldEnv = fs.readFileSync(path.join(SCAFFOLD_DIR, '.env'), 'utf8');
  // Shared data: APPS_SUPABASE_URL / APPS_SUPABASE_ANON_KEY when set (as scripts/device-admin.js), and the
  // tables, relay URL and app credential exist before the env is written (the export bakes them in).
  const supabaseUrl = (sharedState && process.env.APPS_SUPABASE_URL) || scaffoldEnv.match(/^EXPO_PUBLIC_SUPABASE_URL=(.*)$/m)?.[1];
  const supabaseAnonKey = (sharedState && process.env.APPS_SUPABASE_ANON_KEY) || scaffoldEnv.match(/^EXPO_PUBLIC_SUPABASE_ANON_KEY=(.*)$/m)?.[1];
  if (sharedState) {
    console.log(`[3/5] Applying the shared data spec (prefix: ${tablePrefix}__)...`);
    await setProgress(projectId, '데이터베이스를 준비하고 있어요...');
    try {
      await sharedData.apply(sharedState, { log: (m) => console.log(m) });
      sharedApplied = true;
    } catch (err) {
      console.error('SHARED DATA APPLY FAILED:', err.message);
      await exitFailed();
    }
  }
  fs.writeFileSync(
    path.join(destDir, '.env'),
    `EXPO_PUBLIC_SUPABASE_URL=${supabaseUrl}\n` +
      `EXPO_PUBLIC_SUPABASE_ANON_KEY=${supabaseAnonKey}\n` +
      `EXPO_PUBLIC_PROJECT_SLUG=${projectId}\n` +
      (sharedState ? sharedData.envLines(sharedState) : '')
  );

  console.log(`[3/5] Applying schema to Supabase (prefix: ${tablePrefix}__)...`);
  await setProgress(projectId, "데이터베이스를 준비하고 있어요...");
  // Shared data: the compiled spec was applied above; model SQL is never run.
  if (!sharedState) try {
    // The model wrote this SQL and it runs on a privileged connection, so it
    // is checked against an allow-list of statement shapes first - see
    // lib/sql-guard.js. A refusal (the guard's own reason, "Generated SQL
    // rejected: ...") is handed back to the model for the SQL only, up to
    // SQL_REPAIR_ROUNDS times; nothing is applied before the guard passes,
    // and every rewrite goes through the same guard. Any other failure
    // (the database itself) ends the build as before.
    for (let round = 0; ; round++) {
      try {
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
        break;
      } catch (err) {
        if (!/^Generated SQL rejected/.test(err.message) || round >= SQL_REPAIR_ROUNDS) throw err;
        console.log(`  SQL refused by the guard - asking for a corrected schema (${round + 1}/${SQL_REPAIR_ROUNDS}): ${err.message.slice(0, 300)}`);
        await setProgress(projectId, `데이터 저장 규칙을 안전하게 다시 쓰고 있어요 (${round + 1}번째)...`);
        const answer = await callModel(model, limits, {
          system,
          cachedPrefix,
          prompt: sqlRepairPrompt(token, result.schemaSql || '', err.message),
          maxOutputTokens: repairTokens(model),
        });
        const sql = readSchemaBlock(answer, token);
        if (sql === null) throw new Error(`${err.message} (the corrected schema came back unreadable)`);
        result.schemaSql = sql;
      }
    }
    // Written only once it passed the guard: schema.sql is the project's
    // record of its tables, read again by later modifications. It holds the
    // guard-normalised statements (comments dropped, $$...$$ rewritten as
    // '...') - exactly what was checked and executed - not the raw model text.
    fs.mkdirSync(path.join(destDir, 'supabase'), { recursive: true });
    const executedSql =
      typeof result.schemaSql === 'string' && result.schemaSql.trim()
        ? `${splitStatements(result.schemaSql).map((stmt) => `${stmt};`).join('\n\n')}\n`
        : result.schemaSql;
    fs.writeFileSync(path.join(destDir, 'supabase', 'schema.sql'), executedSql);
  } catch (err) {
    console.error('SCHEMA APPLY FAILED:', err.message);
    console.log(
      '  (Freeform is experimental - this is exactly the kind of failure the build-validation safety net exists to catch and report honestly, not hide.)'
    );
    failedStage('data');
    await exitFailed();
  }

  console.log('[4/5] Running build validation (tsc + expo export)...');
  await setProgress(projectId, '빌드를 확인하고 있어요...');
  // How long the last validation took: a repair call leaves that much time
  // for the validation after it.
  let lastValidateMs = 0;
  const repairOutcome = await validateWithRepair({
    slug: projectId,
    pipeline: 'freeform',
    currentFiles: result.files,
    budget: { remainingMs: limits.remainingMs, minCallMs: limits.minCallMs },
    validate: () => {
      const t = Date.now();
      const outcome = validateBuild(destDir, projectId);
      lastValidateMs = Date.now() - t;
      return outcome;
    },
    applyFiles: (repaired) => writeModelFiles(destDir, repaired, deviceContract),
    repair: async (errorText) => {
      const onDisk = {};
      for (const relPath of Object.keys(result.files)) {
        const abs = path.join(destDir, relPath);
        if (fs.existsSync(abs)) onDisk[relPath] = fs.readFileSync(abs, 'utf8');
      }
      // Only the files the errors name, and the files that import them; when
      // the errors name none, all of them (as before).
      const shown = filesNamedInErrors(errorText, onDisk) || onDisk;
      const others = Object.keys(onDisk).filter((p) => !(p in shown));
      const raw = await callModel(model, limits, {
        system,
        cachedPrefix,
        prompt: buildRepairPrompt({
          errorText,
          files: shown,
          responseFormat: repairFormat(token),
          extraRules: `- What the app must be is in the user's request in the first message.${others.length ? `\n- These other files of the app exist and are not shown; do not rewrite them, and keep importing from them as they are: ${others.join(', ')}` : ''}`,
        }),
        maxOutputTokens: repairTokens(model),
        keepMs: lastValidateMs,
      });
      // Blocks, as in the first answer: whole files inside one JSON object
      // broke on a single mis-escaped quote in JSX.
      return readRepairAnswer(raw, token);
    },
    onAttempt: async (n) => {
      console.log(`  build failed - attempting automatic repair (${n})...`);
      await setProgress(projectId, repairProgressText(n));
    },
  });
  // Whether the preview was opened in a browser before publishing, for the
  // build log and the platform ('passed', 'skipped: no browser', ...).
  console.log(`  load check: ${repairOutcome.loadCheck || 'not run'}`);
  if (!repairOutcome.ok) {
    console.error(`[5/5] BUILD VALIDATION FAILED (stage: ${repairOutcome.stage || 'unknown'}) after ${repairOutcome.attempts} automatic repair round(s):`);
    console.error((repairOutcome.error || '').slice(-2000));
    console.error(`REPAIR: ${repairOutcome.attempts} round(s), stopped: ${repairOutcome.stopReason}${repairOutcome.rejectedRemovals ? `, ${repairOutcome.rejectedRemovals} refused for removing code` : ''}`);
    failedStage(repairOutcome.stopReason === 'time' ? 'time' : repairOutcome.stage || 'typecheck');
    await exitFailed();
  }
  // A repair that made the code noticeably smaller (lib/auto-repair.js
  // shrankBy) is told to the creator, not hidden.
  if (repairOutcome.shrankBy) {
    console.log(`  repairs made the code ${Math.round(repairOutcome.shrankBy * 100)}% smaller`);
    result.note = `${result.note} 오류를 고치는 과정에서 코드가 꽤 줄었어요. 원래 계획한 기능이 빠지지 않았는지 미리보기에서 한 번 확인해 주세요.`;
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
  fs.rmSync(stagingDir, { recursive: true, force: true });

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
          sharedData: sharedState ? { app: tablePrefix, tables: sharedState.spec.tables.map((t) => t.name), roles: (sharedState.spec.roles || []).map((r) => r.name) } : null,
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
