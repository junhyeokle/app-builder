// Probe for the provider-neutral LLM layer (lib/llm). No network: both SDKs
// are replaced by fakes, nothing is billed, no database is contacted, no
// generated app code is run.
//
//   1. catalogue: shape, ids, prices, selectability, defaults
//   2. model selection from APP_BUILDER_GENERATION_MODEL / APP_BUILDER_CHAT_MODEL
//   3. the Claude request per model (capability flags), and the Gemini one
//   4. refusal / max_tokens / missing key -> typed errors
//   5. retry policy
//   6. usage -> cost
//   7. every pipeline script end to end against stubbed SDKs (preload, as in
//      session-cancel-probe.js): freeform.js, freeform-analyze.js (-> freeform.js),
//      freeform-modify.js, analyze.js (-> generate.js), modify.js
//
// Usage: node scripts/llm-layer-probe.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const GENERATOR = path.resolve(__dirname, '..');
const catalog = require('../lib/llm/catalog');
const llm = require('../lib/llm');
const claudeProvider = require('../lib/llm/providers/claude');
const { claudeStream, specFromMessage, geminiStream } = require('./fixtures/fake-llm-sdk');

let failures = 0;
let checks = 0;
const check = (cond, msg, detail = '') => {
  checks++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}${!cond && detail ? `\n       ${detail}` : ''}`);
  if (!cond) failures++;
};
const throwsCode = (fn, code) => {
  try {
    fn();
    return false;
  } catch (err) {
    return err.code === code;
  }
};
const rejectsWith = async (promise, pred) => {
  try {
    await promise;
    return false;
  } catch (err) {
    return pred(err);
  }
};

// --- fakes for the SDK clients ------------------------------------------------
function fakeClaude(reply) {
  const calls = [];
  const api = (beta) => ({
    stream(params, options) {
      calls.push({ beta, params, options });
      return claudeStream(specFromMessage(typeof reply === 'function' ? reply(params, calls.length) : reply), options);
    },
    create() {
      throw new Error('non-streaming messages.create must not be used');
    },
  });
  return { calls, factory: () => ({ messages: api(false), beta: { messages: api(true) } }) };
}
const claudeMessage = (text, extra = {}) => ({
  model: extra.model,
  content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }],
  stop_reason: 'end_turn',
  stop_details: null,
  usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  ...extra,
});
function fakeGemini(response) {
  const calls = [];
  return {
    calls,
    factory: () => ({
      getGenerativeModel(params, options) {
        const call = { params, options };
        calls.push(call);
        const res = () => (typeof response === 'function' ? response() : response);
        return {
          async generateContent(prompt) {
            call.prompt = prompt;
            return { response: res() };
          },
          async generateContentStream(prompt) {
            call.prompt = prompt;
            call.streamed = true;
            return geminiStream(res());
          },
          startChat({ history }) {
            call.history = history;
            return {
              async sendMessage(prompt) {
                call.prompt = prompt;
                return { response: res() };
              },
              async sendMessageStream(prompt) {
                call.prompt = prompt;
                call.streamed = true;
                return geminiStream(res());
              },
            };
          },
        };
      },
    }),
  };
}
const geminiResponse = (text, finishReason = 'STOP', extra = {}) => ({
  text: () => text,
  candidates: [{ finishReason }],
  usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 40, thoughtsTokenCount: 10 },
  ...extra,
});

(async () => {
  process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || 'probe-key-not-real';
  process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'probe-key-not-real';

  // 1. catalogue ---------------------------------------------------------------
  const ids = catalog.MODELS.map((m) => m.id);
  check(new Set(ids).size === ids.length, 'catalogue: ids are unique');
  check(
    catalog.MODELS.filter((m) => m.provider === 'claude').every((m) => /^claude-[a-z]+-\d+(-\d+)?$/.test(m.id) && !/-\d{8}$/.test(m.id)),
    'catalogue: Claude ids are exact aliases, no date suffix'
  );
  const EXPECTED = {
    'claude-opus-5-5': [4, 20], 'claude-opus-5': [5, 25], 'claude-opus-4-8': [5, 25], 'claude-opus-4-7': [5, 25],
    'claude-opus-4-6': [5, 25], 'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5': [2, 10], 'claude-sonnet-4-6': [3, 15],
    'claude-haiku-5-5': [0.1, 0.5], 'claude-haiku-4-5': [1, 5], 'claude-fable-5-2': [8, 40],
  };
  check(
    Object.entries(EXPECTED).every(([id, [i, o]]) => catalog.getModel(id)?.inputUsdPerMTok === i && catalog.getModel(id)?.outputUsdPerMTok === o),
    'catalogue: every Claude price as specified (per 1M in/out)'
  );
  check(catalog.MODELS.filter((m) => m.provider === 'claude').length === Object.keys(EXPECTED).length, 'catalogue: exactly the specified Claude models');
  const fable = catalog.getModel('claude-fable-5-2');
  check(fable.tier === 'premium' && fable.status === 'hidden' && !fable.selectable, 'catalogue: Fable 5.2 is premium, listed, not selectable');
  const GEMINI_SELECTABLE = {
    pro: ['gemini-3.1-pro-preview', 'gemini-2.5-pro'],
    flash: ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-2.5-flash'],
    'flash-lite': ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite'],
  };
  const newestFirst = (provider, family) => catalog.listSelectable().filter((m) => m.provider === provider && m.family === family)
    .sort((a, b) => b.sortKey - a.sortKey).map((m) => m.id);
  check(Object.entries(GEMINI_SELECTABLE).every(([f, ids]) => JSON.stringify(newestFirst('gemini', f)) === JSON.stringify(ids)),
    'catalogue: selectable Gemini ids per family, newest first by sortKey', JSON.stringify(Object.keys(GEMINI_SELECTABLE).map((f) => newestFirst('gemini', f))));
  check(JSON.stringify(newestFirst('claude', 'opus')) === JSON.stringify(['claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6']),
    'catalogue: Claude Opus sorts newest first by sortKey ("5" above "4.8")');
  check(catalog.MODELS.filter((m) => m.provider === 'gemini' && !m.selectable).map((m) => m.id).join() === 'gemini-3-flash-preview',
    'catalogue: only the superseded gemini-3-flash-preview stays hidden');
  check(catalog.MODELS.filter((m) => m.family === 'pro').every((m) => m.roles.join() === 'generation') &&
    catalog.MODELS.filter((m) => m.family === 'flash' || m.family === 'flash-lite').every((m) => m.roles.join() === 'generation,chat'),
    'catalogue: Gemini Pro serves generation only; Flash / Flash-Lite serve both roles');
  check(catalog.MODELS.every((m) => Number.isInteger(m.sortKey) && m.sortKey === Number(m.version.split('.')[0]) * 100 + Number(m.version.split('.')[1] || 0)) &&
    catalog.getModel('gemini-3.1-flash-lite').sortKey === 301 && catalog.getModel('claude-opus-5').sortKey === 500,
    'catalogue: sortKey = major * 100 + minor on every entry');
  check(catalog.MODELS.every((m) => typeof m.familyLabel === 'string' && m.displayName.includes(m.familyLabel) && m.displayName.includes(m.version)),
    'catalogue: every displayName contains its familyLabel and version (clean UI grouping)');
  check(catalog.MODELS.filter((m) => m.provider === 'gemini').every((m) => m.inputUsdPerMTok === null), 'catalogue: Gemini prices are null (not sourced)');
  check(catalog.MODELS.filter((m) => m.provider === 'claude').every((m) => m.capabilities.sampling === false), 'catalogue: no Claude model takes sampling parameters');
  check(
    catalog.MODELS.every((m) =>
      ['generation', 'chat'].some((r) => m.roles.includes(r)) &&
      ['gemini', 'claude'].includes(m.provider) &&
      ['opus', 'sonnet', 'haiku', 'fable', 'pro', 'flash', 'flash-lite'].includes(m.family) &&
      ['standard', 'premium'].includes(m.tier) && ['available', 'hidden'].includes(m.status) &&
      Number.isInteger(m.maxOutputTokens) && typeof m.displayName === 'string' && typeof m.version === 'string'
    ),
    'catalogue: every entry has the required fields with valid values'
  );
  {
    let thrown = 0;
    for (const role of ['generation', 'chat']) {
      try { catalog.defaultModel(role); } catch (e) { if (/APP_BUILDER_(GENERATION|CHAT)_MODEL/.test(e.message)) thrown++; }
    }
    check(thrown === 2 && Object.keys(catalog.DEFAULTS).length === 0, 'catalogue: no default model for any role - asking for one throws, naming the variable');
  }
  check(catalog.listSelectable('chat').every((m) => m.selectable && m.roles.includes('chat')) && !catalog.listSelectable().some((m) => m.id === 'claude-fable-5-2'),
    'catalogue: listSelectable filters by role and selectability');
  const dumped = await runNode([path.join(__dirname, 'print-model-catalog.js')], {});
  let dump = null;
  try { dump = JSON.parse(dumped.out); } catch { dump = null; }
  check(dumped.code === 0 && dump && dump.models.length === catalog.MODELS.length && Object.keys(dump.defaults).length === 0,
    'print-model-catalog.js: valid JSON with every model and no defaults');

  // 2. selection ------------------------------------------------------------------
  check(throwsCode(() => llm.resolveModel('generation', { env: {} }), 'LLM_CONFIG'), 'select: unset generation model is refused, never a silent default');
  {
    let msg = '';
    try { llm.resolveModel('chat', { env: {} }); } catch (e) { msg = `${e.code} ${e.message}`; }
    check(/LLM_CONFIG/.test(msg) && /APP_BUILDER_CHAT_MODEL is not set/.test(msg), 'select: unset chat model is refused loudly, naming APP_BUILDER_CHAT_MODEL (no silent default)', msg);
  }
  check(throwsCode(() => llm.resolveModel('generation', { env: {}, fallbackId: 'gemini-3.1-flash-lite' }), 'LLM_CONFIG'), 'select: no caller-supplied fallback model either');
  check(llm.resolveModel('generation', { env: { APP_BUILDER_GENERATION_MODEL: ' claude-opus-5-5 ' } }).id === 'claude-opus-5-5', 'select: env picks a Claude model');
  check(throwsCode(() => llm.resolveModel('generation', { env: { APP_BUILDER_GENERATION_MODEL: 'claude-opus-5-5-20260401' } }), 'LLM_CONFIG'), 'select: unknown / date-suffixed id rejected');
  check(throwsCode(() => llm.resolveModel('chat', { env: { APP_BUILDER_CHAT_MODEL: 'claude-fable-5-2' } }), 'LLM_CONFIG'), 'select: premium Fable rejected');
  check(throwsCode(() => llm.resolveModel('chat', { env: { APP_BUILDER_CHAT_MODEL: 'gemini-3-flash-preview' } }), 'LLM_CONFIG'), 'select: hidden Gemini model rejected');
  check(throwsCode(() => llm.resolveModel('chat', { env: { APP_BUILDER_CHAT_MODEL: 'gemini-2.5-pro' } }), 'LLM_CONFIG') &&
    llm.resolveModel('generation', { env: { APP_BUILDER_GENERATION_MODEL: 'gemini-2.5-pro' } }).id === 'gemini-2.5-pro' &&
    llm.resolveModel('chat', { env: { APP_BUILDER_CHAT_MODEL: 'gemini-3.8-flash' } }).id === 'gemini-3.8-flash',
    'select: Gemini Pro accepted for generation, rejected for chat; Flash accepted for chat');
  check(throwsCode(() => llm.resolveModel('review', { env: {} }), 'LLM_CONFIG'), 'select: unknown role rejected');
  let cfgErr = null;
  try { llm.resolveModel('chat', { env: { APP_BUILDER_CHAT_MODEL: 'nope' } }); } catch (e) { cfgErr = e; }
  check(cfgErr instanceof llm.LlmConfigError && /[가-힣]/.test(cfgErr.userMessage) && cfgErr.message.startsWith('LLM_CONFIG:'),
    'select: LlmConfigError carries a Korean user message and a stable code');

  // 3. request shape --------------------------------------------------------------
  const schema = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false };
  const shapes = {};
  for (const m of catalog.MODELS.filter((x) => x.provider === 'claude')) {
    shapes[m.id] = claudeProvider.buildRequest({ model: m, system: 'RULES', prompt: 'P', history: [{ role: 'user', parts: [{ text: 'u' }] }, { role: 'model', parts: [{ text: 'm' }] }], json: { schema }, effort: 'high' });
  }
  const all = Object.values(shapes);
  check(all.every((p) => !('temperature' in p) && !('top_p' in p) && !('top_k' in p)), 'claude: no temperature / top_p / top_k on any model');
  check(all.every((p) => !p.thinking || (p.thinking.type === 'adaptive' && !('budget_tokens' in p.thinking))), 'claude: never budget_tokens; thinking only adaptive');
  check(['claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-sonnet-4-6'].every((id) => shapes[id].thinking?.type === 'adaptive'),
    'claude: {type:"adaptive"} sent where thinking is otherwise off (Opus 4.8/4.7/4.6, Sonnet 4.6)');
  check(['claude-opus-5-5', 'claude-fable-5-2', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5', 'claude-haiku-4-5'].every((id) => !shapes[id].thinking),
    'claude: no thinking field where thinking is default / always on, nor on Haiku 4.5');
  check(shapes['claude-haiku-4-5'].output_config?.effort === undefined && shapes['claude-opus-5-5'].output_config.effort === 'high',
    'claude: effort only where accepted (none on Haiku 4.5)');
  const xhigh = claudeProvider.buildRequest({ model: catalog.getModel('claude-opus-4-6'), prompt: 'P', effort: 'xhigh' });
  check(!xhigh.output_config, 'claude: an effort level the model lacks is not sent (xhigh on Opus 4.6)');
  check(shapes['claude-opus-5-5'].output_config.format?.type === 'json_schema' && shapes['claude-opus-5-5'].output_config.format.schema === schema,
    'claude: JSON through output_config.format (json_schema) where structured outputs exist');
  const noSO = shapes['claude-opus-4-7'];
  check(!noSO.output_config?.format && /Respond with only the JSON value/.test(noSO.messages.at(-1).content),
    'claude: without structured outputs (Opus 4.7) the JSON instruction goes into the user turn');
  check(all.every((p) => p.messages.at(-1).role === 'user'), 'claude: conversation always ends with the user turn (no prefill)');
  check(shapes['claude-opus-5-5'].messages.map((x) => x.role).join(',') === 'user,assistant,user', 'claude: neutral history -> user / assistant messages');
  check(all.every((p) => p.system[0].text === 'RULES' && p.system[0].cache_control?.type === 'ephemeral'), 'claude: system prompt carries cache_control');
  check(['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-2'].every((id) => shapes[id].fallbacks === 'default' && shapes[id].betas[0] === 'server-side-fallback-2026-07-01') &&
    !shapes['claude-haiku-5-5'].fallbacks && !shapes['claude-opus-4-8'].betas,
    'claude: server-side refusal fallback only where available');
  check(shapes['claude-opus-5-5'].max_tokens === 128000 && shapes['claude-haiku-4-5'].max_tokens === 64000, 'claude: default max_tokens is the model ceiling');

  let fc = fakeClaude(claudeMessage('{"a":"x"}', { model: 'claude-sonnet-5-5' }));
  llm._setClientFactory('claude', fc.factory);
  const r1 = await llm.generateText({ model: 'claude-sonnet-5-5', role: 'generation', system: 'S', prompt: 'P', json: { schema } });
  check(fc.calls.length === 1 && fc.calls[0].beta === true && fc.calls[0].options.signal instanceof AbortSignal,
    'claude: call goes through messages.stream(...).finalMessage() (beta endpoint for the fallback), with an abort signal');
  check(r1.text === '{"a":"x"}' && r1.parsed.a === 'x' && r1.provider === 'claude' && r1.model === 'claude-sonnet-5-5',
    'claude: text from text blocks only (thinking skipped), JSON parsed');
  fc = fakeClaude(claudeMessage('plain', { model: 'claude-haiku-5-5' }));
  llm._setClientFactory('claude', fc.factory);
  await llm.generateText({ model: 'claude-haiku-5-5', role: 'chat', prompt: 'P' });
  check(fc.calls[0].beta === false && fc.calls[0].params.output_config.effort === 'low', 'claude: plain messages.stream without fallback; chat role -> effort low');

  let fg = fakeGemini(geminiResponse('{"a":"g"}'));
  llm._setClientFactory('gemini', fg.factory);
  const g1 = await llm.generateText({ model: 'gemini-3.1-pro-preview', role: 'generation', system: 'RULES', inlineSystem: true, prompt: 'P', maxOutputTokens: 32768 });
  const gp = fg.calls[0].params;
  check(gp.generationConfig.temperature === 0 && gp.generationConfig.topK === 1 && gp.generationConfig.maxOutputTokens === 32768 && !gp.systemInstruction &&
    fg.calls[0].prompt === 'RULES\n\nP' && fg.calls[0].options.signal instanceof AbortSignal,
    'gemini: same request as before the layer (temperature 0, topK 1, 32768, rules inline, abort signal)');
  check(g1.usage.outputTokens === 50 && g1.usage.inputTokens === 100, 'gemini: usage normalised (thinking tokens counted as output)');
  fg = fakeGemini(geminiResponse('reply'));
  llm._setClientFactory('gemini', fg.factory);
  await llm.generateText({ model: 'gemini-3.1-flash-lite', role: 'chat', system: 'SYS', history: [{ role: 'user', parts: [{ text: 'u' }] }], prompt: 'next' });
  check(fg.calls[0].params.systemInstruction === 'SYS' && fg.calls[0].history.length === 1 && fg.calls[0].prompt === 'next',
    'gemini: chat turn as before (systemInstruction + startChat history)');
  fg = fakeGemini(geminiResponse('{"a":1}'));
  llm._setClientFactory('gemini', fg.factory);
  await llm.generateText({ model: 'gemini-3.1-flash-lite', role: 'chat', prompt: 'p', json: { schema } });
  check(fg.calls[0].params.generationConfig.responseMimeType === 'application/json' && fg.calls[0].params.generationConfig.responseSchema === schema,
    'gemini: JSON through responseMimeType + responseSchema');

  // 4. errors ---------------------------------------------------------------------
  llm._setClientFactory('claude', fakeClaude(claudeMessage('', { model: 'claude-opus-5-5', stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' } })).factory);
  check(await rejectsWith(llm.generateText({ model: 'claude-opus-5-5', role: 'generation', prompt: 'P' }),
    (e) => e instanceof llm.LlmRefusalError && e.category === 'cyber' && /SAFETY/.test(e.message) && /[가-힣]/.test(e.userMessage)),
    'claude: stop_reason refusal -> LlmRefusalError (category kept, SAFETY in the message)');
  llm._setClientFactory('claude', fakeClaude(claudeMessage('half', { model: 'claude-opus-5-5', stop_reason: 'max_tokens' })).factory);
  check(await rejectsWith(llm.generateText({ model: 'claude-opus-5-5', role: 'generation', prompt: 'P' }), (e) => e instanceof llm.LlmTruncatedError && e.partialText === 'half'),
    'claude: stop_reason max_tokens -> LlmTruncatedError');
  llm._setClientFactory('gemini', fakeGemini(geminiResponse('half', 'MAX_TOKENS')).factory);
  check(await rejectsWith(llm.generateText({ model: 'gemini-3.1-pro-preview', role: 'generation', prompt: 'P' }), (e) => e instanceof llm.LlmTruncatedError),
    'gemini: finishReason MAX_TOKENS -> LlmTruncatedError');
  llm._setClientFactory('gemini', fakeGemini(geminiResponse('', 'SAFETY')).factory);
  check(await rejectsWith(llm.generateText({ model: 'gemini-3.1-pro-preview', role: 'generation', prompt: 'P' }), (e) => e instanceof llm.LlmRefusalError),
    'gemini: finishReason SAFETY -> LlmRefusalError');
  llm._setClientFactory('gemini', fakeGemini(geminiResponse('', 'STOP', { promptFeedback: { blockReason: 'OTHER' } })).factory);
  check(await rejectsWith(llm.generateText({ model: 'gemini-3.1-pro-preview', role: 'generation', prompt: 'P' }), (e) => e instanceof llm.LlmRefusalError),
    'gemini: blocked prompt -> LlmRefusalError');
  const savedKey = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  check(await rejectsWith(llm.generateText({ model: 'claude-opus-5-5', role: 'generation', prompt: 'P' }), (e) => e instanceof llm.LlmConfigError && /ANTHROPIC_API_KEY/.test(e.message)),
    'claude: missing ANTHROPIC_API_KEY -> LlmConfigError (no request made)');
  process.env.ANTHROPIC_API_KEY = savedKey;
  llm._setClientFactory('claude', fakeClaude(claudeMessage('not json', { model: 'claude-opus-4-7' })).factory);
  check(await rejectsWith(llm.generateText({ model: 'claude-opus-4-7', role: 'generation', prompt: 'P', json: {} }), (e) => /not valid JSON/.test(e.message)),
    'json: an answer that is not JSON is a clear error');

  // 5. retry ----------------------------------------------------------------------
  const st = (status) => Object.assign(new Error(`status ${status}`), { status });
  check([429, 500, 502, 503, 504, 529].every((s) => llm.isRetryable(st(s))), 'retry: 429 / 5xx / 529 overloaded are retried');
  check([400, 401, 403, 404, 413].every((s) => !llm.isRetryable(st(s))), 'retry: 4xx (other than 429) are not retried');
  check(llm.isRetryable(Object.assign(new Error('Connection error.'), { name: 'APIConnectionError' })) && llm.isRetryable(new TypeError('fetch failed')),
    'retry: dropped connections are retried (Claude APIConnectionError, fetch failed)');
  check(!llm.isRetryable(new llm.LlmRefusalError('x')) && !llm.isRetryable(new llm.LlmTruncatedError('x')) && !llm.isRetryable(Object.assign(new Error('aborted'), { name: 'AbortError' })),
    'retry: refusal, truncation and our own deadline are not retried');
  const waits = [];
  let attempts = 0;
  const v = await llm.withRetry(async () => { attempts++; if (attempts < 3) throw st(529); return 'done'; }, { sleep: async (ms) => waits.push(ms) });
  check(v === 'done' && attempts === 3 && waits.join(',') === '6000,12000', 'retry: backoff 6s, 12s ... then success');
  attempts = 0;
  const gaveUp = await rejectsWith(llm.withRetry(async () => { attempts++; throw st(503); }, { sleep: async () => {} }), (e) => e.status === 503);
  check(gaveUp && attempts === 4, 'retry: gives up after 4 attempts');
  attempts = 0;
  const noRetry = await rejectsWith(llm.withRetry(async () => { attempts++; throw st(400); }, { sleep: async () => {} }), (e) => e.status === 400);
  check(noRetry && attempts === 1, 'retry: a 400 fails at once');

  // 6. cost -----------------------------------------------------------------------
  const M = (id) => catalog.getModel(id);
  check(llm.costUsd(M('claude-opus-5-5'), { inputTokens: 1e6, outputTokens: 1e6, cachedInputTokens: 0 }) === 24, 'cost: Opus 5.5 1M in + 1M out = $24');
  check(llm.costUsd(M('claude-sonnet-4-6'), { inputTokens: 2000, outputTokens: 1000, cachedInputTokens: 0 }) === 0.021, 'cost: Sonnet 4.6 2K in + 1K out = $0.021');
  check(llm.costUsd(M('claude-opus-5-5'), { inputTokens: 1e6, outputTokens: 0, cachedInputTokens: 1e6 }) === 0.2, 'cost: cache reads at the cache-read price ($0.20/M on Opus 5.5)');
  check(llm.costUsd(M('claude-opus-5-5'), { inputTokens: 1e6, outputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 1e6 }) === 5, 'cost: cache writes at 1.25x input');
  check(llm.costUsd(M('claude-haiku-5-5'), { inputTokens: 100000, outputTokens: 1e6 }) === 0.51 &&
    llm.costUsd(M('claude-haiku-5-5'), { inputTokens: 100001, outputTokens: 1e6 }) === 2.550001,
    'cost: Haiku 5.5 long-prompt pricing above 100K input tokens');
  check(llm.costUsd(M('gemini-3.1-pro-preview'), { inputTokens: 10, outputTokens: 10 }) === null, 'cost: unpriced (Gemini) -> null, not 0');
  llm._setClientFactory('claude', fakeClaude(claudeMessage('ok', { model: 'claude-opus-4-8', usage: { input_tokens: 1e6, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } })).factory);
  // Metering is opt-in: every call above ran without reportUsageOnExit().
  check(llm.llmUsage().length === 0, 'usage: nothing is kept in memory until reportUsageOnExit() is called');
  llm.absorbChildUsage('LLM_USAGE_JSON:[{"model":"x","role":"chat","inputTokens":1,"outputTokens":1,"costUsd":null}]');
  check(llm.llmUsage().length === 0, 'usage: absorbChildUsage keeps nothing either without reportUsageOnExit()');
  const seen = [];
  const fb = await llm.generateText({ model: 'claude-opus-5-5', role: 'generation', prompt: 'P', onUsage: (u) => seen.push(u) });
  check(seen.length === 1 && seen[0].model === 'claude-opus-4-8' && seen[0].costUsd === 5 && llm.llmUsage().length === 0,
    'usage: onUsage receives the entry while the in-memory log stays empty');
  check(await rejectsWith(llm.generateText({ model: 'claude-opus-5-5', role: 'generation', prompt: 'P', onUsage: () => { throw new Error('meter down'); } }),
    (e) => e.message === 'meter down'), 'usage: an onUsage failure propagates (metering is not silently lost)');
  llm.reportUsageOnExit();
  llm.reportUsageOnExit();
  await llm.generateText({ model: 'claude-opus-5-5', role: 'generation', prompt: 'P' });
  check(llm.llmUsage().length === 1 && process.listenerCount('exit') >= 1, 'usage: after reportUsageOnExit() (idempotent) calls are kept');
  const last = llm.llmUsage().at(-1);
  check(fb.model === 'claude-opus-4-8' && last.model === 'claude-opus-4-8' && last.requestedModel === 'claude-opus-5-5' && last.costUsd === 5,
    'cost: a fallback-served answer is priced at the model that served it');
  check(llm.llmUsage().every((u) => ['model', 'role', 'inputTokens', 'outputTokens', 'costUsd'].every((k) => k in u)), 'usage: every entry has model, role, tokens, costUsd');

  // 7. scripts end to end ---------------------------------------------------------
  await scripts();

  // 8. self-contained: lib/llm must move to packages/llm/ unchanged ----------------
  selfContained();

  console.log(`\n${checks} checks, ${failures} failure(s).`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

// Static: every require() in lib/llm is a node builtin, one of the two SDKs, or a
// relative path that stays inside lib/llm; the only env reads are the two keys
// and resolveModel's default. Dynamic: a copy of the directory outside the
// generator (SDKs resolved through NODE_PATH, as an installed package would)
// loads and answers a fake-client call.
function selfContained() {
  const { builtinModules } = require('module');
  const { spawnSync } = require('child_process');
  const LLM_DIR = path.join(GENERATOR, 'lib', 'llm');
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) files.push(p);
    }
  };
  walk(LLM_DIR);
  const SDKS = new Set(['@anthropic-ai/sdk', '@google/generative-ai']);
  const bad = [];
  const envReads = new Set();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8').replace(/^\s*\/\/.*$/gm, '');
    for (const m of src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const t = m[1];
      const ok = t.startsWith('.')
        ? path.resolve(path.dirname(f), t).startsWith(LLM_DIR + path.sep) || path.resolve(path.dirname(f), t) === LLM_DIR
        : SDKS.has(t) || builtinModules.includes(t.replace(/^node:/, ''));
      if (!ok) bad.push(`${path.relative(GENERATOR, f)}: ${t}`);
    }
    for (const m of src.matchAll(/process\.env(?:\.([A-Z_]+))?/g)) envReads.add(m[1] || '(env object)');
  }
  check(files.length >= 5 && bad.length === 0, 'self-contained: every require in lib/llm is a builtin, an SDK, or inside lib/llm', bad.join(', '));
  check([...envReads].every((k) => ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY', '(env object)'].includes(k)),
    'self-contained: lib/llm reads only ANTHROPIC_API_KEY, GEMINI_API_KEY and the env object resolveModel is given', [...envReads].join(', '));

  const pkg = JSON.parse(fs.readFileSync(path.join(LLM_DIR, 'package.json'), 'utf8'));
  const genPkg = JSON.parse(fs.readFileSync(path.join(GENERATOR, 'package.json'), 'utf8'));
  check(pkg.main === 'index.js' && pkg.type === 'commonjs' &&
    [...SDKS].every((s) => pkg.dependencies && pkg.dependencies[s] === genPkg.dependencies[s]),
    'self-contained: lib/llm/package.json declares both SDKs at the generator\'s versions');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-moved-'));
  try {
    const moved = path.join(tmp, 'packages', 'llm');
    fs.cpSync(LLM_DIR, moved, { recursive: true });
    const code = `
      const llm = require(${JSON.stringify(moved)});
      llm._setClientFactory('claude', () => ({ messages: { stream: () => ({ on() { return this; }, finalMessage: async () => ({
        model: 'claude-haiku-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'moved ok' }],
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }) }) } }));
      llm.generateText({ model: 'claude-haiku-5-5', role: 'chat', prompt: 'P' })
        .then((r) => { console.log('RESULT:' + r.text + ':' + llm.resolveModel('chat', { env: { APP_BUILDER_CHAT_MODEL: 'claude-haiku-5-5' } }).id); })
        .catch((e) => { console.log('ERR:' + e.message); process.exitCode = 1; });`;
    const env = { PATH: process.env.PATH, NODE_PATH: path.join(GENERATOR, 'node_modules'), ANTHROPIC_API_KEY: 'probe-not-a-key' };
    const r = spawnSync(process.execPath, ['-e', code], { cwd: tmp, env, encoding: 'utf8', timeout: 60000 });
    check(r.status === 0 && r.stdout.includes('RESULT:moved ok:claude-haiku-5-5'),
      'self-contained: a copy moved outside generator/ loads and serves a (fake) call', `${r.stdout}${r.stderr}`.slice(0, 600));
    check(r.status === 0 && !r.stdout.includes('LLM_USAGE_JSON'),
      'usage: a process that never calls reportUsageOnExit() prints no LLM_USAGE_JSON line', r.stdout.slice(0, 300));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runNode(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: GENERATOR, env: { ...process.env, APP_BUILDER_SHARED_DATA: 'off', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    const guard = setTimeout(() => child.kill('SIGKILL'), 120000);
    child.on('close', (code) => {
      clearTimeout(guard);
      resolve({ code, out, err });
    });
  });
}

async function scripts() {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-layer-probe-'));
  const PROJECTS = path.join(TMP, 'projects');
  const STATE = path.join(TMP, 'state');
  const LOG = path.join(TMP, 'requests.jsonl');
  fs.mkdirSync(PROJECTS);
  const PRELOAD = path.join(TMP, 'preload.js');
  fs.writeFileSync(
    PRELOAD,
    `
const Module = require('module');
const fs = require('fs');
const path = require('path');
const LOG = ${JSON.stringify(LOG)};
const GEN = ${JSON.stringify(GENERATOR)};
const script = path.basename(process.argv[1] || '');
const replies = JSON.parse(process.env.PROBE_REPLIES || '{}')[script] || [];
let n = 0;
const next = () => replies[Math.min(n++, replies.length - 1)];
const log = (entry) => fs.appendFileSync(LOG, JSON.stringify({ script, ...entry }) + '\\n');
const SDK = require(${JSON.stringify(path.join(__dirname, 'fixtures', 'fake-llm-sdk.js'))});
class FakeAnthropic {
  constructor(opts) {
    const api = (beta) => ({
      stream(params, options) {
        log({ provider: 'claude', beta, params, signal: !!(options && options.signal), maxRetries: opts.maxRetries });
        return SDK.claudeStream(SDK.specFromMessage({
          model: params.model,
          content: [{ type: 'text', text: SDK.resolveSpec({ text: next() }, JSON.stringify(params)).text }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        }), options);
      },
      create() { throw new Error('non-streaming create used'); },
    });
    this.messages = api(false);
    this.beta = { messages: api(true) };
  }
}
const fakeGemini = { GoogleGenerativeAI: class {
  getGenerativeModel(params) {
    const answer = async (prompt) => {
      log({ provider: 'gemini', params });
      const reply = SDK.resolveSpec({ text: next() }, String(prompt)).text;
      return { response: { text: () => reply, candidates: [{ finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 20 } } };
    };
    const answerStream = async (prompt) => SDK.geminiStream((await answer(prompt)).response);
    return { generateContent: answer, generateContentStream: answerStream, startChat: () => ({ sendMessage: answer, sendMessageStream: answerStream }) };
  }
} };
class FakeClient {
  async connect() {}
  async end() {}
  async query() { return { rows: [] }; }
  escapeIdentifier(s) { return '"' + s + '"'; }
  escapeLiteral(s) { return "'" + s + "'"; }
}
const stubs = {
  [path.join(GEN, 'lib/progress.js')]: { setProgress: async () => {} },
  [path.join(GEN, 'lib/build-validate.js')]: {
    validateBuild: () => ({ ok: true }),
    publishPreview: () => true,
    discardPreview: () => {},
    setPreviewBaseUrl: () => {},
    buildEnv: () => ({}),
  },
};
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@anthropic-ai/sdk') return FakeAnthropic;
  if (request === '@google/generative-ai') return fakeGemini;
  if (request === 'pg') return { Client: FakeClient };
  if (request === 'dotenv') return { config: () => ({}) };
  if (parent && (request.startsWith('.') || request.startsWith('/'))) {
    try {
      const resolved = Module._resolveFilename(request, parent, isMain);
      if (stubs[resolved]) return stubs[resolved];
    } catch {}
  }
  return load.apply(this, arguments);
};
`
  );
  const baseEnv = {
    NODE_OPTIONS: `--require ${PRELOAD}`,
    GENERATED_PROJECTS_DIR: PROJECTS,
    APP_BUILDER_STATE_DIR: STATE,
    ANTHROPIC_API_KEY: 'probe-key-not-real',
    GEMINI_API_KEY: 'probe-key-not-real',
    APP_BUILDER_GENERATION_MODEL: '',
    APP_BUILDER_CHAT_MODEL: '',
  };
  const requests = () =>
    fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const resetLog = () => fs.rmSync(LOG, { force: true });
  const resultOf = (out) => {
    const line = out.split('\n').find((l) => l.startsWith('RESULT_JSON:'));
    return line ? JSON.parse(line.slice('RESULT_JSON:'.length)) : null;
  };
  const run = (script, args, env) => runNode([script, ...args], { ...baseEnv, ...env });

  // freeform.js answers in blocks (lib/file-stream.js): manifest, schema, files, note.
  const freeformApp = (name) =>
    `===${'{{T}}'}:MANIFEST===\n${JSON.stringify({ appName: name, files: [{ path: 'src/app/index.tsx', exports: 'default', size: 'S' }] })}\n===${'{{T}}'}:END===\n` +
    `===${'{{T}}'}:SCHEMA===\n===${'{{T}}'}:END===\n` +
    `===${'{{T}}'}:FILE: src/app/index.tsx===\nexport default function Index() { return null; }\n===${'{{T}}'}:END src/app/index.tsx===\n` +
    `===${'{{T}}'}:NOTE===\nprobe\n===${'{{T}}'}:END===\n`;

  // freeform.js on Claude
  resetLog();
  let r = await run('freeform.js', ['proj-llmprobe', 'a notes app', '--json'], {
    APP_BUILDER_GENERATION_MODEL: 'claude-sonnet-5-5',
    PROBE_REPLIES: JSON.stringify({ 'freeform.js': [freeformApp('메모')] }),
  });
  let res = resultOf(r.out);
  let reqs = requests();
  check(r.code === 0 && res?.type === 'freeform_success' && res.llmUsage?.[0]?.model === 'claude-sonnet-5-5' && res.llmUsage[0].costUsd === 0.0054,
    'e2e freeform.js (Claude Sonnet 5.5): success, llmUsage with cost', r.code === 0 ? JSON.stringify(res?.llmUsage) : r.err.slice(-400));
  check(reqs.length === 1 && reqs[0].provider === 'claude' && !('temperature' in reqs[0].params) && reqs[0].params.max_tokens === 128000 &&
    reqs[0].signal && reqs[0].maxRetries === 0 && fs.existsSync(path.join(PROJECTS, 'proj-llmprobe', 'src/app/index.tsx')),
    'e2e freeform.js: one streamed Claude request (no sampling, model ceiling, SDK retries off), app written');

  // freeform.js with Gemini named explicitly - unchanged request (there is no silent default any more)
  resetLog();
  r = await run('freeform.js', ['proj-llmprobe2', 'a notes app', '--json'], { APP_BUILDER_GENERATION_MODEL: 'gemini-3.1-pro-preview', PROBE_REPLIES: JSON.stringify({ 'freeform.js': [freeformApp('메모2')] }) });
  res = resultOf(r.out);
  reqs = requests();
  check(r.code === 0 && res?.llmUsage?.[0]?.model === 'gemini-3.1-pro-preview' && res.llmUsage[0].costUsd === null &&
    reqs[0]?.params.model === 'gemini-3.1-pro-preview' && reqs[0].params.generationConfig.temperature === 0 && reqs[0].params.generationConfig.maxOutputTokens === 65536,
    'e2e freeform.js (Gemini 3.1 Pro named), same sampling, streamed with the model\'s own output ceiling (was a hard-coded 32768)', r.err.slice(-400));

  // bad model id: fails before any work
  resetLog();
  r = await run('freeform.js', ['proj-llmprobe3', 'x', '--json'], { APP_BUILDER_GENERATION_MODEL: 'claude-fable-5-2' });
  check(r.code !== 0 && /LLM_CONFIG/.test(r.err + r.out) && requests().length === 0 && !fs.existsSync(path.join(PROJECTS, 'proj-llmprobe3')),
    'e2e freeform.js: non-selectable model -> LLM_CONFIG error, no request, nothing written');

  // freeform-analyze.js: a question turn on Claude, then finalize -> freeform.js child
  resetLog();
  const Q = '===STATE==={}===END===\n===GAPS===\n[]\n===END===\n===QUESTION===누가 쓰나요?===END===';
  r = await run('freeform-analyze.js', ['proj-llmchat', '메모 앱', '--json'], {
    APP_BUILDER_CHAT_MODEL: 'claude-haiku-5-5',
    PROBE_REPLIES: JSON.stringify({ 'freeform-analyze.js': [Q] }),
  });
  res = resultOf(r.out);
  reqs = requests();
  const session = path.join(STATE, 'sessions', 'freeform-proj-llmchat.json');
  const hist = fs.existsSync(session) ? JSON.parse(fs.readFileSync(session, 'utf8')) : [];
  check(r.code === 0 && res?.type === 'question' && res.llmUsage?.[0]?.model === 'claude-haiku-5-5' &&
    reqs[0]?.params.system?.[0]?.cache_control?.type === 'ephemeral' && reqs[0].params.output_config?.effort === 'low' &&
    hist.length === 2 && hist[0].role === 'user' && hist[1].role === 'model' && hist[1].parts[0].text === Q,
    'e2e freeform-analyze.js (Claude Haiku 5.5): question turn, cached system prompt, session in the neutral format', r.err.slice(-400));
  resetLog();
  const F = '===STATE==={}===END===\n===GAPS===\n[]\n===END===\n===DESCRIPTION===A notes app.===END===';
  r = await run('freeform-analyze.js', ['proj-llmchat', '혼자 써요', '--json'], {
    APP_BUILDER_CHAT_MODEL: 'claude-haiku-5-5',
    APP_BUILDER_GENERATION_MODEL: 'claude-opus-5-5',
    PROBE_REPLIES: JSON.stringify({ 'freeform-analyze.js': [F], 'freeform.js': [freeformApp('메모3')] }),
  });
  res = resultOf(r.out);
  reqs = requests();
  const chatReq = reqs.find((x) => x.script === 'freeform-analyze.js');
  check(r.code === 0 && res?.type === 'freeform_discovery_complete' && res.generateOk === true &&
    res.llmUsage.some((u) => u.model === 'claude-haiku-5-5') && res.llmUsage.some((u) => u.model === 'claude-opus-5-5' && u.via === 'child') &&
    chatReq.params.messages.length >= 3 && chatReq.params.messages[0].role === 'user' && chatReq.params.messages[1].role === 'assistant',
    'e2e freeform-analyze.js: history replayed to Claude, finalize -> freeform.js, child usage merged into llmUsage', r.err.slice(-400));

  // freeform-modify.js on Claude, against the project freeform.js made
  resetLog();
  const modReply = JSON.stringify({ supported: true, coreGap: null, files: { 'src/app/index.tsx': 'export default function Index() { return null; } // v2\n' }, newTablesSql: null, note: 'done' });
  r = await run('freeform-modify.js', ['proj-llmprobe', '제목을 바꿔줘', '--json'], {
    APP_BUILDER_GENERATION_MODEL: 'claude-opus-4-7',
    PROBE_REPLIES: JSON.stringify({ 'freeform-modify.js': [modReply] }),
  });
  res = resultOf(r.out);
  reqs = requests();
  check(r.code === 0 && res?.type === 'applied' && res.llmUsage?.[0]?.model === 'claude-opus-4-7' && reqs[0]?.params.thinking?.type === 'adaptive' &&
    reqs[0].params.system?.[0]?.cache_control && !reqs[0].params.messages[0].content.startsWith(reqs[0].params.system[0].text.slice(0, 40)),
    'e2e freeform-modify.js (Claude Opus 4.7): applied; rules in the cached system prompt, not repeated in the user turn', r.err.slice(-400));

  // analyze.js (template): spec -> generate.js child, then modify.js
  resetLog();
  const spec = {
    appName: '메모',
    slug: 'ignored',
    resource: { table: 'notes', libFileName: 'notes', tsTypeName: 'Note', fields: [{ name: 'title', type: 'text', tsType: 'string', required: true }] },
    screen: { description: 'a list of notes' },
  };
  const genReply = [
    '===FILE: src/types/notes.ts===\nexport type Note = { id: string; title: string };\n',
    "===FILE: src/services/notes.ts===\nimport { supabase } from '@/lib/supabase';\nexport const list = () => supabase.from('notes').select('*');\n",
    '===FILE: src/app/index.tsx===\nexport default function Index() { return null; }\n',
    '===FILE: supabase/schema.sql===\ncreate table if not exists public.notes (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users (id) on delete cascade, title text);\n' +
      'alter table public.notes enable row level security;\ncreate policy "owner select" on public.notes for select using (auth.uid() = user_id);\n',
  ].join('');
  r = await run('analyze.js', ['proj-llmtpl', '메모 앱', '--json'], {
    APP_BUILDER_CHAT_MODEL: 'claude-sonnet-4-6',
    APP_BUILDER_GENERATION_MODEL: 'claude-haiku-5-5',
    PROBE_REPLIES: JSON.stringify({ 'analyze.js': [`===SPEC===${JSON.stringify(spec)}===END===`], 'generate.js': [genReply] }),
  });
  res = resultOf(r.out);
  reqs = requests();
  check(r.code === 0 && res?.type === 'spec' && res.generateOk === true && res.llmUsage.some((u) => u.model === 'claude-sonnet-4-6') &&
    res.llmUsage.some((u) => u.model === 'claude-haiku-5-5' && u.via === 'child') && reqs.find((x) => x.script === 'analyze.js')?.params.thinking?.type === 'adaptive',
    'e2e analyze.js -> generate.js (Claude): spec, generation, both usages reported', r.err.slice(-400) + r.out.slice(-400));
  resetLog();
  r = await run('generate.js', ['proj-llmtpl'], { PROBE_REPLIES: JSON.stringify({ 'generate.js': [genReply] }) });
  reqs = requests();
  check(r.code !== 0 && reqs.length === 0 && /APP_BUILDER_GENERATION_MODEL is not set/.test(r.err + r.out),
    'e2e generate.js (no model configured): refused loudly naming APP_BUILDER_GENERATION_MODEL, no call made (no silent template default)', (r.err + r.out).slice(-400));
  resetLog();
  r = await run('generate.js', ['proj-llmtpl'], { APP_BUILDER_GENERATION_MODEL: 'gemini-3.1-flash-lite', PROBE_REPLIES: JSON.stringify({ 'generate.js': [genReply] }) });
  reqs = requests();
  check(r.code === 0 && reqs[0]?.provider === 'gemini' && reqs[0].params.model === 'gemini-3.1-flash-lite' && /LLM_USAGE_JSON:/.test(r.out),
    'e2e generate.js (model named): uses it, usage line printed on exit', r.err.slice(-400));
  resetLog();
  const modTpl = JSON.stringify({ supported: true, requestType: 'UI_CHANGE', files: { 'src/app/index.tsx': 'export default function Index() { return null; } // v2\n' }, note: 'done' });
  r = await run('modify.js', ['proj-llmtpl', '제목 바꿔줘', '--json'], {
    APP_BUILDER_GENERATION_MODEL: 'claude-opus-5',
    PROBE_REPLIES: JSON.stringify({ 'modify.js': [modTpl] }),
  });
  res = resultOf(r.out);
  check(r.code === 0 && res?.type === 'applied' && res.llmUsage?.[0]?.model === 'claude-opus-5' && res.llmUsage[0].costUsd === 0.0135,
    'e2e modify.js (Claude Opus 5): applied, usage and cost reported', r.err.slice(0, 600) + r.out.slice(-300));

  fs.rmSync(TMP, { recursive: true, force: true });
}
