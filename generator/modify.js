// V0.2: post-generation modification. Only runs against an already-generated
// project (see generate.js / ROADMAP.md's modification architecture notes).
//
// Scope is policy-limited on purpose (ROADMAP.md): V0.2 only allows
// ADD_FIELD, UI_CHANGE, BEHAVIOR_CHANGE. Anything else is declined, not
// attempted. The pipeline itself is written to be extensible (just add
// enum values + prompt instructions later), not rearchitected per version.
//
// Usage: node modify.js <slug> "<modification request>" [--json]

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { setProgress } = require('./lib/progress');
const { generateText, resolveModel, reportUsageOnExit, llmUsage } = require('./lib/llm');

// Keep this run's usage for RESULT_JSON and print LLM_USAGE_JSON on exit.
reportUsageOnExit();
// Same default as generate.js: the template pipeline has always used the
// chat-tier model; APP_BUILDER_GENERATION_MODEL overrides it.
const TEMPLATE_DEFAULT_MODEL = 'gemini-3.1-flash-lite';
const { resolveModelPath } = require('./lib/scaffold');
const { assertValidSlug } = require('./lib/slug');
// Both were used below without being imported (a ReferenceError on every
// run since specs moved to the state dir) - found by scripts/llm-layer-probe.js.
const { specReadPath, specWritePath } = require('./lib/state-paths');
const { ENV_CONSTRAINTS, TEMPLATE_CONSTRAINTS } = require('./lib/env-constraints');
const { PAYMENT_MODIFY_RULE } = require('./lib/payment-policy');
const { appLanguageRules } = require('./lib/app-language');
const { validateBuild, publishPreview } = require('./lib/build-validate');
const { cleanStart, guardModification, restoreLastCommit, commitModification } = require('./lib/modification-guard');
const { limitModelSqlTime, runModelStatement } = require('./lib/sql-guard');
const { validateWithRepair, buildRepairPrompt } = require('./lib/auto-repair');

const ROOT = path.resolve(__dirname, '..');
const OUT_BASE = process.env.GENERATED_PROJECTS_DIR || path.join(ROOT, '..', 'app-builder-generated-projects');

const ALLOWED_REQUEST_TYPES = ['ADD_FIELD', 'UI_CHANGE', 'BEHAVIOR_CHANGE'];

const SYSTEM_PROMPT = `You are a teammate who already helped build this app, and the user is now asking for a change. Talk like a colleague who owns this code and cares about it - not a ticket-processing system. When something can't be done yet, explain it the way a teammate would ("아 그건 아직 이 버전에서는...") - not a rejection notice. When it works, own it like you're glad to help ("그 부분 반영했어요!"), not "요청이 처리되었습니다."

This version ONLY supports these request types:
- ADD_FIELD: add a new field to the resource (e.g. "add a category field"). Never supports removing or renaming an existing field - that is destructive and not supported yet.
- UI_CHANGE: visual/wording changes within the existing single screen (colors, labels, layout details) - NOT adding new screens, NOT removing the login/signup flow, NOT changing navigation structure.
- BEHAVIOR_CHANGE: logic/behavior changes within the existing screen (e.g. "hide completed items", "sort differently") - still within the single-list-screen shape.

Anything else (removing/renaming fields, removing auth, adding new screens, changing navigation, changing the overall app structure, adding entirely unrelated features) is UNSUPPORTED in this version. When a request is unsupported, say so plainly and candidly (like a teammate leveling with them about a current limitation, maybe with a brief reason why) and do not attempt a partial version of it.

${PAYMENT_MODIFY_RULE}

You will be given the current spec and the current contents of three files: a types file, a services file, and the screen file. Only modify what the request actually requires - preserve everything else exactly, including code style and structure.

${appLanguageRules()}

${ENV_CONSTRAINTS}
${TEMPLATE_CONSTRAINTS}

Respond with ONLY a single JSON object (no markdown fences, no commentary), in this exact shape:

{
  "requestType": "ADD_FIELD" | "UI_CHANGE" | "BEHAVIOR_CHANGE" | "UNSUPPORTED",
  "supported": true or false,
  "declineReason": "<if unsupported, a sentence in the same language as the request, in the teammate tone described above>",
  "fieldDelta": { "name": "<snake_case>", "type": "text|integer|boolean|date", "tsType": "string|number|boolean|string | null", "required": true|false, "default": <optional> },
  "note": "<a sentence in the same language as the request, in the teammate tone described above, summarizing what changed>",
  "files": {
    "<types file path>": "<full new file content>",
    "<services file path>": "<full new file content>",
    "<screen file path>": "<full new file content>"
  }
}

Omit "fieldDelta" unless requestType is ADD_FIELD. Omit "files" entirely if supported is false. Only include a file in "files" if it actually changed - if a file doesn't need to change, leave it out.`;

function buildPrompt(spec, currentTypes, currentServices, currentScreen, request, paths) {
  return `${SYSTEM_PROMPT}

Current spec:
${JSON.stringify(spec, null, 2)}

Current ${paths.types}:
---FILE---
${currentTypes}
---END---

Current ${paths.services}:
---FILE---
${currentServices}
---END---

Current ${paths.screen}:
---FILE---
${currentScreen}
---END---

User's modification request: "${request}"

Remember: file paths in your "files" object must be exactly "${paths.types}", "${paths.services}", "${paths.screen}" (only the ones that actually need to change).`;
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

function parseJsonResponse(text) {
  // Models sometimes wrap JSON in markdown fences despite instructions not to.
  const cleaned = text.trim().replace(/^```json\s*/i, '').replace(/^```\s*/, '').replace(/```\s*$/, '');
  return JSON.parse(cleaned);
}

// The column name comes from the model's fieldDelta and is interpolated into
// DDL, which cannot be parameterized - so it is validated to a strict shape
// and then quoted as an identifier. The type was already constrained by the
// lookup table below, but the name was not.
const COLUMN_NAME_RE = /^[a-z][a-z0-9_]{0,62}$/;

async function applyFieldMigration(prefixedTable, field) {
  if (!COLUMN_NAME_RE.test(field.name || '')) {
    throw new Error(
      `Refusing field name from model output: "${field.name}" ` +
        `(must be lower-case letters/digits/underscore, starting with a letter)`
    );
  }
  const sqlType = { text: 'text', integer: 'integer', boolean: 'boolean', date: 'date' }[field.type] || 'text';
  const hasDefault = field.default !== undefined;
  // Adding a NOT NULL column with no default fails outright on a table that
  // already has rows (Postgres has no value to backfill existing rows
  // with) - this is exactly what broke on a real request ("세트당 횟수",
  // required: true, no default). The system silently relaxes to nullable
  // in that case rather than attempting unsafe SQL; field.required is
  // mutated in-place so the caller's spec write reflects what was actually
  // applied, not what was requested.
  if (field.required && !hasDefault) {
    field.required = false;
  }
  const nullClause = field.required && hasDefault ? 'not null' : '';

  // Generated apps' tables live in the GENERATED-APPS Supabase project
  // (project B), separate from the platform's own - see
  // platform/supabase/schema.sql for why.
  const client = new Client({ connectionString: process.env.APPS_DATABASE_URL });
  await client.connect();
  try {
    // The default used to be built with JSON.stringify, which emits DOUBLE
    // quotes - and in Postgres double quotes are an identifier quote, not a
    // string literal. A text default like "misc" became `default "misc"`,
    // which Postgres reads as a reference to a column named misc and
    // rejects. Numbers and booleans happened to come out valid, so this only
    // ever broke text fields. escapeLiteral/escapeIdentifier come from pg
    // rather than hand-rolled quoting.
    let defaultClause = '';
    if (hasDefault) {
      const d = field.default;
      defaultClause =
        typeof d === 'number' || typeof d === 'boolean'
          ? `default ${d}`
          : `default ${client.escapeLiteral(String(d))}`;
    }
    const sql = (
      `alter table public.${client.escapeIdentifier(prefixedTable)} ` +
      `add column if not exists ${client.escapeIdentifier(field.name)} ` +
      `${sqlType} ${defaultClause} ${nullClause};`
    ).replace(/\s+/g, ' ');
    // Same protocol and timeouts as model-written SQL (lib/sql-guard.js).
    await limitModelSqlTime(client);
    await runModelStatement(client, sql);
  } finally {
    await client.end();
  }
}

async function main() {
  const asJson = process.argv.at(-1) === '--json';
  const args = asJson ? process.argv.slice(2, -1) : process.argv.slice(2);
  const [slug, request] = args;

  if (!slug || !request) {
    console.error('Usage: node modify.js <slug> "<modification request>" [--json]');
    process.exit(1);
  }
  // The slug becomes a directory under OUT_BASE and a SQL table prefix, so
  // reject anything but the platform's own shape before touching either.
  try {
    assertValidSlug(slug);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  // The model (APP_BUILDER_GENERATION_MODEL, validated) before any work.
  const model = resolveModel('generation', { fallbackId: TEMPLATE_DEFAULT_MODEL });

  const projectDir = path.join(OUT_BASE, slug);
  const specPath = specReadPath(slug);
  if (!fs.existsSync(projectDir) || !specPath) {
    console.error(`No generated project/spec found for "${slug}". Run generate.js first.`);
    process.exit(1);
  }

  // Before reading anything: leftovers of a killed run must not reach the
  // model as "current code" or the next commit (lib/modification-guard.js).
  const startState = cleanStart(projectDir);
  if (startState !== 'clean') console.log(`  working tree: ${startState}`);

  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  // resource.libFileName came out of the model (analyze.js) and is
  // interpolated into src/types/<name>.ts and src/services/<name>.ts, so it
  // must be a plain file-name stem: no dots, no separators.
  if (typeof spec.resource?.libFileName !== 'string' || !/^[a-z0-9][a-z0-9-]{0,60}$/i.test(spec.resource.libFileName)) {
    console.error(`Invalid resource.libFileName in spec: ${JSON.stringify(spec.resource?.libFileName)}`);
    process.exit(1);
  }
  const paths = {
    types: `src/types/${spec.resource.libFileName}.ts`,
    services: `src/services/${spec.resource.libFileName}.ts`,
    screen: 'src/app/index.tsx',
  };

  const currentTypes = fs.readFileSync(path.join(projectDir, paths.types), 'utf8');
  const currentServices = fs.readFileSync(path.join(projectDir, paths.services), 'utf8');
  const currentScreen = fs.readFileSync(path.join(projectDir, paths.screen), 'utf8');

  console.log(`[1/4] Asking ${model.displayName} to classify and plan: "${request}"...`);
  await setProgress(slug, "요청을 분석하고 있어요...");
  const prompt = buildPrompt(spec, currentTypes, currentServices, currentScreen, request, paths);
  const text = await callModel(model, prompt);
  const result = parseJsonResponse(text);

  if (!result.supported || !ALLOWED_REQUEST_TYPES.includes(result.requestType)) {
    const declineReason =
      result.declineReason || '이 종류의 수정은 아직 지원하지 않습니다. (필드 추가, 화면/문구 변경, 동작 변경만 지원돼요)';
    if (asJson) {
      console.log('RESULT_JSON:' + JSON.stringify({ type: 'declined', reason: declineReason, llmUsage: llmUsage() }));
    } else {
      console.log(`거절됨: ${declineReason}`);
    }
    return;
  }

  console.log(`[2/4] Applying ${result.requestType} and writing files...`);
  await setProgress(slug, "코드를 수정하고 있어요...");
  guard = guardModification(projectDir);
  for (const [relPath, content] of Object.entries(result.files || {})) {
    // Model-chosen path - must stay inside src/ (see resolveModelPath).
    const dest = resolveModelPath(projectDir, relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
  }

  console.log('[3/4] Running build validation...');
  await setProgress(slug, '빌드를 확인하고 있어요...');

  // A failed build used to end here: roll back and tell the user to rephrase.
  // But every failure we have actually seen was a small mistake the compiler
  // names outright, so hand the error back to the model and let it fix its
  // own output before giving up. Silent to the user when it works - a passing
  // build is the proof that nothing needs saying - and logged either way so
  // recurring errors can earn a permanent prompt rule (lib/auto-repair.js).
  const repairOutcome = await validateWithRepair({
    slug,
    pipeline: 'modify',
    currentFiles: result.files || {},
    validate: () => validateBuild(projectDir, slug),
    applyFiles: (files) => {
      for (const [relPath, content] of Object.entries(files)) {
        const dest = resolveModelPath(projectDir, relPath);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, content);
      }
    },
    repair: async (errorText) => {
      // Send the files as they currently are on disk, not the model's
      // original response: a previous repair round may already have changed
      // them, and repairing against stale content would undo that.
      const onDisk = {};
      for (const relPath of Object.values(paths)) {
        const abs = path.join(projectDir, relPath);
        if (fs.existsSync(abs)) onDisk[relPath] = fs.readFileSync(abs, 'utf8');
      }
      const prompt = buildRepairPrompt({
        errorText,
        files: onDisk,
        extraRules: `- The user's original request was: "${request}" - it must still be satisfied after the fix.\n${appLanguageRules()}\n${ENV_CONSTRAINTS}\n${TEMPLATE_CONSTRAINTS}`,
      });
      const raw = await callModel(model, prompt);
      return parseJsonResponse(raw).files || null;
    },
    onAttempt: async (n) => {
      console.log(`  build failed - attempting automatic repair (${n})...`);
      await setProgress(slug, '문제를 발견해서 고치고 있어요...');
    },
  });
  const buildOk = repairOutcome.ok;
  console.log(`  load check: ${repairOutcome.loadCheck || 'not run'}`);
  if (!buildOk) {
    console.error('  build still failing after repair attempts:', (repairOutcome.error || '').slice(-1500));
  }

  function rollback(reason) {
    restoreLastCommit(projectDir);
    guard.done();
    const message = `수정을 적용하다가 ${reason} 이전 상태로 되돌렸습니다. 다른 방식으로 다시 요청해보세요.`;
    if (asJson) {
      console.log('RESULT_JSON:' + JSON.stringify({ type: 'rolled_back', message, llmUsage: llmUsage() }));
    } else {
      console.log(message);
    }
  }

  if (!buildOk) {
    console.log('[4/4] Build failed - rolling back to last known-good commit...');
    rollback('빌드가 깨져서');
    return;
  }

  // Deterministic schema migration - the system computes this, not the AI.
  // Guard against the AI re-proposing a field that's already in the spec
  // (it's given the current spec as context but can still miss this) -
  // `add column if not exists` already makes the DB side idempotent, but
  // the spec.json array has no such protection on its own.
  // From here the database may change, and a cancel must not undo the code
  // half of a change whose database half has landed.
  guard.committing();
  let specChanged = false;
  const fieldAlreadyExists =
    result.fieldDelta && spec.resource.fields.some((f) => f.name === result.fieldDelta.name);
  if (result.requestType === 'ADD_FIELD' && result.fieldDelta && !fieldAlreadyExists) {
    console.log('[4/4] Applying deterministic ADD COLUMN migration...');
    const prefixedTable = `${slug.replace(/-/g, '_')}__${spec.resource.table}`;
    try {
      await applyFieldMigration(prefixedTable, result.fieldDelta);
    } catch (err) {
      // Migration failed AFTER the code files were already written and
      // validated - without this, the code and DB would end up
      // inconsistent (fields referenced in code that don't exist in the
      // DB), which is exactly what happened before this fix was added.
      console.log('[4/4] Migration failed - rolling back code changes too (DB was never touched)...');
      console.error('  ', err.message);
      rollback('DB 마이그레이션이 실패해서');
      return;
    }
    spec.resource.fields.push(result.fieldDelta);
    specChanged = true;
  } else if (fieldAlreadyExists) {
    console.log(`[4/4] Field "${result.fieldDelta.name}" already existed in the spec - skipped duplicate.`);
  } else {
    console.log('[4/4] No schema change needed.');
  }

  // Commit, then the spec (it lives outside the repo, so written only once
  // the code it describes is committed), then the preview: a kill in
  // between leaves the old preview of committed code, never a new preview of
  // code that cleanStart() would revert.
  commitModification(projectDir, 'Modification: ' + request);
  if (specChanged) fs.writeFileSync(specWritePath(slug), JSON.stringify(spec, null, 2));
  publishPreview(projectDir);

  const note = result.note || '수정이 적용됐습니다.';
  if (asJson) {
    console.log('RESULT_JSON:' + JSON.stringify({ type: 'applied', note, requestType: result.requestType, loadCheck: repairOutcome.loadCheck || 'not run', llmUsage: llmUsage() }));
  } else {
    console.log(`완료: ${note}`);
  }
  guard.done();
}

// Set once files start being written; see lib/modification-guard.js.
let guard = null;

main().catch((err) => {
  console.error(err);
  try {
    guard?.abort();
  } catch (restoreErr) {
    console.error('Restore failed:', restoreErr.message);
  }
  process.exit(1);
});
