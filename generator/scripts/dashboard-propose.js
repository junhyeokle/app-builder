// Proposes an app's dashboard spec (lib/dashboard-spec.js) for the platform.
// The platform runs it only for a project whose ownership it has verified.
//
//   node scripts/dashboard-propose.js <slug> [--model=<claude model id>] [--context-file=<json>] [--fallback-only]
//
// Reads the app's real schema (read-only, through app-data-admin's catalog
// code), asks ONE Claude model call for a dashboard that fits this app
// (context: app name, description and design sheet, from --context-file,
// written by the platform), and validates the answer against the schema.
// When there are no tables to show, no Claude key or model, the call fails,
// or nothing in the answer survives validation, it answers the deterministic
// fallback derived from the schema alone. Gemini is never used here.
// Prints one line: RESULT_JSON:{"ok":true,"spec":{...},"source":"ai"|"fallback","dropped":N,"model":id|null}
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const { assertValidSlug } = require('../lib/slug');
const { withClient, loadApp, schemaOf } = require('./app-data-admin');
const D = require('../lib/dashboard-spec');
const { generateText } = require('../lib/llm');
const { getModel } = require('../lib/llm/catalog');

// The model: --model, else APP_BUILDER_CHAT_MODEL. Neither set -> the schema
// fallback, with a message naming the variable (never a silent model).
const MODEL_VAR = 'APP_BUILDER_CHAT_MODEL';

function emit(result, code) {
  console.log('RESULT_JSON:' + JSON.stringify(result));
  process.exitCode = code;
}

function claudeModel(requested) {
  const id = requested || process.env[MODEL_VAR];
  if (!id) {
    console.error(`dashboard-propose: no model - pass --model or set ${MODEL_VAR}; using the schema fallback`);
    return null;
  }
  const m = getModel(id);
  if (m && m.provider === 'claude' && m.selectable && m.roles.includes('chat')) return m;
  console.error(`dashboard-propose: "${id}" is not a selectable Claude chat model; using the schema fallback`);
  return null;
}

function readContext(file) {
  if (!file) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const text = (v, n) => (typeof v === 'string' ? v.slice(0, n) : undefined);
    const sheet = raw.sheet && typeof raw.sheet === 'object' ? raw.sheet : null;
    const previous = Array.isArray(raw.previous)
      ? raw.previous.slice(0, 16).map((x) => ({ id: text(x && x.id, 24), type: text(x && x.type, 12), title: text(x && x.title, 40), table: text(x && x.table, 62) }))
      : undefined;
    return {
      ...(previous ? { previous } : {}),
      ...(raw.labels && typeof raw.labels === 'object' ? { previousLabels: raw.labels } : {}),
      ...(raw.fields && typeof raw.fields === 'object' ? { previousFields: raw.fields } : {}),
      appName: text(raw.appName, 60),
      description: text(raw.description, 1500),
      ...(sheet
        ? {
            summary: text(sheet.summary, 600),
            features: Array.isArray(sheet.features) ? sheet.features.slice(0, 20).map((f) => text(f && f.title, 60)).filter(Boolean) : undefined,
            screens: Array.isArray(sheet.screens) ? sheet.screens.slice(0, 12).map((s) => text(s && s.name, 60)).filter(Boolean) : undefined,
          }
        : {}),
    };
  } catch {
    return {};
  }
}

async function main() {
  const args = process.argv.slice(2);
  const slug = args.find((a) => !a.startsWith('--'));
  const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  try {
    assertValidSlug(slug);
  } catch {
    return emit({ ok: false, error: 'usage', message: 'invalid slug' }, 2);
  }
  const schema = await withClient(true, async (c) => schemaOf(await loadApp(c, slug)));
  const context = readContext(flag('context-file'));
  const fallback = () => ({ spec: D.fallbackSpec(schema, context.previousLabels, context.previousFields), source: 'fallback' });
  const model = args.includes('--fallback-only') || schema.tables.length === 0 ? null : claudeModel(flag('model'));
  if (!model || !process.env.ANTHROPIC_API_KEY) return { ...fallback(), dropped: 0, model: null };

  const { previousLabels: _l, previousFields: _f, ...appContext } = context;
  void _l, void _f;
  const { system, prompt } = D.proposalPrompt(schema, appContext);
  try {
    const { parsed } = await generateText({ model, role: 'chat', system, prompt, json: {}, effort: 'low', maxOutputTokens: 6000, timeoutMs: 90_000 });
    const { spec, problems } = D.validateSpec({ ...(parsed || {}), source: 'ai' }, schema);
    if (spec && spec.sections.length >= 2) return { spec, source: 'ai', dropped: problems.length, model: model.id };
    console.error(`dashboard-propose: answer unusable (${problems.length} problem(s)); using the fallback`);
  } catch (err) {
    console.error(`dashboard-propose: model call failed (${err && err.name ? err.name : 'error'}); using the fallback`);
  }
  return { ...fallback(), dropped: 0, model: null };
}

main()
  .then((out) => out && emit({ ok: true, ...out }, 0))
  .catch((err) => {
    const code = err && err.code ? String(err.code) : '';
    console.error(code ? `dashboard-propose failed (${code})` : 'dashboard-propose failed');
    emit({ ok: false, error: code === 'config' ? 'config' : 'internal', message: 'dashboard proposal failed' }, 1);
  });
