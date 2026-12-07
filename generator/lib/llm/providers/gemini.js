// Gemini provider (@google/generative-ai). Behaviour as before the layer
// existed: temperature 0 + topK 1 (see DETERMINISTIC in lib/llm/index.js),
// the deadline as an abort signal, multi-turn through startChat.
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { LlmConfigError, LlmRefusalError, LlmTruncatedError, LlmStalledError } = require('../errors');
const { createWatchdog, chainedController } = require('../stall');

let clientFactory = (apiKey) => new GoogleGenerativeAI(apiKey);

function setClientFactory(factory) {
  clientFactory = factory;
}

// stream: true reads the answer chunk by chunk (generateContentStream), so
// onText sees it as it arrives, a stalled stream can be aborted and the
// usage seen so far is kept in `track` (see the Claude provider).
async function generate({ model, system, prompt, cachedPrefix, history, json, maxOutputTokens, signal, sampling, inlineSystem, stream = false, onText, stall, track = {} }) {
  // No explicit caching on this provider: the stable prefix is just the start of the prompt.
  if (cachedPrefix) prompt = `${[].concat(cachedPrefix).filter(Boolean).map((x) => (typeof x === 'string' ? x : x.text)).join('\n\n')}\n\n${prompt}`;
  track.chars = 0;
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
  const { controller, detach } = chainedController(signal);
  let stalledFor = null;
  const watchdog =
    stream && stall
      ? createWatchdog({
          ...stall,
          onStall: (reason) => {
            stalledFor = reason;
            controller.abort(new Error(`stalled: ${reason}`));
          },
        })
      : null;
  const genModel = clientFactory(apiKey).getGenerativeModel(
    { model: model.id, ...(system ? { systemInstruction: system } : {}), generationConfig },
    { signal: controller.signal }
  );
  let response;
  try {
    if (stream) {
      const chat = history && history.length ? genModel.startChat({ history }) : null;
      const result = chat ? await chat.sendMessageStream(prompt) : await genModel.generateContentStream(prompt);
      for await (const chunk of result.stream) {
        watchdog?.event();
        let piece = '';
        try {
          piece = chunk.text();
        } catch {
          // a chunk without text (blocked / finish-only); the final response below says why
        }
        const meta = chunk.usageMetadata;
        if (meta) {
          track.inputTokens = meta.promptTokenCount || track.inputTokens || 0;
          track.outputTokens = (meta.candidatesTokenCount || 0) + (meta.thoughtsTokenCount || 0);
        }
        if (piece) {
          track.chars += piece.length;
          watchdog?.progress();
          if (onText) onText(piece);
        }
      }
      response = await result.response;
    } else {
      const result = history && history.length
        ? await genModel.startChat({ history }).sendMessage(prompt)
        : await genModel.generateContent(prompt);
      response = result.response;
    }
  } catch (err) {
    if (stalledFor) throw new LlmStalledError(`Gemini stream stalled (${stalledFor})`, { stopReason: 'stalled' });
    throw err;
  } finally {
    watchdog?.stop();
    detach();
  }
  const finalMeta = response.usageMetadata || {};
  track.inputTokens = finalMeta.promptTokenCount || track.inputTokens || 0;
  track.outputTokens = (finalMeta.candidatesTokenCount || 0) + (finalMeta.thoughtsTokenCount || 0) || track.outputTokens || 0;
  track.cachedInputTokens = finalMeta.cachedContentTokenCount || 0;
  track.final = true;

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
