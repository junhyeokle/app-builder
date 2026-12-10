// Taking money inside the app is not built by this platform (owner decision
// 2026-12-02). Owner decision 2026-12-11: that is SAID, not asked - no
// blocking question before the sheet. When an app involves ordering or
// selling, the reply and the sheet's limits say that card payment is not
// available and what the app does instead: orders are received in the app,
// the shop may show its own bank-transfer details, and the owner marks an
// order paid by hand ("입금 확인"). Only a fake in-app payment stays banned (a
// card form, or a screen claiming the app took the money).
//
// History: a cookie-order app once shipped a bank-transfer screen with a
// PLACEHOLDER account number (docs/research/model-comparison-2026-12-02/
// judge-cd.md) - so the account details shown are the creator's own, never
// invented.
//
// This file holds every prompt text about payment (so discovery, generation
// and modification cannot drift apart) and the checks freeform-analyze.js
// applies to a finalize. Pure functions, no I/O.

// The line a DESCRIPTION carries when the app involves taking money.
const PAYMENT_NOT_BUILT_LINE =
  'Payment: no in-app payment (not supported by the platform yet) - no card or 간편결제 form and nothing that claims the app took money. Orders end at "주문 접수". Allowed when the creator wants them: the shop\'s own bank-transfer details as the creator gives them (never an invented account number) and an order status the owner sets by hand ("입금 확인" / "입금 완료").';

// The "payment" capability's own status vocabulary. "requested" no longer
// blocks a finalize: the app is built without in-app payment and the creator
// is told so.
const PAYMENT_FINAL_STATUSES = ['not_required', 'requested', 'not_available_acknowledged'];
const PAYMENT_LEFT_OUT = ['requested', 'not_available_acknowledged'];

// For the discovery conversation (freeform-analyze.js, analyze.js).
const PAYMENT_DISCOVERY_RULE = `PAYMENT - taking money inside the app is not available: no card payment, 간편결제 (Kakao Pay, Naver Pay, Toss Pay, ...), in-app purchase, paid subscription or sending money between people (송금).
- This is told, not asked: never hold the conversation up with a question about it, and never ask whether to build without it. When the app involves ordering, selling or paying, say once in your reply, plainly and kindly, that card payment inside the app is not available yet, and what the app does instead: orders are received in the app, and if they like, the shop can show its own bank-transfer details (계좌 안내) so customers pay outside the app, and the owner marks an order as paid by hand ("입금 확인"). You may finalize on the same turn.
- Never invent a fake in-app payment: no card form, no payment link presented as paying in the app, no "결제 완료" that claims the app took the money. Bank details are the creator's own - never make up an account number.`;

// For every prompt that writes or edits app code (via lib/env-constraints.js).
const PAYMENT_BUILD_RULE = `In-app payment is not supported by this platform yet (a product rule - the app must not pretend otherwise):
- Never build payment UI: no card or 간편결제 form, no "결제하기" / "Pay" button that pretends to charge, no in-app purchase or subscription screen, no payment link.
- Never show a state saying the app took the money ("결제 완료", "Payment complete", "결제됨").
- An order or checkout flow ends at "주문 접수" (order received), and its wording makes clear that payment does not happen in the app (e.g. "주문이 접수됐어요. 결제는 앱에서 진행되지 않아요."), in the app's language.
- Allowed when the creator asked for them: the shop's own bank-transfer details (계좌 안내) exactly as the creator gave them - if they gave none, a field the owner fills in, never an invented number - and an order status the owner sets by hand, such as "입금 확인" / "입금 완료".`;

// For the modification prompts' refusal lists (freeform-modify.js, modify.js).
const PAYMENT_MODIFY_RULE =
  'Adding in-app payment - card payment, 간편결제, in-app purchase, subscription, money transfer, or a screen claiming the app took the money: not supported by the platform yet. Do not build it; say so plainly and offer what is possible instead (orders received in the app, the shop\'s own bank-transfer details, an "입금 확인" status the owner sets by hand). Those three ARE allowed when asked for.';

// User words that suggest the app takes money: a soft re-check of a
// "not_required" verdict (a household-budget app can say 결제 too), and the
// test for "the user asked for payment" (withoutUnaskedPayment). "구독" alone
// is also "subscribe to data" (실시간으로 데이터를 구독한다) and "인앱" an in-app
// notice: only their paid senses count.
const PAYMENT_WORDS =
  /결제|송금|(?:유료|정기|월간?|연간?|프리미엄)\s*구독|구독\s*(?:료|결제|요금|권|상품|플랜)|인앱\s*(?:결제|구매)|카카오\s*페이|네이버\s*페이|토스\s*페이|애플\s*페이|in-app purchase|payment|checkout|(?:paid|monthly|yearly|annual|premium)\s+subscription|subscription\s+(?:plan|fee|price|tier|billing)|apple pay|google pay|card pay/i;

// A DESCRIPTION describing a fake in-app payment (bank-transfer details and a
// hand-set 입금 status are allowed).
const PAYMENT_SUBSTITUTE = /payment link|결제\s*(?:완료|링크)|payment (?:success|complete)|card form|카드\s*(?:번호|입력)/i;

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
 * Problems with a finalize, as far as payment goes. Never blocking any more
 * (`hard` stays for the callers' shape and is always empty):
 *   soft: worth one re-check by the model - the DESCRIPTION describes a fake
 *         in-app payment, or the user mentioned payment and the model said
 *         not_required.
 */
function paymentProblems({ state, description }, texts) {
  const hard = [];
  const soft = [];
  const status = state?.payment?.status;
  const mentioned = texts.some((t) => PAYMENT_WORDS.test(t));
  if (PAYMENT_LEFT_OUT.includes(status)) {
    const rest = String(description || '').split(PAYMENT_NOT_BUILT_LINE).join(' ');
    const m = rest.match(PAYMENT_SUBSTITUTE);
    if (m) soft.push(`the DESCRIPTION describes a fake in-app payment ("${m[0]}") - no payment happens in the app: orders end at 주문 접수 (the shop's own bank-transfer details and a hand-set 입금 확인 status are fine)`);
  } else if (status === 'not_required' && mentioned) {
    soft.push('the user mentioned payment, but payment is "not_required" - if the app is meant to take money, it is "requested" (built without in-app payment, and you say so in your NOTE)');
  }
  return { hard, soft };
}

const hasHangul = (texts) => texts.some((t) => /[가-힣]/.test(t));

/** The reply text a question would have had, for the stored history. */
function asReplyText({ state, question }) {
  return `===STATE===\n${JSON.stringify(state)}\n===END===\n===QUESTION===\n${question}\n===END===`;
}

/** Payment the app involves but does not take (the creator is told; the sheet lists it). */
const paymentLeftOut = (state) => PAYMENT_LEFT_OUT.includes(state?.payment?.status);

/** What the creator is told about payment, in their language. */
const paymentLine = (texts) =>
  hasHangul(texts)
    ? '앱 안에서 카드로 결제받는 기능은 아직 지원하지 않아요. 대신 주문은 앱으로 받고, 원하시면 가게 계좌 안내를 보여 주고 사장님이 "입금 확인"을 직접 눌러 표시하는 방식으로 만들 수 있어요.'
    : 'Taking card payment inside the app is not supported yet. Instead, orders are received in the app; if you like, it can show your own bank-transfer details and you mark an order as paid by hand.';

/**
 * A finalize that passed the checks, with the payment statement guaranteed:
 * when payment is left out, the DESCRIPTION carries PAYMENT_NOT_BUILT_LINE
 * and the NOTE tells the user.
 */
function withPaymentStatement(parsed, texts) {
  if (!paymentLeftOut(parsed.state)) return parsed;
  let { description, note } = parsed;
  if (!description.includes(PAYMENT_NOT_BUILT_LINE)) description = `${description}\n\n${PAYMENT_NOT_BUILT_LINE}`;
  if (!note || !/결제|payment/i.test(note)) note = note ? `${note}\n\n${paymentLine(texts)}` : paymentLine(texts);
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
  paymentLeftOut,
  paymentLine,
  asReplyText,
  withPaymentStatement,
};
