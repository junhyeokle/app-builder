// Conversational discovery step for the EXPERIMENTAL freeform path.
//
// Why this exists: freeform.js used to take one message and build
// immediately, single-shot, with no conversation - the user explicitly
// objected to this ("상의도 없이 바로 만들었어") and to freeform.js
// hard-coding a mandatory login/signup flow it was never asked for. This
// script is the missing discovery conversation: it works out what a
// plain-language app idea implies (data storage, sharing, location,
// notifications, ...), and - in --plan mode, the platform's - gets the
// creator to a good design sheet quickly, deciding open points itself and
// showing them on the sheet as the AI's. What cannot be built is told in the
// conversation with a workaround offer (lib/core-gaps.js), never as a gate.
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
  paymentLeftOut,
  paymentLine,
  asReplyText,
  withPaymentStatement,
  normalisePaymentState,
  withoutUnaskedPayment,
} = require('./lib/payment-policy');
const { capTurns, userRequestSection, missingLabels, withoutUndeliveredPromises, USER_REQUEST_CAP } = require('./lib/user-request');
// A turn while the creator has a sheet: the model sees the sheet as it is now
// (the creator may have edited it) and either answers or changes it.
const planUpdateNote = (sheet) => `[system note, not from the user] The creator already has this 설계서 (design sheet) on their screen next to the chat - nothing is built until they press "이대로 만들기" on it. Their message follows this note. The sheet below holds what was already decided: answer from it and never contradict it or what you said earlier in this conversation.
- If the message is a question, a comment or anything that does not ask to change the app, ANSWER it in ===QUESTION=== mode from the sheet below (the sheet stays exactly as it is). Do not finalize for a question.
- If it asks to change the app (a feature, a screen, the name, the look, the login, who uses it or who sees what, ...), finalize again right away (===DESCRIPTION=== with the change folded in) - never ask whether to build. A new name for the app ("이름 ○○로 하자") is such a change.
- Exception: if the change asks for something that cannot be made yet, answer in ===QUESTION=== mode first - say so and offer the closest alternative (THINGS THAT CANNOT BE MADE YET); the parts that CAN be made wait for that answer too. When the message answers such an offer ("ㅇㅇ", "응 그렇게 해줘", "아니 빼줘"), finalize with the answer folded in.
THE SHEET NOW: ${JSON.stringify(sheetForModel(sheet))}`;
function sheetForModel(sheet) {
  const rest = { ...sheet };
  delete rest.changed;
  delete rest.version;
  return rest;
}
// Plan mode: clarifying questions before the first sheet (lib: the sheet is the review step).
const MAX_PLAN_QUESTIONS = 2;
const USER_REQUEST_CAP_TEXT =`${USER_REQUEST_CAP.toLocaleString('en')} characters`;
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

// How the conversation goes. Two modes, because what a finalize does differs:
// without --plan it starts the build at once; with --plan (the platform) it
// makes the design sheet (설계서), which IS the review step - so the plan-mode
// discovery gets to a sheet fast and decides open points itself, and the
// sheet shows every such decision as the AI's, changeable by the creator.
const PLAIN_REPLY_RULES = `- Write plain sentences in 해요체: no markdown headings or **bold**. Keep it short; when a reply covers several things, put a blank line between short paragraphs, and a short list with "- " at the start of each line is fine.
- Explain things in completely non-technical, plain language (no jargon like "DB", "서버", "웹소켓", "API", "state" - describe the real-world implication instead).
- Stay consistent with what you told the creator earlier in this conversation (your earlier replies above are exactly what they saw): never call something undecided that you already described, and never contradict an earlier answer unless the creator changed it.`;

const BUILD_CONVERSATION_RULES = `Critical conversational rules (this is what actually gets shown to the user, so it matters most):
- NEVER silently decide a high-relevance item on your own and NEVER info-dump multiple inferred needs at once.
- Pick the single most important or most uncertain HIGH-relevance item first - weighing both "how central is this to what they described" and "how likely a non-technical founder is to have never considered this" (location and abuse-prevention are classic examples people forget).
${PLAIN_REPLY_RULES}
- Ask ONE clear, concrete confirming question about it, and feel free to propose your own suggestion/opinion like a teammate would, not just a neutral question.
- Medium/low relevance items do NOT need to be asked about at all - default them to your best judgment (usually not_required unless the request clearly implies otherwise) and just mention the assumption candidly in the final note, framed like a teammate explaining a judgment call, not a disclaimer.
- Once every HIGH-relevance item has status "required"/"not_required" with source "user_explicit" or "user_confirmed" (i.e. nothing high-relevance is still "unknown" or an unconfirmed "likely"), do NOT finalize on that same turn yet - ask once, as a ===QUESTION===, whether you should go ahead and build it now (e.g. "지금까지 얘기한 걸로 꽤 괜찮은 앱이 나올 것 같은데, 더 추가하고 싶은 거 있으세요? 아니면 이걸로 만들어볼까요?"), the same way a teammate would check in before starting real work instead of silently starting. Only finalize (===DESCRIPTION===) on a LATER turn, once the user actually confirms ("응", "ㅇㅇ", "그렇게 해줘", etc.) - UNLESS the user has already unprompted signaled they're done at any point ("이제 만들어줘", "그냥 만들어", "진행해줘" or similar), in which case skip the check-in and finalize immediately, using your own best judgment for anything still open. Don't drag the check-in out either - one confirmation question is enough, not a second round of "really sure?".`;

const PLAN_CONVERSATION_RULES = `WHAT HAPPENS WHEN YOU FINALIZE: the platform turns your ===DESCRIPTION=== into a 설계서 (design sheet) and shows it on the screen next to this chat. The creator reads it there and changes whatever they like - features on or off, screens, the look, how people log in, whether several people use the app together and who can see what. NOTHING is built until they press "이대로 만들기" on the sheet. The sheet IS the review step: you never need to confirm items one by one, and you never ask whether to build. The sheet is a real document on their screen - never say it is not visible, that you cannot show it, or that it is only in your head.

Conversational rules (this is what actually gets shown to the user, so it matters most):
- Get the creator to their first sheet FAST. Finalize as soon as the idea is buildable - normally on your first reply, at the latest on your second. A short idea ("가계부 앱 만들고 싶어") is buildable: fill it out yourself.
- Before the first sheet, ask at most 2 clarifying questions in total, one per reply, and ONLY when the answer changes what kind of app this is (e.g. it is genuinely unclear whether several people use the same data together or each person uses it alone, and the idea means something different either way). Never ask about details the sheet lets them change (features, screens, colours, login method, wording, notifications, statistics, ...).
- Everything the creator did not state - high-relevance items included - you decide yourself with your best judgment: set its status ("required" / "not_required") with source "model_inferred", and write it in the DESCRIPTION marked "(AI default)". Never leave a high-relevance key "unknown" when you finalize. The sheet shows each of these as an AI decision the creator can change.
- When you do ask, ask ONE clear, concrete question and feel free to suggest an answer like a teammate would.
- A ===QUESTION=== reply makes no sheet: never say in it that you made, prepared or updated the 설계서 - only a finalize does.
${PLAIN_REPLY_RULES}
- If the user says "만들어", "그냥 만들어", "진행해줘" or similar, finalize right away.`;

const BUILD_NOTE_RULE = `start with a clear, explicit "starting now" signal in the same language as the conversation (e.g. "좋아요, 그럼 지금부터 앱을 만들어볼게요!") so the user knows building has actually begun - not just a vague summary. Then a sentence or two summarizing what you built together and candidly noting any default assumptions you made for lower-priority items. Mention payment ONLY if the user asked for payment and agreed to build without it - then say so plainly (e.g. "결제 기능은 아직 지원되지 않아서 빼고 만들었어요. 주문은 기록되지만 앱에서 돈을 받지는 않아요."); never mention it otherwise. Promise only what happens next here: the app is being built and will appear in the preview. Do not promise APK files, install instructions, store release, e-mails or anything else.`;

const PLAN_NOTE_RULE = `only when something the creator asked for will not be in the app as they asked (in-app payment, or an item of your ===GAPS=== block): one or two plain 해요체 sentences saying so and what the app does instead. Otherwise leave this block empty. Do not say the sheet is ready (the platform says that) and never say the app is being made or built. Your decisions belong in the DESCRIPTION (marked "(AI default)"), where the sheet shows them - not here.`;

function systemPrompt({ plan = false } = {}) {
  return `You help a non-developer creator get from an app idea to a good design sheet (설계서) quickly (no template, no fixed shape - whatever they describe is what gets built). Talk naturally and warmly in Korean 해요체 (or the creator's own language), like a helpful teammate - not a form, not an interview, not a customer-support bot.

${discoveryConstraints()}

Behind the scenes, work out what the creator's plain-language idea needs (they will not name these things themselves) and fill the gaps with good choices - within the platform limits above: an app you agree to here has to be built on exactly that, and nothing else.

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

Judge each item by how strongly the creator's own words imply it (e.g. "campus" strongly implies location); none of them comes first by default.

Every turn, you must silently assess ALL TWELVE keys above (not just the one you're asking about) and output them as a requirement_state JSON object. For each key:
- "status": one of "required" | "not_required" | "likely" | "unknown"
- "source": one of "user_explicit" (user said it directly), "user_confirmed" (you asked, they confirmed), "model_inferred" (your own inference, not yet confirmed)
- "relevance": "high" | "medium" | "low" - how much this actually matters for THIS app, not in general
- "reason": one short phrase for why

"payment" has its own "status" values instead: "not_required" (the app takes no money) | "requested" (the app involves taking money - it is built without in-app payment, and you say so in your reply, see PAYMENT above) | "not_available_acknowledged" (the same, after the creator said it is fine) | "unknown". You may finalize when payment is ${PAYMENT_FINAL_STATUSES.map((v) => `"${v}"`).join(' or ')} - never ask a question just about payment.

"device_feed" additionally carries a "contract" once you know what the device sends: {"fields": [{"name": "<key exactly as the device sends it>", "type": "number" | "integer" | "string" | "boolean" | "object" | "array", "meaning": "<what it means for the user, units / range>", "example": <optional example value>, "values": [<optional: the only words a string field takes>]}], "staleAfterSeconds": <optional whole number, at least 3: warn when no value has arrived for this long; omit for the default 15>}. You may finalize with device_feed "required" only when the user has confirmed that contract (source "user_confirmed" or "user_explicit").

A key can start as {"status": "unknown", "source": "model_inferred", "relevance": "low", "reason": "no indication yet"} and that is a perfectly fine, complete answer for something that plainly doesn't matter here (e.g. "offline_support" for an app that's obviously always-online). Do not force every key to be high relevance - most apps only have 2-4 genuinely high-relevance items; the rest should honestly be marked low relevance and left alone.

${coreGaps.GAP_PROMPT_RULE}

${plan ? PLAN_CONVERSATION_RULES : BUILD_CONVERSATION_RULES}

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
(d) If payment is "requested" or "not_available_acknowledged", include this exact line: "${PAYMENT_NOT_BUILT_LINE}", and describe any order flow as ending at "주문 접수" (order received, nothing paid in the app). The shop's own bank-transfer details and a "입금 확인" status the owner sets by hand may be described when the creator wants them; never a card form, a payment link or a "결제 완료" claiming the app took the money.
(e) If device_feed is "required", include a section starting with the line "Device feed:" that lists every field of the contract (name, type, meaning) and what the app does with each - colors, alerts, vibration, history kept on the phone, the staleness limit.>
===END===
===NOTE===
<${plan ? PLAN_NOTE_RULE : BUILD_NOTE_RULE}>
===END===

Never output anything outside these blocks.`;
}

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
// In plan mode only an item still "unknown" counts: the sheet shows every AI
// decision for the creator to change, so an unconfirmed guess is fine there.
function findUnresolvedHighRelevance(state, { plan = false } = {}) {
  const unresolved = [];
  for (const key of CAPABILITY_KEYS) {
    const entry = state[key];
    if (!entry) {
      unresolved.push({ key, reason: 'missing from state entirely' });
      continue;
    }
    if (entry.relevance !== 'high') continue;
    const confirmed = entry.source === 'user_explicit' || entry.source === 'user_confirmed';
    if (entry.status === 'unknown' || (!plan && entry.status === 'likely' && !confirmed)) {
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
// Set once in main(): --plan or not.
let SYSTEM_PROMPT = systemPrompt();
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

// A re-ask within one turn (a system nudge): the model answers again, and the
// history keeps only that answer - the creator never saw the reply it
// replaces, nor the nudge, so the next turn must not "remember" either.
async function sendNudge(model, history, nudge) {
  const text = await sendTurn(model, history, nudge);
  history.splice(history.length - 3, 2);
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
  // Options come AFTER the slug and the message. (--gap-choice=<id>, from the
  // former confirmation buttons, is ignored: nothing is gated any more.)
  const options = rawArgs.slice(2);
  const planMode = options.includes('--plan');
  const buildMode = options.includes('--build');
  SYSTEM_PROMPT = systemPrompt({ plan: planMode });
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

  // What cannot be made is said in the reply itself (and listed on the
  // sheet later): a question carries no separate warning block.
  function emitQuestion({ question, state }) {
    if (asJson) {
      console.log(
        'RESULT_JSON:' +
          JSON.stringify({
            type: 'question',
            question,
            state,
            llmUsage: llmUsage(),
          })
      );
    } else {
      console.log(`AI: ${question}`);
      console.log(`\n이 질문에 답하려면 다음과 같이 다시 실행해주세요:`);
      console.log(`  node freeform-analyze.js ${projectId} "<답변>"`);
    }
  }

  // What the creator was told cannot be made yet (lib/core-gaps.js): an
  // informational list, kept between turns, never a gate.
  const { state: gapState } = coreGaps.readGapState(projectId);
  const priorGaps = gapState.gaps;

  // A turn while the creator has a sheet: the model is told, for this call
  // only, what the sheet says now and to answer a question or fold a change
  // in; the stored history keeps the creator's own words.
  const updatingSheet = planMode && givenSheet !== null;
  let replyText = await sendTurn(model, updatedHistory, updatingSheet ? `${planUpdateNote(givenSheet)}\n\n${userMessage}` : userMessage);
  if (updatingSheet) updatedHistory[updatedHistory.length - 2] = { role: 'user', parts: [{ text: userMessage }] };
  let parsed = parseReply(replyText);

  // Plan mode, before the first sheet: at most 2 questions. A third one is
  // turned into a finalize (once); the payment / device / core-gap checks
  // below still ask what only the creator can decide.
  // A question offering a workaround for something new that cannot be made is
  // exempt: only the creator can say yes or no to it.
  const questionsAsked = savedHistory.filter((m) => m.role === 'model').length;
  const newGapOffered = turnGaps.list.some((g) => !priorGaps.some((k) => coreGaps.sameGap(k, g)));
  if (planMode && !givenSheet && parsed.type === 'question' && !newGapOffered && questionsAsked >= MAX_PLAN_QUESTIONS) {
    replyText = await sendNudge(
      model,
      updatedHistory,
      `[system note, not from the user] You have already asked ${questionsAsked} questions. Do not ask another: finalize now (===DESCRIPTION===), deciding everything still open yourself and marking it "(AI default)" - the creator changes anything they like on the 설계서. Keep your ===GAPS=== block exactly as in your last reply.`
    );
    parsed = parseReply(replyText);
  }

  // Device backstop for a QUESTION: a device app's reply must never ask for
  // the user's Firebase / server settings or steer the app onto their
  // backend. One nudge; if the reply still does, a fixed explanation and the
  // contract to confirm replace it (stored as the model's reply).
  if (parsed.type === 'question') {
    const problem = deviceBackendProblem(parsed, texts);
    if (problem) {
      replyText = await sendNudge(model, updatedHistory, `${deviceBackendNudge(problem)} Keep your ===GAPS=== block exactly as in your last reply.`);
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
    const unresolved = findUnresolvedHighRelevance(parsed.state, { plan: planMode });
    const payment = paymentProblems(parsed, texts);
    const device = deviceFeedProblems(parsed, texts);
    const extra = [...payment.hard, ...payment.soft, ...device.hard, ...device.soft];
    if (unresolved.length > 0 || extra.length > 0) {
      const issues = [];
      if (unresolved.length > 0) issues.push(`these high-relevance items are still ${planMode ? '"unknown"' : 'unresolved'}: ${JSON.stringify(unresolved)}`);
      for (const p of extra) issues.push(p);
      // Plan mode: an "unknown" item is decided by the model (the sheet shows
      // it); only an app that cannot be described without the answer goes
      // back to a question.
      const unknownPart = planMode && unresolved.length > 0
        ? ' Decide every "unknown" item yourself (status "required" or "not_required", source "model_inferred", marked "(AI default)" in the DESCRIPTION) and finalize again - go back to ===QUESTION=== for one only if the app genuinely cannot be described without the creator\'s answer.'
        : '';
      const nudge = planMode && extra.length === 0
        ? `[system note, not from the user] You tried to finalize, but ${issues.join('; ')}.${unknownPart} Keep your ===GAPS=== block exactly as in your last reply.`
        : `[system note, not from the user] You tried to finalize, but ${issues.join('; ')}.${unknownPart} If any of this still needs the user's decision, do not finalize yet - go back to ===QUESTION=== mode and ask about the single most important one next; otherwise finalize again with it corrected. Keep your ===GAPS=== block exactly as in your last reply.`;
      replyText = await sendNudge(model, updatedHistory, nudge);
      parsed = parseReply(replyText);
    }
  }

  // Payment is told, never asked (lib/payment-policy.js): a finalize gets the
  // payment statement when the app involves money. The device feed still
  // needs a usable, user-confirmed payload contract, so the user is asked for it.
  let deviceContract = null;
  if (parsed.type === 'finalize') {
    if (deviceFeedProblems(parsed, texts).hard.length > 0) {
      parsed = deviceFeedQuestion(parsed.state, texts);
      updatedHistory[updatedHistory.length - 1] = { role: 'model', parts: [{ text: asReplyText(parsed) }] };
    } else {
      parsed = withoutUnaskedPayment(withPaymentStatement(parsed, texts), texts);
      parsed = { ...parsed, note: withoutUndeliveredPromises(parsed.note) };
      ({ parsed, contract: deviceContract } = withDeviceFeed(parsed, texts));
    }
  }

  // What the creator was told cannot be made: merged into the kept list
  // (a reply that leaves the block out removes nothing).
  gapState.gaps = coreGaps.mergeGaps(gapState.gaps, turnGaps.list);

  if (parsed.type === 'question') {
    writeFileAtomic(sessionWritePath(projectId, 'freeform'), JSON.stringify(updatedHistory, null, 2));
    coreGaps.writeGapState(projectId, gapState);
    emitQuestion({ question: parsed.question, state: parsed.state });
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
      // Something not possible was reported or its answer changed this turn: the model's NOTE about it is passed on.
      gapNews: turnGaps.list.some((g) => !priorGaps.some((k) => coreGaps.sameGap(k, g) && k.whatYouGetInstead === g.whatYouGetInstead)),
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
  await buildAndReport({ projectId, asJson, parsed, gapState, texts, deviceContract, sheet: null });
}

// What the platform's chat shows after a plan turn (fixed words: nothing has
// been built, and the model's NOTE block announces a build).
const PLAN_NOTE = '이야기한 내용으로 설계서를 만들었어요. 설계서를 보고 고칠 곳은 바로 고친 뒤 "이대로 만들기"를 눌러 주세요. 누르기 전에는 아무것도 만들지 않아요.';
// A change asked for in the chat that left the sheet as it was.
const PLAN_UNCHANGED_NOTE = '설계서에서 바뀐 곳이 없어요. 어떤 부분을 어떻게 바꾸고 싶은지 조금 더 알려 주세요.';
// After a build from the sheet, when the build reported no note of its own.
const BUILT_FROM_SHEET_NOTE = '설계서대로 앱을 만들었어요. 미리보기에서 확인해 보세요.';
// An app that involves taking money: listed under "아직 안 되는 것" (the
// reply said it too; lib/payment-policy.js).
const PAYMENT_LIMIT = {
  feature: '앱 안에서 카드로 결제받기',
  whyMissing: '앱 안에서 돈을 받는 기능은 아직 지원하지 않아요',
  whatYouGetInstead: '주문은 앱으로 받고, 원하시면 가게 계좌 안내와 사장님이 직접 표시하는 "입금 확인"으로 대신해요',
  productChange: 'reduced',
  confirmedByUser: true,
};

/** A finalize reply as stored in the session: its NOTE block replaced by what the creator was shown. */
function withShownNote(replyText, shown) {
  const noteBlock = `===NOTE===\n${shown}\n===END===`;
  const closed = /===NOTE(?:===)?[\s\S]*?===END(?:===)?/;
  if (closed.test(replyText)) return replyText.replace(closed, () => noteBlock);
  const open = /===NOTE(?:===)?[\s\S]*$/;
  if (open.test(replyText)) return replyText.replace(open, () => noteBlock);
  return `${replyText.trimEnd()}\n${noteBlock}`;
}

/** The sheet from one chat-model call (a second one only when the first answer is unusable). */
async function writeSheet(model, moods, input, { onPhoneLogin = () => {} } = {}) {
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
      // What the AI added comes in ON; a storage pseudo-feature is dropped (lib/design-sheet.js).
      const { dropped } = designSheet.prepareModelSheet(raw, { previous: input.previousSheet });
      if (dropped.length > 0) console.error(`  design sheet: storage pseudo-feature(s) dropped: ${dropped.join(', ')}`);
      // Phone verification is not offered: sign-up without confirmation instead, said under the limits (makePlan).
      if (designSheet.phoneLoginToSimple(raw)) {
        console.error('  design sheet: phone login asked for, not supported -> simple');
        onPhoneLogin();
      }
      // Who uses the app and how people get in: always on a new sheet (the build follows both).
      designSheet.withSharingAndLogin(raw, { sharedAvailable: designSheet.sharedDataAvailable(), previous: input.previousSheet });
      const { sheet, errors, repairs, notices } = designSheet.validateSheet(raw, { moods });
      if (repairs.length > 0) console.error(`  design sheet repaired: ${repairs.join('; ')}`);
      if (sheet) {
        // 해요체 in code; what cannot be rewritten is asked once more, and
        // the second answer is kept with whatever was rewritten.
        const polished = designSheet.haeyoSheet(sheet);
        if (polished.rewritten > 0) console.error(`  design sheet: ${polished.rewritten} text(s) rewritten to 해요체`);
        if (polished.left.length === 0 || attempt === 2) {
          if (polished.left.length > 0) console.error(`  design sheet: not 해요체 and not rewritable: ${polished.left.join(' | ')}`);
          return { sheet: polished.sheet, notices };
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
async function makePlan({ projectId, asJson, model, moods, parsed, gapState, texts, deviceContract, previousSheet, latestMessage, history, gapNews = false }) {
  await setProgress(projectId, '설계서를 정리하고 있어요...');
  // Told in the conversation: informational, never blocking.
  const recordedGaps = gapState.gaps.map((g) => ({ ...g, confirmedByUser: true }));
  const limits = paymentLeftOut(parsed.state) ? [...recordedGaps, PAYMENT_LIMIT] : recordedGaps;
  // A phone login asked for earlier stays listed as not supported.
  let phoneLogin = (previousSheet?.limits ?? []).some((g) => g.feature === designSheet.PHONE_LOGIN_LIMIT.feature);
  const allLimits = () => (phoneLogin ? [...limits, designSheet.PHONE_LOGIN_LIMIT] : limits);

  const made = await writeSheet(
    model,
    moods,
    { texts, description: parsed.description, state: parsed.state, previousSheet, latestMessage, limits },
    { onPhoneLogin: () => { phoneLogin = true; } }
  );
  // Nothing lost from the previous sheet; nothing listed both as a feature and as not possible; no contradicting "answered" line.
  const written = designSheet.consistentSheet(designSheet.keepDroppedItems(previousSheet, made.sheet), allLimits());
  const changed = designSheet.changedRefs(previousSheet, written);
  const { sheet, errors } = designSheet.validateSheet({ ...written, limits: allLimits(), changed }, { moods });
  if (!sheet) throw new Error(`Design sheet could not be made: ${errors.join('; ')}`);

  // What the creator is told: a first sheet, what changed, or that nothing
  // did - with what the model said cannot be made as asked (its NOTE, empty
  // otherwise; the payment line only the first time) and anything the sheet
  // had to cut or replace.
  // The model's NOTE only says what will not be as asked; on an update it is
  // passed on only when that is news this turn (otherwise it repeats the
  // change note).
  const alreadyToldPayment = (previousSheet?.limits ?? []).some((g) => g.feature === PAYMENT_LIMIT.feature);
  const paymentNews = paymentLeftOut(parsed.state) && !alreadyToldPayment;
  let modelNote = typeof parsed.note === 'string' ? parsed.note.trim() : '';
  if (alreadyToldPayment) modelNote = modelNote.split(paymentLine(texts)).join('').trim();
  if (previousSheet && !gapNews && !paymentNews) modelNote = '';
  // A first-sheet NOTE that only announces the sheet repeats PLAN_NOTE.
  if (!previousSheet && /설계서/.test(modelNote) && !gapNews && !paymentNews) modelNote = '';
  const unchanged = previousSheet && changed.length === 0;
  const parts = !previousSheet
    ? [modelNote, PLAN_NOTE]
    : unchanged
      ? [modelNote || PLAN_UNCHANGED_NOTE]
      : [designSheet.changeNote(previousSheet, sheet, changed), modelNote];
  const note = [...parts, ...made.notices].filter(Boolean).join('\n\n');
  // The session keeps what the creator saw: the model's own NOTE never
  // reached them (and must not be "remembered" as said).
  history[history.length - 1] = { role: 'model', parts: [{ text: withShownNote(history[history.length - 1]?.parts?.[0]?.text ?? '', note) }] };

  // Nothing changed: the sheet (and the plan it was made from) stay as they
  // are, and the turn is an answer, not a new sheet.
  if (!unchanged) writeFileAtomic(planPath(projectId), JSON.stringify({ version: 1, description: parsed.description, state: parsed.state, deviceContract }, null, 2));
  writeFileAtomic(sessionWritePath(projectId, 'freeform'), JSON.stringify(history, null, 2));
  coreGaps.writeGapState(projectId, gapState);
  turn.finish();

  if (unchanged) {
    if (!asJson) {
      console.log(`AI: ${note}`);
      return;
    }
    console.log('RESULT_JSON:' + JSON.stringify({ type: 'question', question: note, state: parsed.state, llmUsage: llmUsage() }));
    return;
  }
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
  // The list of what cannot be made is informational: unreadable, it is empty.
  const { state: gapState } = coreGaps.readGapState(projectId);
  turn = beginTurn(projectId, 'freeform');
  await buildAndReport({
    projectId,
    asJson,
    parsed: { description: plan.description, state: plan.state ?? null, note: null },
    gapState,
    texts: userTexts(history, null),
    deviceContract: plan.deviceContract ?? null,
    sheet,
  });
}

async function buildAndReport({ projectId, asJson, parsed, gapState, texts, deviceContract, sheet }) {
  // The gaps go into the DESCRIPTION so the build constructs exactly the
  // scope the user was told about (and a later modification finds it there).
  if (gapState.gaps.length > 0) parsed = { ...parsed, description: `${parsed.description}\n\n${coreGaps.descriptionSection(gapState.gaps)}` };
  coreGaps.writeGapState(projectId, gapState);
  const recordedGaps = gapState.gaps.map((g) => ({ ...g, confirmedByUser: true }));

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
      ? [`--ui-design=${JSON.stringify({ mood: look.mood, scheme: look.scheme === 'system' ? 'auto' : look.scheme, ...(look.primary ? { accent: look.primary } : {}), ...(look.colors ? { colors: look.colors } : {}) })}`]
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
