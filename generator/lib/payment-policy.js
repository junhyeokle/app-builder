// Payment is not built by this platform (owner decision 2026-12-02), and a
// request for it must be answered plainly - never with a silent substitute.
//
// Why: asked for card payment in a cookie-order app, discovery said it was
// impossible, proposed bank transfer, and when the user answered "카드 결제가
// 꼭 필요해요… 가능한 방법으로 넣어 주세요" it still finalized a DESCRIPTION
// saying "displays the shop's bank account details" - every generated app
// shipped a bank-transfer screen with a placeholder account number
// (docs/research/model-comparison-2026-12-02/judge-cd.md). The generic
// "offer the closest thing that IS possible" rule in lib/capabilities.js is
// exactly what produced that substitute, so payment is carved out of it here.
//
// This file holds every prompt text about payment (so discovery, generation
// and modification cannot drift apart) and the deterministic checks
// freeform-analyze.js applies to a finalize. Pure functions, no I/O.

// The line a DESCRIPTION must carry when the user agreed to build without payment.
const PAYMENT_NOT_BUILT_LINE =
  'Payment: not built (not supported by the platform yet); no payment UI, no account numbers, no fake confirmation';

// The "payment" capability's own status vocabulary. Only the first two may
// reach finalize.
const PAYMENT_FINAL_STATUSES = ['not_required', 'not_available_acknowledged'];

// For the discovery conversation (freeform-analyze.js, analyze.js).
const PAYMENT_DISCOVERY_RULE = `PAYMENT - the one exception to "offer the closest thing": taking money inside the app is not available, and there is NO substitute to offer.
- This covers card payment, 간편결제 (Kakao Pay, Naver Pay, Toss Pay, ...), in-app purchases, paid subscriptions, and sending money between people (송금).
- When the request involves any of these, tell the user plainly, in their own language, that taking payment in the app is not supported yet, and ask whether to build the rest of the app WITHOUT payment (for example: an order is saved in the app, but no money is collected in it). Ask this even if the user told you to decide everything else yourself - it is the one decision you may not make for them.
- Never invent a substitute: no bank-transfer instructions, no account numbers (real or placeholder), no "결제 완료" or other payment-success screen, no external payment link, no "pay later" flow presented as payment.
- If the user insists on payment, say again, kindly and plainly, that it is not available yet, and ask again whether to go ahead without it. Never finalize while the user still wants payment.`;

// For every prompt that writes or edits app code (via lib/env-constraints.js).
const PAYMENT_BUILD_RULE = `Payment is not supported by this platform yet (a product rule - the app must not pretend otherwise):
- Never build payment UI: no card or 간편결제 form, no "결제하기" / "Pay" button, no card icon on a checkout button, no in-app purchase or subscription screen, no payment link.
- Never show a bank account number (real or placeholder) or transfer instructions.
- Never show a payment-success state ("결제 완료", "Payment complete") or an order status that says money was taken ("결제됨", "paid").
- An order or checkout flow ends at "주문 접수" (order received), and its wording makes clear that no payment was taken in the app (e.g. "주문이 접수됐어요. 결제는 앱에서 진행되지 않아요."), in the app's language.`;

// For the modification prompts' refusal lists (freeform-modify.js, modify.js).
const PAYMENT_MODIFY_RULE =
  'Adding payment of any kind - card payment, 간편결제, in-app purchase, subscription, money transfer, or a substitute such as bank-account / transfer instructions or a payment-success screen: payment is not supported by the platform yet. Decline it, say so plainly, and do not build a partial or substitute version.';

// User words that suggest the app takes money: a soft re-check of a
// "not_required" verdict (a household-budget app can say 결제 too), and the
// test for "the user asked for payment" (withoutUnaskedPayment). "구독" alone
// is also "subscribe to data" (실시간으로 데이터를 구독한다) and "인앱" an in-app
// notice: only their paid senses count.
const PAYMENT_WORDS =
  /결제|송금|(?:유료|정기|월간?|연간?|프리미엄)\s*구독|구독\s*(?:료|결제|요금|권|상품|플랜)|인앱\s*(?:결제|구매)|카카오\s*페이|네이버\s*페이|토스\s*페이|애플\s*페이|in-app purchase|payment|checkout|(?:paid|monthly|yearly|annual|premium)\s+subscription|subscription\s+(?:plan|fee|price|tier|billing)|apple pay|google pay|card pay/i;

// A DESCRIPTION describing a payment substitute.
const PAYMENT_SUBSTITUTE =
  /bank|계좌|입금|account number|wire transfer|payment link|결제\s*(?:완료|링크)|payment (?:success|complete|confirm)/i;

const confirmedByUser = (entry) => entry?.source === 'user_confirmed' || entry?.source === 'user_explicit';

const isSystemNote = (text) => String(text).startsWith('[system note');

/** The user's own messages in a history (system nudges excluded) plus the new one. */
function userTexts(history, newMessage) {
  const texts = history
    .filter((turn) => turn.role === 'user')
    .map((turn) => (turn.parts || []).map((p) => p.text || '').join('\n'));
  if (newMessage != null) texts.push(newMessage);
  return texts.filter((t) => !isSystemNote(t));
}

/**
 * Problems with a finalize, as far as payment goes.
 *   hard: must not finalize - payment is still wanted (or its status is
 *         missing although the user mentioned payment), or it was marked as
 *         agreed without the user agreeing. Survives the one nudge -> the
 *         fixed question below is asked instead.
 *   soft: worth one re-check by the model, never blocking: the DESCRIPTION
 *         mentions a substitute (bank, 계좌, payment link, ...), or the user
 *         mentioned payment and the model said not_required. Not blocking
 *         because a pattern also matches harmless wording ("no bank transfer")
 *         and asking the user again could not fix that - it would loop. The
 *         generation rule (PAYMENT_BUILD_RULE) still forbids rendering any of it.
 */
function paymentProblems({ state, description }, texts) {
  const hard = [];
  const soft = [];
  const entry = state?.payment;
  const mentioned = texts.some((t) => PAYMENT_WORDS.test(t));
  const status = entry?.status;

  if (status === 'not_available_acknowledged') {
    if (!confirmedByUser(entry)) hard.push('payment marked not_available_acknowledged without the user agreeing to build without it');
    const rest = String(description || '').split(PAYMENT_NOT_BUILT_LINE).join(' ');
    const m = rest.match(PAYMENT_SUBSTITUTE);
    if (m) soft.push(`the DESCRIPTION describes a payment substitute ("${m[0]}") - payment is not built, so no account details, transfers, links or payment confirmation`);
  } else if (status === 'not_required') {
    if (mentioned) soft.push('the user mentioned payment, but payment is "not_required" - if the app is meant to take money, it is "requested" and you must ask whether to build without it');
  } else if (entry || mentioned) {
    hard.push(`payment is "${status ?? 'missing'}" - it must be "not_required" or, after the user agreed to build without it, "not_available_acknowledged"`);
  }
  return { hard, soft };
}

const hasHangul = (texts) => texts.some((t) => /[가-힣]/.test(t));

/**
 * The question asked instead of a finalize that still has a hard payment
 * problem after the model was nudged once: deterministic, no model call.
 */
function paymentQuestion(state, texts) {
  const question = hasHangul(texts)
    ? '앱 안에서 결제를 받는 기능(카드 결제, 간편결제, 인앱 결제, 송금 등)은 아직 지원하지 않아요. 계좌 안내 같은 다른 방식으로 대신 넣어 드릴 수도 없어요. 결제 없이 나머지 기능만 먼저 만들어 볼까요? 예를 들어 주문은 앱에 저장되지만, 돈은 앱에서 받지 않는 방식이에요.'
    : 'Taking payment inside the app (card, mobile pay, in-app purchase, transfers) is not supported yet, and I cannot put in a substitute such as bank-transfer details either. Shall I build the rest of the app without payment? For example, orders are saved in the app, but no money is collected in it.';
  const nextState = {
    ...(state || {}),
    payment: { status: 'requested', source: 'user_explicit', relevance: 'high', reason: 'user wants in-app payment, which is not available' },
  };
  return { type: 'question', state: nextState, question };
}

/** The reply text a question would have had, for the stored history. */
function asReplyText({ state, question }) {
  return `===STATE===\n${JSON.stringify(state)}\n===END===\n===QUESTION===\n${question}\n===END===`;
}

/**
 * A finalize that passed the checks, with the payment statement guaranteed:
 * when payment was left out, the DESCRIPTION carries PAYMENT_NOT_BUILT_LINE
 * and the NOTE tells the user again.
 */
function withPaymentStatement(parsed, texts) {
  if (parsed.state?.payment?.status !== 'not_available_acknowledged') return parsed;
  let { description, note } = parsed;
  if (!description.includes(PAYMENT_NOT_BUILT_LINE)) description = `${description}\n\n${PAYMENT_NOT_BUILT_LINE}`;
  if (!note || !/결제|payment/i.test(note)) {
    const line = hasHangul(texts)
      ? '참고로 결제 기능은 아직 지원되지 않아서 빼고 만들었어요. 주문은 기록되지만 앱에서 돈을 받지는 않아요.'
      : 'Note that payment is not supported yet, so it was left out: orders are recorded, but no money is collected in the app.';
    note = note ? `${note}\n\n${line}` : line;
  }
  return { ...parsed, description, note };
}

// Payment the user never asked for. Seen 2026-12-06: an intrusion monitor's
// discovery marked payment "not_available_acknowledged", so the DESCRIPTION
// got the "not built" line and the hand-off note told the user payment had
// been left out - of an app that never had anything to sell.
const userMentionedPayment = (texts) => texts.some((t) => PAYMENT_WORDS.test(t));

/** A requirement state whose payment verdict the user's words support: "not_required" when they never mentioned payment. */
function normalisePaymentState(state, texts) {
  if (!state || typeof state !== 'object' || userMentionedPayment(texts)) return state;
  const status = state.payment?.status;
  if (status === undefined || status === 'not_required') return state;
  return { ...state, payment: { status: 'not_required', source: 'model_inferred', relevance: 'low', reason: 'the user never asked for payment' } };
}

/** A finalize with no word about payment in the DESCRIPTION or NOTE when the user never asked for it. */
function withoutUnaskedPayment(parsed, texts) {
  if (userMentionedPayment(texts)) return parsed;
  const description = String(parsed.description || '')
    .split('\n')
    .filter((line) => !line.includes(PAYMENT_NOT_BUILT_LINE) && !/^\s*[-*]?\s*Payment\s*:/i.test(line))
    .join('\n');
  const note = parsed.note
    ? parsed.note
        .split(/(?<=[.!?。])\s+|\n+/)
        .filter((sentence) => sentence.trim() && !/결제|payment/i.test(sentence))
        .join(' ')
    : parsed.note;
  return { ...parsed, state: normalisePaymentState(parsed.state, texts), description, note };
}

module.exports = {
  PAYMENT_WORDS,
  normalisePaymentState,
  withoutUnaskedPayment,
  PAYMENT_NOT_BUILT_LINE,
  PAYMENT_FINAL_STATUSES,
  PAYMENT_DISCOVERY_RULE,
  PAYMENT_BUILD_RULE,
  PAYMENT_MODIFY_RULE,
  userTexts,
  paymentProblems,
  paymentQuestion,
  asReplyText,
  withPaymentStatement,
};
