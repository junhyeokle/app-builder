// Things the creator asked for that the platform cannot make yet ("아직 안 되는
// 것"), handled in the conversation - never as a gate.
//
// Owner decision 2026-12-11: what cannot be built does not go on the design
// sheet in the first place. When the creator asks for it, the chat reply says
// plainly that it cannot be made yet and, when there is one, offers the
// closest workaround ("실시간 대신 몇 초마다 새로 불러오는 방식으로 할까요?").
// A typed yes approves it - the workaround then goes on the sheet as an
// ordinary feature; a no leaves it out. The sheet keeps only a short
// informational list of what was asked for and told, and it never blocks
// "이대로 만들기". (Before this, a "different product" gap stopped the build
// until a button was pressed; typed consent was ignored by design. That gate
// is gone, together with its buttons, fixed texts and pending state.)
//
// What this file holds (pure functions plus the small state file; no model
// calls):
//   - the prompt text that makes the discovery model report what it told the
//     creator (GAP_PROMPT_RULE) and the modification model's check (GAP_MODIFY_RULE)
//   - reading those reports (readGaps, modifyGapOf)
//   - the list kept between turns (sessions/freeform-<slug>.gaps.json, next to
//     the conversation; lib/state-paths.js)
//
// A gap is { capability, feature, whyMissing, whatYouGetInstead, productChange }:
//   capability         id from lib/capabilities.js GAP_CAPABILITIES: WHAT is missing.
//                      A gap is identified by it (never by wording).
//   feature            what the creator asked for, in their words
//   whyMissing         one plain sentence, no jargon
//   whatYouGetInstead  one sentence: the workaround they approved, or that it is left out
//   productChange      always 'reduced' in discovery (kept for the stored
//                      shape); in a modification, 'different_product' means the
//                      request's whole point needs it, so nothing is changed and
//                      the reply explains and offers the workaround instead.
const fs = require('fs');
const { gapStateReadPath, gapStateWritePath, writeFileAtomic } = require('./state-paths');
const { GAP_CAPABILITIES } = require('./capabilities');

const MAX_GAPS = 6;
const MAX_FIELD = 300;
const CAPABILITY_IDS = GAP_CAPABILITIES.map((c) => c.id);

// --- the prompt -------------------------------------------------------------

const GAP_PROMPT_RULE = `THINGS THAT CANNOT BE MADE YET. Every reply carries a ===GAPS=== block (a JSON array, [] when there is nothing to report).
List an item ONLY when the creator explicitly asked for it in their own words AND the platform limits above make it impossible. Never list something you only inferred, something nobody asked for, or something that IS possible (with shared data, chat between users and updates that show up within a few seconds are possible; calling a public web service that needs no key - weather, exchange rates, public data - is possible). Payment has its own rules above - never list it here.
How to handle it in the conversation:
- In your reply say plainly (해요체, no jargon) that it cannot be made yet, and offer the closest thing that IS possible as a question - e.g. "실시간으로 바로 바뀌는 건 아직 안 돼요. 대신 몇 초마다 새로 불러오는 방식으로 할까요?", "토익 기출 전체를 넣을 수는 없어요. 대신 자주 나오는 단어 100개를 미리 넣어 둘까요?". On the turn you first tell them, answer with ===QUESTION=== (do not finalize yet) so they can say yes or no.
- Their typed answer decides: a yes ("응", "ㅇㅇ", "네", "그렇게 해줘", "좋아") approves the workaround - finalize with it written into the DESCRIPTION as an ordinary feature; a no leaves it out. If there is no workaround at all, just say so and carry on (you may finalize the rest on the same turn).
- Never put the impossible thing itself into the DESCRIPTION as something to build, and never let the design sheet promise it.
Each item: {"capability": "<id>", "feature": "<what they asked for, in their words>", "whyMissing": "<one plain 해요체 sentence>", "whatYouGetInstead": "<one 해요체 sentence: the workaround you offered or they approved, or '이 부분은 빼고 만들어요'>"}.
"capability" is exactly one of these ids - ONE item per id:
${GAP_CAPABILITIES.map((c) => `- ${c.id}: ${c.meaning}`).join('\n')}
Keep the block the same from one reply to the next except to update "whatYouGetInstead" after their answer. Plain words only: never "RLS", "서버", "백엔드", "DB", "API".`;

// For the freeform-modify.js prompt: a change that needs something the
// platform does not have is explained with a workaround, not half-built.
const GAP_MODIFY_RULE = `CORE GAP CHECK - set "coreGap" in your answer (null when none): when the request depends on something the platform cannot provide (the limits above: work while the app is closed, notifications sent by a server or by other people, uploading photos/files, a service that needs a secret key, ${process.env.APP_BUILDER_SHARED_DATA === 'on' ? "sharing beyond what this app's data rules allow" : "sharing data between different people's accounts, anything live between people"}) set it to {"capability": one of ${CAPABILITY_IDS.join(' | ')}, "evidence": "<the exact words of THIS request that need it, copied from it>", "feature": "<what they asked for, in their words>", "whyMissing": "<one plain 해요체 sentence>", "whatYouGetInstead": "<one 해요체 sentence: the closest thing that IS possible, offered as the alternative>", "productChange": "different_product" (the whole point of the request needs it: change nothing, the platform explains and offers the alternative) | "reduced" (one part is impossible: make the rest, and say in the NOTE what was not possible and what you did instead)}. The field is REQUIRED (null when the request needs nothing of the kind - an edit such as a colour or wording change is null). Never build a silent partial version. Plain words, no jargon.`;

// --- reading what the model reported ------------------------------------------

const GAPS_BLOCK = /===GAPS(?:===)?([\s\S]*?)===END(?:===)?/;

const clip = (s) => String(s).trim().slice(0, MAX_FIELD);
const isText = (v) => typeof v === 'string' && v.trim().length > 0;

/** A valid gap, or null. An unknown capability is 'other'; productChange is 'different_product' only when said so (modifications), otherwise 'reduced'. */
function cleanGap(raw) {
  if (!raw || typeof raw !== 'object' || !isText(raw.feature) || !isText(raw.whyMissing) || !isText(raw.whatYouGetInstead)) return null;
  return {
    capability: CAPABILITY_IDS.includes(raw.capability) ? raw.capability : 'other',
    feature: clip(raw.feature),
    whyMissing: clip(raw.whyMissing),
    whatYouGetInstead: clip(raw.whatYouGetInstead),
    productChange: raw.productChange === 'different_product' ? 'different_product' : 'reduced',
  };
}

/**
 * The model's ===GAPS=== block: { status, gaps }.
 *   'ok'        a JSON array (possibly empty); gaps = its valid items, all 'reduced' (discovery never gates)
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
  const valid = parsed.map(cleanGap).filter(Boolean).map((g) => ({ ...g, productChange: 'reduced' }));
  const gaps = mergeGaps([], valid);
  if (parsed.length > 0 && gaps.length === 0) return { status: 'malformed', gaps: [] };
  return { status: 'ok', gaps };
}

// --- identity of a gap ------------------------------------------------------------

const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/**
 * What identifies a gap: its capability id (one gap per capability, so a
 * reworded gap is the same gap). Only 'other' falls back to the feature
 * text, and a text that normalises to nothing never matches anything.
 */
function gapKey(g) {
  if (g.capability !== 'other') return g.capability;
  const f = norm(g.feature);
  return f ? `other:${f}` : `other#${Math.random()}`;
}
const sameGap = (a, b) => gapKey(a) === gapKey(b);

/**
 * `known` plus `fresh`: the same capability -> the fresh wording replaces (the
 * creator's answer updates what they get instead). Nothing is removed by a
 * report that leaves a gap out. Over MAX_GAPS the oldest go first.
 */
function mergeGaps(known, fresh) {
  const out = [...known];
  for (const g of fresh) {
    const i = out.findIndex((k) => sameGap(k, g));
    if (i < 0) out.push(g);
    else out[i] = g;
  }
  return out.slice(-MAX_GAPS);
}

// --- state ---------------------------------------------------------------------

// { version, gaps }: every gap told so far. Older files (with acknowledged /
// pending from the former confirmation gate) are read for their gaps only.
const emptyState = () => ({ version: 2, gaps: [] });

/**
 * { state, corrupt }. No file = an empty state. An unreadable file is an
 * empty state flagged corrupt (logged; the list is informational, so the
 * conversation simply goes on).
 */
function readGapState(slug) {
  const file = gapStateReadPath(slug);
  if (!file) return { state: emptyState(), corrupt: false };
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!s || typeof s !== 'object' || !Array.isArray(s.gaps)) throw new Error('no gap list');
    return { state: { version: 2, gaps: mergeGaps([], s.gaps.map(cleanGap).filter(Boolean).map((g) => ({ ...g, productChange: 'reduced' }))) }, corrupt: false };
  } catch (err) {
    console.error(`  core-gap state unreadable (${err.message}): starting from an empty list`);
    return { state: emptyState(), corrupt: true };
  }
}

// Nothing to remember -> no file (a conversation without gaps leaves no trace).
function writeGapState(slug, state) {
  if (state.gaps.length === 0) {
    fs.rmSync(gapStateWritePath(slug), { force: true });
    return;
  }
  writeFileAtomic(gapStateWritePath(slug), JSON.stringify({ version: 2, gaps: state.gaps }, null, 2));
}

// --- what the build and the creator are told ------------------------------------------

const endSentence = (s) => (/[.!?。]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/** The section appended to the DESCRIPTION: the build must not fake what is missing. */
function descriptionSection(gaps) {
  if (gaps.length === 0) return '';
  const lines = gaps.map((g) => `- ${g.feature}: ${g.whatYouGetInstead} (not possible because: ${g.whyMissing})`);
  return `Not possible yet (the creator asked for these and was told in the conversation). Build what is described after the colon, nothing more. Do not fake the missing part: no placeholder screens, no pretend data, no button that does nothing.\n${lines.join('\n')}`;
}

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
  // A request-wide flag whose quote cannot be found is not dropped in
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

/** A modification whose whole point needs something missing: what cannot be done, and the alternative offered as a question. */
function modifyDeclineText(gap, requestText) {
  return /[가-힣]/.test(requestText)
    ? `${gap.feature}은(는) 아직 만들 수 없어요. ${endSentence(gap.whyMissing)} 대신 이렇게 할 수 있어요: ${endSentence(gap.whatYouGetInstead)} 이 방법으로 바꿔 드릴까요? 이번에는 앱을 바꾸지 않았어요.`
    : `${gap.feature} cannot be made yet. ${endSentence(gap.whyMissing)} What is possible instead: ${endSentence(gap.whatYouGetInstead)} Shall I do it that way? The app was not changed this time.`;
}

module.exports = {
  GAP_PROMPT_RULE,
  GAP_MODIFY_RULE,
  cleanGap,
  readGaps,
  mergeGaps,
  sameGap,
  emptyState,
  readGapState,
  writeGapState,
  descriptionSection,
  modifyDeclineText,
  modifyGapOf,
};
