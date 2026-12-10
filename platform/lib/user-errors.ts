// Turns a generator failure into something a non-developer can act on.
//
// The generator scripts fail with whatever the underlying library threw, and
// the chat route used to hand that straight back to the browser - so a
// depleted Gemini balance rendered in the conversation as a GoogleGenerativeAI
// stack trace, complete with absolute server paths like
// /Users/<name>/Desktop/.../node_modules/@google/generative-ai/dist/index.js.
// That tells the user nothing they can use and leaks the server's filesystem
// layout into a page.
//
// The raw text is still kept: every caller writes it to platform_projects
// .last_error, which is diagnosis-only and never rendered. See PROBLEM.md.

type Rule = { match: RegExp; message: string };

// First match wins, so the specific patterns come before the general ones.
const RULES: Rule[] = [
  {
    // lib/generator-runs.ts GeneratorTimeoutError: the run exceeded the
    // overall limit and was stopped. First, because the generator output
    // carried along with it can match any of the rules below.
    match: /Generator run timed out after/,
    message:
      '작업이 너무 오래 걸려서 중단했어요. 요청을 조금 더 작게 나눠서 다시 보내주세요.',
  },
  {
    // generator/freeform-analyze.js --plan: the design-sheet call's answer
    // was unusable twice. Nothing was built.
    match: /Design sheet could not be made/,
    message: '설계서를 정리하지 못했어요. 같은 내용을 한 번 더 보내 주시면 다시 정리해 볼게요.',
  },
  {
    // freeform-analyze.js --build: the plan kept with the conversation is
    // gone (or unreadable), or an open confirmation stops the build.
    match: /No plan to build/,
    message: '설계서를 만든 대화 기록을 찾지 못했어요. 대화에서 만들고 싶은 앱을 다시 한 번 말해 주세요.',
  },
  {
    match: /Refusing to build/,
    message: '아직 골라야 할 것이 있어서 만들지 않았어요. 대화에 있는 버튼으로 먼저 골라 주세요.',
  },
  {
    // generator/lib/sql-guard.js refused the database design the AI wrote
    // (every guard error starts with this). First, because the generator's
    // log around it can contain words the rules below match on.
    match: /Generated SQL rejected/,
    message:
      'AI가 설계한 데이터 저장 방식이 이 서비스에서 지원하지 않는 형태라 앱을 만들지 못했어요. 실시간 동기화나 여러 사람이 함께 쓰는 데이터 같은 기능을 빼고 다시 요청해주세요.',
  },
  {
    // generator/lib/sql-guard.js: a schema change hit lock_timeout /
    // statement_timeout on the shared apps database and was cancelled.
    // Before the generic "timed out" rule below, which would also match.
    match: /Database busy:/,
    message:
      '데이터베이스가 잠시 바빠서 데이터 구조를 바꾸지 못했어요. 바뀐 내용은 없어요. 잠시 후 다시 시도해주세요.',
  },
  {
    // 402 from the Gemini API: the key is valid, the prepaid balance is zero.
    // Distinct from a rate limit - waiting does not fix it.
    match: /prepayment credits are depleted|402\s*Payment Required|\bbilling\b/i,
    message:
      'AI 사용량이 모두 소진돼서 지금은 앱을 만들 수 없어요. 결제(크레딧) 충전 후 다시 시도해주세요.',
  },
  {
    // Status codes only in an HTTP context ("[429 Too Many Requests]",
    // "status: 429"): generator logs are full of bare numbers like
    // "(429 bytes)".
    match: /\[429\b|\bstatus(?:Code)?["']?\s*[:=]\s*429\b|rate.?limit|RESOURCE_EXHAUSTED|too many requests/i,
    message: '지금 요청이 몰려 있어요. 1~2분 뒤에 다시 시도해주세요.',
  },
  {
    match: /API key not valid|API_KEY_INVALID|\[40[13]\b|\bstatus(?:Code)?["']?\s*[:=]\s*40[13]\b|\b40[13] (?:Unauthorized|Forbidden)\b|PERMISSION_DENIED/i,
    message: 'AI 서비스 설정에 문제가 있어요. 관리자에게 문의해주세요.',
  },
  {
    match: /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket hang up|fetch failed|network/i,
    message: '네트워크 연결이 불안정해서 요청을 끝내지 못했어요. 잠시 후 다시 시도해주세요.',
  },
  {
    // Case-sensitive: Gemini reports these in upper case, and /safety/i also
    // matched an unrelated freeform.js log line ("...safety net...").
    match: /\bSAFETY\b|blocked due to|PROHIBITED_CONTENT/,
    message: 'AI가 이 요청에는 답하지 않았어요. 설명을 조금 다르게 적어서 다시 시도해주세요.',
  },
  {
    match: /maxBuffer|ETIMEDOUT|timed? ?out/i,
    message: '만드는 데 시간이 너무 오래 걸려서 중단됐어요. 조금 더 간단하게 설명해주시면 좋아요.',
  },
];

const FALLBACK =
  '앱을 만드는 중에 문제가 생겼어요. 잠시 후 다시 시도해주세요. 계속 같은 문제가 생기면 설명을 조금 바꿔보세요.';

export function toUserMessage(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : String(raw ?? '');
  return RULES.find((rule) => rule.match.test(text))?.message ?? FALLBACK;
}

// The raw text to persist for diagnosis. Bounded because the column is read
// by hand and a generator stack trace can run to tens of kilobytes; the tail
// is what matters, since that is where the actual failure is.
export function diagnosticText(err: { stdout?: string; stderr?: string; message?: string }): string {
  return ((err.stdout || '') + (err.stderr || '') + (err.message || '')).slice(-4000);
}
