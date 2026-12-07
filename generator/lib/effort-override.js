// APP_BUILDER_GENERATION_EFFORT: a caller-side choice of the generation
// effort (lib/llm reads no env). Anything but these four is ignored, so the
// layer's default (high) stays.
const LEVELS = ['low', 'medium', 'high', 'xhigh'];

function generationEffort(env = process.env) {
  const v = String(env.APP_BUILDER_GENERATION_EFFORT || '').trim().toLowerCase();
  return LEVELS.includes(v) ? v : undefined;
}

module.exports = { generationEffort, LEVELS };
