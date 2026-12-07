// Core gaps: a missing platform capability that changes WHAT KIND of product
// the user gets, told to them plainly BEFORE the build - and enforced in code.
//
// Why: in the heavy test (docs/research/heavy-test-2026-12-06/) a café request
// ("customers order from their own phones, the owner sees the orders") became a
// one-device kiosk, a marketplace became a personal item list, a study planner
// lost its study groups. One platform limit caused all three (accounts cannot
// see each other's data yet). The limit WAS mentioned in the discovery step's
// message, but as one bullet among others, and a generic "응, 만들어줘" accepted
// it. The user then opened an app that was not what they had asked for.
//
// What this file holds (pure functions plus the small state file; no model
// calls):
//   - the prompt text that makes the model report `coreGaps` and, while a
//     confirmation is open, a `gapDecision` (GAP_PROMPT_RULE)
//   - reading and validating those reports (readGaps, readDecision)
//   - the confirmation question in fixed words
//   - the state kept between turns (sessions/freeform-<slug>.gaps.json, next to
//     the conversation; lib/state-paths.js) and the rule the generator enforces
//     before it hands over to freeform.js (assertBuildAllowed)
//
// A gap is { capability, feature, whyMissing, whatYouGetInstead, productChange }:
//   capability         id from lib/capabilities.js GAP_CAPABILITIES: WHAT is missing.
//                      A gap is identified by it (never by wording), and the
//                      user's choice is remembered per capability.
//   feature            what the user wanted, in their words
//   whyMissing         one plain sentence, no jargon
//   whatYouGetInstead  ONE complete sentence: what the app will be instead
//   productChange      'different_product' - the request's CENTRAL purpose
//                      depends on the capability, so the app that can be built
//                      is another kind of app than the one asked for; the build
//                      does not start until the user chose.
//                      'reduced' - one feature of an otherwise right app is
//                      missing; listed, the build goes on.
//
// What counts as the user's consent (the decision must never be guessed from
// free text by this code): the platform's choice BUTTONS send a structured
// choice id (`--gap-choice=`); for typed text the MODEL classifies the reply in
// its own structured `gapDecision`, and anything but an explicit 'reduced' is
// not approval. Gaps are sticky: an unconfirmed different_product gap is
// cleared only by a decision, never because a later reply forgot it.
const fs = require('fs');
const { gapStateReadPath, gapStateWritePath, writeFileAtomic } = require('./state-paths');
const { GAP_CAPABILITIES, UNAVAILABLE_STATE_GAPS } = require('./capabilities');

const MAX_GAPS = 4;
const MAX_FIELD = 300;
const CAPABILITY_IDS = GAP_CAPABILITIES.map((c) => c.id);
const DECISIONS = ['reduced', 'wait', 'change', 'unclear'];
// The ids a button can send.
const CHOICE_IDS = ['reduced', 'wait', 'change'];

// --- the prompt -------------------------------------------------------------

const GAP_PROMPT_RULE = `CORE GAPS - the one thing that must never be buried in a friendly paragraph. Every reply carries a ===GAPS=== block (a JSON array, [] when there is nothing to report). List a capability ONLY when this request depends on it AND the platform limits above make it impossible (sharing data between different people's accounts, anything live between people, anything that must happen while the app is closed, notifications sent by a server or by other people, uploading photos/files, ...). Payment has its own rules above - never list it here. Do not list things the user did not ask for.
Each item: {"capability": "<id>", "feature": "<what the user wanted, in their words>", "whyMissing": "<one plain sentence, e.g. 앱마다 계정이 따로라서 다른 사람이 넣은 정보를 볼 수 없어요>", "whatYouGetInstead": "<ONE complete sentence saying what the app will be instead>", "productChange": "different_product" | "reduced"}.
"capability" is exactly one of these ids - ONE item per id (put several features of the same kind into one item):
${GAP_CAPABILITIES.map((c) => `- ${c.id}: ${c.meaning}`).join('\n')}
Classify productChange by the user's OWN words - who uses the app and who sees whose data:
- "different_product": the request's central purpose needs the missing capability, so what can be built is another kind of app. Examples: customers ordering from their OWN phones for an owner to see (what exists is a one-device order app at the counter); many people buying from and selling to each other (what exists is a personal list); a study planner whose point is the group sharing progress (what exists is a personal planner). whatYouGetInstead must then say it as "<what they asked for>가 아니라, <what they get>이 됩니다" - in the user's language, no jargon.
- "reduced": the app is still the right app and one feature is missing (a leaderboard in a single-player game, a push alert in a planner). whatYouGetInstead says what they get in its place.
Plain words only: never "RLS", "서버", "백엔드", "DB", "API". Keep the block unchanged from one reply to the next unless the user's decisions change it (the platform remembers what the user already confirmed). When a gap is "different_product" do not ask the user about it yourself and do not soften it: the platform asks that confirmation in fixed words, separately. Do not mention an impossibility in your own message that is not in this block.
CONFIRMATION TURNS: when your previous message is the platform's confirmation (it states what the app will and will not be and asks 어떻게 할까요?), every reply of yours ALSO carries ===GAPDECISION=== with exactly one word, judged from the user's latest message only:
- reduced: ONLY if the user plainly chooses to build the app as the confirmation describes (e.g. "줄어든 버전으로 만들어 주세요", "그 매장 기기용 앱으로 만들어 줘"). A bare "응" / "네" / "만들어줘", a question, a request to explain, or any hesitation is NOT reduced.
- wait: they would rather wait until it is possible / not build now.
- change: they change or replace the idea (they describe a different or modified app).
- unclear: anything else. If they asked a question about the confirmation, ANSWER it in ===QUESTION=== in plain words (what the missing part is, what the app would be, what they can do); the platform shows the choices again. Never finalize while the decision is not "reduced".`;

// For the freeform-modify.js prompt: a change that needs a capability the
// platform does not have must be said, not half-built.
const GAP_MODIFY_RULE = `CORE GAP CHECK - set "coreGap" in your answer (null when none): when the request depends on a capability the platform cannot provide (sharing data between different people's accounts, anything live between people, work while the app is closed, notifications sent by a server or by other people, uploading photos/files) set it to {"capability": one of ${CAPABILITY_IDS.join(' | ')}, "evidence": "<the exact words of THIS request that need it, copied from it>", "feature": "<what they asked for, in their words>", "whyMissing": "<one plain sentence>", "whatYouGetInstead": "<ONE sentence: what the app can do instead>", "productChange": "different_product" (the central point of the request needs it: it would be another kind of app) | "reduced" (one part is missing, the rest can be done)}. The field is REQUIRED (null when the request needs nothing of the kind - an edit unrelated to a missing capability, such as a colour or wording change, is null). A "different_product" change is declined by the platform, so do not build a silent partial version of it. Plain words, no jargon.`;

// --- reading what the model reported ------------------------------------------

const GAPS_BLOCK = /===GAPS(?:===)?([\s\S]*?)===END(?:===)?/;
const DECISION_BLOCK = /===GAPDECISION(?:===)?([\s\S]*?)===END(?:===)?/;

const clip = (s) => String(s).trim().slice(0, MAX_FIELD);
const isText = (v) => typeof v === 'string' && v.trim().length > 0;

/** A valid gap, or null. An unknown/missing productChange counts as 'different_product': the model flagged a gap, and not knowing how bad it is, the user is asked (honest) rather than not told. An unknown capability is 'other'. */
function cleanGap(raw) {
  if (!raw || typeof raw !== 'object' || !isText(raw.feature) || !isText(raw.whyMissing) || !isText(raw.whatYouGetInstead)) return null;
  return {
    capability: CAPABILITY_IDS.includes(raw.capability) ? raw.capability : 'other',
    feature: clip(raw.feature),
    whyMissing: clip(raw.whyMissing),
    whatYouGetInstead: clip(raw.whatYouGetInstead),
    productChange: raw.productChange === 'reduced' ? 'reduced' : 'different_product',
  };
}

/**
 * The model's ===GAPS=== block: { status, gaps }.
 *   'ok'        a JSON array (possibly empty); gaps = its valid items (at most MAX_GAPS)
 *   'missing'   no block at all
 *   'malformed' not JSON / not an array / a non-empty array without one valid item
 */
function readGaps(text) {
  const m = String(text).match(GAPS_BLOCK);
  if (!m) return { status: 'missing', gaps: [] };
  const body = m[1].trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { status: 'malformed', gaps: [] };
  }
  if (!Array.isArray(parsed)) return { status: 'malformed', gaps: [] };
  const gaps = mergeGaps([], parsed.map(cleanGap).filter(Boolean));
  if (parsed.length > 0 && gaps.length === 0) return { status: 'malformed', gaps: [] };
  return { status: 'ok', gaps };
}

/** The model's own judgement of the user's reply to a confirmation: one of DECISIONS; anything missing or odd is 'unclear'. */
function readDecision(text) {
  const m = String(text).match(DECISION_BLOCK);
  const word = m ? m[1].trim().toLowerCase().replace(/^["'`]+|["'`.]+$/g, '') : '';
  return DECISIONS.includes(word) ? word : 'unclear';
}

/** A structured choice id (what a button sends), or null. */
function choiceId(raw) {
  return CHOICE_IDS.includes(raw) ? raw : null;
}

/**
 * Evidence from the discovery STATE, for when the model's gap report is
 * unusable twice: a capability the platform does not have that the state
 * marks required and highly relevant (lib/capabilities.js
 * UNAVAILABLE_STATE_GAPS). Structured, never prose. Each is a
 * different_product gap: asked about, not guessed away.
 */
function stateEvidenceGaps(state) {
  if (!state || typeof state !== 'object') return [];
  const deviceApp = state.device_feed?.status === 'required';
  const out = [];
  for (const [key, gap] of Object.entries(UNAVAILABLE_STATE_GAPS)) {
    if (key === 'realtime' && deviceApp) continue;
    const e = state[key];
    if (e && e.status === 'required' && e.relevance === 'high') out.push({ ...gap, productChange: 'different_product' });
  }
  return out;
}

// --- identity of a gap ------------------------------------------------------------

const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/**
 * What identifies a gap: its capability id (one gap per capability, so a
 * reworded gap is the same gap and a new capability is a new one). Only
 * 'other' falls back to the feature text, and a text that normalises to
 * nothing never matches anything.
 */
function gapKey(g) {
  if (g.capability !== 'other') return g.capability;
  const f = norm(g.feature);
  return f ? `other:${f}` : `other#${Math.random()}`;
}
const sameGap = (a, b) => gapKey(a) === gapKey(b);

/**
 * `known` plus `fresh`: the same capability -> the fresh wording replaces, but
 * severity only ratchets UP (a later "reduced" never lowers a stored
 * different_product: only the user's decision does). Nothing is removed by a
 * report. Over MAX_GAPS the oldest REDUCED gaps go first; different_product
 * gaps are never evicted (the list may then exceed MAX_GAPS).
 */
function mergeGaps(known, fresh) {
  const out = [...known];
  for (const g of fresh) {
    const i = out.findIndex((k) => sameGap(k, g));
    if (i < 0) out.push(g);
    else if (!(out[i].productChange === 'different_product' && g.productChange === 'reduced')) out[i] = g;
  }
  while (out.length > MAX_GAPS) {
    const r = out.findIndex((g) => g.productChange === 'reduced');
    if (r < 0) break;
    out.splice(r, 1);
  }
  return out;
}

// --- state ---------------------------------------------------------------------

// { version, gaps, acknowledged, pending }
//   gaps          every gap reported so far, STICKY: only a decision removes one
//   acknowledged  different_product gaps the user chose to build the reduced version of (per capability)
//   pending       null, or the open confirmation: { asks, notApproved, gaps, state }
//                 (state: the last requirement state, kept so a code-written
//                 reply can be stored as a model reply)
const emptyState = () => ({ version: 1, gaps: [], acknowledged: [], pending: null });

const validGapList = (list) => Array.isArray(list) && list.every((g) => cleanGap(g) !== null);

/**
 * { state, corrupt }. No file = an empty state. A file that cannot be read or
 * whose shape is wrong is CORRUPT: the state comes back empty but flagged, and
 * the caller must then re-establish the gaps (a model re-check) instead of
 * treating "nothing remembered" as "nothing open" - never a crash, never open.
 */
function readGapState(slug) {
  const file = gapStateReadPath(slug);
  if (!file) return { state: emptyState(), corrupt: false };
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!s || typeof s !== 'object' || !validGapList(s.gaps) || !validGapList(s.acknowledged)) throw new Error('bad gap lists');
    let pending = null;
    if (s.pending !== null && s.pending !== undefined) {
      const p = s.pending;
      if (typeof p !== 'object' || !Number.isInteger(p.asks) || !validGapList(p.gaps) || (p.state !== null && p.state !== undefined && typeof p.state !== 'object')) {
        throw new Error('bad pending');
      }
      pending = { asks: p.asks, notApproved: p.notApproved === true, gaps: p.gaps.map(cleanGap), state: p.state ?? null };
    }
    return { state: { version: 1, gaps: s.gaps.map(cleanGap), acknowledged: s.acknowledged.map(cleanGap), pending }, corrupt: false };
  } catch (err) {
    console.error(`  core-gap state unreadable (${err.message}): the gaps are being re-checked`);
    return { state: emptyState(), corrupt: true };
  }
}

// Nothing to remember -> no file (a conversation without gaps leaves no trace).
function writeGapState(slug, state) {
  if (state.gaps.length === 0 && state.acknowledged.length === 0 && !state.pending) {
    fs.rmSync(gapStateWritePath(slug), { force: true });
    return;
  }
  writeFileAtomic(gapStateWritePath(slug), JSON.stringify(state, null, 2));
}

const isAcknowledged = (state, gap) => state.acknowledged.some((a) => sameGap(a, gap));

/** The different_product gaps among `gaps` that the user has not chosen about yet. */
function unacknowledgedDifferentProduct(state, gaps = state.gaps) {
  return gaps.filter((g) => g.productChange === 'different_product' && !isAcknowledged(state, g));
}

/** The user chose to build the reduced version: every open different_product gap in front of them is acknowledged. */
function acknowledge(state, gaps) {
  for (const g of gaps) if (g.productChange === 'different_product' && !isAcknowledged(state, g)) state.acknowledged.push(g);
}

/** The hand-over to freeform.js calls this last: the build never starts on an open different_product gap. */
function assertBuildAllowed(state) {
  const open = unacknowledgedDifferentProduct(state);
  if (open.length > 0 || state.pending) {
    throw new Error(`Refusing to build: the user has not chosen how to go on about: ${open.map((g) => g.feature).join('; ') || '(an open confirmation)'}`);
  }
}

// --- what the user is told ----------------------------------------------------------

const hasHangul = (texts) => texts.some((t) => /[가-힣]/.test(t));

const CHOICES_KO = {
  reduced: { id: 'reduced', label: '줄어든 버전으로 만들기', reply: '줄어든 버전으로 만들어 주세요' },
  wait: { id: 'wait', label: '가능해질 때까지 기다리기', reply: '이 기능이 가능해질 때까지 기다릴게요' },
  change: { id: 'change', label: '아이디어 바꾸기', reply: '아이디어를 바꿔 볼게요' },
};
const CHOICES_EN = {
  reduced: { id: 'reduced', label: 'Build the reduced version', reply: 'Build the reduced version' },
  wait: { id: 'wait', label: 'Wait until it is possible', reply: 'I will wait until this is possible' },
  change: { id: 'change', label: 'Change the idea', reply: 'I want to change the idea' },
};

/** The three buttons, in the user's language. A button sends its `reply` as the message and its `id` as the structured choice. */
function gapChoices(texts) {
  const set = hasHangul(texts) ? CHOICES_KO : CHOICES_EN;
  return [set.reduced, set.wait, set.change];
}

const endSentence = (s) => (/[.!?。]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/** The fixed confirmation (or its repeat), in the user's language. */
function confirmationText(gaps, texts, { asks = 1 } = {}) {
  const dp = gaps.filter((g) => g.productChange === 'different_product');
  const what = dp.slice(0, 2).map((g) => endSentence(g.whatYouGetInstead)).join(' ');
  if (hasHangul(texts)) {
    if (asks > 1) return `아직 어떻게 할지 분명하게 듣지 못했어요. ${what}\n아래 세 가지 중 하나를 골라 주세요.`;
    return `이대로 만들면 말씀하신 것과 다른 종류의 앱이 돼요. ${what}\n어떻게 할까요?`;
  }
  if (asks > 1) return `I still have not heard a clear choice. ${what}\nPlease pick one of the three below.`;
  return `Built as things stand, this would be a different kind of app than the one you described. ${what}\nWhat would you like to do?`;
}

/** Said after the second answer that chose nothing: still not building. */
function notApprovedLine(texts) {
  return hasHangul(texts)
    ? '선택해 주시기 전에는 앱을 만들지 않아요. 새 아이디어를 바로 적어 주셔도 돼요.'
    : 'I will not build the app until you choose. You can also just type a new idea.';
}

function waitingText(texts) {
  return hasHangul(texts)
    ? '알겠어요. 지금은 만들지 않을게요. 이 기능이 가능해지면 이 대화에서 이어서 만들 수 있어요. 마음이 바뀌면 아래에서 골라 주세요.'
    : 'Understood, I will not build it now. Once this becomes possible you can continue here. If you change your mind, pick below.';
}

/** The reply text a code-written question would have had, for the stored conversation (same blocks the model writes). */
function asReplyTextWithGaps({ state, question, gaps }) {
  return `===STATE===\n${JSON.stringify(state ?? {})}\n===END===\n===GAPS===\n${JSON.stringify(gaps)}\n===END===\n===QUESTION===\n${question}\n===END===`;
}

/** The section appended to the DESCRIPTION: the build must construct exactly the reduced scope. */
function descriptionSection(gaps) {
  if (gaps.length === 0) return '';
  const lines = gaps.map((g) => {
    const how = g.productChange === 'different_product' ? 'different product - the user confirmed they want this reduced version' : 'reduced';
    return `- ${g.feature} [${how}]: ${g.whatYouGetInstead} (missing because: ${g.whyMissing})`;
  });
  return `Core gaps (the user was told about each of these before the build). Build exactly what is described after the colon. Do not fake the missing capability: no placeholder screens, no pretend data, no button that does nothing; where the user would look for it, the app says plainly that it is not available yet.\n${lines.join('\n')}`;
}

const squash = (t) => String(t).toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The gap of a modification answer, or null. It counts only when the model
 * quotes the words of the request that need it (copied from it) - a gap the
 * request does not actually name, e.g. one flagged because the app's
 * description mentions it, is ignored, so an unrelated edit proceeds.
 * Returns undefined when the field is absent altogether (ask once more).
 */
function modifyGapOf(raw, requestText) {
  if (raw === undefined) return undefined;
  const gap = cleanGap(raw);
  if (!gap || !isText(raw.evidence)) return null;
  if (quotedIn(raw.evidence, requestText)) return gap;
  // A product-changing flag whose quote cannot be found is not dropped in
  // silence: undefined makes the caller ask once more for the field.
  return gap.productChange === 'different_product' ? undefined : null;
}

// Is `quote` taken from `text`? Spacing and punctuation are ignored, and a
// quote shortened with an ellipsis ("손님이 ... 추가해줘") counts when its
// pieces appear in the same order. Each piece needs two characters or more.
function quotedIn(quote, text) {
  const bare = (v) => String(v).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  const pieces = String(quote).split(/\.{2,}|…+/).map(bare).filter((piece) => piece.length >= 2);
  if (pieces.length === 0) return false;
  const hay = bare(text);
  let from = 0;
  for (const piece of pieces) {
    const at = hay.indexOf(piece, from);
    if (at === -1) return false;
    from = at + piece.length;
  }
  return true;
}

/** The plain refusal of a modification whose central point needs a missing capability. */
function modifyDeclineText(gap, requestText) {
  return /[가-힣]/.test(requestText)
    ? `${gap.feature}은(는) 아직 넣을 수 없어요. ${endSentence(gap.whyMissing)} ${endSentence(gap.whatYouGetInstead)} 그래서 이번 수정은 적용하지 않았어요.`
    : `${gap.feature} cannot be added yet. ${endSentence(gap.whyMissing)} ${endSentence(gap.whatYouGetInstead)} So this change was not applied.`;
}

// Asked once when the gap report was missing or unusable: only the block.
const RECHECK_PROMPT =
  "[system note, not from the user] Your last reply had no usable ===GAPS=== block (or the platform needs it checked again). Answer with ONLY a ===GAPS=== ... ===END=== block for the WHOLE conversation so far - every capability the request depends on that the platform cannot provide, in the format above, or [] if there is none. Nothing else.";

module.exports = {
  GAP_PROMPT_RULE,
  GAP_MODIFY_RULE,
  RECHECK_PROMPT,
  cleanGap,
  readGaps,
  readDecision,
  choiceId,
  stateEvidenceGaps,
  mergeGaps,
  sameGap,
  emptyState,
  readGapState,
  writeGapState,
  isAcknowledged,
  acknowledge,
  unacknowledgedDifferentProduct,
  assertBuildAllowed,
  gapChoices,
  confirmationText,
  notApprovedLine,
  waitingText,
  asReplyTextWithGaps,
  descriptionSection,
  modifyDeclineText,
  modifyGapOf,
};
