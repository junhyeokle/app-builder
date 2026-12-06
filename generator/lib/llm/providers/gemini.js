// Gemini provider (@google/generative-ai). Behaviour as before the layer
// existed: temperature 0 + topK 1 (see DETERMINISTIC in lib/llm/index.js),
// the deadline as an abort signal, multi-turn through startChat.
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { LlmConfigError, LlmRefusalError, LlmTruncatedError } = require('../errors');

let clientFactory = (apiKey) => new GoogleGenerativeAI(apiKey);

function setClientFactory(factory) {
  clientFactory = factory;
}

async function generate({ model, system, prompt, history, json, maxOutputTokens, signal, sampling, inlineSystem }) {
  // inlineSystem: this script always sent its rules as the start of the
  // prompt, not as a system instruction; kept that way on Gemini so the
  // prompts it was tuned on do not change.
  if (system && inlineSystem) {
    prompt = `${system}\n\n${prompt}`;
    system = null;
  }
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new LlmConfigError('GEMINI_API_KEY is not set in generator/.env');
  const generationConfig = { ...(model.capabilities.sampling ? sampling : {}) };
  if (maxOutputTokens) generationConfig.maxOutputTokens = maxOutputTokens;
  if (json) {
    generationConfig.responseMimeType = 'application/json';
    if (json.schema) generationConfig.responseSchema = json.schema;
  }
  const genModel = clientFactory(apiKey).getGenerativeModel(
    { model: model.id, ...(system ? { systemInstruction: system } : {}), generationConfig },
    { signal }
  );
  const result = history && history.length
    ? await genModel.startChat({ history }).sendMessage(prompt)
    : await genModel.generateContent(prompt);
  const response = result.response;

  const blocked = response.promptFeedback?.blockReason;
  if (blocked) throw new LlmRefusalError(`Gemini blocked the prompt (${blocked})`, { stopReason: blocked });
  const finishReason = response.candidates?.[0]?.finishReason || null;
  if (finishReason === 'SAFETY' || finishReason === 'PROHIBITED_CONTENT' || finishReason === 'BLOCKLIST') {
    throw new LlmRefusalError(`Gemini stopped the answer (${finishReason})`, { stopReason: finishReason });
  }
  const text = response.text();
  if (finishReason === 'MAX_TOKENS') {
    throw new LlmTruncatedError(`Gemini answer reached the output limit (${maxOutputTokens || 'default'} tokens)`, {
      stopReason: finishReason,
      partialText: text,
    });
  }
  const meta = response.usageMetadata || {};
  return {
    text,
    stopReason: finishReason,
    servedModelId: model.id,
    usage: {
      inputTokens: meta.promptTokenCount || 0,
      // Thinking tokens are billed as output.
      outputTokens: (meta.candidatesTokenCount || 0) + (meta.thoughtsTokenCount || 0),
      cachedInputTokens: meta.cachedContentTokenCount || 0,
      cacheWriteInputTokens: 0,
    },
  };
}

module.exports = { generate, setClientFactory };
