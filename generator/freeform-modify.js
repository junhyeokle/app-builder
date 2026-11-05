// Post-generation modification for FREEFORM projects.
//
// modify.js cannot serve these: it assumes the template's fixed three-file
// layout (types/services/screen) and reads generator/specs/<slug>.json.
// A freeform app has neither - its file structure is whatever the model
// designed, and its requirements live in platform_projects.spec instead.
// So until now a freeform app could be generated and never touched again,
// which was the single biggest gap left in the freeform path.
//
// The differences from modify.js that actually matter:
//   - The whole of src/ is read and handed over, and WHICH files to change is
//     the model's call rather than a fixed list.
//   - The original agreed requirements (spec.description) go in as context,
//     so a change is made against what the app was meant to be rather than
//     only against what the code currently says.
//   - Schema changes are limited to CREATING NEW tables. Altering an existing
//     one is refused - see the prompt for why.
//
// Everything protective is shared with the other pipelines rather than
// reimplemented: path containment (resolveInside), build validation with
// automatic repair (auto-repair), the SQL allow-list and idempotent apply
// (sql-guard), and the environment constraints every prompt needs.
//
// Usage: node freeform-modify.js <slug> "<modification request>" [--json]

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { Client } = require('pg');
const { setProgress } = require('./lib/progress');
const { resolveInside } = require('./lib/scaffold');
const { ENV_CONSTRAINTS } = require('./lib/env-constraints');
const { DB_RULES, perUserTableExample } = require('./lib/db-rules');
const { validateBuild } = require('./lib/build-validate');
const { validateWithRepair, buildRepairPrompt } = require('./lib/auto-repair');
const { assertSafeGeneratedSql, applyStatementsIdempotently } = require('./lib/sql-guard');
const { DETERMINISTIC } = require('./lib/model-config');

const ROOT = path.resolve(__dirname, '..');
const OUT_BASE = process.env.GENERATED_PROJECTS_DIR || path.join(ROOT, '..', 'app-builder-generated-projects');
const SKIP_DIRS = new Set(['node_modules', '.expo', 'dist', '.git']);

function buildSystemPrompt(tablePrefix) {
  return `You are a teammate who helped build this app and the user is now asking for a change. Talk like a colleague who owns this code - not a ticket system. When something can't be done yet, level with them the way a teammate would ("아 그건 아직 이 버전에서는..."), not as a rejection notice. When it works, own it ("그 부분 반영했어요!"), not "요청이 처리되었습니다."

This app was generated freeform: its structure is whatever fit the idea, so there is no fixed file layout. You are given every source file; decide for yourself which ones the change actually touches and return only those.

WHAT YOU CAN DO
- Change existing screens, components, logic, styling, copy.
- Add new screens, components or modules.
- Add a brand NEW table, if the change genuinely needs to store something new.

WHAT YOU MUST REFUSE (set "supported": false and explain in declineReason)
- Changing an EXISTING table: adding, removing, renaming or retyping a column.
  Not because it is conceptually hard, but because this pipeline has no
  structured record of the current columns to compute a safe migration from -
  so the only way to do it would be for you to write ALTER TABLE by hand
  against a table that already holds the user's data. That is not a risk worth
  taking for a convenience, so it is refused outright rather than attempted.
- Removing data the user already has, or anything else destructive.
- Rewriting the app into something different from what was asked for.

RULES FOR THE CHANGE
- Change ONLY what the request requires. Preserve everything else exactly, including code style, structure and existing features.
- NEVER delete an existing feature to make a change easier.
- Only "create table" / "create policy" / "create index" statements are accepted in newTablesSql. Anything else is rejected automatically.

${DB_RULES.replace('<PREFIX>', tablePrefix)}

The required shape for a per-user table:
${perUserTableExample(tablePrefix)}

${ENV_CONSTRAINTS}

Respond with ONLY a single JSON object (no markdown fences, no commentary):
{
  "supported": true or false,
  "declineReason": "<if unsupported: one or two sentences in the same language as the request, in the teammate tone above, saying plainly what cannot be done yet and why>",
  "note": "<if supported: a sentence in the same language as the request, same tone, describing what changed>",
  "files": {
    "<relative path, e.g. src/app/index.tsx>": "<full new file content>"
  },
  "newTablesSql": "<only if a brand new table is needed; otherwise omit entirely>"
}

Omit "files" if supported is false. Include a file in "files" only if it actually changed - full contents, not a diff.`;
}

function readSourceFiles(projectDir) {
  const files = {};
  function walk(relDir) {
    const abs = path.join(projectDir, relDir);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const rel = path.join(relDir, entry.name);
      if (entry.isDirectory()) {
        walk(rel);
        continue;
      }
      files[rel.split(path.sep).join('/')] = fs.readFileSync(path.join(projectDir, rel), 'utf8');
    }
  }
  walk('src');
  const schemaPath = path.join(projectDir, 'supabase', 'schema.sql');
  if (fs.existsSync(schemaPath)) {
    const sql = fs.readFileSync(schemaPath, 'utf8');
    if (sql.trim()) files['supabase/schema.sql'] = sql;
  }
  return files;
}

// The agreed requirements live in platform_projects.spec, not on disk - that
// is the whole point of persisting them. Returns null if this project has
// none (e.g. generated before they were saved).
async function loadFreeformSpec(slug) {
  const client = new Client({ connectionString: process.env.PLATFORM_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query('select spec from platform_projects where slug = $1', [slug]);
    const spec = rows[0]?.spec;
    return spec && spec.mode === 'freeform' ? spec : null;
  } finally {
    await client.end();
  }
}

async function applyNewTables(sql) {
  const client = new Client({ connectionString: process.env.APPS_DATABASE_URL });
  await client.connect();
  try {
    return await applyStatementsIdempotently(client, sql);
  } finally {
    await client.end();
  }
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

function gitRun(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

async function main() {
  const asJson = process.argv.at(-1) === '--json';
  const args = asJson ? process.argv.slice(2, -1) : process.argv.slice(2);
  const [slug, request] = args;

  if (!slug || !request) {
    console.error('Usage: node freeform-modify.js <slug> "<modification request>" [--json]');
    process.exit(1);
  }

  const projectDir = path.join(OUT_BASE, slug);
  if (!fs.existsSync(projectDir)) {
    console.error(`No generated project at ${projectDir}.`);
    process.exit(1);
  }

  const tablePrefix = slug.replace(/-/g, '_');

  console.log(`[1/4] Asking Gemini to plan the change: "${request}"...`);
  await setProgress(slug, '요청을 분석하고 있어요...');

  const currentFiles = readSourceFiles(projectDir);
  if (Object.keys(currentFiles).length === 0) {
    console.error('No source files found to modify.');
    process.exit(1);
  }
  const spec = await loadFreeformSpec(slug);

  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  // Pro, matching freeform.js: a freeform app has no reference pattern to
  // follow, so the model is doing real design work here, not filling slots.
  const model = genAI.getGenerativeModel({
    model: 'gemini-3.1-pro-preview',
    generationConfig: { ...DETERMINISTIC, maxOutputTokens: 32768 },
  });

  const prompt = `${buildSystemPrompt(tablePrefix)}

${
  spec?.description
    ? `What this app was agreed to be, when it was built:\n---REQUIREMENTS---\n${spec.description}\n---END REQUIREMENTS---\n`
    : '(The original requirements for this app were not recorded, so judge from the code alone.)\n'
}
Current source files:
${Object.entries(currentFiles)
  .map(([p, c]) => `---FILE: ${p}---\n${c}`)
  .join('\n\n')}

User's modification request: "${request}"`;

  const raw = await callGeminiWithRetry(model, prompt);
  const result = parseJsonResponse(raw);

  if (!result.supported) {
    const reason =
      result.declineReason ||
      '이 종류의 수정은 아직 지원하지 않습니다. (기존 데이터 구조를 바꾸는 수정은 아직 안전하게 처리할 수 없어요)';
    if (asJson) {
      console.log('RESULT_JSON:' + JSON.stringify({ type: 'declined', reason }));
    } else {
      console.log(`거절됨: ${reason}`);
    }
    return;
  }

  // Validate the SQL before touching any file, so a rejected schema change
  // cannot leave half-applied code behind.
  let newTableStatements = 0;
  if (result.newTablesSql) {
    try {
      newTableStatements = assertSafeGeneratedSql(result.newTablesSql, tablePrefix);
    } catch (err) {
      const reason = `이 수정은 데이터베이스를 바꿔야 하는데, 안전하게 처리할 수 없는 형태라 진행하지 않았습니다. (${err.message})`;
      if (asJson) {
        console.log('RESULT_JSON:' + JSON.stringify({ type: 'declined', reason }));
      } else {
        console.log(`거절됨: ${reason}`);
      }
      return;
    }
  }

  console.log('[2/4] Writing changed files...');
  await setProgress(slug, '코드를 수정하고 있어요...');
  const changed = result.files || {};
  for (const [relPath, content] of Object.entries(changed)) {
    const dest = resolveInside(projectDir, relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
    console.log(`  wrote ${relPath} (${content.length} bytes)`);
  }

  function rollback(reason) {
    gitRun(['checkout', '--', '.'], projectDir);
    // No path limit, unlike modify.js: a freeform change can add files
    // anywhere, not just under src/. Ignored paths (dist/, the node_modules
    // symlink) are left alone by git clean without -x.
    gitRun(['clean', '-fd'], projectDir);
    const message = `수정을 적용하다가 ${reason} 이전 상태로 되돌렸습니다. 다른 방식으로 다시 요청해보세요.`;
    if (asJson) {
      console.log('RESULT_JSON:' + JSON.stringify({ type: 'rolled_back', message }));
    } else {
      console.log(message);
    }
  }

  console.log('[3/4] Running build validation...');
  await setProgress(slug, '빌드를 확인하고 있어요...');
  const repairOutcome = await validateWithRepair({
    slug,
    pipeline: 'freeform-modify',
    currentFiles: changed,
    validate: () => validateBuild(projectDir, slug),
    applyFiles: (files) => {
      for (const [relPath, content] of Object.entries(files)) {
        fs.writeFileSync(resolveInside(projectDir, relPath), content);
      }
    },
    repair: async (errorText) => {
      // Re-read from disk: an earlier repair round may already have changed
      // these, and repairing stale content would undo it.
      const onDisk = readSourceFiles(projectDir);
      const raw2 = await callGeminiWithRetry(
        model,
        buildRepairPrompt({
          errorText,
          files: onDisk,
          extraRules: `- The user's request was: "${request}" - it must still be satisfied after the fix.\n${ENV_CONSTRAINTS}`,
        })
      );
      return parseJsonResponse(raw2).files || null;
    },
    onAttempt: async (n) => {
      console.log(`  build failed - attempting automatic repair (${n})...`);
      await setProgress(slug, '문제를 발견해서 고치고 있어요...');
    },
  });

  if (!repairOutcome.ok) {
    console.log('[4/4] Build failed - rolling back...');
    console.error((repairOutcome.error || '').slice(-1500));
    rollback('빌드가 깨져서');
    return;
  }

  if (newTableStatements > 0) {
    console.log(`[4/4] Creating ${newTableStatements} new table statement(s)...`);
    try {
      await applyNewTables(result.newTablesSql);
      // The project keeps its own schema.sql as the record of its tables.
      const schemaPath = path.join(projectDir, 'supabase', 'schema.sql');
      fs.mkdirSync(path.dirname(schemaPath), { recursive: true });
      const existing = fs.existsSync(schemaPath) ? fs.readFileSync(schemaPath, 'utf8').trimEnd() : '';
      fs.writeFileSync(schemaPath, `${existing}\n\n${result.newTablesSql.trim()}\n`.trimStart());
    } catch (err) {
      // Same reasoning as modify.js: the code is already written and
      // validated at this point, so a failed migration would otherwise leave
      // code referencing tables that do not exist.
      console.log('[4/4] Table creation failed - rolling back code changes too...');
      console.error('  ', err.message);
      rollback('DB 변경이 실패해서');
      return;
    }
  } else {
    console.log('[4/4] No schema change needed.');
  }

  gitRun(['add', '-A'], projectDir);
  gitRun(
    ['-c', 'user.email=bot@appbuilder.local', '-c', 'user.name=App Builder Bot',
     'commit', '-q', '-m', `Modification: ${request}`],
    projectDir
  );

  const note = result.note || '수정이 적용됐습니다.';
  if (asJson) {
    console.log('RESULT_JSON:' + JSON.stringify({ type: 'applied', note }));
  } else {
    console.log(`완료: ${note}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
