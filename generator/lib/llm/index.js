// The one call surface every generator script uses to talk to a model,
// whichever provider serves it (lib/llm/providers/{gemini,claude}.js), plus
// the shared policy that used to live in lib/gemini.js and
// lib/model-config.js: which model a role uses, how long a request may hang,
// what is worth retrying, and the sampling settings.
//
//   const { resolveModel, generateText } = require('./lib/llm');
//   const model = resolveModel('generation');            // fail fast, before any work
//   const { text } = await generateText({ model, role: 'generation', prompt });
//
// Usage metering is opt-in, so a long-lived process (a service sharing this
// layer) keeps nothing in memory and prints nothing:
//   - generateText({ ..., onUsage }) hands each call's usage entry to the caller;
//   - a one-shot script calls reportUsageOnExit() once at start-up: from then
//     on every call is also kept in this process's log, llmUsage() returns it
//     for the RESULT_JSON, and an LLM_USAGE_JSON line is printed on exit so a
//     failed run's usage is not lost either.
const fs = require('fs');
const { getModel, defaultModel } = require('./catalog');
const { LlmError, LlmConfigError, LlmRefusalError, LlmTruncatedError } = require('./errors');
const gemini = require('./providers/gemini');
const claude = require('./providers/claude');

const PROVIDERS = { gemini, claude };

// Which env variable chooses the model for a role. Unset = today's default.
const ROLE_ENV = { generation: 'APP_BUILDER_GENERATION_MODEL', chat: 'APP_BUILDER_CHAT_MODEL' };

// Per-request ceilings. A conversational turn that has not answered in 90s is
// not going to; a full app generation legitimately takes minutes (and longer
// on a thinking model).
const TIMEOUTS_MS = { chat: 90_000, generation: 10 * 60_000 };

// Effort for the models that take one (Claude): writing an app is the
// product, a discovery turn is "ask the next question".
const EFFORT = { generation: 'high', chat: 'low' };

// Sampling, for the models that still accept it (Gemini). "Same input, same
// output" (ROADMAP.md 2026-10-10): temperature 0 + topK 1 is greedy decoding,
// as reproducible as that API allows - measured, it is NOT fully
// reproducible (2 of 4 generated files still differed run to run; the
// residual variance is server-side). The discovery conversation uses the
// same setting: the same answer should lead to the same next question.
// Claude models reject sampling parameters, so this is not sent there.
const DETERMINISTIC = Object.freeze({ temperature: 0, topK: 1 });

/**
 * The model for a role: env override (validated) or the default. Throws
 * LlmConfigError for an unknown id, a model that is not selectable, or one
 * that does not serve the role - call it before any work starts.
 * `fallbackId` replaces the catalogue default for this caller (the template
 * pipeline has always generated with the chat model).
 */
function resolveModel(role, { fallbackId = null, env = process.env } = {}) {
  const envVar = ROLE_ENV[role];
  if (!envVar) throw new LlmConfigError(`unknown model role "${role}"`);
  const requested = env[envVar] && env[envVar].trim();
  if (!requested) return fallbackId ? getModel(fallbackId) : defaultModel(role);
  const model = getModel(requested);
  if (!model) throw new LlmConfigError(`${envVar}="${requested}" is not a model in lib/llm/catalog.js`);
  if (!model.selectable) {
    throw new LlmConfigError(`${envVar}="${requested}" is not selectable (${model.tier === 'premium' ? 'premium tier' : model.status})`);
  }
  if (!model.roles.includes(role)) throw new LlmConfigError(`${envVar}="${requested}" cannot serve the "${role}" role`);
  return model;
}

// Transient: retrying is likely to work and costs one more call.
//   429 rate limited; 500/502/503/504 server; 529 overloaded (Claude)
//   a dropped connection (fetch failed / ECONNRESET / ...; the Claude SDK's
//   APIConnectionError / APIConnectionTimeoutError)
// Anything else - a 400, a 401, a refusal, a truncated answer, our own
// deadline - fails identically on every attempt, so it is raised at once.
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504, 529]);
function isRetryable(err) {
  if (err instanceof LlmError) return false;
  if (RETRYABLE_STATUS.has(err?.status)) return true;
  if (err?.name === 'APIConnectionError' || err?.name === 'APIConnectionTimeoutError') return true;
  if (err?.name === 'AbortError' || err?.name === 'APIUserAbortError') return false;
  const text = `${err?.name ?? ''} ${err?.message ?? ''} ${err?.cause?.code ?? ''}`;
  return /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network/i.test(text);
}

// Shared retry loop. `send` does one attempt; `onRetry` reports the wait.
async function withRetry(send, { maxAttempts = 4, onRetry, baseDelayMs = 6000, sleep } = {}) {
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await send(attempt);
    } catch (err) {
      if (!isRetryable(err) || attempt === maxAttempts) throw err;
      const waitMs = attempt * baseDelayMs;
      if (onRetry) onRetry(waitMs, err);
      await wait(waitMs);
    }
  }
}

// A deadline as an abort signal on an unref'd timer: it cannot hold the
// process open after the work is done (the Gemini SDK's own `timeout` option
// never cleared its timer - a 3s answer kept the process alive for the full
// 90s), while a request that really hangs is still aborted. A caller's own
// signal aborts it too. One deadline covers all retries of one call.
function deadlineSignal(timeoutMs, outer) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`LLM request timed out after ${timeoutMs} ms`)), timeoutMs);
  timer.unref?.();
  if (outer) {
    if (outer.aborted) controller.abort(outer.reason);
    else outer.addEventListener('abort', () => controller.abort(outer.reason), { once: true });
  }
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

// --- usage accounting ------------------------------------------------------

const usageLog = [];
let keepUsage = false;

/** USD for one call, or null when the model's prices are not known. */
function costUsd(model, usage) {
  if (!model || model.inputUsdPerMTok == null || model.outputUsdPerMTok == null) return null;
  const long = model.longPrompt && usage.inputTokens > model.longPrompt.overInputTokens ? model.longPrompt : null;
  const inPrice = long ? long.inputUsdPerMTok : model.inputUsdPerMTok;
  const outPrice = long ? long.outputUsdPerMTok : model.outputUsdPerMTok;
  const cacheRead = usage.cachedInputTokens || 0;
  const cacheWrite = usage.cacheWriteInputTokens || 0;
  const uncached = Math.max(0, usage.inputTokens - cacheRead - cacheWrite);
  // A 5-minute cache write costs 1.25x the input price; a cache read its own
  // price (or, where none is sourced, the full input price - an upper bound).
  const readPrice = model.cacheReadUsdPerMTok ?? inPrice;
  const usd =
    (uncached * inPrice + cacheWrite * inPrice * 1.25 + cacheRead * readPrice + usage.outputTokens * outPrice) / 1e6;
  return Math.round(usd * 1e6) / 1e6;
}

/** This process's calls so far (empty unless reportUsageOnExit() was called), for RESULT_JSON's llmUsage field. */
function llmUsage() {
  return usageLog.map((e) => ({ ...e }));
}

/** Usage a child script reported (RESULT_JSON llmUsage or its LLM_USAGE_JSON line), added to this process's. */
function absorbChildUsage(output) {
  const text = String(output || '');
  const line = text.split('\n').reverse().find((l) => l.startsWith('LLM_USAGE_JSON:'));
  if (!line || !keepUsage) return;
  try {
    const entries = JSON.parse(line.slice('LLM_USAGE_JSON:'.length));
    if (Array.isArray(entries)) for (const e of entries) usageLog.push({ ...e, via: 'child' });
  } catch {
    // a malformed line only loses the child's metering
  }
}

/**
 * For one-shot scripts: keep every call's usage in this process's log (see
 * llmUsage / absorbChildUsage) and print it once on exit as an LLM_USAGE_JSON
 * line, whether the script succeeded or failed - the RESULT_JSON of a failed
 * run is never printed. A sync write: an exit handler cannot wait.
 * Idempotent. A long-lived process should use onUsage instead.
 */
function reportUsageOnExit() {
  if (keepUsage) return;
  keepUsage = true;
  process.on('exit', () => {
    if (usageLog.length === 0) return;
    try {
      fs.writeSync(1, `LLM_USAGE_JSON:${JSON.stringify(llmUsage())}\n`);
    } catch {
      // stdout closed - nothing to report to
    }
  });
}

// --- the call ----------------------------------------------------------------

/**
 * One model call.
 *   model            a catalogue entry (resolveModel) or a model id
 *   role             'generation' | 'chat' (effort, default timeout, metering)
 *   system           stable instructions (cached on Claude); optional
 *   inlineSystem     true: on Gemini, send `system` as the start of the prompt (as
 *                    the script always did) instead of as a system instruction
 *   prompt           this call's input (the user turn)
 *   history          earlier turns, [{role: 'user'|'model', parts: [{text}]}]; optional
 *   json             null, or { schema } to ask for JSON (parsed into `parsed`)
 *   maxOutputTokens  optional ceiling (default: the provider's / the model's)
 *   timeoutMs        optional; default by role
 *   signal           optional caller abort signal
 *   onRetry          optional (waitMs, err) => void
 *   onUsage          optional (entry) => void, called once per successful call with
 *                    { model, requestedModel, provider, role, inputTokens, outputTokens,
 *                    cachedInputTokens, costUsd }; an exception it throws propagates
 *                    (metering is not silently lost)
 * Returns { text, parsed, usage, model, provider, stopReason }.
 */
async function generateText({ model, role, system = null, inlineSystem = false, prompt, history = null, json = null, maxOutputTokens, timeoutMs, signal, onRetry, onUsage }) {
  const entry = typeof model === 'string' ? getModel(model) : model;
  if (!entry) throw new LlmConfigError(`unknown model "${model}"`);
  const provider = PROVIDERS[entry.provider];
  if (!provider) throw new LlmConfigError(`no provider for "${entry.provider}"`);
  if (!TIMEOUTS_MS[role]) throw new LlmConfigError(`unknown model role "${role}"`);

  const deadline = deadlineSignal(timeoutMs || TIMEOUTS_MS[role], signal);
  let result;
  try {
    result = await withRetry(
      () =>
        provider.generate({
          model: entry,
          system,
          inlineSystem,
          prompt,
          history,
          json,
          maxOutputTokens,
          signal: deadline.signal,
          sampling: DETERMINISTIC,
          effort: EFFORT[role],
        }),
      { onRetry }
    );
  } finally {
    deadline.clear();
  }

  const served = getModel(result.servedModelId) || entry;
  const usage = result.usage;
  const usageEntry = {
    model: served.id,
    requestedModel: entry.id,
    provider: entry.provider,
    role,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    costUsd: costUsd(getModel(result.servedModelId), usage),
  };
  if (keepUsage) usageLog.push(usageEntry);
  if (onUsage) onUsage({ ...usageEntry });

  let parsed;
  if (json) {
    try {
      parsed = JSON.parse(result.text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, ''));
    } catch (err) {
      throw new Error(`Model answer is not valid JSON (${err.message})`);
    }
  }
  return { text: result.text, parsed, usage, model: served.id, provider: entry.provider, stopReason: result.stopReason };
}

/** Test hook: replace a provider's SDK client factory (no network). */
function _setClientFactory(providerName, factory) {
  PROVIDERS[providerName].setClientFactory(factory);
}

module.exports = {
  generateText,
  resolveModel,
  isRetryable,
  withRetry,
  costUsd,
  llmUsage,
  absorbChildUsage,
  reportUsageOnExit,
  ROLE_ENV,
  TIMEOUTS_MS,
  DETERMINISTIC,
  LlmError,
  LlmConfigError,
  LlmRefusalError,
  LlmTruncatedError,
  _setClientFactory,
};
