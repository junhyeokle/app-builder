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
const { getModel } = require('./catalog');
const { LlmError, LlmConfigError, LlmRefusalError, LlmTruncatedError, LlmStalledError } = require('./errors');
const gemini = require('./providers/gemini');
const claude = require('./providers/claude');

const PROVIDERS = { gemini, claude };

// Which env variable chooses the model for a role. Unset = today's default.
const ROLE_ENV = { generation: 'APP_BUILDER_GENERATION_MODEL', chat: 'APP_BUILDER_CHAT_MODEL' };

// Per-request ceilings. A conversational turn that has not answered in 90s is
// not going to. A generation call's ceiling follows from how much it may
// write: 90s plus maxOutputTokens at half the measured Claude rate (60 of
// ~125 tokens/s). It replaces the flat 10 minutes, which every heavy app
// (70-128k tokens, ~15 minutes of output) ran into while the answer was
// still being written. A caller with a build budget passes a smaller
// `timeoutMs`; a stream that stops moving is caught by the stall check
// below, long before the ceiling.
const TIMEOUTS_MS = { chat: 90_000 };
const GENERATION_BASE_MS = 90_000;
const ASSUMED_TOKENS_PER_SEC = 60;

/** The hard ceiling of one call, in ms. */
function callCeilingMs(role, model, maxOutputTokens) {
  if (role !== 'generation') return TIMEOUTS_MS[role];
  const entry = typeof model === 'string' ? getModel(model) : model;
  const tokens = maxOutputTokens || entry?.maxOutputTokens || 32768;
  return GENERATION_BASE_MS + Math.ceil((tokens / ASSUMED_TOKENS_PER_SEC) * 1000);
}

// Stall detection for a generation stream (lib/llm/stall.js): no event at
// all (a keep-alive ping counts) for eventMs, or no new output for
// progressMs. A thinking model can be quiet for minutes before its first
// text, and how long exactly is unmeasured, so the progress limit is
// generous: a false stall throws away a working call, a late one only waits.
// Gemini sends nothing while it thinks, hence the same wide limit on both.
const STALL_MS = {
  // Measured 2026-12-06: Opus 5.5 planning a heavy app sent no stream event
  // at all for over 120 s while thinking, so the event limit cannot be
  // shorter than the progress limit.
  claude: { eventMs: 600_000, progressMs: 600_000 },
  gemini: { eventMs: 600_000, progressMs: 600_000 },
};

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
 * The model for a role, from its environment variable (validated). Throws
 * LlmConfigError when the variable is unset (there is no default model: no
 * call ever runs on a model nobody chose), for an unknown id, a model that is
 * not selectable, or one that does not serve the role - call it before any
 * work starts.
 */
function resolveModel(role, { env = process.env } = {}) {
  const envVar = ROLE_ENV[role];
  if (!envVar) throw new LlmConfigError(`unknown model role "${role}"`);
  const requested = env[envVar] && env[envVar].trim();
  if (!requested) {
    throw new LlmConfigError(`${envVar} is not set: name the ${role} model (e.g. ${envVar}=${role === 'chat' ? 'claude-haiku-5-5' : 'claude-sonnet-5-5'})`);
  }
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
  // The caller took text from this attempt (onText); a second attempt would
  // start the answer over, so the caller decides (continuation) instead.
  if (err?.partialOutput) return false;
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
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`LLM request timed out after ${timeoutMs} ms`));
  }, timeoutMs);
  timer.unref?.();
  if (outer) {
    if (outer.aborted) controller.abort(outer.reason);
    else outer.addEventListener('abort', () => controller.abort(outer.reason), { once: true });
  }
  return { signal: controller.signal, clear: () => clearTimeout(timer), timedOut: () => timedOut };
}

// --- usage accounting ------------------------------------------------------

const usageLog = [];
let keepUsage = false;

// Calls in flight, so a process that exits while one is running (cancelled,
// killed by a timeout) still reports what that call had cost so far.
const inflight = new Set();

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
    const entries = [...llmUsage(), ...[...inflight].map((f) => partialEntry(f, 'aborted')).filter(Boolean)];
    if (entries.length === 0) return;
    try {
      fs.writeSync(1, `LLM_USAGE_JSON:${JSON.stringify(entries)}\n`);
    } catch {
      // stdout closed - nothing to report to
    }
  });
}

/**
 * The usage entry of a call that did not finish, or null when it had cost
 * nothing yet. Input is from message_start. Output is exact only once the
 * final message arrived (max_tokens, refusal); before that the stream gives
 * no count (Claude sends one message_delta, at the very end), so it is
 * ESTIMATED from the characters received, text and visible thinking, at 3 per
 * token, and the entry says so (`estimated: true`). Limit: thinking that is
 * never streamed (display omitted) is billed but invisible, so a call cut
 * during a long silent thinking phase is under-counted.
 */
function partialEntry(flight, outcome) {
  const t = flight.track;
  const seen = (t.chars || 0) + (t.thinkingChars || 0);
  if (!t.inputTokens && !t.outputTokens && !seen) return null;
  const estimated = !t.final;
  const usage = {
    inputTokens: t.inputTokens || 0,
    outputTokens: t.final ? t.outputTokens || 0 : Math.max(t.outputTokens || 0, Math.ceil(seen / 3)),
    cachedInputTokens: t.cachedInputTokens || 0,
    cacheWriteInputTokens: t.cacheWriteInputTokens || 0,
  };
  const served = getModel(t.servedModelId) || flight.entry;
  return {
    model: served.id,
    requestedModel: flight.entry.id,
    provider: flight.entry.provider,
    role: flight.role,
    ...usage,
    costUsd: costUsd(served, usage),
    outcome,
    thinkingChars: t.thinkingChars || 0,
    ...(estimated ? { estimated: true } : {}),
  };
}

function outcomeOf(err, deadline, outer) {
  if (err instanceof LlmTruncatedError) return 'truncated';
  if (err instanceof LlmStalledError) return 'stalled';
  if (err instanceof LlmRefusalError) return 'refused';
  if (deadline.timedOut()) return 'timeout';
  if (outer?.aborted || err?.name === 'AbortError' || err?.name === 'APIUserAbortError') return 'aborted';
  return 'failed';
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
 *   cachedPrefix     optional stable text (or a list of blocks, append-only) that leads the user turn and is cached on
 *                    Claude (a second breakpoint after `system`); on Gemini it is
 *                    simply the start of the prompt
 *   cacheTtl         optional '1h': the system prompt and the first cachedPrefix block are
 *                    cached for an hour (written at 2x) instead of 5 minutes - for a build
 *                    whose first call outlasts 5 minutes
 *   effort           optional 'low' | 'medium' | 'high' | 'xhigh' replacing the role's default
 *                    (a level the model does not accept is not sent); the caller reads any env
 *   maxOutputTokens  optional ceiling (default: the provider's / the model's)
 *   timeoutMs        optional; default: chat 90s, generation callCeilingMs()
 *   onText           optional (delta) => void: the answer as it streams (generation
 *                    role). A call that fails after text was delivered is not retried
 *                    - the caller keeps what it received and decides (continuation) -
 *                    and its error carries `llmOutcome`
 *   stall            optional { eventMs, progressMs } overriding the stall limits, or
 *                    false to turn the check off (generation role)
 *   signal           optional caller abort signal
 *   onRetry          optional (waitMs, err) => void
 *   onUsage          optional (entry) => void, called once per call that cost anything -
 *                    finished or not - with { model, requestedModel, provider, role,
 *                    inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens,
 *                    costUsd, outcome }. outcome is 'completed', or 'truncated' |
 *                    'stalled' | 'timeout' | 'aborted' | 'refused' | 'failed' for a call
 *                    that did not finish (`estimated: true` when its output count is
 *                    inferred from the text received). An exception it throws propagates
 *                    (metering is not silently lost)
 * Returns { text, parsed, usage, model, provider, stopReason }.
 */
async function generateText({ model, role, system = null, inlineSystem = false, prompt, cachedPrefix = null, cacheTtl, effort, history = null, json = null, maxOutputTokens, timeoutMs, signal, onRetry, onUsage, onText, stall }) {
  const entry = typeof model === 'string' ? getModel(model) : model;
  if (!entry) throw new LlmConfigError(`unknown model "${model}"`);
  const provider = PROVIDERS[entry.provider];
  if (!provider) throw new LlmConfigError(`no provider for "${entry.provider}"`);
  if (!EFFORT[role]) throw new LlmConfigError(`unknown model role "${role}"`);

  const streamed = role === 'generation';
  const stallLimits = streamed && stall !== false ? { ...STALL_MS[entry.provider], ...(stall || {}) } : null;
  const deadline = deadlineSignal(timeoutMs || callCeilingMs(role, entry, maxOutputTokens), signal);
  let result;
  try {
    result = await withRetry(
      async () => {
        const track = { chars: 0, thinkingChars: 0, final: false, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, servedModelId: null };
        const flight = { entry, role, track };
        inflight.add(flight);
        try {
          return await provider.generate({
            model: entry,
            system,
            inlineSystem,
            prompt,
            cachedPrefix,
            history,
            json,
            maxOutputTokens,
            signal: deadline.signal,
            sampling: DETERMINISTIC,
            effort: effort || EFFORT[role],
            cacheTtl,
            stream: streamed,
            stall: stallLimits,
            onText,
            track,
          });
        } catch (err) {
          // What the failed attempt had cost is reported before the error
          // moves on: a cut-off answer is billed like any other.
          const outcome = outcomeOf(err, deadline, signal);
          const partial = partialEntry(flight, outcome);
          if (partial) {
            if (keepUsage) usageLog.push(partial);
            if (onUsage) onUsage({ ...partial });
          }
          if (err && typeof err === 'object') {
            err.llmOutcome = outcome;
            if (onText && track.chars > 0 && !(err instanceof LlmError)) err.partialOutput = true;
          }
          throw err;
        } finally {
          inflight.delete(flight);
        }
      },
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
    cacheWriteInputTokens: usage.cacheWriteInputTokens || 0,
    costUsd: costUsd(getModel(result.servedModelId), usage),
    outcome: 'completed',
    thinkingChars: result.thinkingChars || 0,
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
  callCeilingMs,
  STALL_MS,
  DETERMINISTIC,
  LlmError,
  LlmConfigError,
  LlmRefusalError,
  LlmTruncatedError,
  LlmStalledError,
  _setClientFactory,
};
