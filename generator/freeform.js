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
const { execSync } = require('child_process');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { Client } = require('pg');
const { setProgress } = require('./lib/progress');
const { DETERMINISTIC } = require('./lib/model-config');
const { linkNodeModules, resolveInside } = require('./lib/scaffold');
const { assertSafeGeneratedSql, applyStatementsIdempotently } = require('./lib/sql-guard');
const { ENV_CONSTRAINTS } = require('./lib/env-constraints');
const { validateBuild } = require('./lib/build-validate');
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
}

function buildPrompt(projectId, description, tablePrefix) {
  return `You are building a complete, working mobile app from scratch - a React Native (Expo, Expo Router, TypeScript) app with a Supabase backend. You have full creative freedom over the app's structure: how many screens, what navigation pattern, what data model(s), what UI - whatever best fits the user's idea. This is NOT a single-list-screen template; design whatever shape genuinely fits.

User's app request: "${description}"

Hard requirements (non-negotiable infrastructure conventions - everything else, INCLUDING whether this app needs accounts/login at all, is your creative call driven by the description above):

1. Multiple generated apps share ONE Supabase project. Every table you create MUST be named "${tablePrefix}__<your_table_name>" (always starting with this exact prefix) to avoid colliding with other apps' tables. If (and only if) the app above needs per-user data ownership, every such table needs a "user_id uuid not null references auth.users(id) on delete cascade" column and row-level security policies scoped to "auth.uid() = user_id" for select/insert/update/delete (see example below). If the app has no accounts and no per-user data, tables can skip user_id/RLS entirely - still use the table prefix regardless.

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

4. Only use packages that are already installed in this project (expo, expo-router, react-native, @supabase/supabase-js, @react-native-async-storage/async-storage, react-native-url-polyfill, @expo/vector-icons, @react-navigation/native, react-native-gesture-handler, react-native-reanimated, react-native-safe-area-context, react-native-screens). Do not import anything else - if you need an icon, use @expo/vector-icons; do not invent dependencies that aren't in this list.

5. Use Expo Router (file-based routing under src/app/). Root layout at src/app/_layout.tsx.

6. Example of the required table/RLS pattern IF the app has per-user owned data (adapt the actual columns to your own table, but follow this exact structure for ownership + policies; skip user_id/RLS entirely for tables that aren't per-user, e.g. shared public data):
create table if not exists public.${tablePrefix}__example (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.${tablePrefix}__example enable row level security;
create policy "owner select" on public.${tablePrefix}__example for select using (auth.uid() = user_id);
create policy "owner insert" on public.${tablePrefix}__example for insert with check (auth.uid() = user_id);
create policy "owner update" on public.${tablePrefix}__example for update using (auth.uid() = user_id);
create policy "owner delete" on public.${tablePrefix}__example for delete using (auth.uid() = user_id);

${ENV_CONSTRAINTS}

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

async function callGeminiWithRetry(model, prompt) {
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const result = await model.generateContent(prompt);
      return result.response.text();
    } catch (err) {
      const retryable = err?.status === 503 || err?.status === 429;
      if (!retryable || attempt === maxAttempts) throw err;
      const waitMs = attempt * 6000;
      console.log(`  (busy, retrying in ${waitMs / 1000}s...)`);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

function parseJsonResponse(text) {
  const cleaned = text.trim().replace(/^```json\s*/i, '').replace(/^```\s*/, '').replace(/```\s*$/, '');
  return JSON.parse(cleaned);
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

async function main() {
  const asJson = process.argv.at(-1) === '--json';
  const args = asJson ? process.argv.slice(2, -1) : process.argv.slice(2);
  const [projectId, description] = args;

  if (!projectId || !description) {
    console.error('Usage: node freeform.js <projectId> "<app description>" [--json]');
    process.exit(1);
  }

  const tablePrefix = projectId.replace(/-/g, '_');
  const destDir = path.join(OUT_BASE, projectId);

  console.log(`[1/5] Calling Gemini Pro for full freeform generation: "${description}"...`);
  await setProgress(projectId, "앱 구조를 설계하고 있어요...");
  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  const model = genAI.getGenerativeModel({
    model: 'gemini-3.1-pro-preview',
    generationConfig: { ...DETERMINISTIC, maxOutputTokens: 32768 },
  });
  const prompt = buildPrompt(projectId, description, tablePrefix);
  const text = await callGeminiWithRetry(model, prompt);

  let result;
  try {
    result = parseJsonResponse(text);
  } catch (err) {
    console.error('Failed to parse model response as JSON:', err.message);
    console.error('--- raw response (last 3000 chars) ---');
    console.error(text.slice(-3000));
    process.exit(1);
  }

  console.log(`[2/5] Assembling project at ${path.relative(ROOT, destDir)}...`);
  await setProgress(projectId, "코드를 작성하고 있어요...");
  fs.rmSync(destDir, { recursive: true, force: true });
  copyBareSkeleton(destDir);

  for (const [relPath, content] of Object.entries(result.files)) {
    // Model-chosen path - validate containment before writing.
    const destPath = resolveInside(destDir, relPath);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, content);
    console.log(`  wrote ${relPath} (${content.length} bytes)`);
  }

  fs.mkdirSync(path.join(destDir, 'supabase'), { recursive: true });
  fs.writeFileSync(path.join(destDir, 'supabase', 'schema.sql'), result.schemaSql);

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
      await applySchema(result.schemaSql);
      console.log(`  schema applied (${statementCount} statements).`);
    }
  } catch (err) {
    console.error('SCHEMA APPLY FAILED:', err.message);
    console.log(
      '  (Freeform is experimental - this is exactly the kind of failure the build-validation safety net exists to catch and report honestly, not hide.)'
    );
    process.exit(1);
  }

  console.log('[4/5] Running build validation (tsc + expo export)...');
  await setProgress(projectId, '빌드를 확인하고 있어요...');
  const repairOutcome = await validateWithRepair({
    slug: projectId,
    pipeline: 'freeform',
    currentFiles: result.files,
    validate: () => validateBuild(destDir, projectId),
    applyFiles: (repaired) => {
      for (const [relPath, content] of Object.entries(repaired)) {
        fs.writeFileSync(resolveInside(destDir, relPath), content);
      }
    },
    repair: async (errorText) => {
      const onDisk = {};
      for (const relPath of Object.keys(result.files)) {
        const abs = path.join(destDir, relPath);
        if (fs.existsSync(abs)) onDisk[relPath] = fs.readFileSync(abs, 'utf8');
      }
      const raw = await callGeminiWithRetry(
        model,
        buildRepairPrompt({
          errorText,
          files: onDisk,
          extraRules: `- The app being built is: ${description.slice(0, 1200)}\n${ENV_CONSTRAINTS}`,
        })
      );
      return parseJsonResponse(raw).files || null;
    },
    onAttempt: async (n) => {
      console.log(`  build failed - attempting automatic repair (${n})...`);
      await setProgress(projectId, '문제를 발견해서 고치고 있어요...');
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

  execSync('git init -q', { cwd: destDir });
  execSync('git add -A', { cwd: destDir });
  execSync('git -c user.email=bot@appbuilder.local -c user.name="App Builder Bot" commit -q -m "Freeform initial generation"', {
    cwd: destDir,
  });

  console.log(`\nSUCCESS (freeform). "${result.appName}" generated at: ${destDir}`);
  console.log(`Note: ${result.note}`);
  if (asJson) {
    console.log('RESULT_JSON:' + JSON.stringify({ type: 'freeform_success', appName: result.appName, note: result.note }));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
