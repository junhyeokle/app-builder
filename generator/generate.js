// M2: feed a hardcoded structured spec to Gemini, have it fill the app-specific
// slots (data layer + main screen + SQL schema) into a copy of the M1 scaffold,
// then build-validate the result. No chat/requirement-analysis yet (that's M3).

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Client } = require('pg');
const { setProgress } = require('./lib/progress');
const { generateText, resolveModel, reportUsageOnExit } = require('./lib/llm');

// Keep this run's usage for RESULT_JSON and print LLM_USAGE_JSON on exit.
reportUsageOnExit();
// The template pipeline has always generated with the chat-tier model (it
// fills three slot files after a reference, not a whole app): that stays the
// default here when APP_BUILDER_GENERATION_MODEL is unset.
const TEMPLATE_DEFAULT_MODEL = 'gemini-3.1-flash-lite';
const { linkNodeModules, resolveInside, resolveModelPath, isScaffoldJunk, writeAppIdentity, writeScaffoldIgnores } = require('./lib/scaffold');
const { assertValidSlug } = require('./lib/slug');
const { specReadPath } = require('./lib/state-paths');
const { assertSafeGeneratedSql, applyStatementsIdempotently, assertSafeWithExistingPolicies } = require('./lib/sql-guard');
const { tablesNotYetCreated, dropTablesCreatedByRun } = require('./lib/schema-rollback');
const { ENV_CONSTRAINTS, TEMPLATE_CONSTRAINTS } = require('./lib/env-constraints');
const { appLanguageRules } = require('./lib/app-language');
const { validateBuild, publishPreview } = require('./lib/build-validate');
const { validateWithRepair, buildRepairPrompt } = require('./lib/auto-repair');

const ROOT = path.resolve(__dirname, '..');
const SCAFFOLD_DIR = path.join(ROOT, 'app-template');
// Generated projects are user content, not platform source - they must live
// outside this repo entirely (see MILESTONES.md M5 5-1: EAS Build silently
// drops anything inside a path excluded by .gitignore when the project sits
// inside a git repo, which generator/generated-projects/ was).
const OUT_BASE = process.env.GENERATED_PROJECTS_DIR || path.join(ROOT, '..', 'app-builder-generated-projects');

// Files that are app-specific in the scaffold and must NOT be copied verbatim;
// the AI generates replacements for these slots.
const SLOT_FILES_TO_SKIP = new Set([
  'src/types/todos.ts',
  'src/services/todos.ts',
  'src/app/index.tsx',
  'supabase/schema.sql',
  // The device library belongs only to freeform apps with a device feed
  // (lib/scaffold.js installDeviceLib); a list app has no device.
  'src/lib/device.ts',
  'src/lib/device-config.ts',
]);

const SKIP_DIRS = new Set(['node_modules', '.expo', 'dist', '.git']);

// The one model-written file that legitimately lives outside src/: it is an
// expected key of the template pipeline, it is never executed by the build,
// and it only reaches the database through assertSafeGeneratedSql. It is
// accepted ONLY in the initial write; every other model-chosen path goes
// through resolveModelPath (src/ only).
const SCHEMA_FILE = 'supabase/schema.sql';

function copyScaffold(destDir, slug) {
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
      if (entry.name === '.env') continue; // copied separately
      const posixRel = relPath.split(path.sep).join('/');
      if (SLOT_FILES_TO_SKIP.has(posixRel)) continue;

      const destPath = path.join(destDir, relPath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.copyFileSync(path.join(SCAFFOLD_DIR, relPath), destPath);
    }
  }
  walk('.');

  // Reuse the already-installed scaffold deps instead of a fresh npm install.
  linkNodeModules(SCAFFOLD_DIR, destDir);
  // .easignore + .gitignore entries for agent/editor state (lib/scaffold.js).
  writeScaffoldIgnores(destDir);
  // Give this project its own EXPO_PUBLIC_PROJECT_SLUG so its Supabase auth
  // session is stored under a key unique to this app (see app-template's
  // lib/supabase.ts and PROBLEM.md #3 batch 6 - without this, every
  // generated app shared one login session since they're all served from
  // the same browser origin).
  const scaffoldEnv = fs.readFileSync(path.join(SCAFFOLD_DIR, '.env'), 'utf8');
  const envWithoutSlug = scaffoldEnv.replace(/^EXPO_PUBLIC_PROJECT_SLUG=.*$/m, '').trimEnd();
  fs.writeFileSync(path.join(destDir, '.env'), `${envWithoutSlug}\nEXPO_PUBLIC_PROJECT_SLUG=${slug}\n`);
}

function buildPrompt(spec, referenceTypes, referenceServices, referenceScreen, referenceSql) {
  return `You are generating four files for a React Native (Expo Router) + Supabase app, by following an EXISTING established pattern exactly (same imports, same themed components, same code style, same auth/data conventions, same file organization). Do not introduce new UI libraries or change the project structure.

This project separates concerns into src/types/ (plain TypeScript type definitions, no logic) and src/services/ (Supabase calls, imports its type from the matching src/types/ file). Keep that separation in your output - do not merge them back into one file.

Here is the EXISTING reference type file (src/types/todos.ts) for a Todo resource - follow this exact pattern for the new resource's type:
---REFERENCE src/types/todos.ts---
${referenceTypes}
---END REFERENCE---

Here is the EXISTING reference service file (src/services/todos.ts) for the Todo resource - follow this exact pattern for the new resource's data functions:
---REFERENCE src/services/todos.ts---
${referenceServices}
---END REFERENCE---

Here is the EXISTING reference screen file (src/app/index.tsx) for the Todo list - follow this exact layout/style pattern for the new screen:
---REFERENCE src/app/index.tsx---
${referenceScreen}
---END REFERENCE---

Here is the EXISTING reference SQL schema (supabase/schema.sql) for the todos table - follow this exact pattern (RLS policies etc.) for the new table:
---REFERENCE supabase/schema.sql---
${referenceSql}
---END REFERENCE---

Now generate the equivalent four files for this new app spec:
${JSON.stringify(spec, null, 2)}

Requirements:
- The type file must export ONLY a TypeScript type named "${spec.resource.tsTypeName}" with fields: ${spec.resource.fields.map((f) => `${f.name} (${f.tsType})`).join(', ')}. No functions, no imports besides what the type itself needs.
- The service file must import "${spec.resource.tsTypeName}" from the type file (relative alias "@/types/${spec.resource.libFileName}") and export list/create/update/delete functions analogous to listTodos/createTodo/toggleTodo/deleteTodo, but for table "${spec.resource.table}".
- The screen file implements: ${spec.screen.description}
- The SQL file creates table "${spec.resource.table}" with the same RLS pattern (user_id ownership, 4 policies: select/insert/update/delete).
- Use the exact same import alias style ("@/types/...", "@/services/...", "@/lib/...", "@/components/...", "@/contexts/auth-context", "@/constants/theme").

${appLanguageRules()}

${ENV_CONSTRAINTS}
${TEMPLATE_CONSTRAINTS}

Respond with EXACTLY this format, nothing else (no markdown fences, no commentary):

===FILE: src/types/${spec.resource.libFileName}.ts===
<full file content>
===FILE: src/services/${spec.resource.libFileName}.ts===
<full file content>
===FILE: src/app/index.tsx===
<full file content>
===FILE: supabase/schema.sql===
<full file content>
`;
}

// V0.1 multi-tenant isolation: all generated apps share one Supabase project
// (see MILESTONES.md M4). To avoid table-name collisions between apps without
// needing Supabase's "exposed schemas" admin config, every generated table is
// prefixed with the project slug and kept in the public schema.
function prefixedTableName(spec) {
  return `${spec.slug.replace(/-/g, '_')}__${spec.resource.table}`;
}

// SQL has no import paths, so a blanket word-boundary replace of the table
// name is safe there. The TS services file is riskier: if resource.table
// happens to equal resource.libFileName (e.g. both "workouts"), a blanket
// replace also corrupts import paths like '@/types/workouts' into
// '@/types/<slug>__workouts' - a real bug this caught. So the TS variant
// only rewrites literal supabase .from('<table>') call sites.
function applyTablePrefixToSql(content, originalTable, prefixedTable) {
  const pattern = new RegExp(`\\b${originalTable}\\b`, 'g');
  return content.replace(pattern, prefixedTable);
}

function applyTablePrefixToServices(content, originalTable, prefixedTable) {
  const pattern = new RegExp(`(\\.from\\(\\s*['"\`])${originalTable}(['"\`]\\s*\\))`, 'g');
  return content.replace(pattern, `$1${prefixedTable}$2`);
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

// One generation-role call through the provider-neutral layer (lib/llm).
async function callModel(model, prompt) {
  const { text } = await generateText({
    model,
    role: 'generation',
    prompt,
    onRetry: (waitMs, err) => console.log(`  model busy (${err.status ?? err.message}), retrying in ${waitMs / 1000}s...`),
  });
  return text;
}

function parseResponse(text) {
  const parts = text.split(/===FILE: (.+?)===/g).slice(1);
  const files = {};
  for (let i = 0; i < parts.length; i += 2) {
    const filePath = parts[i].trim();
    const content = parts[i + 1].replace(/^\n/, '').replace(/\n$/, '\n');
    files[filePath] = content;
  }
  return files;
}

async function main() {
  const specName = process.argv[2];
  if (!specName) {
    console.error('Usage: node generate.js <spec-name>  (e.g. shopping-list)');
    process.exit(1);
  }
  // The spec name picks a file under specs/, and spec.slug becomes a
  // directory that is rmSync'd below and the SQL table prefix - validate
  // both before any filesystem, DB or model work.
  let spec;
  try {
    assertValidSlug(specName);
    const specPath = specReadPath(specName);
    if (!specPath) throw new Error(`No spec found for "${specName}".`);
    spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
    assertValidSlug(spec.slug);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  // The model (APP_BUILDER_GENERATION_MODEL, validated) before any work.
  const model = resolveModel('generation', { fallbackId: TEMPLATE_DEFAULT_MODEL });
  // resource.libFileName came out of the model (analyze.js) and is
  // interpolated into src/types/<name>.ts and src/services/<name>.ts, so it
  // must be a plain file-name stem: no dots, no separators.
  if (typeof spec.resource?.libFileName !== 'string' || !/^[a-z0-9][a-z0-9-]{0,60}$/i.test(spec.resource.libFileName)) {
    console.error(`Invalid resource.libFileName in spec: ${JSON.stringify(spec.resource?.libFileName)}`);
    process.exit(1);
  }
  const referenceTypes = fs.readFileSync(path.join(SCAFFOLD_DIR, 'src/types/todos.ts'), 'utf8');
  const referenceServices = fs.readFileSync(path.join(SCAFFOLD_DIR, 'src/services/todos.ts'), 'utf8');
  const referenceScreen = fs.readFileSync(path.join(SCAFFOLD_DIR, 'src/app/index.tsx'), 'utf8');
  const referenceSql = fs.readFileSync(path.join(SCAFFOLD_DIR, 'supabase/schema.sql'), 'utf8');

  console.log(`[1/5] Calling ${model.displayName} to generate "${spec.appName}"...`);
  await setProgress(spec.slug, '코드를 작성하고 있어요...');
  const prompt = buildPrompt(spec, referenceTypes, referenceServices, referenceScreen, referenceSql);

  const text = await callModel(model, prompt);

  const files = parseResponse(text);
  const expectedKeys = [
    `src/types/${spec.resource.libFileName}.ts`,
    `src/services/${spec.resource.libFileName}.ts`,
    'src/app/index.tsx',
    'supabase/schema.sql',
  ];
  for (const key of expectedKeys) {
    if (!files[key]) {
      console.error('Model response missing expected file:', key);
      console.error('--- raw response ---');
      console.error(text);
      process.exit(1);
    }
  }

  const prefixedTable = prefixedTableName(spec);
  files['supabase/schema.sql'] = applyTablePrefixToSql(files['supabase/schema.sql'], spec.resource.table, prefixedTable);
  const servicesKey = 'src/services/' + spec.resource.libFileName + '.ts';
  files[servicesKey] = applyTablePrefixToServices(files[servicesKey], spec.resource.table, prefixedTable);

  const destDir = path.join(OUT_BASE, spec.slug);
  console.log(`[2/5] Assembling project at ${path.relative(ROOT, destDir)}...`);
  fs.rmSync(destDir, { recursive: true, force: true });
  copyScaffold(destDir, spec.slug);
  // The scaffold's app.json is named "app-template" (the login screen, copied
  // verbatim, shows expo.name as the app's title) and carries a shared
  // scheme / package - see writeAppIdentity.
  writeAppIdentity(destDir, spec.slug, spec.appName);

  for (const [relPath, content] of Object.entries(files)) {
    // relPath came out of the model's "===FILE: ...===" markers - validate it
    // stays inside the project before writing (see lib/scaffold.js).
    const destPath = relPath === SCHEMA_FILE ? resolveInside(destDir, relPath) : resolveModelPath(destDir, relPath);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, content);
    console.log(`  wrote ${relPath} (${content.length} bytes)`);
  }

  console.log(`[3/5] Applying schema to Supabase (table: ${prefixedTable})...`);
  await setProgress(spec.slug, '데이터베이스를 준비하고 있어요...');
  try {
    // The model wrote this SQL and it runs on a privileged connection, so it
    // is checked against an allow-list of statement shapes first - see
    // lib/sql-guard.js.
    const tablePrefix = spec.slug.replace(/-/g, '_');
    assertSafeGeneratedSql(files['supabase/schema.sql'], tablePrefix);
    await applySchema(files['supabase/schema.sql'], tablePrefix);
    console.log('  schema applied.');
  } catch (err) {
    console.error('SCHEMA APPLY FAILED:', err.message);
    await exitFailed();
  }

  console.log('[4/5] Running build validation (tsc + expo export)...');
  await setProgress(spec.slug, '빌드를 확인하고 있어요...');
  const repairOutcome = await validateWithRepair({
    slug: spec.slug,
    pipeline: 'generate',
    currentFiles: files,
    validate: () => validateBuild(destDir, spec.slug),
    applyFiles: (repaired) => {
      for (const [relPath, content] of Object.entries(repaired)) {
        // The schema was already applied to the database above; a rewritten
        // file would only make the on-disk record disagree with it.
        if (relPath === SCHEMA_FILE) {
          console.log(`  ignored repair output for ${SCHEMA_FILE} (schema already applied)`);
          continue;
        }
        const dest = resolveModelPath(destDir, relPath);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, content);
      }
    },
    repair: async (errorText) => {
      const onDisk = {};
      for (const relPath of Object.keys(files)) {
        const abs = path.join(destDir, relPath);
        if (fs.existsSync(abs)) onDisk[relPath] = fs.readFileSync(abs, 'utf8');
      }
      const raw = await callModel(
        model,
        buildRepairPrompt({
          errorText,
          files: onDisk,
          extraRules: `- This app's spec must still be satisfied: ${spec.screen.description}\n${appLanguageRules()}\n${ENV_CONSTRAINTS}\n${TEMPLATE_CONSTRAINTS}`,
        })
      );
      const cleaned = raw.trim().replace(/^```json\s*/i, '').replace(/^```\s*/, '').replace(/```\s*$/, '');
      return JSON.parse(cleaned).files || null;
    },
    onAttempt: async (n) => {
      console.log(`  build failed - attempting automatic repair (${n})...`);
      await setProgress(spec.slug, '문제를 발견해서 고치고 있어요...');
    },
  });
  if (!repairOutcome.ok) {
    console.error('[5/5] BUILD VALIDATION FAILED after automatic repair attempts:');
    console.error((repairOutcome.error || '').slice(-2000));
    await exitFailed();
  }
  // Validation exported to a staging dir; this generation is final now.
  publishPreview(destDir);
  // Whether the preview was opened in a browser before publishing, for the
  // build log and the platform ('passed', 'skipped: no browser', ...).
  console.log(`  load check: ${repairOutcome.loadCheck || 'not run'}`);
  if (repairOutcome.attempts > 0) {
    console.log(`  (recovered automatically after ${repairOutcome.attempts} repair attempt(s))`);
  }

  // Baseline git commit: this is what modify.js's snapshot/rollback (V0.2)
  // builds on. Must happen on every successful generation, not just when
  // the user later asks to build an APK - see ROADMAP.md's modification
  // architecture notes.
  console.log('[baseline] Creating git snapshot of the initial generation...');
  execFileSync('git', ['init', '-q'], { cwd: destDir });
  execFileSync('git', ['add', '-A'], { cwd: destDir });
  execFileSync(
    'git',
    ['-c', 'user.email=bot@appbuilder.local', '-c', 'user.name=App Builder Bot', 'commit', '-q', '-m', 'Initial generation'],
    { cwd: destDir }
  );
  finished = true;

  console.log(`\nSUCCESS. Generated project at: ${destDir}`);
  console.log(`Schema already applied to Supabase as table "${prefixedTable}" — no manual SQL step needed.`);
  console.log(`Preview: cd ${path.relative(ROOT, destDir)} && npx expo start --web`);
}

main().catch(async (err) => {
  console.error(err);
  await exitFailed();
});
