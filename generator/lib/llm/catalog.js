// The single model catalogue: every model a creator may pick for a role,
// with its price and what its API accepts. The generator validates every
// model choice against it, and `node scripts/print-model-catalog.js` dumps
// it as JSON for the platform.
//
// Fields:
//   id                exact API model id (Claude: no date suffix)
//   provider          'gemini' | 'claude'
//   family            'opus' | 'sonnet' | 'haiku' | 'fable' | 'pro' | 'flash' | 'flash-lite'
//   familyLabel       the family as a UI group heading ('Opus', 'Flash-Lite', ...)
//   version           version label shown next to the family ('5.5', '3.1', ...)
//   sortKey           derived numeric version, major * 100 + minor ('3.1' -> 301,
//                     '2.5' -> 205, '5' -> 500); sort descending for newest first
//                     (a string sort would put '3.10' before '3.9')
//   displayName       human-readable name
//   roles             roles it may serve: 'generation' (writing/repairing an app), 'chat' (discovery turns)
//   inputUsdPerMTok / outputUsdPerMTok
//                     list price per 1M tokens; null = not sourced (cost is then reported as null)
//   cacheReadUsdPerMTok  price of a prompt-cache read; null = not sourced (charged at the input price)
//   longPrompt        { overInputTokens, inputUsdPerMTok, outputUsdPerMTok } for models priced
//                     higher above a prompt size, else null
//   maxOutputTokens   the model's output ceiling
//   capabilities:
//     sampling        temperature / topK may be sent
//     thinking        how the request must configure thinking:
//                       'none'              (Gemini: provider default, nothing sent)
//                       'always'            always on; send nothing (omitting = adaptive)
//                       'default-adaptive'  on by default; send nothing
//                       'explicit-adaptive' off unless {type: "adaptive"} is sent
//                       'budget-only'       only budget_tokens thinking; the layer sends none
//     effortLevels    accepted output_config.effort values, or null (no effort parameter)
//     structuredOutput  JSON-schema output is enforced by the API
//     refusalFallback   server-side refusal fallback ("fallbacks": "default") is available
//   tier              'standard' | 'premium'
//   status            'available' | 'hidden'
//   selectable        derived: available AND standard tier
//   priceSource       where the prices come from
//
// Claude facts (Anthropic first-party API, model and price tables cached
// 2026-11-03 in the claude-api skill):
//   - The SDK in use (@anthropic-ai/sdk 1.15) sends API version 2026-10-21,
//     on which temperature / top_p / top_k return a 400 on EVERY model, so
//     sampling is false for all Claude entries (Opus 4.6 / Sonnet 4.6 /
//     Haiku 4.5 accepted them only on earlier API versions).
//   - Thinking: Fable 5.2 and Opus 5.5 always think; Opus 5, Sonnet 5.5,
//     Sonnet 5 and Haiku 5.5 think adaptively unless told otherwise;
//     Opus 4.8 / 4.7 / 4.6 and Sonnet 4.6 think only with {type: "adaptive"};
//     Haiku 4.5 has only budget_tokens thinking (not used here).
//   - Effort: low..max on the 4.7+ / 5.x models; no "xhigh" on Opus 4.6 /
//     Sonnet 4.6; no effort parameter on Haiku 4.5.
//   - Structured outputs (output_config.format): Fable 5.2, Opus 5.5, Opus 5,
//     Opus 4.8, Sonnet 5.5, Sonnet 5, Haiku 5.5, Haiku 4.5. Not listed for
//     Opus 4.7, Opus 4.6, Sonnet 4.6 - there JSON is asked for in the prompt.
//   - Server-side refusal fallback: Fable 5.2, Opus 5.5, Opus 5, Sonnet 5.5.
//
// Gemini: the generateContent-capable text models the Gemini API listed for
// this project's key on 2026-12-01 (one unbilled models.list call). Selectable
// since 2026-12-02 (owner): Pro for 'generation' only, Flash / Flash-Lite for
// both roles. Kept hidden: gemini-3-flash-preview - a preview id superseded by
// the GA 3.5+ Flash models, and preview ids are withdrawn after GA.
// gemini-3.1-pro-preview stays selectable although it is a preview: it is the
// model every generation has used so far, so it is known to be callable. NO
// Gemini price could be sourced offline, so every Gemini price is null (cost
// reported as null). Listed but left out entirely: image/TTS/robotics/
// computer-use/omni variants, the "-latest" aliases and the codenamed
// gemini-4-argon / -carbon / -hydrogen / -neon (unknown capability).

const FULL_EFFORT = ['low', 'medium', 'high', 'xhigh', 'max'];
const NO_XHIGH = ['low', 'medium', 'high', 'max'];
const BOTH_ROLES = ['generation', 'chat'];
const GENERATION_ONLY = ['generation'];
const FAMILY_LABELS = {
  opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable',
  pro: 'Pro', flash: 'Flash', 'flash-lite': 'Flash-Lite',
};
const ANTHROPIC_PRICES = 'Anthropic first-party API price table, cached 2026-11-03';
const GEMINI_UNPRICED = 'not sourced - owner to fill in';

function claude(id, family, version, displayName, prices, caps, extra = {}) {
  return {
    id,
    provider: 'claude',
    family,
    version,
    displayName,
    roles: BOTH_ROLES,
    inputUsdPerMTok: prices[0],
    outputUsdPerMTok: prices[1],
    cacheReadUsdPerMTok: prices[2] ?? null,
    longPrompt: null,
    maxOutputTokens: 128000,
    capabilities: { sampling: false, refusalFallback: false, ...caps },
    tier: 'standard',
    status: 'available',
    priceSource: ANTHROPIC_PRICES,
    ...extra,
  };
}

function gemini(id, family, version, displayName, extra = {}) {
  return {
    id,
    provider: 'gemini',
    family,
    version,
    displayName,
    roles: family === 'pro' ? GENERATION_ONLY : BOTH_ROLES,
    inputUsdPerMTok: null,
    outputUsdPerMTok: null,
    cacheReadUsdPerMTok: null,
    longPrompt: null,
    maxOutputTokens: 65536,
    capabilities: { sampling: true, thinking: 'none', effortLevels: null, structuredOutput: true, refusalFallback: false },
    tier: 'standard',
    status: 'available',
    priceSource: GEMINI_UNPRICED,
    ...extra,
  };
}

const MODELS = [
  // Gemini.
  gemini('gemini-3.1-pro-preview', 'pro', '3.1', 'Gemini 3.1 Pro Preview'),
  gemini('gemini-2.5-pro', 'pro', '2.5', 'Gemini 2.5 Pro'),
  gemini('gemini-3.8-flash', 'flash', '3.8', 'Gemini 3.8 Flash'),
  gemini('gemini-3.7-flash', 'flash', '3.7', 'Gemini 3.7 Flash'),
  gemini('gemini-3.6-flash', 'flash', '3.6', 'Gemini 3.6 Flash'),
  gemini('gemini-3.5-flash', 'flash', '3.5', 'Gemini 3.5 Flash'),
  gemini('gemini-3-flash-preview', 'flash', '3', 'Gemini 3 Flash Preview', { status: 'hidden' }),
  gemini('gemini-2.5-flash', 'flash', '2.5', 'Gemini 2.5 Flash'),
  gemini('gemini-3.5-flash-lite', 'flash-lite', '3.5', 'Gemini 3.5 Flash-Lite'),
  gemini('gemini-3.1-flash-lite', 'flash-lite', '3.1', 'Gemini 3.1 Flash-Lite'),
  gemini('gemini-2.5-flash-lite', 'flash-lite', '2.5', 'Gemini 2.5 Flash-Lite'),

  // Claude.
  claude('claude-opus-5-5', 'opus', '5.5', 'Claude Opus 5.5', [4, 20, 0.2], {
    thinking: 'always', effortLevels: FULL_EFFORT, structuredOutput: true, refusalFallback: true,
  }),
  claude('claude-opus-5', 'opus', '5', 'Claude Opus 5', [5, 25], {
    thinking: 'default-adaptive', effortLevels: FULL_EFFORT, structuredOutput: true, refusalFallback: true,
  }),
  claude('claude-opus-4-8', 'opus', '4.8', 'Claude Opus 4.8', [5, 25], {
    thinking: 'explicit-adaptive', effortLevels: FULL_EFFORT, structuredOutput: true,
  }),
  claude('claude-opus-4-7', 'opus', '4.7', 'Claude Opus 4.7', [5, 25], {
    thinking: 'explicit-adaptive', effortLevels: FULL_EFFORT, structuredOutput: false,
  }),
  claude('claude-opus-4-6', 'opus', '4.6', 'Claude Opus 4.6', [5, 25], {
    thinking: 'explicit-adaptive', effortLevels: NO_XHIGH, structuredOutput: false,
  }),
  claude('claude-sonnet-5-5', 'sonnet', '5.5', 'Claude Sonnet 5.5', [2, 10, 0.1], {
    thinking: 'default-adaptive', effortLevels: FULL_EFFORT, structuredOutput: true, refusalFallback: true,
  }),
  claude('claude-sonnet-5', 'sonnet', '5', 'Claude Sonnet 5', [2, 10], {
    thinking: 'default-adaptive', effortLevels: FULL_EFFORT, structuredOutput: true,
  }),
  claude('claude-sonnet-4-6', 'sonnet', '4.6', 'Claude Sonnet 4.6', [3, 15], {
    thinking: 'explicit-adaptive', effortLevels: NO_XHIGH, structuredOutput: false,
  }),
  claude('claude-haiku-5-5', 'haiku', '5.5', 'Claude Haiku 5.5', [0.1, 0.5], {
    thinking: 'default-adaptive', effortLevels: FULL_EFFORT, structuredOutput: true,
  }, { longPrompt: { overInputTokens: 100000, inputUsdPerMTok: 0.5, outputUsdPerMTok: 2.5 } }),
  claude('claude-haiku-4-5', 'haiku', '4.5', 'Claude Haiku 4.5', [1, 5], {
    thinking: 'budget-only', effortLevels: null, structuredOutput: true,
  }, { maxOutputTokens: 64000 }),
  claude('claude-fable-5-2', 'fable', '5.2', 'Claude Fable 5.2', [8, 40, 0.2], {
    thinking: 'always', effortLevels: FULL_EFFORT, structuredOutput: true, refusalFallback: true,
  }, { tier: 'premium', status: 'hidden' }),
].map((m) => {
  const [major, minor = '0'] = m.version.split('.');
  return Object.freeze({
    ...m,
    familyLabel: FAMILY_LABELS[m.family],
    sortKey: Number(major) * 100 + Number(minor),
    selectable: m.status === 'available' && m.tier === 'standard',
  });
});

// No default model for any role (owner decision 2026-12-11): every role is
// configured explicitly (APP_BUILDER_GENERATION_MODEL, APP_BUILDER_CHAT_MODEL)
// and an unset one fails loudly naming its variable (lib/llm resolveModel).
const DEFAULTS = Object.freeze({});
const ROLE_VARS = Object.freeze({ generation: 'APP_BUILDER_GENERATION_MODEL', chat: 'APP_BUILDER_CHAT_MODEL' });

const BY_ID = new Map(MODELS.map((m) => [m.id, m]));

function getModel(id) {
  return BY_ID.get(id) || null;
}

function listSelectable(role) {
  return MODELS.filter((m) => m.selectable && (!role || m.roles.includes(role)));
}

/** There is none: throws, naming the variable that configures the role. */
function defaultModel(role) {
  if (!ROLE_VARS[role]) throw new Error(`Unknown model role: ${role}`);
  throw new Error(`No default model for the "${role}" role: set ${ROLE_VARS[role]} (e.g. ${ROLE_VARS[role]}=claude-sonnet-5-5)`);
}

module.exports = { MODELS, DEFAULTS, getModel, listSelectable, defaultModel };
