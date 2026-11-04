// Shared build validation for every pipeline.
//
// Previously each pipeline ran these two commands itself, and generate.js and
// freeform.js ran them with stdio:'inherit' - which prints the compiler error
// to the console but does NOT capture it. That was fine while the only
// response to a failure was "give up and tell the user", but auto-repair
// needs the error text as its input, so validation has to hand it back.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function run(cmd, args, cwd) {
  try {
    execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true };
  } catch (err) {
    // tsc writes diagnostics to stdout, expo/metro mostly to stderr.
    const out = `${err.stdout || ''}\n${err.stderr || ''}`.trim();
    return { ok: false, error: out || err.message };
  }
}

// The platform serves this static export under /preview/<slug>/, not at site
// root, so asset/route URLs must be prefixed or every request 404s and the
// preview is blank. This is app.json's expo.experiments.baseUrl, NOT the
// EXPO_BASE_URL env var (which only affects expo-router's client-side route
// matching, not the asset URLs Metro writes into index.html).
function setPreviewBaseUrl(projectDir, slug) {
  const appJsonPath = path.join(projectDir, 'app.json');
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  appJson.expo.experiments = { ...appJson.expo.experiments, baseUrl: `/preview/${slug}` };
  fs.writeFileSync(appJsonPath, JSON.stringify(appJson, null, 2));
}

// Returns { ok: true } or { ok: false, stage, error }.
// Note what this does and does not prove: it proves the project compiles and
// exports, not that it does what the user asked. A screen whose button does
// the wrong thing passes here - that is what the preview is for.
function validateBuild(projectDir, slug, { onStage } = {}) {
  if (onStage) onStage('typecheck');
  const tsc = run('npx', ['tsc', '--noEmit'], projectDir);
  if (!tsc.ok) return { ok: false, stage: 'typecheck', error: tsc.error };

  if (onStage) onStage('export');
  setPreviewBaseUrl(projectDir, slug);
  const exp = run('npx', ['expo', 'export', '-p', 'web'], projectDir);
  if (!exp.ok) return { ok: false, stage: 'export', error: exp.error };

  return { ok: true };
}

module.exports = { validateBuild, setPreviewBaseUrl };
