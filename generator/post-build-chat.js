// What a chat message to an app that is already built is: a CHANGE to make,
// or a question / comment to answer.
//
// Before this, every message after the build went straight to the
// modification pipeline (freeform-modify.js / modify.js): a plain question
// ("이 앱 데이터는 어디에 저장돼요?") paid for a full generation call over
// every source file, ran the build check, made a commit and moved the
// preview version on - or, when the generation model answered in prose
// instead of its file format, failed with the generic error (seen
// 2026-12-11, proj-c3sxfmih3fxm). Now the chat model reads the message
// first: a question or a comment is answered here, with no code change, no
// build and no new version; only a real change request goes on to the
// modification pipeline.
//
// Usage: node post-build-chat.js <slug> "<message>" [--history-file=<json>] [--json]
//   --history-file  the recent conversation, [{role: 'user'|'ai', text}]
//                   (platform/lib/chat-turns.ts), so "다시 해줘" or
//                   "아직도 그대론데?" can be read against what came before.
//
// RESULT_JSON: {type: 'change'} | {type: 'answer', reply}. Anything that
// cannot be read as an answer counts as a change - the pipeline as it was.

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { assertValidSlug } = require('./lib/slug');
const { generateText, resolveModel, reportUsageOnExit, llmUsage } = require('./lib/llm');
const { readHistoryFile, conversationSection } = require('./lib/chat-history');

reportUsageOnExit();

const ROOT = path.resolve(__dirname, '..');
const OUT_BASE = process.env.GENERATED_PROJECTS_DIR || path.join(ROOT, '..', 'app-builder-generated-projects');
const SKIP_DIRS = new Set(['node_modules', '.expo', 'dist', '.git']);
// The app's code goes with the question so the answer is about what the app
// really does; past this much only the file names go (a very large app).
const MAX_CODE_CHARS = 160_000;

const SYSTEM_PROMPT = `You are the teammate who built this mobile app with the user. The app is finished and running; the user has just sent a chat message. Decide what the message is, and answer it if it is not a change request.

"change" - the user wants something in the app to be different: how it looks, what it shows, how it behaves, a feature added or removed, wording, colours, sizes. This includes:
- complaints that say what is wrong ("버튼이 너무 작아요", "기타 색이 안 보여요", "글씨가 안 읽혀요") - they want it fixed;
- asking again for an earlier change that did not happen ("다시 해줘", "아직도 그대론데?" right after a change request in the conversation);
- a message that asks a question AND asks for a change - it is a change.

"answer" - everything else:
- questions about the app or how it works ("데이터 어디 저장돼요?", "이거 뭐야?", "폰 바꾸면 날아가요?");
- the user says not to change anything ("수정하지 말고 대답만", "그냥 궁금해서");
- thanks, reactions, small talk;
- a vague remark with nothing concrete to change ("뭔가 좀 이상한데", "별로야") - ask ONE short question about what exactly they would like different. Never guess a change for them.

When it is "answer", write the reply:
- Answer from the app's code and requirements shown below - what the app really does today. Do not invent features. If the code does not say, say you are not sure.
- Plain words for a non-developer, in the user's language (Korean: friendly 해요체 ending in -요, never 합니다체). No library, storage, database, file or code names; no English jargon. 1-4 short sentences. No markdown.
- You do NOT change the app in this reply. Never say you changed something. You may offer a change ("원하시면 ...하게 바꿔 드릴까요?").

When it is "change", leave "reply" empty.

Answer with ONLY a JSON object: {"kind": "change" | "answer", "reply": "<the reply, or empty>"}`;

const SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['change', 'answer'] },
    reply: { type: 'string' },
  },
  required: ['kind', 'reply'],
  additionalProperties: false,
};

function readAppFiles(projectDir) {
  const files = {};
  const walk = (relDir) => {
    const abs = path.join(projectDir, relDir);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const rel = path.join(relDir, entry.name);
      const posix = rel.split(path.sep).join('/');
      if (entry.isDirectory()) {
        // The platform UI kit is not the app's own code.
        if (posix === 'src/ui') continue;
        walk(rel);
      } else if (/\.(tsx?|jsx?|sql|json)$/.test(entry.name)) {
        files[posix] = fs.readFileSync(path.join(projectDir, rel), 'utf8');
      }
    }
  };
  walk('src');
  walk('supabase');
  return files;
}

function codeSection(files) {
  const entries = Object.entries(files);
  const total = entries.reduce((n, [, c]) => n + c.length, 0);
  if (total > MAX_CODE_CHARS) return `The app's files (contents left out, too long): ${entries.map(([p]) => p).join(', ')}`;
  return `The app's code:\n${entries.map(([p, c]) => `---FILE: ${p}---\n${c}`).join('\n\n')}`;
}

async function loadSpec(slug) {
  if (!process.env.PLATFORM_DATABASE_URL) return null;
  const client = new Client({ connectionString: process.env.PLATFORM_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query('select spec from platform_projects where slug = $1', [slug]);
    return rows[0]?.spec ?? null;
  } finally {
    await client.end();
  }
}

// The answer as a {kind, reply} object, or null when it cannot be read as one.
function readAnswer(parsed, text) {
  let obj = parsed;
  if (!obj && typeof text === 'string') {
    const first = text.indexOf('{');
    const last = text.lastIndexOf('}');
    if (first !== -1 && last > first) {
      try {
        obj = JSON.parse(text.slice(first, last + 1));
      } catch {
        obj = null;
      }
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  if (obj.kind === 'change') return { kind: 'change' };
  if (obj.kind === 'answer' && typeof obj.reply === 'string' && obj.reply.trim()) return { kind: 'answer', reply: obj.reply.trim() };
  return null;
}

function emit(asJson, result) {
  if (asJson) console.log('RESULT_JSON:' + JSON.stringify({ ...result, llmUsage: llmUsage() }));
  else console.log(result.type === 'answer' ? `답변: ${result.reply}` : '수정 요청으로 판단했어요.');
}

async function main() {
  const asJson = process.argv.at(-1) === '--json';
  const args = asJson ? process.argv.slice(2, -1) : process.argv.slice(2);
  const [slug, message] = args;
  if (!slug || !message) {
    console.error('Usage: node post-build-chat.js <slug> "<message>" [--history-file=<json>] [--json]');
    process.exit(1);
  }
  assertValidSlug(slug);
  const history = readHistoryFile(args);
  const model = resolveModel('chat');

  const projectDir = path.join(OUT_BASE, slug);
  if (!fs.existsSync(projectDir)) {
    console.error(`No generated project at ${projectDir}.`);
    process.exit(1);
  }
  let spec = null;
  try {
    spec = await loadSpec(slug);
  } catch (err) {
    // Context only: the code still says what the app does.
    console.error(`  requirements not read: ${err.message}`);
  }
  const description = typeof spec?.description === 'string' && spec.description.trim() ? spec.description : null;

  const prompt = `${description ? `What this app was agreed to be when it was built:\n---REQUIREMENTS---\n${description}\n---END REQUIREMENTS---\n\n` : ''}${codeSection(readAppFiles(projectDir))}

${conversationSection(history)}The user's new message: "${message}"`;

  let answer = null;
  try {
    const { text, parsed } = await generateText({
      model,
      role: 'chat',
      system: SYSTEM_PROMPT,
      prompt,
      json: { schema: SCHEMA },
      onRetry: (waitMs) => console.log(`  (busy, retrying in ${waitMs / 1000}s...)`),
    });
    answer = readAnswer(parsed, text);
    if (!answer) console.error(`  unreadable classification, treated as a change: ${String(text).slice(0, 300)}`);
  } catch (err) {
    // A configuration error (no chat model, no API key) is not a failed look:
    // treating it as a change would silently turn every question into a paid
    // modification. It fails the turn instead (main's catch).
    if (err && err.code === 'LLM_CONFIG') throw err;
    // The modification pipeline is what ran before this step existed, so a
    // failed look at the message must not block a change request.
    console.error(`  classification failed, treated as a change: ${err.message}`);
  }
  emit(asJson, answer?.kind === 'answer' ? { type: 'answer', reply: answer.reply } : { type: 'change' });
}

main().catch((err) => {
  // A configuration error's message starts "LLM_CONFIG:" and names the setting; the platform fails the turn with it
  // (chat route answerOf, lib/user-errors.ts).
  console.error(err);
  process.exit(1);
});
