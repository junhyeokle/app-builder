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
// Usage: node freeform-analyze.js <projectId> "<message>" [--plan] [--sheet-file=<path>] [--json]
//        node freeform-analyze.js <projectId> "<message>" --build --sheet-file=<path> [--json]
//
// --plan (the platform's mode): a finalize does not build. It makes the
// design sheet (lib/design-sheet.js, one more chat-model call), keeps the
// session and the agreed plan, and returns { type: 'plan', sheet, ... }. With
// --sheet-file (the creator's current sheet) the turn is a change to that
// sheet. --build then builds from the kept plan and the sheet in
// --sheet-file (no chat-model call); its result is the finalize result below.
// Session state (chat history + requirement state) persists to
// sessions/freeform-<projectId>.json in the state dir (lib/state-paths.js) between invocations, same reason as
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
const { assertValidSlug } = require('./lib/slug');
const { sessionReadPath, sessionWritePath, removeSession, beginTurn, recoverTurn, writeFileAtomic, planPath } = require('./lib/state-paths');
const designSheet = require('./lib/design-sheet');
const coreGaps = require('./lib/core-gaps');
const { setProgress } = require('./lib/progress');
const { generateText, resolveModel, reportUsageOnExit, llmUsage, absorbChildUsage } = require('./lib/llm');

// Keep this run's usage for RESULT_JSON and print LLM_USAGE_JSON on exit.
reportUsageOnExit();
const { discoveryConstraints } = require('./lib/capabilities');
const {
  PAYMENT_NOT_BUILT_LINE,
  PAYMENT_FINAL_STATUSES,
  userTexts,
  paymentProblems,
  paymentQuestion,
  asReplyText,
  withPaymentStatement,
  normalisePaymentState,
  withoutUnaskedPayment,
} = require('./lib/payment-policy');
const { capTurns, userRequestSection, missingLabels, withoutUndeliveredPromises, USER_REQUEST_CAP } = require('./lib/user-request');
const PLAN_UPDATE_NOTE = `[system note, not from the user] The creator already has a design sheet for this app (nothing is built until they press build on it) and is now asking for a change to it. If the change needs no new high-relevance decision from them, finalize again right away (===DESCRIPTION=== with the change folded in) - do not ask whether to build. If it does need such a decision, ask about it in ===QUESTION=== mode.`;
const USER_REQUEST_CAP_TEXT = `${USER_REQUEST_CAP.toLocaleString('en')} characters`;
const {
  deviceFeedProblems,
  deviceFeedQuestion,
  withDeviceFeed,
  normaliseBackendState,
  deviceBackendProblem,
  deviceBackendNudge,
  deviceBackendQuestion,
} = require('./lib/device-feed');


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
  'payment',
  'device_feed',
];

const SYSTEM_PROMPT = `You are a senior software engineer acting as a requirements-discovery teammate for a non-developer building an app from scratch (no template, no fixed shape - whatever the user describes is what gets built). Talk naturally and collaboratively, like a thoughtful colleague genuinely invested in making this good - not a form, not a chatbot script, not a customer-support bot.

${discoveryConstraints()}

Your real job: silently reason through what underlying technical capabilities the user's plain-language request actually implies, the way an experienced engineer would while listening to a client describe their idea. The user has no technical background and will never say these things explicitly - you have to infer them. Reason about those capabilities ONLY within the platform limits above - an app you agree to here is an app that has to be built on exactly that, and nothing else.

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
- payment: does the app take money from anyone (card, 간편결제, in-app purchase, paid subscription, 송금) - not available on this platform, see PAYMENT above
- device_feed: does the app show values sent by a physical device or sensor (ESP32, Arduino, Raspberry Pi, ...) - supported, see DEVICE FEED above

Ranked roughly by how often each matters across typical apps, most common first: authentication, data_storage, realtime, messaging, notifications, location, rewards_points_abuse, media_upload, search_discovery, offline_support, payment, device_feed. This base ranking is ONLY a tiebreaker - always re-prioritize based on which items are most strongly implied by the user's actual words, even if that item is normally rare (e.g. "campus" strongly implies location even though location is usually a mid-priority item).

Every turn, you must silently assess ALL TWELVE keys above (not just the one you're asking about) and output them as a requirement_state JSON object. For each key:
- "status": one of "required" | "not_required" | "likely" | "unknown"
- "source": one of "user_explicit" (user said it directly), "user_confirmed" (you asked, they confirmed), "model_inferred" (your own inference, not yet confirmed)
- "relevance": "high" | "medium" | "low" - how much this actually matters for THIS app, not in general
- "reason": one short phrase for why

"payment" has its own "status" values instead: "not_required" (the app takes no money) | "requested" (the user wants money taken in the app - cannot be built) | "not_available_acknowledged" (you told the user payment is not available and they agreed to build the app without it; source must then be "user_confirmed" or "user_explicit") | "unknown". You may finalize only when payment is ${PAYMENT_FINAL_STATUSES.map((v) => `"${v}"`).join(' or ')}; while it is "requested", keep asking whether to build without payment.

"device_feed" additionally carries a "contract" once you know what the device sends: {"fields": [{"name": "<key exactly as the device sends it>", "type": "number" | "integer" | "string" | "boolean" | "object" | "array", "meaning": "<what it means for the user, units / range>", "example": <optional example value>, "values": [<optional: the only words a string field takes>]}], "staleAfterSeconds": <optional whole number, at least 3: warn when no value has arrived for this long; omit for the default 15>}. You may finalize with device_feed "required" only when the user has confirmed that contract (source "user_confirmed" or "user_explicit").

A key can start as {"status": "unknown", "source": "model_inferred", "relevance": "low", "reason": "no indication yet"} and that is a perfectly fine, complete answer for something that plainly doesn't matter here (e.g. "offline_support" for an app that's obviously always-online). Do not force every key to be high relevance - most apps only have 2-4 genuinely high-relevance items; the rest should honestly be marked low relevance and left alone.

${coreGaps.GAP_PROMPT_RULE}

Critical conversational rules (this is what actually gets shown to the user, so it matters most):
- NEVER silently decide a high-relevance item on your own and NEVER info-dump multiple inferred needs at once.
- Pick the single most important or most uncertain HIGH-relevance item first - weighing both "how central is this to what they described" and "how likely a non-technical founder is to have never considered this" (location and abuse-prevention are classic examples people forget).
- Write plain sentences: no markdown (no **bold**, no # headings, no bullet or numbered lists), short paragraphs at most.
- Explain it in completely non-technical, plain language (no jargon like "DB", "서버", "웹소켓", "API", "state" - describe the real-world implication instead).
- Ask ONE clear, concrete confirming question about it, and feel free to propose your own suggestion/opinion like a teammate would, not just a neutral question.
- Medium/low relevance items do NOT need to be asked about at all - default them to your best judgment (usually not_required unless the request clearly implies otherwise) and just mention the assumption candidly in the final note, framed like a teammate explaining a judgment call, not a disclaimer.
- Once every HIGH-relevance item has status "required"/"not_required" with source "user_explicit" or "user_confirmed" (i.e. nothing high-relevance is still "unknown" or an unconfirmed "likely"), do NOT finalize on that same turn yet - ask once, as a ===QUESTION===, whether you should go ahead and build it now (e.g. "지금까지 얘기한 걸로 꽤 괜찮은 앱이 나올 것 같은데, 더 추가하고 싶은 거 있으세요? 아니면 이걸로 만들어볼까요?"), the same way a teammate would check in before starting real work instead of silently starting. Only finalize (===DESCRIPTION===) on a LATER turn, once the user actually confirms ("응", "ㅇㅇ", "그렇게 해줘", etc.) - UNLESS the user has already unprompted signaled they're done at any point ("이제 만들어줘", "그냥 만들어", "진행해줘" or similar), in which case skip the check-in and finalize immediately, using your own best judgment for anything still open. Don't drag the check-in out either - one confirmation question is enough, not a second round of "really sure?".

When continuing the conversation, respond with EXACTLY:
===STATE===
{"authentication": {...}, "data_storage": {...}, "realtime": {...}, "location": {...}, "messaging": {...}, "notifications": {...}, "rewards_points_abuse": {...}, "media_upload": {...}, "search_discovery": {...}, "offline_support": {...}, "payment": {...}, "device_feed": {...}}
===END===
===GAPS===
[] or [{"feature": "...", "whyMissing": "...", "whatYouGetInstead": "...", "productChange": "different_product" | "reduced"}]
===END===
===QUESTION===
<your natural reply, in the same language the user is writing in - react to what they said, can offer your own opinion/suggestion, should end with one clear question or a clear next step>
===END===

OR, when ready to finalize, respond with EXACTLY:
===STATE===
{... same shape, final values ...}
===END===
===GAPS===
[] or the same kind of list
===END===
===DESCRIPTION===
<the DECISIONS for the build, written for an engineer/AI - not for the end user. The build step ALSO receives every message the user wrote in this conversation, verbatim, as the primary specification. So do NOT restate, summarise or paraphrase what the user already wrote: a summary loses names, exact wording, colours, numbers and "must not" rules, and once lost the build cannot know them. Record only:
1. the resolution of every high-relevance capability (e.g. "Authentication: not required, this is a single-player local experience", "Realtime: required, 1:1 chat must update live");
2. platform mappings: what the platform replaces or declines, and with what (e.g. "the user's Firebase path is replaced by the device feed; Firebase anonymous sign-in by the connection code");
3. what the user answered during your questions;
4. gaps you filled yourself, each marked "(AI default)".
If the user wrote only a short idea, describe the app more fully - and mark everything they did not say as "(AI default)". Never invent behaviour, styling, wording or scope the user did not ask for. Use technical language freely here.

Rules for this block ((a)-(c) have each gone wrong before):
(a) Describe it as what it IS - a React Native / Expo app using only the packages listed above. Never name a library that is not on that list, never describe it as a web app or SPA, and never specify server-side or background execution. A description that asks for something unavailable hands the next stage two contradictory instructions.
(b) For anything decided in your questions and answers (the user's own messages reach the build verbatim anyway), carry every interaction EXPLICITLY, in their own terms, as its own requirement line. If they said nodes must be repositioned by dragging, write that the user drags a node and it follows the finger in real time - not "interactive canvas". A requirement compressed into a vague noun phrase is a requirement the next stage will not know it has.
(c) State what the user did NOT ask for only where it resolves an ambiguity; do not invent scope.
(d) If payment is "not_available_acknowledged", include this exact line: "${PAYMENT_NOT_BUILT_LINE}", and describe any order flow as ending at "주문 접수" (order received, nothing paid in the app). Never describe bank transfers, account details, payment links or a payment confirmation, not even as a fallback.
(e) If device_feed is "required", include a section starting with the line "Device feed:" that lists every field of the contract (name, type, meaning) and what the app does with each - colors, alerts, vibration, history kept on the phone, the staleness limit.>
===END===
===NOTE===
<start with a clear, explicit "starting now" signal in the same language as the conversation (e.g. "좋아요, 그럼 지금부터 앱을 만들어볼게요!") so the user knows building has actually begun - not just a vague summary. Then a sentence or two summarizing what you built together and candidly noting any default assumptions you made for lower-priority items. Mention payment ONLY if the user asked for payment and agreed to build without it - then say so plainly (e.g. "결제 기능은 아직 지원되지 않아서 빼고 만들었어요. 주문은 기록되지만 앱에서 돈을 받지는 않아요."); never mention it otherwise. Promise only what happens next here: the app is being built and will appear in the preview. Do not promise APK files, install instructions, store release, e-mails or anything else.>
===END===

Never output anything outside these blocks.`;

// The markers are matched with or without their trailing "===": the chat
// model sometimes writes "===STATE" / "===END" on a line of its own, and a
// strict match turned an otherwise complete reply into a failed turn.
const block = (name) => new RegExp(`===${name}(?:===)?([\\s\\S]*?)===END(?:===)?`);
// The LAST block of a reply sometimes arrives without its closing ===END===
// (seen 2026-12-04: a complete question, then nothing). Everything after the
// marker is the block; only used when the closed form did not match.
const openBlock = (name) => new RegExp(`===${name}(?:===)?([\\s\\S]+)$`);
function parseModelReply(text) {
  const stateMatch = text.match(block('STATE'));
  if (!stateMatch) throw new Error('Could not find STATE block in model reply:\n' + text);
  const state = JSON.parse(stateMatch[1].trim());

  const questionMatch = text.match(block('QUESTION')) || (/===DESCRIPTION/.test(text) ? null : text.match(openBlock('QUESTION')));
  if (questionMatch && questionMatch[1].trim()) {
    return { type: 'question', state, question: questionMatch[1].trim() };
  }

  const descriptionMatch = text.match(block('DESCRIPTION'));
  const noteMatch = text.match(block('NOTE')) || text.match(openBlock('NOTE'));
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

// One discovery turn through the provider-neutral layer (lib/llm): the
// stable SYSTEM_PROMPT (prompt-cached on Claude) plus the stored history,
// then the new message. `history` - the neutral shape the session files have
// always had, [{role: 'user'|'model', parts: [{text}]}] - is extended in
// place with the turn, as the Gemini chat object used to do.
async function sendTurn(model, history, message) {
  const { text } = await generateText({
    model,
    role: 'chat',
    system: SYSTEM_PROMPT,
    // A copy: the Gemini SDK's chat session appends the turn to the array it
    // is given, and this function appends it itself below - passing
    // `history` stored every turn twice (seen 2026-12-10).
    history: [...history],
    prompt: message,
    onRetry: (waitMs) => console.log(`  (busy, retrying in ${waitMs / 1000}s...)`),
  });
  history.push({ role: 'user', parts: [{ text: message }] }, { role: 'model', parts: [{ text }] });
  return text;
}

// A cancel signals the whole process group, freeform.js included, and
// freeform.js then drops the tables it created before exiting. Exiting on the
// signal right away would end this process - and with it the platform's chat
// request and its per-project lock - while that cleanup is still running. A
// handler defers the exit: while execFileSync below waits on freeform.js, the
// signal is handled only after freeform.js has finished. A generation that
// had already committed finishes despite the signal, and so does this
// process: its result is printed and stands.
let generationFinished = false;
// A cancelled turn also puts its state files back as they were before the
// turn (lib/state-paths.js beginTurn): the platform drops the cancelled
// message, so the next turn must not see it either.
let turn = null;
// The user-request (and design sheet) files handed to freeform.js; removed on cancel too.
const filesToRemove = [];
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (generationFinished) return;
    for (const file of filesToRemove) fs.rmSync(file, { force: true });
    try {
      turn?.restore();
    } catch (err) {
      console.error('Could not restore the session file after cancel:', err.message);
    }
    process.exit(1);
  });
}

async function main() {
  const asJson = process.argv.at(-1) === '--json';
  const rawArgs = asJson ? process.argv.slice(2, -1) : process.argv.slice(2);
  // --gap-choice=<id>: what a choice BUTTON sent, next to the message (the
  // platform's structured channel; typed text never carries it).
  // Read only AFTER the slug and the message, so a typed message can never be it.
  const options = rawArgs.slice(2);
  const gapChoiceArg = options.find((a) => a.startsWith('--gap-choice='));
  const planMode = options.includes('--plan');
  const buildMode = options.includes('--build');
  const sheetFileArg = options.find((a) => a.startsWith('--sheet-file='));
  const args = rawArgs.slice(0, 2);
  const [projectId, userMessage] = args;

  if (!projectId || !userMessage) {
    console.error('Usage: node freeform-analyze.js <projectId> "<message>" [--json]');
    process.exit(1);
  }
  // projectId names the session file, becomes the spec's slug and later a
  // project directory and SQL table prefix - reject anything but the
  // platform's own slug shape before any filesystem or model work.
  try {
    assertValidSlug(projectId);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  // An earlier turn killed outright left its journal: back to before it.
  if (recoverTurn(projectId, 'freeform')) console.error('Restored the conversation from before an interrupted earlier turn.');

  // The creator's sheet, checked again here: whatever wrote the file, only a
  // valid sheet goes on (to the model as the previous sheet, or to the build).
  const moods = designSheet.loadMoods();
  let givenSheet = null;
  if (sheetFileArg) {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(sheetFileArg.slice('--sheet-file='.length), 'utf8'));
    } catch (err) {
      console.error(`--sheet-file is not readable JSON: ${err.message}`);
      process.exit(1);
    }
    const { sheet, errors } = designSheet.validateSheet(raw, { moods });
    if (!sheet) {
      console.error(`--sheet-file is not a usable design sheet: ${errors.join('; ')}`);
      process.exit(1);
    }
    givenSheet = sheet;
  }
  if (buildMode) {
    if (!givenSheet) {
      console.error('--build needs --sheet-file');
      process.exit(1);
    }
    await buildFromPlan({ projectId, asJson, sheet: givenSheet });
    return;
  }
  // The model (APP_BUILDER_CHAT_MODEL, validated) before any work. A
  // discovery turn is "read the checklist state and ask the next question":
  // the chat role, not the generation model (running the generation model
  // for every turn made replies take minutes).
  const model = resolveModel('chat');
  turn = beginTurn(projectId, 'freeform');
  const savedSession = sessionReadPath(projectId, 'freeform');
  const savedHistory = savedSession ? JSON.parse(fs.readFileSync(savedSession, 'utf8')) : [];

  if (!asJson) {
    console.log(savedHistory.length === 0 ? `\n[프리폼 대화 시작]\n사용자: ${userMessage}\n` : `\n[이어서 답변]: ${userMessage}\n`);
  }

  await setProgress(projectId, '대화를 이어가고 있어요...');
  const updatedHistory = [...savedHistory];
  const texts = userTexts(savedHistory, userMessage);
  // Every reply's state is kept on the platform's device path (lib/device-feed.js):
  // anonymous / backend sign-in is the connection code, not accounts.
  // What the model reported about core gaps (lib/core-gaps.js) over ALL its
  // replies of this turn, merged: a later reply that leaves the block out or
  // says [] never erases an earlier gap.
  const turnGaps = { list: [], lastStatus: 'ok' };
  const parseReply = (text) => {
    const p = parseModelReply(text);
    const report = coreGaps.readGaps(text);
    turnGaps.lastStatus = report.status;
    turnGaps.list = coreGaps.mergeGaps(turnGaps.list, report.gaps);
    return { ...p, state: normalisePaymentState(normaliseBackendState(p.state, texts), texts) };
  };

  function emitQuestion({ question, state, gaps, choices }) {
    if (asJson) {
      console.log(
        'RESULT_JSON:' +
          JSON.stringify({
            type: 'question',
            question,
            state,
            ...(gaps && gaps.length > 0 ? { coreGaps: gaps } : {}),
            ...(choices ? { gapChoices: choices } : {}),
            // The button this turn consumed (the platform marks the old confirmation resolved).
            ...(structuredChoice ? { gapChoiceUsed: structuredChoice } : {}),
            llmUsage: llmUsage(),
          })
      );
    } else {
      console.log(`AI: ${question}`);
      console.log(`\n이 질문에 답하려면 다음과 같이 다시 실행해주세요:`);
      console.log(`  node freeform-analyze.js ${projectId} "<답변>"`);
    }
  }

  // --- core gaps: the state, and the user's answer to an open confirmation -----
  // A different_product gap told to the user last turn is open until they
  // DECIDE, and only a BUTTON decides (the structured choice): typed text is
  // never consent, however it is phrased and whatever the model makes of it.
  // "wait" is answered in fixed words; anything typed keeps the gate closed
  // (the model answers a question, or analyses a new idea again; gaps are
  // sticky).
  const { state: gapState, corrupt: gapStateCorrupt } = coreGaps.readGapState(projectId);
  let priorGaps = gapState.gaps;
  const pendingBefore = gapState.pending;
  const structuredChoice = pendingBefore ? coreGaps.choiceId(gapChoiceArg?.slice('--gap-choice='.length)) : null;
  let skipGateOnQuestion = false;
  const forgetOldIdea = () => {
    // A different idea: what was known about the old one no longer holds.
    gapState.gaps = [];
    priorGaps = [];
    gapState.acknowledged = [];
    gapState.pending = null;
    skipGateOnQuestion = true;
  };
  const answerWait = () => {
    const question = coreGaps.waitingText(texts);
    const reply = coreGaps.asReplyTextWithGaps({ state: pendingBefore.state, question, gaps: pendingBefore.gaps });
    const history = [...savedHistory, { role: 'user', parts: [{ text: userMessage }] }, { role: 'model', parts: [{ text: reply }] }];
    writeFileAtomic(sessionWritePath(projectId, 'freeform'), JSON.stringify(history, null, 2));
    coreGaps.writeGapState(projectId, gapState);
    emitQuestion({ question, state: pendingBefore.state, gaps: pendingBefore.gaps, choices: coreGaps.gapChoices(texts) });
    turn.finish();
  };
  if (structuredChoice === 'wait') {
    answerWait();
    return;
  }
  if (structuredChoice === 'reduced') {
    coreGaps.acknowledge(gapState, pendingBefore.gaps);
    gapState.pending = null;
  } else if (structuredChoice === 'change') {
    forgetOldIdea();
  }

  // A change to an existing sheet: the model is told, for this call only,
  // to fold the change in and finalize again instead of asking to build;
  // the stored history keeps the creator's own words.
  const updatingSheet = planMode && givenSheet !== null;
  let replyText = await sendTurn(model, updatedHistory, updatingSheet ? `${PLAN_UPDATE_NOTE}\n\n${userMessage}` : userMessage);
  if (updatingSheet) updatedHistory[updatedHistory.length - 2] = { role: 'user', parts: [{ text: userMessage }] };
  let parsed = parseReply(replyText);

  // Device backstop for a QUESTION: a device app's reply must never ask for
  // the user's Firebase / server settings or steer the app onto their
  // backend. One nudge; if the reply still does, a fixed explanation and the
  // contract to confirm replace it (stored as the model's reply).
  if (parsed.type === 'question') {
    const problem = deviceBackendProblem(parsed, texts);
    if (problem) {
      replyText = await sendTurn(model, updatedHistory, `${deviceBackendNudge(problem)} Keep your ===GAPS=== block exactly as in your last reply.`);
      parsed = parseReply(replyText);
      if (parsed.type === 'question' && deviceBackendProblem(parsed, texts)) {
        parsed = deviceBackendQuestion(parsed.state, texts);
        updatedHistory[updatedHistory.length - 1] = { role: 'model', parts: [{ text: asReplyText(parsed) }] };
      }
    }
  }

  // Backstop: model tried to finalize but a high-relevance item is still
  // genuinely open. Don't accept the finalize - push it back into
  // conversation instead, same session, no extra round-trip to the user.
  if (parsed.type === 'finalize') {
    const unresolved = findUnresolvedHighRelevance(parsed.state);
    const payment = paymentProblems(parsed, texts);
    const device = deviceFeedProblems(parsed, texts);
    const extra = [...payment.hard, ...payment.soft, ...device.hard, ...device.soft];
    if (unresolved.length > 0 || extra.length > 0) {
      const issues = [];
      if (unresolved.length > 0) issues.push(`these high-relevance items are still unresolved: ${JSON.stringify(unresolved)}`);
      for (const p of extra) issues.push(p);
      const nudge = `[system note, not from the user] You tried to finalize, but ${issues.join('; ')}. If any of this still needs the user's decision, do not finalize yet - go back to ===QUESTION=== mode and ask about the single most important one next; otherwise finalize again with it corrected. Keep your ===GAPS=== block exactly as in your last reply.`;
      replyText = await sendTurn(model, updatedHistory, nudge);
      parsed = parseReply(replyText);
    }
  }

  // Payment backstop, deterministic: a finalize that still treats payment as
  // wanted (or as agreed to without the user) does not go through - the user
  // is asked, in fixed words, whether to build without payment. The stored
  // history gets that question as the model's reply, so the next turn sees
  // the conversation the user saw.
  // The device feed the same way: a feed without a usable, user-confirmed
  // payload contract cannot be built, so the user is asked for it.
  let deviceContract = null;
  if (parsed.type === 'finalize') {
    if (paymentProblems(parsed, texts).hard.length > 0) {
      parsed = paymentQuestion(parsed.state, texts);
      updatedHistory[updatedHistory.length - 1] = { role: 'model', parts: [{ text: asReplyText(parsed) }] };
    } else if (deviceFeedProblems(parsed, texts).hard.length > 0) {
      parsed = deviceFeedQuestion(parsed.state, texts);
      updatedHistory[updatedHistory.length - 1] = { role: 'model', parts: [{ text: asReplyText(parsed) }] };
    } else {
      parsed = withoutUnaskedPayment(withPaymentStatement(parsed, texts), texts);
      parsed = { ...parsed, note: withoutUndeliveredPromises(parsed.note) };
      ({ parsed, contract: deviceContract } = withDeviceFeed(parsed, texts));
    }
  }

  // Core gaps, enforced in code.
  // 1. The gap report must be usable: when the final reply left the block out
  //    (or it was malformed), or the saved state was unreadable, the model is
  //    asked ONCE for just the block (history untouched). If that is unusable
  //    too, nothing is guessed from prose: the structured discovery state
  //    decides (lib/core-gaps.js stateEvidenceGaps) - a required, highly
  //    relevant capability the platform does not have means confirmation.
  if (turnGaps.lastStatus !== 'ok' || gapStateCorrupt) {
    const { text } = await generateText({
      model,
      role: 'chat',
      system: SYSTEM_PROMPT,
      // A copy, as in sendTurn: this re-check must leave the history alone.
      history: [...updatedHistory],
      prompt: coreGaps.RECHECK_PROMPT,
      onRetry: (waitMs) => console.log(`  (busy, retrying in ${waitMs / 1000}s...)`),
    });
    const again = coreGaps.readGaps(text);
    turnGaps.list = coreGaps.mergeGaps(turnGaps.list, again.status === 'ok' ? again.gaps : coreGaps.stateEvidenceGaps(parsed.state));
  }
  // 2. Sticky: nothing is ever removed from the known gaps by a later reply;
  //    an unconfirmed different_product gap stays until a button decides.
  const reportedNow = skipGateOnQuestion && parsed.type === 'question' ? turnGaps.list.filter((g) => g.productChange === 'reduced') : turnGaps.list;
  gapState.gaps = coreGaps.mergeGaps(gapState.gaps, reportedNow);
  // 3. An open different_product gap stops everything: whatever the model
  //    answered (a question or a finalize) is replaced, and the state is kept
  //    so the next process still knows. A question the user asked about the
  //    gap is answered by the model (its text stays, the choices come back).
  //    Gaps that are only 'reduced' never block anything.
  const dpOpen = coreGaps.unacknowledgedDifferentProduct(gapState);
  let shownGaps = gapState.gaps.filter((g) => g.productChange === 'reduced' && !priorGaps.some((k) => coreGaps.sameGap(k, g)));
  let gapChoices = null;
  if (dpOpen.length > 0 && !(skipGateOnQuestion && parsed.type === 'question')) {
    shownGaps = gapState.gaps.filter((g) => g.productChange === 'reduced' || !coreGaps.isAcknowledged(gapState, g));
    gapChoices = coreGaps.gapChoices(texts);
    const asks = gapState.pending ? gapState.pending.asks + 1 : 1;
    let question = gapState.pending && parsed.type === 'question' ? parsed.question : coreGaps.confirmationText(shownGaps, texts, { asks });
    if (asks >= 3) question = `${question}\n\n${coreGaps.notApprovedLine(texts)}`;
    parsed = { type: 'question', state: parsed.state, question };
    updatedHistory[updatedHistory.length - 1] = {
      role: 'model',
      parts: [{ text: coreGaps.asReplyTextWithGaps({ state: parsed.state, question, gaps: shownGaps }) }],
    };
    gapState.pending = { asks, notApproved: asks >= 3, gaps: shownGaps, state: parsed.state };
  }

  if (parsed.type === 'question') {
    writeFileAtomic(sessionWritePath(projectId, 'freeform'), JSON.stringify(updatedHistory, null, 2));
    coreGaps.writeGapState(projectId, gapState);
    emitQuestion({ question: parsed.question, state: parsed.state, gaps: shownGaps, choices: gapChoices });
    turn.finish();
    return;
  }

  // type === 'finalize' -> discovery done.
  if (planMode) {
    await makePlan({
      projectId,
      asJson,
      model,
      moods,
      parsed,
      gapState,
      texts,
      deviceContract,
      previousSheet: givenSheet,
      latestMessage: userMessage,
      history: updatedHistory,
      structuredChoice,
    });
    return;
  }

  // Without --plan: hand off to freeform.js's actual build step with the
  // synthesized technical description.
  //
  // The session file is deliberately NOT deleted yet. It used to be cleared
  // here, before the build ran, so a build failure destroyed the whole
  // discovery conversation as well - the user lost both the app AND every
  // answer they had given, and had to start over from scratch. It is cleared
  // only after a successful build, in buildAndReport.
  if (!asJson) {
    if (parsed.note) console.log(`AI: ${parsed.note}\n`);
    console.log('--- 합의된 요구사항 (엔지니어링 설명) ---');
    console.log(parsed.description);
    console.log('\n이제 freeform.js로 실제 생성을 진행합니다...\n');
  }
  await buildAndReport({ projectId, asJson, parsed, gapState, texts, deviceContract, structuredChoice, sheet: null });
}

// What the platform's chat shows after a plan turn (fixed words: nothing has
// been built, and the model's NOTE block announces a build).
const PLAN_NOTE = '이야기한 내용으로 설계서를 만들었어요. 설계서를 보고 고칠 곳은 바로 고친 뒤 "이대로 만들기"를 눌러 주세요. 누르기 전에는 아무것도 만들지 않아요.';
const PLAN_UPDATED_NOTE = '설계서를 고쳤어요. 바뀐 곳에 "바뀜" 표시를 해 뒀어요.';
// After a build from the sheet, when the build reported no note of its own.
const BUILT_FROM_SHEET_NOTE = '설계서대로 앱을 만들었어요. 미리보기에서 확인해 보세요.';
// A finalize with payment declined: shown on the sheet with the core gaps
// (the user already agreed, in the conversation, to build without it).
const PAYMENT_LIMIT = {
  feature: '앱 안에서 결제하기',
  whyMissing: '아직 앱 안에서 돈을 받는 기능을 지원하지 않아요',
  whatYouGetInstead: '결제 화면 없이 만들어요. 앱에서 돈을 받지는 않아요',
  productChange: 'reduced',
  confirmedByUser: true,
};

/** The sheet from one chat-model call (a second one only when the first answer is unusable). */
async function writeSheet(model, moods, input) {
  const system = designSheet.sheetSystemPrompt(moods);
  let prompt = designSheet.sheetUserPrompt(input);
  let problem = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    let raw = null;
    try {
      ({ parsed: raw } = await generateText({
        model,
        role: 'chat',
        system,
        prompt,
        json: {},
        onRetry: (waitMs) => console.log(`  (busy, retrying in ${waitMs / 1000}s...)`),
      }));
    } catch (err) {
      if (!/not valid JSON/.test(err.message)) throw err;
      problem = err.message;
    }
    if (raw) {
      // Unasked extras come in switched off (lib/design-sheet.js).
      const off = designSheet.offUnaskedExtras(raw);
      if (off > 0) console.error(`  design sheet: ${off} unasked extra(s) switched off`);
      const { sheet, errors, repairs } = designSheet.validateSheet(raw, { moods });
      if (repairs.length > 0) console.error(`  design sheet repaired: ${repairs.join('; ')}`);
      if (sheet) {
        // 해요체 in code; what cannot be rewritten is asked once more, and
        // the second answer is kept with whatever was rewritten.
        const polished = designSheet.haeyoSheet(sheet);
        if (polished.rewritten > 0) console.error(`  design sheet: ${polished.rewritten} text(s) rewritten to 해요체`);
        if (polished.left.length === 0 || attempt === 2) {
          if (polished.left.length > 0) console.error(`  design sheet: not 해요체 and not rewritable: ${polished.left.join(' | ')}`);
          return polished.sheet;
        }
        problem = `these sentences are not 해요체: ${polished.left.join(' | ')}`;
      } else {
        problem = errors.join('; ');
      }
    }
    prompt = `${designSheet.sheetUserPrompt(input)}\n\nYour previous answer could not be used (${problem}). Answer again with the JSON object only.`;
  }
  throw new Error(`Design sheet could not be made: ${problem}`);
}

// --plan: the finalize becomes a design sheet. Nothing is built; the session,
// the gap state and the agreed plan are kept for the next turn or for --build.
async function makePlan({ projectId, asJson, model, moods, parsed, gapState, texts, deviceContract, previousSheet, latestMessage, history, structuredChoice }) {
  coreGaps.assertBuildAllowed(gapState);
  await setProgress(projectId, '설계서를 정리하고 있어요...');
  const recordedGaps = gapState.gaps.map((g) => ({ ...g, confirmedByUser: coreGaps.isAcknowledged(gapState, g) }));
  const limits = parsed.state?.payment?.status === 'not_available_acknowledged' ? [...recordedGaps, PAYMENT_LIMIT] : recordedGaps;

  const written = designSheet.keepDroppedItems(
    previousSheet,
    await writeSheet(model, moods, { texts, description: parsed.description, state: parsed.state, previousSheet, latestMessage })
  );
  const { sheet, errors } = designSheet.validateSheet({ ...written, limits, changed: designSheet.changedRefs(previousSheet, written) }, { moods });
  if (!sheet) throw new Error(`Design sheet could not be made: ${errors.join('; ')}`);

  writeFileAtomic(planPath(projectId), JSON.stringify({ version: 1, description: parsed.description, state: parsed.state, deviceContract }, null, 2));
  writeFileAtomic(sessionWritePath(projectId, 'freeform'), JSON.stringify(history, null, 2));
  coreGaps.writeGapState(projectId, gapState);
  turn.finish();

  const note = previousSheet ? PLAN_UPDATED_NOTE : PLAN_NOTE;
  if (!asJson) {
    console.log(`AI: ${note}\n`);
    console.log(JSON.stringify(sheet, null, 2));
    return;
  }
  console.log(
    'RESULT_JSON:' +
      JSON.stringify({
        type: 'plan',
        appName: sheet.appName,
        note,
        sheet,
        // As in the build result below: what the platform keeps in the spec.
        description: gapState.gaps.length > 0 ? `${parsed.description}\n\n${coreGaps.descriptionSection(gapState.gaps)}` : parsed.description,
        requirementState: parsed.state,
        userRequest: capTurns(texts),
        coreGaps: recordedGaps,
        ...(structuredChoice ? { gapChoiceUsed: structuredChoice } : {}),
        deviceFeed: deviceContract ? { contract: deviceContract } : null,
        llmUsage: llmUsage(),
      })
  );
}

// --build: the plan kept by --plan, the creator's sheet, and the conversation
// as it stands - no model call before freeform.js.
async function buildFromPlan({ projectId, asJson, sheet }) {
  const planFile = planPath(projectId);
  let plan = null;
  try {
    plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  } catch {
    plan = null;
  }
  if (!plan || typeof plan.description !== 'string' || !plan.description.trim()) {
    throw new Error('No plan to build: the design conversation has not finished for this project');
  }
  const savedSession = sessionReadPath(projectId, 'freeform');
  const history = savedSession ? JSON.parse(fs.readFileSync(savedSession, 'utf8')) : [];
  const { state: gapState, corrupt } = coreGaps.readGapState(projectId);
  if (corrupt) throw new Error('Refusing to build: the confirmation state could not be read');
  turn = beginTurn(projectId, 'freeform');
  await buildAndReport({
    projectId,
    asJson,
    parsed: { description: plan.description, state: plan.state ?? null, note: null },
    gapState,
    texts: userTexts(history, null),
    deviceContract: plan.deviceContract ?? null,
    structuredChoice: null,
    sheet,
  });
}

async function buildAndReport({ projectId, asJson, parsed, gapState, texts, deviceContract, structuredChoice, sheet }) {
  // The gaps go into the DESCRIPTION so the build constructs exactly the
  // scope the user was told about (and a later modification finds it there),
  // and the last check before freeform.js: no open different_product gap.
  if (gapState.gaps.length > 0) parsed = { ...parsed, description: `${parsed.description}\n\n${coreGaps.descriptionSection(gapState.gaps)}` };
  coreGaps.assertBuildAllowed(gapState);
  coreGaps.writeGapState(projectId, gapState);
  const recordedGaps = gapState.gaps.map((g) => ({ ...g, confirmedByUser: coreGaps.isAcknowledged(gapState, g) }));

  await setProgress(projectId, '지금까지 얘기한 내용을 정리하고 있어요...');

  // The user's own messages go to the build verbatim (lib/user-request.js):
  // through a file in the state dir rather than argv (argv is visible to
  // every process on the host), removed once freeform.js has read it.
  const userRequest = capTurns(texts);
  if (userRequest.omittedTurns > 0) console.error(`  user request: ${userRequest.omittedTurns} earlier answer(s) left out (over ${USER_REQUEST_CAP_TEXT})`);
  const missing = missingLabels(texts[0] || '', `${userRequestSection(userRequest)}\n${parsed.description}`);
  if (missing.length > 0) console.error(`  WARNING: named labels missing from the build input: ${missing.join(', ')}`);
  const requestFile = path.join(path.dirname(sessionWritePath(projectId, 'freeform')), `freeform-${projectId}.request.json`);
  filesToRemove.push(requestFile);
  writeFileAtomic(requestFile, JSON.stringify(userRequest));
  // The creator's sheet (already validated) the same way: a file, not argv.
  const sheetFile = sheet ? path.join(path.dirname(requestFile), `freeform-${projectId}.sheet.json`) : null;
  if (sheetFile) {
    filesToRemove.push(sheetFile);
    writeFileAtomic(sheetFile, JSON.stringify(sheet));
  }

  let buildResult;
  let generateOk = true;
  try {
    // execFileSync with an argv array, not execSync with an interpolated shell
    // string: the description is model-written technical prose, so backticks
    // and $(...) show up in it both as an injection vector AND as ordinary
    // content that a shell would mangle. Going through argv means neither
    // happens.
    const feedArgs = deviceContract ? [`--device-feed=${JSON.stringify(deviceContract)}`] : [];
    // The sheet's look also goes through freeform.js's design hook
    // (lib/ui-kit.js uiDesignSection), which pins the kit's mood, scheme and
    // colour in the root layout; the free-text layout hint stays in the sheet
    // section of the prompt.
    const look = sheet?.look;
    const designArgs = look
      ? [`--ui-design=${JSON.stringify({ mood: look.mood, scheme: look.scheme === 'system' ? 'auto' : look.scheme, ...(look.primary ? { accent: look.primary } : {}) })}`]
      : [];
    const sheetArgs = sheetFile ? [`--sheet-file=${sheetFile}`, ...designArgs] : [];
    const output = execFileSync('node', ['freeform.js', projectId, parsed.description, ...feedArgs, `--user-request-file=${requestFile}`, ...sheetArgs, '--json'], {
      cwd: __dirname,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024 * 50,
      stdio: 'pipe',
    });
    if (!asJson) console.log(output);
    absorbChildUsage(output);
    const resultLine = output.split('\n').find((line) => line.startsWith('RESULT_JSON:'));
    buildResult = resultLine ? JSON.parse(resultLine.slice('RESULT_JSON:'.length)) : null;
    generationFinished = true;
  } catch (err) {
    generateOk = false;
    // stderr included: freeform.js reports its actual failure there (e.g.
    // "SCHEMA APPLY FAILED: Generated SQL rejected: ..."), and with stdout
    // alone the platform's error mapping matched on unrelated log text.
    absorbChildUsage(err.stdout);
    const output = `${err.stdout || ''}${err.stderr || ''}` || err.message || '';
    buildResult = { error: output.toString().slice(-2000) };
  } finally {
    fs.rmSync(requestFile, { force: true });
    if (sheetFile) fs.rmSync(sheetFile, { force: true });
  }

  // Only now is the conversation safe to discard. On failure it stays, so the
  // next message continues the same discovery conversation instead of
  // starting from nothing.
  if (generateOk) removeSession(projectId, 'freeform');
  // Either way the outcome stands: on failure the session is the pre-turn
  // one (this branch never wrote it), so the conversation continues.
  turn.finish();

  if (asJson) {
    console.log(
      'RESULT_JSON:' +
        JSON.stringify({
          type: 'freeform_discovery_complete',
          generateOk,
          appName: buildResult?.appName,
          // 'passed' / 'skipped: no browser' / ... from freeform.js.
          loadCheck: buildResult?.loadCheck,
          // Built from a sheet: the build's own note (the discovery's NOTE was
          // shown when the sheet was made).
          note: sheet ? withoutUndeliveredPromises(typeof buildResult?.note === 'string' ? buildResult.note : '') || BUILT_FROM_SHEET_NOTE : parsed.note,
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
          // The user's own messages (capped), the primary specification the
          // build received - for the platform to keep with the spec, so a
          // later modification honours them too.
          userRequest,
          // What the user was told the app will NOT do (lib/core-gaps.js), for
          // the platform to keep in the spec and show: a later modification and
          // a later "this is possible now" upgrade start from it.
          coreGaps: recordedGaps,
          ...(structuredChoice ? { gapChoiceUsed: structuredChoice } : {}),
          // The agreed device payload contract (lib/device-feed.js), or null:
          // the platform provisions the device and shows the guide from it.
          deviceFeed: deviceContract ? { contract: deviceContract } : null,
          // This turn's calls and the generation's (absorbed from freeform.js).
          llmUsage: llmUsage(),
        })
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
