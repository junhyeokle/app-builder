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
// Then the opposite problem: every failure no rule matched got one generic
// sentence ("...설명을 조금 바꿔보세요"), so a tester could not tell a failed
// compile from a refused schema from a crash, and was told to reword a
// request that was never the problem. Now every failure says, in plain words:
//   - WHICH STAGE stopped (설계서 정리 / 데이터 규칙 / 코드 작성 / 코드 검사 /
//     화면 묶기 / 열어 보기 검사 / 시간 초과 / 내부 오류, and 설치 파일 for APK
//     builds) - from the generator's FAILED_STAGE line when it printed one,
//     else from the text;
//   - that it was the platform's side, unless the request itself was the
//     problem (a safety refusal);
//   - whether anything changed (by what kind of turn it was).
// And, while the platform is in development, a "자세히" detail: the last lines
// of the real error text, cleaned of server paths and secrets (errorDetail).
// Off by default when NODE_ENV=production (APP_BUILDER_SHOW_ERROR_DETAIL=1
// turns it on there); elsewhere on unless APP_BUILDER_SHOW_ERROR_DETAIL=0.
//
// The raw text is still kept: every caller writes it to platform_projects
// .last_error, which is diagnosis-only and never rendered as is. See PROBLEM.md.

export type FailureKind = 'plan' | 'build' | 'modify' | 'apk';
export type FailureStage = 'sheet' | 'data' | 'write' | 'typecheck' | 'export' | 'load' | 'time' | 'apk' | 'internal';
export type Failure = { message: string; stage: FailureStage; detail?: string };

const STAGE_LABEL: Record<FailureStage, string> = {
  sheet: '설계서 정리',
  data: '데이터 규칙',
  write: '코드 작성',
  typecheck: '코드 검사',
  export: '화면 묶기',
  load: '열어 보기 검사',
  time: '시간 초과',
  apk: '설치 파일 만들기',
  internal: '내부 오류',
};

/**
 * Whether failures carry the "자세히" detail: in production only when
 * APP_BUILDER_SHOW_ERROR_DETAIL=1; elsewhere unless it is 0.
 */
export function showErrorDetail(): boolean {
  const flag = process.env.APP_BUILDER_SHOW_ERROR_DETAIL;
  if (process.env.NODE_ENV === 'production') return flag === '1';
  return flag !== '0';
}

/**
 * Credentials a raw error can quote, masked: connection strings
 * (postgres://user:pass@host), bearer tokens, JWT-shaped tokens, key/token
 * query parameters and Supabase / Anthropic / OpenAI-style secret keys.
 * Applied to what is shown (errorDetail) and what is stored (diagnosticText).
 */
export function scrubSecrets(text: string): string {
  return text
    .replace(/\bpostgres(?:ql)?:\/\/[^\s'"`<>]+/gi, 'postgres://[숨김]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [숨김]')
    .replace(/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[숨김]')
    .replace(/([?&](?:key|token|apikey|api_key|secret|access_token)=)[^&\s'"`]+/gi, '$1[숨김]')
    .replace(/\b(?:sb_secret_|sb_publishable_|sk-|sk_live_|sk_test_)[A-Za-z0-9_-]{6,}/g, '[숨김]');
}

const DETAIL_LINES = 15;
const DETAIL_LINE_CHARS = 300;

/**
 * The last DETAIL_LINES meaningful lines of a raw error, for the "자세히"
 * fold: usage/result JSON lines and blank lines dropped, absolute server
 * paths cut to their last two parts, each line bounded. Undefined when
 * detail is switched off or nothing is left.
 */
export function errorDetail(raw: unknown): string | undefined {
  if (!showErrorDetail()) return undefined;
  const text = typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : String(raw ?? '');
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((l) => l.trim() && !/^(LLM_USAGE_JSON|RESULT_JSON):/.test(l))
    .map((l) =>
      scrubSecrets(l)
        // Absolute paths on the server (home, temp, project dirs): the last two parts only.
        .replace(/(?:\/(?:Users|home|private|var|tmp|opt|srv|root)\/)[^\s'"`()]*/g, (p) => `…/${p.split('/').filter(Boolean).slice(-2).join('/')}`)
        .replace(/[A-Za-z]:\\[^\s'"`()]*/g, (p) => `…\\${p.split('\\').filter(Boolean).slice(-2).join('\\')}`)
        .slice(0, DETAIL_LINE_CHARS)
    );
  const tail = lines.slice(-DETAIL_LINES).join('\n').trim();
  return tail || undefined;
}

// Which stage stopped. The generator's own FAILED_STAGE line wins (freeform.js,
// freeform-modify.js print it last); otherwise the text decides, most specific first.
const STAGE_MARKER = /FAILED_STAGE: (sheet|data|write|typecheck|export|load|time|apk)\b/g;
const STAGE_RULES: { stage: FailureStage; match: RegExp }[] = [
  // lib/generator-runs.ts GeneratorTimeoutError (the whole run was stopped),
  // freeform.js's own budget, a compiler/bundler that hung.
  { stage: 'time', match: /Generator run timed out after|the build time budget is used up|(?:typecheck|export) timed out after/ },
  { stage: 'sheet', match: /Design sheet could not be made|No plan to build|Refusing to build/ },
  { stage: 'data', match: /SHARED DATA (?:SPEC|DECISION|APPLY) FAILED|Generated SQL rejected|SCHEMA APPLY FAILED|Database busy:|table creation failed/ },
  { stage: 'load', match: /fails when it opens in the preview|the preview never finished loading|BUILD VALIDATION FAILED \(stage: load\)/ },
  { stage: 'export', match: /BUILD VALIDATION FAILED \(stage: export\)|Unable to resolve module|expo export/ },
  { stage: 'typecheck', match: /BUILD VALIDATION FAILED \(stage: typecheck\)|error TS\d{4}/ },
  { stage: 'write', match: /앱이 커서 끝까지 만들지 못했어요|answer unusable|Modification answer unusable/ },
];

function stageOf(text: string, kind: FailureKind): FailureStage {
  const marks = [...text.matchAll(STAGE_MARKER)];
  if (marks.length) return marks[marks.length - 1][1] as FailureStage;
  const rule = STAGE_RULES.find((r) => r.match.test(text));
  if (rule) return rule.stage;
  if (kind === 'apk') return 'apk';
  if (kind === 'plan') return 'sheet';
  return 'internal';
}

// Causes outside the build itself (the model provider, the network). Only
// looked for where the failure happened around a model call (not in compiler
// or browser output, which is app code and can say anything - "network" is
// a fine word in a component name). First match wins.
type Cause = { match: RegExp; text: string; ours?: false; next?: string };
const CAUSES: Cause[] = [
  {
    // Case-sensitive: Gemini reports these in upper case, and /safety/i also
    // matched an unrelated freeform.js log line ("...safety net...").
    match: /\bSAFETY\b|blocked due to|PROHIBITED_CONTENT/,
    text: 'AI가 이 요청에는 답하지 않았어요.',
    ours: false,
    next: '요청에 들어간 표현 때문일 수 있어요. 표현을 조금 바꿔서 다시 보내 주세요.',
  },
  {
    // 402 from the provider: the platform's own AI balance. Not the creator's
    // to fix - nothing they can top up.
    match: /prepayment credits are depleted|402\s*Payment Required|credit balance is too low/i,
    text: '플랫폼의 AI 사용 한도가 차서 지금은 AI를 부를 수 없어요.',
    next: '플랫폼 쪽에서 해결해야 하는 문제라, 관리자에게 알려 주세요.',
  },
  {
    // Status codes only in an HTTP context ("[429 Too Many Requests]",
    // "status: 429"): logs are full of bare numbers like "(429 bytes)".
    match: /\[429\b|\bstatus(?:Code)?["']?\s*[:=]\s*429\b|rate.?limit|RESOURCE_EXHAUSTED|too many requests|overloaded_error|\b529\b/i,
    text: 'AI 서비스에 요청이 몰려 있어서 답을 받지 못했어요.',
    next: '1~2분 뒤에 다시 시도해 주세요.',
  },
  {
    match: /API key not valid|API_KEY_INVALID|invalid x-api-key|authentication_error|\[40[13]\b|\bstatus(?:Code)?["']?\s*[:=]\s*40[13]\b|\b40[13] (?:Unauthorized|Forbidden)\b|PERMISSION_DENIED/i,
    text: '플랫폼의 AI 서비스 설정에 문제가 있어요.',
    next: '관리자에게 알려 주세요.',
  },
  {
    match: /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|socket hang up|fetch failed/,
    text: '플랫폼과 AI 서비스 사이의 연결이 끊겨서 끝내지 못했어요.',
  },
];

// What happened, per stage (with specifics read from the text).
function whatHappened(stage: FailureStage, text: string): string {
  const repair = text.match(/REPAIR: (\d+) round\(s\), stopped: (\w+)(, (\d+) refused for removing code)?/);
  const removal = repair?.[3] ? ' (기능을 지워서 오류를 없애는 방식의 수정은 받아들이지 않았어요.)' : '';
  const repaired = !repair
    ? ' 자동으로 고쳐 봤지만 해결하지 못했어요.'
    : repair[2] === 'time'
    ? Number(repair[1]) === 0
      ? ' 정해진 시간이 거의 다 가서 고쳐 볼 시간이 남지 않았어요.'
      : ` 자동으로 ${repair[1]}번 고쳐 봤지만, 정해진 시간이 모자라 끝까지 고치지 못했어요.${removal}`
    : ` 자동으로 ${repair[1]}번 고쳐 봤지만 해결하지 못했어요.${removal}`;
  switch (stage) {
    case 'time':
      return '작업이 너무 오래 걸려서 중단했어요.';
    case 'sheet':
      if (/No plan to build/.test(text)) return '설계서를 만든 대화 기록을 찾지 못했어요.';
      return '설계서를 정리하지 못했어요.';
    case 'data':
      if (/Database busy:/.test(text)) return '데이터베이스가 잠시 바빠서 데이터 구조를 바꾸지 못했어요.';
      if (/SHARED DATA SPEC FAILED/.test(text)) return '함께 쓰는 데이터의 규칙을 만들었지만 플랫폼의 안전 검사를 통과하지 못했어요.';
      if (/SHARED DATA DECISION FAILED/.test(text)) return '여러 사람이 함께 쓰는 앱인지 정하는 중에 오류가 났어요.';
      if (/Generated SQL rejected/.test(text)) return 'AI가 쓴 데이터 저장 규칙이 플랫폼의 안전 검사를 통과하지 못했어요. 자동으로 다시 쓰게 해 봤지만 마찬가지였어요.';
      return '데이터를 저장할 곳을 준비하는 중에 오류가 났어요.';
    case 'write': {
      const big = text.match(/앱이 커서 끝까지 만들지 못했어요 \((\d+)개 파일 중 (\d+)개 작성\)/);
      if (big) return `앱이 커서 끝까지 만들지 못했어요 (파일 ${big[1]}개 중 ${big[2]}개를 썼어요).`;
      if (/answer unusable|came back broken/.test(text)) return 'AI가 보낸 답이 중간에 깨져 있어서 쓸 수 없었어요.';
      return 'AI가 코드를 쓰는 중에 멈췄어요.';
    }
    case 'typecheck':
      return `만든 코드를 검사했더니 오류가 있었어요.${repaired}`;
    case 'export':
      return `화면들을 하나의 앱으로 묶는 중에 오류가 났어요.${repaired}`;
    case 'load':
      return `만든 앱을 미리 열어 봤더니 화면이 뜨지 않았어요.${repaired}`;
    case 'apk':
      return '휴대폰에 설치할 파일(APK)을 만드는 중에 실패했어요.';
    default:
      return '플랫폼 안에서 예상하지 못한 오류가 났어요.';
  }
}

const UNCHANGED: Record<FailureKind, string> = {
  plan: '지금까지 나눈 대화와 설계서는 그대로예요.',
  build: '앱은 만들어지지 않았고, 설계서는 그대로예요.',
  modify: '앱은 바뀐 것 없이 그대로예요.',
  apk: '앱은 그대로 쓸 수 있고, 설치 파일만 만들지 못했어요.',
};

const NEXT: Record<FailureKind, string> = {
  plan: '같은 내용을 한 번 더 보내 주시면 다시 해 볼게요.',
  build: "설계서의 '이대로 만들기'를 다시 누르면 처음부터 다시 만들어요.",
  modify: '같은 요청을 다시 보내 주시면 다시 해 볼게요.',
  apk: 'APK 빌드를 다시 누르면 다시 시도해요.',
};

// Cases whose sentence is already complete (not a failure of the platform).
const FIXED: { match: RegExp; message: string }[] = [
  { match: /Refusing to build/, message: '아직 골라야 할 것이 있어서 만들지 않았어요. 대화에 있는 버튼으로 먼저 골라 주세요.' },
];

/**
 * The creator's message for a failed turn: the stage that stopped, what
 * happened, that it was the platform's side (unless it was not), whether
 * anything changed, what to do next - plus the "자세히" detail.
 */
export function describeFailure(raw: unknown, kind: FailureKind): Failure {
  const text = typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : String(raw ?? '');
  const detail = errorDetail(text);
  const stage = stageOf(text, kind);
  const fixed = FIXED.find((f) => f.match.test(text));
  if (fixed) return { message: fixed.message, stage, ...(detail ? { detail } : {}) };
  // A model setting is missing or unusable (generator/lib/llm LlmConfigError, printed as "LLM_CONFIG: ..."): nothing ran,
  // and it is the platform's configuration, so the message names the setting instead of a stage.
  if (/LLM_CONFIG/.test(text)) {
    const setting = text.match(/\b(APP_BUILDER_[A-Z_]*MODEL|ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY)\b/)?.[1];
    const message = `**AI 모델 설정이 필요해요**\n플랫폼의 AI 모델 설정${setting ? `(${setting})` : ''}이 비어 있거나 쓸 수 없는 값이라서 요청을 처리하지 못했어요. 보내 주신 요청이 잘못된 게 아니에요. ${UNCHANGED[kind]} 관리자가 설정을 채운 뒤에 다시 보내 주세요.`;
    return { message, stage: 'internal', ...(detail ? { detail } : {}) };
  }

  const nearModelCall = stage === 'sheet' || stage === 'write' || stage === 'internal' || stage === 'data';
  const cause = nearModelCall ? CAUSES.find((c) => c.match.test(text)) : undefined;
  const what = cause ? cause.text : whatHappened(stage, text);
  const whose = cause?.ours === false ? '' : ' 보내 주신 요청이 잘못된 게 아니라, 만드는 과정에서 플랫폼 쪽에 생긴 문제예요.';
  const next = cause?.next ?? (stage === 'sheet' && /No plan to build/.test(text) ? '대화에서 만들고 싶은 앱을 다시 한 번 말해 주세요.' : NEXT[kind]);
  const message = `**멈춘 단계: ${STAGE_LABEL[stage]}**\n${what}${whose} ${UNCHANGED[kind]} ${next}`;
  return { message, stage, ...(detail ? { detail } : {}) };
}

/** The message alone as one plain line (the dashboard's failure reason, older callers). */
export function toUserMessage(raw: unknown, kind: FailureKind = 'build'): string {
  return describeFailure(raw, kind).message.replace(/\*\*/g, '').replace(/\n/g, ' ');
}

// The raw text to persist for diagnosis. Bounded because the column is read
// by hand and a generator stack trace can run to tens of kilobytes; the tail
// is what matters, since that is where the actual failure is.
export function diagnosticText(err: { stdout?: string; stderr?: string; message?: string }): string {
  return scrubSecrets((err.stdout || '') + (err.stderr || '') + (err.message || '')).slice(-4000);
}
