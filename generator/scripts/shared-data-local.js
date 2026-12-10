// LOCAL ONLY. The shared-data path against the local stand-in of B
// (lib/shared-data/local-stack.js: harness Postgres + v2 migration, real
// PostgREST, GoTrue stand-in, the relay). Never touches a hosted database: the
// APPS_* / RELAY_BASE_URL values of the stand-in override generator/.env for
// everything this script starts.
//
//   node scripts/shared-data-local.js serve <envFile>
//        starts the stand-in, writes its env (JSON) to <envFile>, keeps running
//        until Ctrl-C. Run freeform.js with that env to generate against it.
//   node scripts/shared-data-local.js spec "<request>" [--spec-file=<json>]
//        writes the data spec with the model (or takes --spec-file), applies it
//        to a fresh stand-in, writes the client files into a small project
//        under <generated projects>/.shared-data-checks/, and runs
//        scripts/shared-data-check.js on it (signs up three people).
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { reportUsageOnExit, llmUsage } = require('../lib/llm');
const { startLocalStack } = require('../lib/shared-data/local-stack');

reportUsageOnExit();

const OUT_BASE = process.env.GENERATED_PROJECTS_DIR || path.join(__dirname, '..', '..', '..', 'app-builder-generated-projects');

async function main() {
  const [mode, arg, ...rest] = process.argv.slice(2);
  const stack = await startLocalStack({ log: (m) => console.log(`[stack] ${m}`) });
  Object.assign(process.env, stack.env);
  if (mode === 'serve') {
    fs.writeFileSync(arg, JSON.stringify(stack.env, null, 2), { mode: 0o600 });
    console.log(`[stack] env written to ${arg}; Ctrl-C to stop`);
    const stop = async () => { await stack.stop(); process.exit(0); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return;
  }
  try {
    if (mode !== 'spec' || !arg) throw new Error('usage: shared-data-local.js serve <envFile> | spec "<request>" [--spec-file=<json>]');
    const shared = require('../lib/shared-data');
    const specFile = (rest.find((a) => a.startsWith('--spec-file=')) || '').slice('--spec-file='.length) || null;
    const slug = `sdcheck-${Date.now().toString(36)}`;
    const prefix = slug.replace(/-/g, '_');
    const t0 = Date.now();
    const state = await shared.prepare({ slug, prefix, description: arg, userRequest: { turns: [arg] }, specFile, log: console.log });
    console.log(`spec ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    await shared.apply(state, { log: console.log });
    const dir = path.join(OUT_BASE, '.shared-data-checks', slug);
    fs.mkdirSync(dir, { recursive: true });
    shared.writeFiles(dir, state);
    fs.writeFileSync(path.join(dir, '.env'), `EXPO_PUBLIC_SUPABASE_URL=${stack.url}\nEXPO_PUBLIC_SUPABASE_ANON_KEY=${stack.anonKey}\nEXPO_PUBLIC_PROJECT_SLUG=${slug}\n${shared.envLines(state)}`);
    console.log(`project files in ${dir}`);
    console.log(`rules:\n${require('../lib/shared-data/spec-writer').ruleLines(state.spec).join('\n')}`);
    // async: the stand-in's auth server and relay run in THIS process and must keep answering
    const r = await new Promise((resolve) => spawn('node', [path.join(__dirname, 'shared-data-check.js'), dir, '--signup'], { stdio: 'inherit', env: process.env }).on('exit', (status) => resolve({ status })));
    const cost = llmUsage().reduce((s, e) => s + (e.costUsd || 0), 0);
    console.log(`model cost of this run: $${cost.toFixed(4)}`);
    process.exitCode = r.status;
  } finally {
    await stack.stop();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
