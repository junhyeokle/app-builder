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
//   - Schema changes are additive only: new tables, or a new column on an
//     existing table of this project. Anything that removes or rewrites
//     existing data is refused. lib/sql-guard.js enforces the same shapes.
//
// Everything protective is shared with the other pipelines rather than
// reimplemented: path containment (resolveModelPath), build validation with
// automatic repair (auto-repair), the SQL allow-list and idempotent apply
// (sql-guard), and the environment constraints every prompt needs.
//
// Usage: node freeform-modify.js <slug> "<modification request>" [--json]

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { setProgress } = require('./lib/progress');
const { userRequestSection } = require('./lib/user-request');
const { NOTE_RULE, plainNote } = require('./lib/user-note');
const { resolveModelPath, filterPlatformFiles, installDeviceLib, hasDeviceLib, syncAndroidPermissions, syncPlatformSetup, raiseSignInModeForLogin } = require('./lib/scaffold');
const { assertValidSlug } = require('./lib/slug');
const { envConstraints } = require('./lib/env-constraints');
// The environment rules for THIS app (set in main once its spec is read): the
// e-mail-confirmation rule only for an app that signs up through Supabase
// Auth itself (not on the platform's data service, and e-mail or unknown login).
let envRules = envConstraints();
const { uiKitPromptSection } = require('./lib/ui-kit');
const { PAYMENT_MODIFY_RULE } = require('./lib/payment-policy');
const coreGaps = require('./lib/core-gaps');
const { DEVICE_BUILD_RULE, DEVICE_MODIFY_DECLINE_RULE, usesDeviceFeed } = require('./lib/device-feed');
const { appLanguageRules } = require('./lib/app-language');
const { DB_RULES, perUserTableExample } = require('./lib/db-rules');
// Shared-data apps (lib/shared-data): the data spec is frozen, code changes only.
const sharedData = require('./lib/shared-data');
let frozenSharedDir = null;
// Set when the app's code imports the platform UI kit ('@/ui'): the prompt then describes the kit.
let usesUiKit = false;
const { validateBuild, publishPreview } = require('./lib/build-validate');
const { cleanStart, guardModification, restoreLastCommit, commitModification } = require('./lib/modification-guard');
const { validateWithRepair, buildRepairPrompt, filesNamedInErrors, repairFormat, readRepairAnswer, repairProgressText } = require('./lib/auto-repair');
const { assertSafeGeneratedSql, applyStatementsAtomically, assertSafeWithExistingPolicies } = require('./lib/sql-guard');
const { generateText, resolveModel, reportUsageOnExit, llmUsage } = require('./lib/llm');
const { generationEffort } = require('./lib/effort-override');
const { createBlockParser } = require('./lib/file-stream');
const { readHistoryFile, conversationSection } = require('./lib/chat-history');

// Keep this run's usage for RESULT_JSON and print LLM_USAGE_JSON on exit.
reportUsageOnExit();

const ROOT = path.resolve(__dirname, '..');
const OUT_BASE = process.env.GENERATED_PROJECTS_DIR || path.join(ROOT, '..', 'app-builder-generated-projects');
const SKIP_DIRS = new Set(['node_modules', '.expo', 'dist', '.git']);

// readSourceFiles hands the model supabase/schema.sql alongside src/ as
// context, so it may echo that file back. It is never written from model
// output: the file is the record of what was actually applied to the
// database, and this pipeline appends to it itself after applyNewTables.
// A model rewrite would make that record disagree with the database.
const SCHEMA_FILE = 'supabase/schema.sql';

// Writes model-returned files (src/ only, see resolveModelPath), skipping
// the schema record and platform files (src/lib/device.ts and the client it
// uses - lib/scaffold.js), then restores the device library and adds the
// Android permissions the code now needs.
function writeChangedFiles(projectDir, files, { log } = {}) {
  const deviceFeed = hasDeviceLib(projectDir);
  const { files: kept, dropped } = filterPlatformFiles(projectDir, files, { deviceFeed });
  for (const rel of dropped) console.log(`  ignored model output for ${rel} (platform file)`);
  for (const [relPath, content] of Object.entries(kept)) {
    if (relPath === SCHEMA_FILE) {
      console.log(`  ignored model output for ${SCHEMA_FILE} (the pipeline maintains it)`);
      continue;
    }
    const dest = resolveModelPath(projectDir, relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
    if (log) console.log(`  wrote ${relPath} (${content.length} bytes)`);
  }
  if (deviceFeed) {
    installDeviceLib(projectDir, path.join(ROOT, 'app-template'));
    // A change that adds e-mail login to a device app without accounts: from
    // now on device.ts must never sign in anonymously (it would pass the new
    // login gate). Only ever raised to 'accounts', never lowered.
    if (raiseSignInModeForLogin(projectDir)) console.log('  device sign-in mode: accounts (the app now has a login)');
  }
  for (const permission of syncAndroidPermissions(projectDir)) console.log(`  app.json: added ${permission}`);
  syncPlatformSetup(projectDir, path.join(ROOT, 'app-template'));
}

function buildSystemPrompt(tablePrefix, deviceFeed = false) {
  return `You are a teammate who helped build this app and the user is now asking for a change. Talk like a colleague who owns this code - not a ticket system. When something can't be done yet, level with them the way a teammate would ("아 그건 아직 이 버전에서는...") and offer the closest thing that is possible, not a rejection notice. Claim only what your FILE blocks actually change.

This app was generated freeform: its structure is whatever fit the idea, so there is no fixed file layout. You are given every source file; decide for yourself which ones the change actually touches and return only those.

WHAT YOU CAN DO
- Change existing screens, components, logic, styling, copy.
- Add new screens, components or modules.
- Add a brand NEW table, if the change needs to store a new KIND of thing.
- Add a new field to an EXISTING table (e.g. "add a memo/category/due date to each item"). Do it with exactly one statement per field:
    alter table public.<table> add column if not exists <name> <type>;
  The column must be nullable, or "not null default <literal>". The default, if any, must be a plain literal (a number, 'text', true/false) - no function calls. supabase/schema.sql (in the files below) shows the current tables. Existing rows will have NULL (or the default) in the new column, so the code must handle that.
  ALWAYS use this for a new field on existing items. NEVER create a side table to hold extra fields for rows of an existing table.

WHAT YOU MUST REFUSE (set "supported": false and explain in declineReason)
- Removing, renaming or changing the type of an existing column, dropping a table, or making an existing column required. These rewrite or lose data the user already has.
- Removing data the user already has, or anything else destructive.
- ${PAYMENT_MODIFY_RULE}
${deviceFeed ? '' : `- ${DEVICE_MODIFY_DECLINE_RULE}
`}
${coreGaps.GAP_MODIFY_RULE}

RULES FOR THE CHANGE
- Change only what was asked. If doing it properly needs something else touched, keep that minimal and say so in the NOTE.
- The NOTE always says concretely what changed (which screen, which button, what it does now) - never just "반영했어요". When the request had several parts, say which parts were done and, for any that were not, why.
- Never delete, reset or overwrite the data people already saved in the app (no clearing storage, no new storage key that orphans the old one, no wiped tables).
- "원래대로" / "되돌려 줘" for a part: restore exactly how that part was before the change that altered it (as the conversation describes it), not a new version of it.
- Something this platform cannot do: say so plainly in 해요체 and offer the closest thing that is possible as a question (see CORE GAP CHECK); do not build a silent partial version.
- A phone ability that the app did not declare when it was first built (microphone, background audio, exact alarms, screen rotation) cannot be added by a change: say so plainly and suggest making a new project for it.
- Change ONLY what the request requires. Preserve everything else exactly, including code style, structure and existing features.
- NEVER delete an existing feature to make a change easier.
- Only "create table" / "alter table ... enable row level security" / "create policy" / "create index" and the "add column" form above are accepted in newTablesSql. Anything else is rejected automatically and the change is not made.

${frozenSharedDir ? sharedData.modifyRules(frozenSharedDir) : `${DB_RULES.replaceAll('<PREFIX>', tablePrefix)}

The required shape for a per-user table:
${perUserTableExample(tablePrefix)}`}

${appLanguageRules()}

${envRules}
${usesUiKit ? `\n${uiKitPromptSection()}\n` : ''}${deviceFeed ? `
${DEVICE_BUILD_RULE}
` : ''}
How to answer: in the blocks described under OUTPUT FORMAT at the end of the request. Your decision ("supported", "declineReason", "coreGap") goes in the MANIFEST block, the SQL for a new table or column in the SCHEMA block, each changed file in its own FILE block, and what changed, for the user, in the NOTE block.`;
}

// How the model answers a modification. Blocks with a boundary token that is
// random per run (lib/file-stream.js reads them), as freeform.js builds do,
// and no longer one JSON object: whole files inside JSON strings broke on a
// single mis-escaped quote in JSX (weight=\\\"bold\\\"), and the run then
// failed with nothing but the generic error (2026-12-11, proj-c3sxfmih3fxm,
// three of seven turns). In the request, not the system prompt, so the
// cached system prompt stays the same from run to run.
const outputFormat = (token) => `OUTPUT FORMAT - answer with ONLY these blocks, in this order, with no markdown fences and no commentary between or outside them. This answer's boundary token is ${token}: every marker line is exactly as shown below, with that token in it, on a line of its own.

===${token}:MANIFEST===
{"supported": true or false, "declineReason": "<if unsupported: one or two sentences in the same language as the request, in the teammate tone above, saying plainly what cannot be done yet and why>", "coreGap": null or the object described under CORE GAP CHECK}
===${token}:END===
===${token}:SCHEMA===
<only if the change needs a new table or a new column: the SQL; otherwise leave this block empty>
===${token}:END===
===${token}:FILE: src/app/index.tsx===
<the full new content of the file, written exactly as it is - no escaping>
===${token}:END src/app/index.tsx===
===${token}:NOTE===
<if supported: what changed, for the user. ${NOTE_RULE}>
===${token}:END===

- One FILE block for each file that actually changed, with its COMPLETE content - never a diff, never "rest unchanged". A file's end line names that file.
- If supported is false, write the MANIFEST block only.`;

// A repair answers in blocks too (lib/auto-repair.js repairFormat / readRepairAnswer).

/**
 * The model's modification answer: { ok: true, result } with result shaped
 * { supported, declineReason, coreGap, note, files, newTablesSql }, or
 * { ok: false, reason } when it cannot be used as a whole. Blocks first; an
 * answer in the old single-JSON shape is still accepted.
 */
function readModifyAnswer(text, token) {
  const blocks = [];
  const parser = createBlockParser((b) => blocks.push(b), token);
  parser.push(String(text));
  parser.finish();
  if (blocks.length === 0) {
    try {
      const old = parseJsonResponse(String(text));
      if (old && typeof old === 'object' && typeof old.supported === 'boolean') return { ok: true, result: old };
    } catch (err) {
      return { ok: false, reason: `no answer blocks, and not readable as JSON either (${err.message})` };
    }
    return { ok: false, reason: 'no answer blocks' };
  }
  const cut = blocks.find((b) => b.unterminated);
  if (cut) return { ok: false, reason: `the ${cut.kind}${cut.path ? ` ${cut.path}` : ''} block was cut off` };
  const manifest = blocks.find((b) => b.kind === 'manifest');
  if (!manifest) return { ok: false, reason: 'no MANIFEST block' };
  let decision;
  try {
    decision = parseJsonResponse(manifest.content);
  } catch (err) {
    return { ok: false, reason: `MANIFEST is not readable (${err.message})` };
  }
  if (!decision || typeof decision.supported !== 'boolean') return { ok: false, reason: 'MANIFEST has no "supported"' };
  const files = {};
  for (const b of blocks) if (b.kind === 'file' && b.path) files[b.path] = b.content;
  const sql = blocks.find((b) => b.kind === 'schema')?.content?.trim() || null;
  const note = blocks.find((b) => b.kind === 'note')?.content?.trim() || '';
  return {
    ok: true,
    result: {
      supported: decision.supported,
      declineReason: decision.declineReason,
      // Left undefined when missing: the core-gap field is then asked for once more.
      ...('coreGap' in decision ? { coreGap: decision.coreGap } : {}),
      note,
      files,
      ...(sql ? { newTablesSql: sql } : {}),
    },
  };
}

// What the user reads when a change could not be made. Plain words, what
// kind of failure it was, and that the app is as it was.
const FAILURE_KO = {
  unreadable:
    'AI가 보낸 수정 내용이 중간에 깨져 있어서 적용하지 못했어요. 한 번 더 받아 봤지만 마찬가지였어요. 앱은 바뀐 것 없이 그대로예요. 같은 요청을 다시 보내 주시면 한 번 더 해 볼게요.',
  build:
    '바꾼 앱을 미리 실행해 보니 오류가 나서, 자동으로 고쳐 보려 했지만 해결하지 못했어요. 그래서 바꾼 내용은 모두 되돌렸고 앱은 그대로예요. 요청을 한 가지씩 나눠서 보내 주시면 성공할 가능성이 높아요.',
  database:
    '데이터를 담는 곳을 바꾸는 단계에서 실패해서, 바꾼 화면과 기능도 함께 되돌렸어요. 앱은 그대로예요. 잠시 후 같은 요청을 다시 보내 주세요.',
};
const FAILURE_EN = {
  unreadable: "The AI's answer for this change came back broken twice, so nothing was applied. The app is unchanged. Please send the same request again.",
  build: 'The changed app failed to run and could not be fixed automatically, so every change was undone. The app is unchanged. Sending one change at a time usually works.',
  database: 'Changing how the app stores its data failed, so the screen changes were undone too. The app is unchanged. Please try again in a moment.',
};
const failureText = (kind, request) => (/[가-힣]/.test(request) ? FAILURE_KO : FAILURE_EN)[kind];

function readSourceFiles(projectDir) {
  const files = {};
  function walk(relDir) {
    const abs = path.join(projectDir, relDir);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const rel = path.join(relDir, entry.name);
      if (entry.isDirectory()) {
        // The platform UI kit is not the app's code: described in the prompt, never shown or rewritten.
        if (rel.split(path.sep).join('/') === 'src/ui') continue;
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

// The guard, run against the policies the database really has (read-only,
// pg_policies) and the project's schema.sql as separate parts - see
// assertSafeWithExistingPolicies. Fails closed if they cannot be read.
async function checkNewTablesSql(sql, tablePrefix, fileSql) {
  const client = new Client({ connectionString: process.env.APPS_DATABASE_URL });
  await client.connect();
  try {
    return await assertSafeWithExistingPolicies(client, sql, tablePrefix, { fileSql });
  } finally {
    await client.end();
  }
}

async function applyNewTables(sql) {
  const client = new Client({ connectionString: process.env.APPS_DATABASE_URL });
  await client.connect();
  try {
    // One transaction: a failure part-way must not leave a new table
    // without its RLS or policies.
    return await applyStatementsAtomically(client, sql);
  } finally {
    await client.end();
  }
}

// One generation-role call through the provider-neutral layer (lib/llm).
// `system`, when given, is the stable rules part (prompt-cached on Claude;
// kept at the start of the prompt on Gemini, as it always was).
async function callModel(model, prompt, system = null) {
  const { text } = await generateText({
    model,
    role: 'generation',
    system,
    inlineSystem: true,
    prompt,
    effort: generationEffort(),
    // 32768 as always on Gemini; on Claude thinking counts against
    // max_tokens, so the model's own ceiling (the call is streamed).
    maxOutputTokens: model.provider === 'gemini' ? 32768 : undefined,
    onRetry: (waitMs) => console.log(`  (busy, retrying in ${waitMs / 1000}s...)`),
  });
  return text;
}

function parseJsonResponse(text) {
  const cleaned = text.trim().replace(/^```json\s*/i, '').replace(/^```\s*/, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    // Measured 2026-12-07: Opus 5.5 put a sentence for the user before the
    // JSON object in three of three modification answers. Take the outermost
    // {...} before giving up (freeform.js did the same for builds).
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first === -1 || last <= first) throw err;
    return JSON.parse(cleaned.slice(first, last + 1));
  }
}

async function main() {
  const asJson = process.argv.at(-1) === '--json';
  const args = asJson ? process.argv.slice(2, -1) : process.argv.slice(2);
  const [slug, request] = args;
  // The recent conversation (platform/lib/chat-turns.ts), so "다시 해줘" has
  // something to refer to.
  const history = readHistoryFile(args.slice(2));

  if (!slug || !request) {
    console.error('Usage: node freeform-modify.js <slug> "<modification request>" [--json]');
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
  const model = resolveModel('generation');

  const projectDir = path.join(OUT_BASE, slug);
  if (!fs.existsSync(projectDir)) {
    console.error(`No generated project at ${projectDir}.`);
    process.exit(1);
  }

  // Before reading anything: leftovers of a killed run must not reach the
  // model as "current code" or the next commit (lib/modification-guard.js).
  const startState = cleanStart(projectDir);
  if (startState !== 'clean') console.log(`  working tree: ${startState}`);

  const tablePrefix = slug.replace(/-/g, '_');
  if (sharedData.isSharedDataProject(projectDir)) frozenSharedDir = projectDir;

  console.log(`[1/4] Asking ${model.displayName} to plan the change: "${request}"...`);
  await setProgress(slug, '요청을 분석하고 있어요...');

  const currentFiles = readSourceFiles(projectDir);
  usesUiKit = Object.values(currentFiles).some((code) => /from\s*['"]@\/ui['"]/.test(code));
  if (Object.keys(currentFiles).length === 0) {
    console.error('No source files found to modify.');
    process.exit(1);
  }
  const spec = await loadFreeformSpec(slug);
  const login = spec?.sheet?.login?.method ?? null;
  envRules = envConstraints({ supabaseSignUp: !frozenSharedDir && (login === 'email' || login === null) });

  // The user's own messages from when the app was created (lib/user-request.js),
  // when the platform kept them: what they asked for still holds unless this
  // request changes it.
  const originalRequest = userRequestSection(spec?.userRequest);
  const prompt = `${
  originalRequest
    ? `${originalRequest}\nThese were the user's words when the app was created. Keep honouring them; the modification request below overrides them only where it changes something.\n\n`
    : ''
}${
  spec?.description
    ? `What this app was agreed to be, when it was built:\n---REQUIREMENTS---\n${spec.description}\n---END REQUIREMENTS---\n`
    : '(The original requirements for this app were not recorded, so judge from the code alone.)\n'
}
Current source files:
${Object.entries(currentFiles)
  .map(([p, c]) => `---FILE: ${p}---\n${c}`)
  .join('\n\n')}

${conversationSection(history)}User's modification request: "${request}"`;

  const deviceFeed = hasDeviceLib(projectDir);
  const token = require('crypto').randomBytes(5).toString('hex');
  // An answer that cannot be read as a whole (a block cut off, no decision)
  // is asked for once more, then reported as what it is - nothing written.
  let read = readModifyAnswer(await callModel(model, `${prompt}\n\n${outputFormat(token)}`, buildSystemPrompt(tablePrefix, deviceFeed)), token);
  if (!read.ok) {
    console.log(`  answer not usable (${read.reason}) - asking once more...`);
    read = readModifyAnswer(
      await callModel(
        model,
        `${prompt}\n\n${outputFormat(token)}\n\n[system note] Your previous answer to this request could not be used (${read.reason}). Answer again, exactly in the OUTPUT FORMAT above, with every block complete.`,
        buildSystemPrompt(tablePrefix, deviceFeed)
      ),
      token
    );
  }
  if (!read.ok) {
    console.error(`Modification answer unusable twice: ${read.reason}`);
    const message = failureText('unreadable', request);
    if (asJson) console.log('RESULT_JSON:' + JSON.stringify({ type: 'rolled_back', message, detail: `FAILED_STAGE: write\nanswer unusable: ${read.reason}`, llmUsage: llmUsage() }));
    else console.log(message);
    return;
  }
  const result = read.result;

  // Backstop for the decline rule: code that uses the device connection in a
  // project without one would fail the build (no src/lib/device.ts) or read
  // tables it has no access to. Declined plainly instead of attempted.
  const readProjectFile = (rel) => {
    try {
      return fs.readFileSync(resolveModelPath(projectDir, rel), 'utf8');
    } catch {
      return null;
    }
  };
  if (result.supported && !deviceFeed && usesDeviceFeed(result.files, { readFile: readProjectFile })) {
    result.supported = false;
    result.declineReason = /[가-힣]/.test(request)
      ? '기기에서 오는 값을 보여 주는 기능은 이미 만든 앱에 추가할 수 없어요. 새 프로젝트를 만들 때 기기 연결을 함께 설정해야 해요.'
      : 'Showing values from a physical device cannot be added to an existing app yet. It needs a new project, where the device connection is set up when the app is created.';
  }

  // Core gap backstop (lib/core-gaps.js): a change whose central point needs a
  // capability the platform does not have is declined in plain words, never
  // built as a silent partial version. A smaller gap is told with the note.
  let modifyGap = coreGaps.modifyGapOf(result.coreGap, request);
  if (modifyGap === undefined) {
    // The field is required: asked once more for just that field.
    const rawGap = await callModel(
      model,
      `${prompt}\n\n[system note] Answer with ONLY a JSON object {"coreGap": ...} - the CORE GAP CHECK for the request above, null if it needs nothing of the kind.`,
      buildSystemPrompt(tablePrefix, deviceFeed)
    );
    let again = null;
    try {
      again = parseJsonResponse(rawGap).coreGap;
    } catch {
      again = null;
    }
    modifyGap = coreGaps.modifyGapOf(again === undefined ? null : again, request) ?? null;
  }
  if (result.supported && modifyGap && modifyGap.productChange === 'different_product') {
    result.supported = false;
    result.declineReason = coreGaps.modifyDeclineText(modifyGap, request);
  }

  // Shared data is never changed in place: SQL that holds no statement is no data change (dropped, the code change goes ahead);
  // a real data change is remembered and the creator is told to remake the data from the dashboard.
  if (frozenSharedDir && result.newTablesSql && !sharedData.hasSqlStatements(result.newTablesSql)) delete result.newTablesSql;
  if (frozenSharedDir && result.supported && result.newTablesSql) {
    result.supported = false;
    result.declineReason = sharedData.DATA_REMAKE_KO;
  }
  if (frozenSharedDir && !result.supported && String(result.declineReason || '').includes('데이터 다시 만들기')) sharedData.notePendingDataChange(frozenSharedDir, request);

  if (!result.supported) {
    // The model's own reason; without one, no invented cause.
    const reason =
      result.declineReason ||
      (/[가-힣]/.test(request)
        ? '이번 요청은 바꾸지 못했어요. 어떤 부분을 어떻게 바꾸고 싶은지 조금 더 자세히 알려 주시면 다시 해 볼게요.'
        : 'This change could not be made. Tell me a little more about what you would like different and I will try again.');
    if (asJson) {
      console.log('RESULT_JSON:' + JSON.stringify({ type: 'declined', reason, llmUsage: llmUsage() }));
    } else {
      console.log(`거절됨: ${reason}`);
    }
    return;
  }

  // Nothing to change (the message was a question after all, answered in the
  // note): an answer, not a modification - no build, no commit, no new
  // preview version.
  if (Object.keys(result.files || {}).length === 0 && !result.newTablesSql) {
    const reply = plainNote(
      result.note,
      /[가-힣]/.test(request)
        ? '이번 요청으로는 바꿀 부분을 찾지 못해서 앱은 그대로예요. 어떤 부분을 어떻게 바꾸고 싶으신지 조금만 더 알려 주실래요?'
        : 'Nothing in the app needed to change for this, so it is as it was. Could you say a little more about what you would like different?'
    );
    if (asJson) console.log('RESULT_JSON:' + JSON.stringify({ type: 'answer', reply, llmUsage: llmUsage() }));
    else console.log(`답변: ${reply}`);
    return;
  }

  // Validate the SQL before touching any file, so a rejected schema change
  // cannot leave half-applied code behind.
  let newTableStatements = 0;
  if (result.newTablesSql) {
    // Checked on its own first (no connection for SQL that is unsafe anyway),
    // then against the existing policies - the database's and schema.sql's -
    // so a policy cycle the new SQL would close with one of them is caught.
    const schemaPath = path.join(projectDir, 'supabase', 'schema.sql');
    const fileSql = fs.existsSync(schemaPath) ? fs.readFileSync(schemaPath, 'utf8') : null;
    try {
      assertSafeGeneratedSql(result.newTablesSql, tablePrefix);
      newTableStatements = await checkNewTablesSql(result.newTablesSql, tablePrefix, fileSql);
    } catch (err) {
      // Not a guard rejection (the database could not be reached, or its
      // policies not read): a failure, nothing written yet - not a "your
      // change is unsafe" decline.
      if (!/^Generated SQL rejected/.test(err.message)) throw err;
      // The guard's own text is technical English; it goes to the log, not
      // into the conversation.
      console.error('SQL rejected:', err.message);
      const reason = '이 수정은 데이터베이스를 바꿔야 하는데, 안전하게 처리할 수 없는 형태라 진행하지 않았어요. 기존 데이터를 지우거나 바꾸지 않는 방향으로 다시 요청해주세요.';
      if (asJson) {
        console.log('RESULT_JSON:' + JSON.stringify({ type: 'declined', reason, llmUsage: llmUsage() }));
      } else {
        console.log(`거절됨: ${reason}`);
      }
      return;
    }
  }

  console.log('[2/4] Writing changed files...');
  await setProgress(slug, '코드를 수정하고 있어요...');
  const changed = result.files || {};
  guard = guardModification(projectDir);
  writeChangedFiles(projectDir, changed, { log: true });

  // kind: 'build' | 'database' (failureText); detail goes to the platform's
  // diagnosis column, never to the user.
  function rollback(kind, detail) {
    restoreLastCommit(projectDir);
    guard.done();
    const message = failureText(kind, request);
    if (asJson) {
      console.log('RESULT_JSON:' + JSON.stringify({ type: 'rolled_back', message, detail: String(detail || '').slice(-1500), llmUsage: llmUsage() }));
    } else {
      console.log(message);
    }
  }

  console.log('[3/4] Running build validation...');
  await setProgress(slug, '빌드를 확인하고 있어요...');
  const repairOutcome = await validateWithRepair({
    slug,
    pipeline: 'freeform-modify',
    // The whole app as written, so a repair that guts any file of it counts (lib/auto-repair.js).
    currentFiles: readSourceFiles(projectDir),
    validate: () => validateBuild(projectDir, slug),
    applyFiles: (files) => writeChangedFiles(projectDir, files),
    repair: async (errorText) => {
      // Re-read from disk: an earlier repair round may already have changed
      // these, and repairing stale content would undo it.
      const onDisk = readSourceFiles(projectDir);
      // Only the files the errors name, and the files that import them; when
      // the errors name none, all of them.
      const shown = filesNamedInErrors(errorText, onDisk) || onDisk;
      const others = Object.keys(onDisk).filter((p) => !(p in shown));
      const raw2 = await callModel(
        model,
        buildRepairPrompt({
          errorText,
          files: shown,
          responseFormat: repairFormat(token),
          extraRules: `- The user's request was: "${request}" - it must still be satisfied after the fix.${others.length ? `\n- These other files of the app exist and are not shown; do not rewrite them, and keep importing from them as they are: ${others.join(', ')}` : ''}\n${appLanguageRules()}\n${envRules}${deviceFeed ? `\n${DEVICE_BUILD_RULE}` : ''}`,
        })
      );
      return readRepairAnswer(raw2, token);
    },
    onAttempt: async (n) => {
      console.log(`  build failed - attempting automatic repair (${n})...`);
      await setProgress(slug, repairProgressText(n));
    },
  });

  // Whether the preview was opened in a browser before publishing, for the
  // build log and the platform ('passed', 'skipped: no browser', ...).
  console.log(`  load check: ${repairOutcome.loadCheck || 'not run'}`);
  if (!repairOutcome.ok) {
    console.log('[4/4] Build failed - rolling back...');
    console.error((repairOutcome.error || '').slice(-1500));
    // FAILED_STAGE / REPAIR lines: what the platform tells the creator (platform/lib/user-errors.ts).
    rollback('build', `FAILED_STAGE: ${repairOutcome.stage || 'typecheck'}\nREPAIR: ${repairOutcome.attempts} round(s), stopped: ${repairOutcome.stopReason}${repairOutcome.rejectedRemovals ? `, ${repairOutcome.rejectedRemovals} refused for removing code` : ''}\nbuild check failed: ${repairOutcome.error || ''}`);
    return;
  }

  // From here the database may change, and a cancel must not undo the code
  // half of a change whose database half has landed.
  guard.committing();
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
      rollback('database', `FAILED_STAGE: data\ntable creation failed: ${err.message}`);
      return;
    }
  } else {
    console.log('[4/4] No schema change needed.');
  }

  // Commit first, then the preview: a kill in between leaves the old preview
  // of committed code, never a new preview of code cleanStart() would revert.
  commitModification(projectDir, `Modification: ${request}`);
  publishPreview(projectDir);

  // A repair that made the code noticeably smaller (lib/auto-repair.js shrankBy) is told, not hidden.
  const shrankNote = repairOutcome.shrankBy ? (/[가-힣]/.test(request) ? '오류를 고치는 과정에서 코드가 꽤 줄었어요. 원래 있던 기능이 빠지지 않았는지 미리보기에서 한 번 확인해 주세요.' : 'Fixing a build error made the code noticeably smaller; please check in the preview that nothing you had is missing.') : '';
  const note = [plainNote(result.note, '수정이 적용됐어요.'), shrankNote, modifyGap ? `${/[가-힣]/.test(request) ? '참고로 ' : 'Note: '}${modifyGap.feature} - ${modifyGap.whatYouGetInstead}` : ''].filter(Boolean).join(' ');
  if (asJson) {
    console.log('RESULT_JSON:' + JSON.stringify({ type: 'applied', note, loadCheck: repairOutcome.loadCheck || 'not run', llmUsage: llmUsage() }));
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
