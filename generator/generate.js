// M2: feed a hardcoded structured spec to Gemini, have it fill the app-specific
// slots (data layer + main screen + SQL schema) into a copy of the M1 scaffold,
// then build-validate the result. No chat/requirement-analysis yet (that's M3).

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { Client } = require('pg');
const { setProgress } = require('./lib/progress');
const { DETERMINISTIC } = require('./lib/model-config');
const { linkNodeModules, resolveInside } = require('./lib/scaffold');
const { assertSafeGeneratedSql, applyStatementsIdempotently } = require('./lib/sql-guard');
const { ENV_CONSTRAINTS, TEMPLATE_CONSTRAINTS } = require('./lib/env-constraints');
const { validateBuild } = require('./lib/build-validate');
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
]);

const SKIP_DIRS = new Set(['node_modules', '.expo', 'dist', '.git']);

function copyScaffold(destDir, slug) {
  fs.mkdirSync(destDir, { recursive: true });

  function walk(relDir) {
    const srcDir = path.join(SCAFFOLD_DIR, relDir);
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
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

async function applySchema(sql) {
  // Generated apps' tables live in the GENERATED-APPS Supabase project
  // (project B), separate from the platform's own - see
  // platform/supabase/schema.sql for why.
  const client = new Client({ connectionString: process.env.APPS_DATABASE_URL });
  await client.connect();
  try {
    // Statement-at-a-time so an already-existing policy/table does not abort
    // the whole schema - see lib/sql-guard.js for why that matters.
    return await applyStatementsIdempotently(client, sql);
  } finally {
    await client.end();
  }
}

// Gemini's free/shared tiers return 503/429 under load; the same retry shape
// is used by every pipeline.
async function callGeminiWithRetry(model, prompt) {
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const result = await model.generateContent(prompt);
      return result.response.text();
    } catch (err) {
      const retryable = err?.status === 503 || err?.status === 429;
      if (!retryable || attempt === maxAttempts) throw err;
      const waitMs = attempt * 5000;
      console.log(`  Gemini busy (status ${err.status}), retrying in ${waitMs / 1000}s... (${attempt}/${maxAttempts})`);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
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

  const spec = JSON.parse(fs.readFileSync(path.join(__dirname, 'specs', `${specName}.json`), 'utf8'));
  const referenceTypes = fs.readFileSync(path.join(SCAFFOLD_DIR, 'src/types/todos.ts'), 'utf8');
  const referenceServices = fs.readFileSync(path.join(SCAFFOLD_DIR, 'src/services/todos.ts'), 'utf8');
  const referenceScreen = fs.readFileSync(path.join(SCAFFOLD_DIR, 'src/app/index.tsx'), 'utf8');
  const referenceSql = fs.readFileSync(path.join(SCAFFOLD_DIR, 'supabase/schema.sql'), 'utf8');

  console.log(`[1/5] Calling Gemini to generate "${spec.appName}"...`);
  await setProgress(spec.slug, '코드를 작성하고 있어요...');
  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  const model = genAI.getGenerativeModel({
    model: 'gemini-3.1-flash-lite',
    generationConfig: DETERMINISTIC,
  });
  const prompt = buildPrompt(spec, referenceTypes, referenceServices, referenceScreen, referenceSql);

  const text = await callGeminiWithRetry(model, prompt);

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

  for (const [relPath, content] of Object.entries(files)) {
    // relPath came out of the model's "===FILE: ...===" markers - validate it
    // stays inside the project before writing (see lib/scaffold.js).
    const destPath = resolveInside(destDir, relPath);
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
    assertSafeGeneratedSql(files['supabase/schema.sql'], spec.slug.replace(/-/g, '_'));
    await applySchema(files['supabase/schema.sql']);
    console.log('  schema applied.');
  } catch (err) {
    console.error('SCHEMA APPLY FAILED:', err.message);
    process.exit(1);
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
        fs.writeFileSync(resolveInside(destDir, relPath), content);
      }
    },
    repair: async (errorText) => {
      const onDisk = {};
      for (const relPath of Object.keys(files)) {
        const abs = path.join(destDir, relPath);
        if (fs.existsSync(abs)) onDisk[relPath] = fs.readFileSync(abs, 'utf8');
      }
      const raw = await callGeminiWithRetry(
        model,
        buildRepairPrompt({
          errorText,
          files: onDisk,
          extraRules: `- This app's spec must still be satisfied: ${spec.screen.description}\n${ENV_CONSTRAINTS}\n${TEMPLATE_CONSTRAINTS}`,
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
    process.exit(1);
  }
  if (repairOutcome.attempts > 0) {
    console.log(`  (recovered automatically after ${repairOutcome.attempts} repair attempt(s))`);
  }

  // Baseline git commit: this is what modify.js's snapshot/rollback (V0.2)
  // builds on. Must happen on every successful generation, not just when
  // the user later asks to build an APK - see ROADMAP.md's modification
  // architecture notes.
  console.log('[baseline] Creating git snapshot of the initial generation...');
  execSync('git init -q', { cwd: destDir });
  execSync('git add -A', { cwd: destDir });
  execSync('git -c user.email=bot@appbuilder.local -c user.name="App Builder Bot" commit -q -m "Initial generation"', {
    cwd: destDir,
  });

  console.log(`\nSUCCESS. Generated project at: ${destDir}`);
  console.log(`Schema already applied to Supabase as table "${prefixedTable}" — no manual SQL step needed.`);
  console.log(`Preview: cd ${path.relative(ROOT, destDir)} && npx expo start --web`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
