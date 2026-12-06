// Prints the model catalogue (lib/llm/catalog.js) as JSON on stdout, for
// the platform to build its model picker from (platform/lib/model-catalog.ts
// runs this once and caches it). No network.
//
// Besides the catalogue it reports, from this generator's own environment
// (generator/.env, loaded the way every generator script loads it):
//   keys               { claude, gemini }: whether the provider's API key is
//                      set - booleans only, never the value;
//   effectiveDefaults  { generation, chat }: the model each role uses when the
//                      platform passes none (the APP_BUILDER_*_MODEL override
//                      if set and valid, else the catalogue default), or null
//                      if the override is invalid - the scripts would then
//                      fail fast anyway.
//
// Usage: node scripts/print-model-catalog.js
const path = require('path');
// quiet: dotenv would otherwise log a line to stdout, which must stay JSON.
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { MODELS, DEFAULTS } = require('../lib/llm/catalog');
const { ROLE_ENV, resolveModel } = require('../lib/llm');

function effective(role) {
  try {
    return resolveModel(role).id;
  } catch {
    return null;
  }
}

process.stdout.write(
  `${JSON.stringify(
    {
      schemaVersion: 1,
      defaults: DEFAULTS,
      effectiveDefaults: { generation: effective('generation'), chat: effective('chat') },
      roleEnv: ROLE_ENV,
      keys: { claude: Boolean(process.env.ANTHROPIC_API_KEY), gemini: Boolean(process.env.GEMINI_API_KEY) },
      models: MODELS,
    },
    null,
    2
  )}\n`
);
