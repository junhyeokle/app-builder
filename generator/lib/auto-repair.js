// Error-driven auto-repair, shared by every pipeline.
//
// Why: every build failure this project has actually hit was a small
// mechanical mistake whose fix the compiler names outright - "Did you mean
// 'absoluteFill'?", "Expected 1 arguments, but got 0", and a ThemedText error
// that lists the valid values. Those were all fixed by a human reading
// exactly that message, and the message was already in hand at failure time
// and then thrown away. Handing it back to the model closes that loop.
//
// This does NOT replace hardening the prompts. A permanent prompt rule is
// strictly cheaper (no extra call at all) and still the right answer for an
// error we have seen before. Auto-repair covers the long tail we have not
// seen, immediately, instead of waiting for a human to notice a pattern and
// add a rule days later.
//
// Deliberately silent to the user on success: the dividing line for "worth
// mentioning" is whether we can prove the outcome is fine, and a passing
// build IS that proof. Telling a non-developer "there was a TypeScript type
// error so I fixed it" is noise that only undermines confidence about an
// outcome that is, verifiably, correct. Failures are still reported in full.
//
// But silent to the USER is not silent to US: every attempt is appended to
// a log, because otherwise we lose the signal that says "this error keeps
// recurring, give it a permanent prompt rule". That feedback loop is
// currently manual and slow (user hits bug -> reports -> diagnosed -> rule
// added); the log is what makes it data-driven instead.
const fs = require('fs');
const path = require('path');

const REPAIR_LOG = path.join(__dirname, '..', '.repair-log.jsonl');

function logAttempt(entry) {
  try {
    fs.appendFileSync(REPAIR_LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  } catch {
    // Telemetry must never break a generation.
  }
}

// Build validation can only tell us "it compiles", never "it still does what
// the user asked" - so a repair that silences an error by deleting the
// offending feature passes just as cleanly as a real fix. There is no way to
// fully detect that here; a large drop in total size is a crude but useful
// signal that something was removed rather than corrected.
const SHRINK_SUSPICION_RATIO = 0.7;

function totalSize(files) {
  return Object.values(files).reduce((n, c) => n + (typeof c === 'string' ? c.length : 0), 0);
}

/**
 * Runs validate(); if it fails, asks repair() to fix it from the error text
 * and re-validates, up to maxAttempts times. Async because repair() is a
 * model call.
 *
 * @param {object}   o
 * @param {string}   o.slug            project slug, for the log
 * @param {string}   o.pipeline        'generate' | 'modify' | 'freeform', for the log
 * @param {function} o.validate        () => { ok, stage?, error?, loadCheck?, repairable? }
 * @param {function} o.repair          async (errorText, attempt) => files|null
 * @param {function} o.applyFiles      (files) => void
 * @param {object}   [o.currentFiles]  files as written, for the shrink check
 * @param {number}   [o.maxAttempts]   repair rounds, default 2
 * @param {function} [o.onAttempt]     async (attempt) => void, for progress display
 * @returns {Promise<{ ok, attempts, error?, suspectedRemoval?, loadCheck? }>}
 * A result with repairable: false (the build host lacks something, e.g. the
 * required load-check browser) is returned at once: no code change fixes it.
 */
async function validateWithRepair({
  slug,
  pipeline,
  validate,
  repair,
  applyFiles,
  currentFiles = {},
  maxAttempts = 2,
  onAttempt,
}) {
  let result = validate();
  if (result.ok) return { ok: true, attempts: 0, loadCheck: result.loadCheck };
  if (result.repairable === false) return { ok: false, attempts: 0, error: result.error, loadCheck: result.loadCheck };

  let files = currentFiles;
  let suspectedRemoval = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const errorText = result.error || '(no error output captured)';
    logAttempt({ slug, pipeline, attempt, stage: result.stage, error: errorText.slice(0, 2000) });
    if (onAttempt) await onAttempt(attempt);

    let repaired;
    try {
      repaired = await repair(errorText, attempt);
    } catch (err) {
      logAttempt({ slug, pipeline, attempt, event: 'repair_call_failed', error: String(err.message).slice(0, 500) });
      break;
    }
    if (!repaired || Object.keys(repaired).length === 0) {
      logAttempt({ slug, pipeline, attempt, event: 'repair_declined' });
      break;
    }

    const before = totalSize(files);
    const merged = { ...files, ...repaired };
    const after = totalSize(merged);
    if (before > 0 && after < before * SHRINK_SUSPICION_RATIO) {
      suspectedRemoval = true;
      logAttempt({ slug, pipeline, attempt, event: 'suspected_removal', before, after });
    }

    applyFiles(repaired);
    files = merged;

    result = validate();
    if (result.repairable === false) break;
    if (result.ok) {
      logAttempt({ slug, pipeline, attempt, event: 'repaired', suspectedRemoval });
      return { ok: true, attempts: attempt, suspectedRemoval, loadCheck: result.loadCheck };
    }
  }

  logAttempt({ slug, pipeline, event: 'gave_up', attempts: maxAttempts, error: (result.error || '').slice(0, 2000) });
  return { ok: false, attempts: maxAttempts, error: result.error, suspectedRemoval, loadCheck: result.loadCheck };
}

// The repair prompt. Narrow on purpose: it gets a concrete compiler error
// rather than being asked to go looking for problems. An earlier experiment
// with open-ended self-review ("find what's incomplete and improve it")
// failed partly because it had no such anchor - and because re-emitting every
// file cost more output than the original generation, so it ran out of tokens
// exactly on the complex apps that needed it most.
function buildRepairPrompt({ errorText, files, extraRules = '' }) {
  return `The code below was just generated and it FAILED to build. Fix it.

Build error:
---ERROR---
${errorText.slice(-6000)}
---END ERROR---

Current files:
${Object.entries(files)
  .map(([p, c]) => `---FILE: ${p}---\n${c}`)
  .join('\n\n')}

Rules for the fix:
- Fix ONLY what the error reports. Do not refactor, restyle, or rename anything else.
- NEVER resolve an error by deleting a feature, a screen, or a behaviour. The error is a mistake in HOW something was written, not a sign that the thing should not exist. Removing it makes the build pass and the app wrong.
- Preserve every existing feature and the existing code style.
${extraRules}

Respond with ONLY a single JSON object (no markdown fences, no commentary):
{
  "files": {
    "<relative file path>": "<full corrected file content>"
  }
}
Include ONLY the files you actually changed, with their complete contents.`;
}

// Which of an app's files a build error is about, for a repair that should
// not re-send the whole app: the files whose path appears in the error text
// (tsc and Metro both print it), plus the files that import one of them
// (a changed export breaks its importers). Returns { path: content } or null
// when the error names no file - the caller then falls back to all of them.
// If the set is over MAX_REPAIR_CHARS the importers are left out.
const MAX_REPAIR_CHARS = 300_000;

function filesNamedInErrors(errorText, files) {
  const paths = Object.keys(files);
  const named = paths.filter((p) => errorText.includes(p));
  if (named.length === 0) return null;
  const stem = (p) => p.replace(/\.(tsx?|jsx?)$/, '').replace(/\/index$/, '');
  const targets = new Set(named.map(stem));
  const importers = paths.filter((p) => {
    if (named.includes(p)) return false;
    const specs = [...files[p].matchAll(/(?:from\s+|require\(\s*|import\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
    return specs.some((spec) => {
      const resolved = spec.startsWith('@/') ? `src/${spec.slice(2)}` : spec.startsWith('.') ? path.posix.join(path.posix.dirname(p), spec) : null;
      return resolved !== null && targets.has(stem(resolved));
    });
  });
  const size = (list) => list.reduce((n, p) => n + files[p].length, 0);
  const chosen = size([...named, ...importers]) <= MAX_REPAIR_CHARS ? [...named, ...importers] : named;
  return Object.fromEntries(chosen.map((p) => [p, files[p]]));
}

module.exports = { validateWithRepair, buildRepairPrompt, filesNamedInErrors, REPAIR_LOG };
