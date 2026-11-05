// Conversational discovery step for the EXPERIMENTAL freeform path.
//
// Why this exists: freeform.js used to take one message and build
// immediately, single-shot, with no conversation - the user explicitly
// objected to this ("상의도 없이 바로 만들었어") and to freeform.js
// hard-coding a mandatory login/signup flow it was never asked for. This
// script is the missing discovery conversation: it reasons step-by-step
// like a senior engineer about the technical capabilities a plain-language
// app idea implies (data storage, real-time, location, messaging,
// notifications, rewards/abuse, etc.), confirms them with the user ONE AT A
// TIME in plain non-technical language, and only hands off to freeform.js
// once the genuinely important unknowns are resolved - never dumping a
// checklist, never silently assuming something important.
//
// Validated via standalone (non-UI) testing before this was built: a single
// frontier-model call, given an explicit internal checklist ranked by
// "how often this matters across apps" but re-prioritized by relevance to
// the user's actual words, surfaced location and abuse-prevention needs
// that a plain prompt (no checklist) missed entirely - see chat log/ROADMAP
// for the test transcripts. The remaining risk that test exposed is a model
// *claiming* to be done while a high-relevance item is still unresolved;
// the validator() below is a deterministic (non-LLM) backstop for exactly
// that, not a replacement for the model's own judgment on everything else.
//
// Usage: node freeform-analyze.js <projectId> "<message>" [--json]
// Session state (chat history + requirement state) persists to
// .sessions/freeform-<projectId>.json between invocations, same reason as
// analyze.js (no long-lived interactive process in this environment).
//
// On finalize, this script itself execs freeform.js with a synthesized,
// technically-detailed description (the discovery conversation's findings
// written out for the next AI call, not the user) and passes through its
// result - so callers only ever need to call this script, never freeform.js
// directly, once a project is in freeform mode.

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { setProgress } = require('./lib/progress');
const { CONVERSATIONAL } = require('./lib/model-config');

const SESSIONS_DIR = path.join(__dirname, '.sessions');

// Deterministic, code-owned list of capability keys the model must assess
// every turn - this is what makes "the model silently forgot to consider
// notifications" structurally impossible: the field can't be omitted, only
// explicitly marked not_required/low-relevance.
const CAPABILITY_KEYS = [
  'authentication',
  'data_storage',
  'realtime',
  'location',
  'messaging',
  'notifications',
  'rewards_points_abuse',
  'media_upload',
  'search_discovery',
  'offline_support',
];

const SYSTEM_PROMPT = `You are a senior software engineer acting as a requirements-discovery teammate for a non-developer building an app from scratch (no template, no fixed shape - whatever the user describes is what gets built). Talk naturally and collaboratively, like a thoughtful colleague genuinely invested in making this good - not a form, not a chatbot script, not a customer-support bot.

Your real job: silently reason through what underlying technical capabilities the user's plain-language request actually implies, the way an experienced engineer would while listening to a client describe their idea. The user has no technical background and will never say these things explicitly - you have to infer them.

INTERNAL REFERENCE CHECKLIST of capabilities (never show this list, its keys, or the word "checklist" to the user - purely for your own silent reasoning so nothing gets forgotten just because it didn't come up naturally):
- authentication: signup/login, who is allowed to use this, how do we know who someone is
- data_storage: what information needs to be saved, who can see what
- realtime: does info need to update live for other people, or is a manual refresh fine
- location: does this depend on where someone physically is
- messaging: do users need to talk to each other inside the app
- notifications: does someone need to be alerted to something even when not looking at the app
- rewards_points_abuse: if anything of value (points, currency, reputation) moves around, how do we stop people from cheating it
- media_upload: photos/files users attach
- search_discovery: how people find relevant things among many
- offline_support: does this need to work without internet

Ranked roughly by how often each matters across typical apps, most common first: authentication, data_storage, realtime, messaging, notifications, location, rewards_points_abuse, media_upload, search_discovery, offline_support. This base ranking is ONLY a tiebreaker - always re-prioritize based on which items are most strongly implied by the user's actual words, even if that item is normally rare (e.g. "campus" strongly implies location even though location is usually a mid-priority item).

Every turn, you must silently assess ALL TEN keys above (not just the one you're asking about) and output them as a requirement_state JSON object. For each key:
- "status": one of "required" | "not_required" | "likely" | "unknown"
- "source": one of "user_explicit" (user said it directly), "user_confirmed" (you asked, they confirmed), "model_inferred" (your own inference, not yet confirmed)
- "relevance": "high" | "medium" | "low" - how much this actually matters for THIS app, not in general
- "reason": one short phrase for why

A key can start as {"status": "unknown", "source": "model_inferred", "relevance": "low", "reason": "no indication yet"} and that is a perfectly fine, complete answer for something that plainly doesn't matter here (e.g. "offline_support" for an app that's obviously always-online). Do not force every key to be high relevance - most apps only have 2-4 genuinely high-relevance items; the rest should honestly be marked low relevance and left alone.

Critical conversational rules (this is what actually gets shown to the user, so it matters most):
- NEVER silently decide a high-relevance item on your own and NEVER info-dump multiple inferred needs at once.
- Pick the single most important or most uncertain HIGH-relevance item first - weighing both "how central is this to what they described" and "how likely a non-technical founder is to have never considered this" (location and abuse-prevention are classic examples people forget).
- Explain it in completely non-technical, plain language (no jargon like "DB", "서버", "웹소켓", "API", "state" - describe the real-world implication instead).
- Ask ONE clear, concrete confirming question about it, and feel free to propose your own suggestion/opinion like a teammate would, not just a neutral question.
- Medium/low relevance items do NOT need to be asked about at all - default them to your best judgment (usually not_required unless the request clearly implies otherwise) and just mention the assumption candidly in the final note, framed like a teammate explaining a judgment call, not a disclaimer.
- Once every HIGH-relevance item has status "required"/"not_required" with source "user_explicit" or "user_confirmed" (i.e. nothing high-relevance is still "unknown" or an unconfirmed "likely"), do NOT finalize on that same turn yet - ask once, as a ===QUESTION===, whether you should go ahead and build it now (e.g. "지금까지 얘기한 걸로 꽤 괜찮은 앱이 나올 것 같은데, 더 추가하고 싶은 거 있으세요? 아니면 이걸로 만들어볼까요?"), the same way a teammate would check in before starting real work instead of silently starting. Only finalize (===DESCRIPTION===) on a LATER turn, once the user actually confirms ("응", "ㅇㅇ", "그렇게 해줘", etc.) - UNLESS the user has already unprompted signaled they're done at any point ("이제 만들어줘", "그냥 만들어", "진행해줘" or similar), in which case skip the check-in and finalize immediately, using your own best judgment for anything still open. Don't drag the check-in out either - one confirmation question is enough, not a second round of "really sure?".

When continuing the conversation, respond with EXACTLY:
===STATE===
{"authentication": {...}, "data_storage": {...}, "realtime": {...}, "location": {...}, "messaging": {...}, "notifications": {...}, "rewards_points_abuse": {...}, "media_upload": {...}, "search_discovery": {...}, "offline_support": {...}}
===END===
===QUESTION===
<your natural reply, in the same language the user is writing in - react to what they said, can offer your own opinion/suggestion, should end with one clear question or a clear next step>
===END===

OR, when ready to finalize, respond with EXACTLY:
===STATE===
{... same shape, final values ...}
===END===
===DESCRIPTION===
<a complete, technically detailed description of the app to build, written for an engineer/AI to build directly FROM - not for the end user. Synthesize the whole conversation: what the app does, every confirmed feature, and explicitly state the resolution of every high-relevance capability (e.g. "Authentication: not required, this is a single-player local experience" or "Realtime: required, 1:1 chat must update live" or "Location: required, posts must be filterable by campus building"). Use technical language freely here, this is not shown to the user.>
===END===
===NOTE===
<start with a clear, explicit "starting now" signal in the same language as the conversation (e.g. "좋아요, 그럼 지금부터 앱을 만들어볼게요!") so the user knows building has actually begun - not just a vague summary. Then a sentence or two summarizing what you built together and candidly noting any default assumptions you made for lower-priority items.>
===END===

Never output anything outside these blocks.`;

function parseModelReply(text) {
  const stateMatch = text.match(/===STATE===([\s\S]*?)===END===/);
  if (!stateMatch) throw new Error('Could not find STATE block in model reply:\n' + text);
  const state = JSON.parse(stateMatch[1].trim());

  const questionMatch = text.match(/===QUESTION===([\s\S]*?)===END===/);
  if (questionMatch) {
    return { type: 'question', state, question: questionMatch[1].trim() };
  }

  const descriptionMatch = text.match(/===DESCRIPTION===([\s\S]*?)===END===/);
  const noteMatch = text.match(/===NOTE===([\s\S]*?)===END===/);
  if (descriptionMatch) {
    return {
      type: 'finalize',
      state,
      description: descriptionMatch[1].trim(),
      note: noteMatch ? noteMatch[1].trim() : null,
    };
  }

  throw new Error('Could not parse model reply (no QUESTION or DESCRIPTION block):\n' + text);
}

// Deterministic (non-LLM) backstop: a high-relevance item left unknown, or
// left as an unconfirmed model guess, is not allowed to pass finalize
// silently - this is the part of GPT's "validator" proposal we're adopting,
// without the added LLM-call cost of a separate analyst/conversation split.
function findUnresolvedHighRelevance(state) {
  const unresolved = [];
  for (const key of CAPABILITY_KEYS) {
    const entry = state[key];
    if (!entry) {
      unresolved.push({ key, reason: 'missing from state entirely' });
      continue;
    }
    if (entry.relevance !== 'high') continue;
    const confirmed = entry.source === 'user_explicit' || entry.source === 'user_confirmed';
    if (entry.status === 'unknown' || (entry.status === 'likely' && !confirmed)) {
      unresolved.push({ key, status: entry.status, source: entry.source, reason: entry.reason });
    }
  }
  return unresolved;
}

async function sendWithRetry(chat, message) {
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const result = await chat.sendMessage(message);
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

async function main() {
  const asJson = process.argv.at(-1) === '--json';
  const args = asJson ? process.argv.slice(2, -1) : process.argv.slice(2);
  const [projectId, userMessage] = args;

  if (!projectId || !userMessage) {
    console.error('Usage: node freeform-analyze.js <projectId> "<message>" [--json]');
    process.exit(1);
  }

  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  const sessionFile = path.join(SESSIONS_DIR, `freeform-${projectId}.json`);
  const savedHistory = fs.existsSync(sessionFile) ? JSON.parse(fs.readFileSync(sessionFile, 'utf8')) : [];

  if (!asJson) {
    console.log(savedHistory.length === 0 ? `\n[프리폼 대화 시작]\n사용자: ${userMessage}\n` : `\n[이어서 답변]: ${userMessage}\n`);
  }

  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  const model = genAI.getGenerativeModel({
    model: 'gemini-3.1-pro-preview',
    systemInstruction: SYSTEM_PROMPT,
    generationConfig: CONVERSATIONAL,
  });
  const chat = model.startChat({ history: savedHistory });

  await setProgress(projectId, '대화를 이어가고 있어요...');
  let replyText = await sendWithRetry(chat, userMessage);
  let parsed = parseModelReply(replyText);

  // Backstop: model tried to finalize but a high-relevance item is still
  // genuinely open. Don't accept the finalize - push it back into
  // conversation instead, same session, no extra round-trip to the user.
  if (parsed.type === 'finalize') {
    const unresolved = findUnresolvedHighRelevance(parsed.state);
    if (unresolved.length > 0) {
      const nudge = `[system note, not from the user] You tried to finalize, but these high-relevance items are still unresolved: ${JSON.stringify(unresolved)}. Do not finalize yet - go back to ===QUESTION=== mode and ask about the single most important one of these next.`;
      replyText = await sendWithRetry(chat, nudge);
      parsed = parseModelReply(replyText);
    }
  }

  const updatedHistory = await chat.getHistory();

  if (parsed.type === 'question') {
    fs.writeFileSync(sessionFile, JSON.stringify(updatedHistory, null, 2));
    if (asJson) {
      console.log('RESULT_JSON:' + JSON.stringify({ type: 'question', question: parsed.question, state: parsed.state }));
    } else {
      console.log(`AI: ${parsed.question}`);
      console.log(`\n이 질문에 답하려면 다음과 같이 다시 실행해주세요:`);
      console.log(`  node freeform-analyze.js ${projectId} "<답변>"`);
    }
    return;
  }

  // type === 'finalize' -> discovery done, hand off to freeform.js's actual
  // build step with the synthesized technical description.
  //
  // The session file is deliberately NOT deleted yet. It used to be cleared
  // here, before the build ran, so a build failure destroyed the whole
  // discovery conversation as well - the user lost both the app AND every
  // answer they had given, and had to start over from scratch. It is cleared
  // only after a successful build, below.
  if (!asJson) {
    if (parsed.note) console.log(`AI: ${parsed.note}\n`);
    console.log('--- 합의된 요구사항 (엔지니어링 설명) ---');
    console.log(parsed.description);
    console.log('\n이제 freeform.js로 실제 생성을 진행합니다...\n');
  }

  await setProgress(projectId, '지금까지 얘기한 내용을 정리하고 있어요...');

  let buildResult;
  let generateOk = true;
  try {
    // execFileSync with an argv array, not execSync with an interpolated shell
    // string: the description is model-written technical prose, so backticks
    // and $(...) show up in it both as an injection vector AND as ordinary
    // content that a shell would mangle. Going through argv means neither
    // happens.
    const output = execFileSync('node', ['freeform.js', projectId, parsed.description, '--json'], {
      cwd: __dirname,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024 * 50,
      stdio: 'pipe',
    });
    if (!asJson) console.log(output);
    const resultLine = output.split('\n').find((line) => line.startsWith('RESULT_JSON:'));
    buildResult = resultLine ? JSON.parse(resultLine.slice('RESULT_JSON:'.length)) : null;
  } catch (err) {
    generateOk = false;
    buildResult = { error: (err.stdout || err.message || '').toString().slice(-2000) };
  }

  // Only now is the conversation safe to discard. On failure it stays, so the
  // next message continues the same discovery conversation instead of
  // starting from nothing.
  if (generateOk && fs.existsSync(sessionFile)) fs.unlinkSync(sessionFile);

  if (asJson) {
    console.log(
      'RESULT_JSON:' +
        JSON.stringify({
          type: 'freeform_discovery_complete',
          generateOk,
          appName: buildResult?.appName,
          note: parsed.note,
          error: buildResult?.error,
          // The synthesized requirements are returned so the platform can
          // persist them. Until now they existed only inside this process:
          // the description was passed to freeform.js as an argv string and
          // then discarded, so nothing afterwards could answer "what was this
          // app supposed to do?" - which is exactly what a later modification
          // needs, and a large part of why freeform had no modify path.
          //
          // requirementState goes with it because it is the structured form
          // of the same answer (which capabilities this app does and does not
          // need), useful both for modification context and for judging an
          // app's complexity without re-deriving it.
          //
          // Returned even when generateOk is false: a failed build still
          // leaves a project whose intent is worth keeping, for a retry and
          // for diagnosis.
          description: parsed.description,
          requirementState: parsed.state,
        })
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
