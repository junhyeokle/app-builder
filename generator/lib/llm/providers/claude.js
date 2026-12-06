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
//     cannot run into the HTTP timeout of a non-streaming request;
//   - no assistant prefill: the conversation always ends with the user turn;
//   - the stable system prompt carries cache_control, volatile content
//     follows in the messages;
//   - where available, the server-side refusal fallback ("fallbacks":
//     "default", beta server-side-fallback-2026-07-01): a declined request
//     is re-run on a fallback model inside the same call; the cost is then
//     priced at the model that served it.
const Anthropic = require('@anthropic-ai/sdk');
const { LlmConfigError, LlmRefusalError, LlmTruncatedError } = require('../errors');

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

// maxRetries 0: lib/llm/index.js owns the retry policy for every provider,
// and two retry loops stacked would multiply the wait.
let clientFactory = (apiKey) => new Anthropic({ apiKey, maxRetries: 0 });

function setClientFactory(factory) {
  clientFactory = factory;
}

// History is stored in one neutral shape for both providers (the one the
// discovery sessions already use): [{ role: 'user' | 'model', parts: [{ text }] }].
function toMessages(history, prompt) {
  const messages = (history || []).map((turn) => ({
    role: turn.role === 'model' ? 'assistant' : 'user',
    content: (turn.parts || []).map((p) => p.text || '').join(''),
  }));
  messages.push({ role: 'user', content: prompt });
  return messages;
}

function buildRequest({ model, system, prompt, history, json, maxOutputTokens, effort }) {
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
    messages: toMessages(history, userPrompt),
  };
  if (system) params.system = [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }];
  if (caps.thinking === 'explicit-adaptive') params.thinking = { type: 'adaptive' };
  if (Object.keys(outputConfig).length) params.output_config = outputConfig;
  if (caps.refusalFallback) {
    params.betas = [FALLBACK_BETA];
    params.fallbacks = 'default';
  }
  return params;
}

async function generate(args) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new LlmConfigError('ANTHROPIC_API_KEY is not set in generator/.env');
  const client = clientFactory(apiKey);
  const params = buildRequest(args);
  const api = params.betas ? client.beta.messages : client.messages;
  const message = await api.stream(params, { signal: args.signal }).finalMessage();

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
  const u = message.usage || {};
  const cacheRead = u.cache_read_input_tokens || 0;
  const cacheWrite = u.cache_creation_input_tokens || 0;
  return {
    text,
    stopReason: message.stop_reason,
    servedModelId: message.model || args.model.id,
    usage: {
      inputTokens: (u.input_tokens || 0) + cacheRead + cacheWrite,
      outputTokens: u.output_tokens || 0,
      cachedInputTokens: cacheRead,
      cacheWriteInputTokens: cacheWrite,
    },
  };
}

module.exports = { generate, buildRequest, setClientFactory };
