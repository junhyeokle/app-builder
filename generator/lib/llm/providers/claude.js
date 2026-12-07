// Claude provider (@anthropic-ai/sdk). The request is built from the model's
// capability flags in lib/llm/catalog.js, never from one fixed shape:
//   - no temperature / top_p / top_k (rejected on the API version this SDK sends);
//   - thinking: nothing sent where the model thinks by default (or always),
//     {type: "adaptive"} where it would otherwise not think, nothing for
//     budget-only models (no budget_tokens anywhere);
//   - effort in output_config, only where the model accepts the level;
//   - JSON through output_config.format where structured outputs exist,
//     otherwise an instruction in the prompt (the caller parses either way);
//   - always streamed and collected with finalMessage(), so a long answer
//     cannot run into the HTTP timeout of a non-streaming request; the text
//     is handed to onText as it arrives, the usage seen so far is kept in
//     `track` (so a cut-off call can still be metered) and a stalled stream
//     is aborted (lib/llm/stall.js);
//   - no assistant prefill: the conversation always ends with the user turn;
//   - the stable system prompt carries cache_control, volatile content
//     follows in the messages;
//   - where available, the server-side refusal fallback ("fallbacks":
//     "default", beta server-side-fallback-2026-07-01): a declined request
//     is re-run on a fallback model inside the same call; the cost is then
//     priced at the model that served it.
const Anthropic = require('@anthropic-ai/sdk');
const { LlmConfigError, LlmRefusalError, LlmTruncatedError, LlmStalledError } = require('../errors');
const { createWatchdog, chainedController } = require('../stall');

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

// maxRetries 0: lib/llm/index.js owns the retry policy for every provider,
// and two retry loops stacked would multiply the wait.
let clientFactory = (apiKey) => new Anthropic({ apiKey, maxRetries: 0 });

function setClientFactory(factory) {
  clientFactory = factory;
}

// History is stored in one neutral shape for both providers (the one the
// discovery sessions already use): [{ role: 'user' | 'model', parts: [{ text }] }].
// cachedPrefix: stable text that goes first in the user turn, or a list of
// such blocks (the request, then the files finished so far, append-only), so
// that each call can reuse what the previous one wrote to the cache. At most
// 4 cache breakpoints exist per request: the system prompt takes one, the
// first block one, the rest go to the LAST blocks (an earlier call's
// breakpoint is found again by the cache's look-back over earlier blocks).
// `prompt` follows, uncached.
function cachedBlocks(cachedPrefix, hasSystem) {
  // An item is a string, or { text, ttl: '5m' | '1h', cache: false }.
  const items = (Array.isArray(cachedPrefix) ? cachedPrefix : [cachedPrefix])
    .filter(Boolean)
    .map((x) => (typeof x === 'string' ? { text: x } : x));
  const allowed = 4 - (hasSystem ? 1 : 0);
  const marked = new Set();
  if (items[0] && items[0].cache !== false) marked.add(0);
  for (let i = items.length - 1; i > 0 && marked.size < allowed; i--) if (items[i].cache !== false) marked.add(i);
  return items.map((it, i) => ({ type: 'text', text: it.text, ...(marked.has(i) ? { cache_control: cacheControl(it.ttl) } : {}) }));
}

// A longer-lived entry (1h, written at 2x) must come before a shorter one (5m, 1.25x).
const cacheControl = (ttl) => ({ type: 'ephemeral', ...(ttl === '1h' ? { ttl: '1h' } : {}) });

function toMessages(history, prompt, cachedPrefix, hasSystem) {
  const messages = (history || []).map((turn) => ({
    role: turn.role === 'model' ? 'assistant' : 'user',
    content: (turn.parts || []).map((p) => p.text || '').join(''),
  }));
  messages.push({
    role: 'user',
    content: cachedPrefix && (!Array.isArray(cachedPrefix) || cachedPrefix.length)
      ? [...cachedBlocks(cachedPrefix, hasSystem), { type: 'text', text: prompt }]
      : prompt,
  });
  return messages;
}

function buildRequest({ model, system, prompt, history, json, maxOutputTokens, effort, cachedPrefix, cacheTtl, onText }) {
  const caps = model.capabilities;
  let userPrompt = prompt;
  const outputConfig = {};
  if (caps.effortLevels && effort && caps.effortLevels.includes(effort)) outputConfig.effort = effort;
  if (json && caps.structuredOutput && json.schema) {
    outputConfig.format = { type: 'json_schema', schema: json.schema };
  } else if (json) {
    userPrompt +=
      '\n\nRespond with only the JSON value - no code fences, no text before or after it.' +
      (json.schema ? `\nIt must match this JSON schema:\n${JSON.stringify(json.schema)}` : '');
  }
  const params = {
    model: model.id,
    max_tokens: maxOutputTokens || model.maxOutputTokens,
    messages: toMessages(history, userPrompt, cachedPrefix, !!system),
  };
  if (system) params.system = [{ type: 'text', text: system, cache_control: cacheControl(cacheTtl) }];
  if (caps.thinking === 'explicit-adaptive') params.thinking = { type: 'adaptive' };
  // A streamed build asks for the summarized thinking text. With the default
  // (omitted) Opus 5.5 sent nothing at all for over ten minutes while planning
  // a heavy app (measured 2026-12-06): no way to tell thinking from a dead
  // stream, and no way to estimate what a cut call cost.
  if (onText && caps.thinking && caps.thinking !== 'none' && caps.thinking !== 'budget-only') {
    params.thinking = { type: 'adaptive', display: 'summarized' };
  }
  if (Object.keys(outputConfig).length) params.output_config = outputConfig;
  if (caps.refusalFallback) {
    params.betas = [FALLBACK_BETA];
    params.fallbacks = 'default';
  }
  return params;
}

function usageOf(u = {}) {
  const cacheRead = u.cache_read_input_tokens || 0;
  const cacheWrite = u.cache_creation_input_tokens || 0;
  return {
    inputTokens: (u.input_tokens || 0) + cacheRead + cacheWrite,
    outputTokens: u.output_tokens || 0,
    cachedInputTokens: cacheRead,
    cacheWriteInputTokens: cacheWrite,
  };
}

// args.track (optional, from lib/llm/index.js) is filled while the stream
// runs: { chars, inputTokens, outputTokens, cachedInputTokens,
// cacheWriteInputTokens, servedModelId }. It is what a call that never
// finishes is metered from. args.onText(delta) gets each piece of text as it
// arrives; args.stall = { eventMs, progressMs } turns stall detection on.
async function generate(args) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new LlmConfigError('ANTHROPIC_API_KEY is not set in generator/.env');
  const client = clientFactory(apiKey);
  const params = buildRequest(args);
  const api = params.betas ? client.beta.messages : client.messages;
  const track = args.track || {};
  track.chars = 0;

  const { controller, detach } = chainedController(args.signal);
  let stalledFor = null;
  const watchdog = args.stall
    ? createWatchdog({
        ...args.stall,
        onStall: (reason) => {
          stalledFor = reason;
          controller.abort(new Error(`stalled: ${reason}`));
        },
      })
    : null;

  let message;
  try {
    const stream = api.stream(params, { signal: controller.signal });
    stream.on('streamEvent', (event) => {
      watchdog?.event();
      if (event.type === 'message_start') {
        // Input side only: message_start carries output_tokens 1, not a count.
        const u = usageOf(event.message?.usage);
        Object.assign(track, { inputTokens: u.inputTokens, cachedInputTokens: u.cachedInputTokens, cacheWriteInputTokens: u.cacheWriteInputTokens });
        if (event.message?.model) track.servedModelId = event.message.model;
      } else if (event.type === 'message_delta') {
        const out = event.usage?.output_tokens || 0;
        if (out > (track.outputTokens || 0)) {
          track.outputTokens = out;
          watchdog?.progress();
        }
      }
    });
    // Thinking is billed output that never reaches onText; its visible part
    // (none, with the thinking display omitted) is counted for the estimate.
    stream.on('thinking', (delta) => {
      track.thinkingChars = (track.thinkingChars || 0) + delta.length;
      watchdog?.progress();
    });
    stream.on('text', (delta) => {
      track.chars += delta.length;
      watchdog?.progress();
      if (args.onText) args.onText(delta);
    });
    message = await stream.finalMessage();
  } catch (err) {
    if (stalledFor) throw new LlmStalledError(`Claude stream stalled (${stalledFor})`, { stopReason: 'stalled' });
    throw err;
  } finally {
    watchdog?.stop();
    detach();
  }
  // The final usage is the real one: from here on a refusal or a cut-off
  // answer is metered from it, not from the running figures.
  Object.assign(track, usageOf(message.usage), { final: true });
  if (message.model) track.servedModelId = message.model;

  if (message.stop_reason === 'refusal') {
    const category = message.stop_details?.category ?? null;
    throw new LlmRefusalError(`Claude declined the request${category ? ` (category: ${category})` : ''}`, {
      stopReason: 'refusal',
      category,
    });
  }
  const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (message.stop_reason === 'max_tokens') {
    throw new LlmTruncatedError(`Claude answer reached max_tokens (${params.max_tokens})`, {
      stopReason: 'max_tokens',
      partialText: text,
    });
  }
  return {
    text,
    thinkingChars: track.thinkingChars || 0,
    stopReason: message.stop_reason,
    servedModelId: message.model || args.model.id,
    usage: usageOf(message.usage),
  };
}

module.exports = { generate, buildRequest, setClientFactory };
