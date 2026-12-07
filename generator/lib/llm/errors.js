// Errors the LLM layer raises on purpose. Each carries a stable `code` (also
// the first word of the message, so a log line can be matched) and a
// `userMessage` in Korean that the platform can show as it is.

class LlmError extends Error {
  constructor(code, message, userMessage, extra = {}) {
    super(`${code}: ${message}`);
    this.name = this.constructor.name;
    this.code = code;
    this.userMessage = userMessage;
    Object.assign(this, extra);
  }
}

// The provider declined to answer (Claude stop_reason "refusal"; Gemini
// SAFETY / blocked prompt). Retrying the same request will not help. The
// message keeps the word SAFETY, which the platform's error mapping already
// recognises for a declined answer.
class LlmRefusalError extends LlmError {
  constructor(message, extra) {
    super('LLM_REFUSAL', `${message} (SAFETY)`, 'AI가 이 요청에는 답하지 않았어요. 표현을 바꿔서 다시 요청해 주세요.', extra);
  }
}

// The answer hit the output-token ceiling and is incomplete.
class LlmTruncatedError extends LlmError {
  constructor(message, extra) {
    super('LLM_TRUNCATED', message, 'AI의 답이 너무 길어서 중간에 끊겼어요. 요청을 조금 더 작게 나눠서 다시 시도해 주세요.', extra);
  }
}

// The stream went silent: no event for too long, or no new output for too
// long. The request was aborted by this layer; whatever the caller received
// through onText before that is still valid.
class LlmStalledError extends LlmError {
  constructor(message, extra) {
    super('LLM_STALLED', message, 'AI의 응답이 멈춰서 작업을 중단했어요. 잠시 후 다시 시도해 주세요.', extra);
  }
}

// The model choice or the provider's credentials are not usable: unknown or
// non-selectable model id, a model that does not serve the role, a missing
// API key. Raised before any work starts.
class LlmConfigError extends LlmError {
  constructor(message, extra) {
    super('LLM_CONFIG', message, '선택한 AI 모델을 지금은 사용할 수 없어요. 관리자에게 문의하거나 다른 모델을 선택해 주세요.', extra);
  }
}

module.exports = { LlmError, LlmRefusalError, LlmTruncatedError, LlmStalledError, LlmConfigError };
