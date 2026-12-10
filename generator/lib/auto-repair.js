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
const { createBlockParser } = require('./file-stream');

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
// signal that something was removed rather than corrected - such a repair is
// refused (see validateWithRepair).
const SHRINK_SUSPICION_RATIO = 0.7;

function totalSize(files) {
  return Object.values(files).reduce((n, c) => n + (typeof c === 'string' ? c.length : 0), 0);
}

// A repair whose result is this much smaller than the code before it is
// taken for a removal, not a fix: it is NOT applied, and the next round is
// asked again with REMOVAL_NOTE added to the error. A final result that is
// smaller than the original by more than SHRINK_NOTE_RATIO (several accepted
// repairs together) is reported (shrankBy), for the creator's note.
const SHRINK_NOTE_RATIO = 0.9;
const REMOVAL_NOTE = (pct) =>
  `\n\nNOTE FROM THE PLATFORM: your previous fix for this error was REJECTED and not applied, because it made the code ${pct}% smaller - it deleted features instead of fixing them. Fix the error above while keeping every screen, feature and behaviour that exists. Change only the lines the error is about.`;

// Default number of repair rounds. Each round is one model call and one
// validation; the caller's time budget (o.budget) can end them earlier.
const DEFAULT_REPAIR_ROUNDS = 4;

// What the user sees while a round runs.
const repairProgressText = (attempt) => `문제를 발견해서 고치고 있어요 (${attempt}번째)...`;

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
 * @param {number}   [o.maxAttempts]   repair rounds, default 4
 * @param {object}   [o.budget]        { remainingMs: () => ms, minCallMs }: a round
 *   starts only while the time left fits a model call of minCallMs plus one
 *   more validation (as long as the last one took).
 * @param {function} [o.onAttempt]     async (attempt) => void, for progress display
 * @returns {Promise<{ ok, attempts, stage?, error?, stopReason?, rejectedRemovals, shrankBy?, loadCheck? }>}
 *   stopReason (failures only): 'gave_up' (every round used), 'time' (no
 *   time left for another round), 'repair_failed' (the repair call threw),
 *   'declined' (it returned no files), 'unrepairable' (see below).
 *   shrankBy: the fraction the code shrank by over all applied repairs, when
 *   it is more than 1 - SHRINK_NOTE_RATIO.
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
  maxAttempts = DEFAULT_REPAIR_ROUNDS,
  budget = null,
  onAttempt,
}) {
  let started = Date.now();
  let result = validate();
  let validateMs = Date.now() - started;
  if (result.ok) return { ok: true, attempts: 0, rejectedRemovals: 0, loadCheck: result.loadCheck };
  if (result.repairable === false) {
    return { ok: false, attempts: 0, stage: result.stage, error: result.error, stopReason: 'unrepairable', rejectedRemovals: 0, loadCheck: result.loadCheck };
  }

  const originalSize = totalSize(currentFiles);
  let files = currentFiles;
  let rejectedRemovals = 0;
  let removalNote = '';
  let attempts = 0;
  let stopReason = 'gave_up';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (budget && budget.remainingMs() < budget.minCallMs + validateMs) {
      stopReason = 'time';
      logAttempt({ slug, pipeline, attempt, event: 'out_of_time', remainingMs: budget.remainingMs(), validateMs });
      break;
    }
    attempts = attempt;
    const errorText = result.error || '(no error output captured)';
    logAttempt({ slug, pipeline, attempt, stage: result.stage, error: errorText.slice(0, 2000) });
    if (onAttempt) await onAttempt(attempt);

    let repaired;
    try {
      repaired = await repair(`${errorText}${removalNote}`, attempt);
    } catch (err) {
      stopReason = 'repair_failed';
      logAttempt({ slug, pipeline, attempt, event: 'repair_call_failed', error: String(err.message).slice(0, 500) });
      break;
    }
    if (!repaired || Object.keys(repaired).length === 0) {
      stopReason = 'declined';
      logAttempt({ slug, pipeline, attempt, event: 'repair_declined' });
      break;
    }

    const before = totalSize(files);
    const merged = { ...files, ...repaired };
    const after = totalSize(merged);
    if (before > 0 && after < before * SHRINK_SUSPICION_RATIO) {
      // Not applied: the code on disk stays as it was, and the next round
      // gets the same error with the reason this answer was refused.
      rejectedRemovals++;
      const pct = Math.round((1 - after / before) * 100);
      removalNote = REMOVAL_NOTE(pct);
      logAttempt({ slug, pipeline, attempt, event: 'suspected_removal_rejected', before, after });
      console.log(`  repair ${attempt} rejected: it made the code ${pct}% smaller (features removed, not fixed)`);
      continue;
    }
    removalNote = '';

    applyFiles(repaired);
    files = merged;

    started = Date.now();
    result = validate();
    validateMs = Date.now() - started;
    if (result.repairable === false) {
      stopReason = 'unrepairable';
      break;
    }
    if (result.ok) {
      const shrankBy = originalSize > 0 ? 1 - totalSize(files) / originalSize : 0;
      logAttempt({ slug, pipeline, attempt, event: 'repaired', rejectedRemovals, shrankBy });
      return {
        ok: true,
        attempts: attempt,
        rejectedRemovals,
        ...(shrankBy > 1 - SHRINK_NOTE_RATIO ? { shrankBy } : {}),
        loadCheck: result.loadCheck,
      };
    }
  }

  logAttempt({ slug, pipeline, event: 'gave_up', attempts, stopReason, rejectedRemovals, error: (result.error || '').slice(0, 2000) });
  return { ok: false, attempts, stage: result.stage, error: result.error, stopReason, rejectedRemovals, loadCheck: result.loadCheck };
}

// The repair prompt. Narrow on purpose: it gets a concrete compiler error
// rather than being asked to go looking for problems. An earlier experiment
// with open-ended self-review ("find what's incomplete and improve it")
// failed partly because it had no such anchor - and because re-emitting every
// file cost more output than the original generation, so it ran out of tokens
// exactly on the complex apps that needed it most.
// `responseFormat`: how to answer, in place of the JSON object below - for a
// caller that reads files from delimited blocks (freeform-modify.js), since
// whole files inside JSON strings break on a single mis-escaped quote.
function buildRepairPrompt({ errorText, files, extraRules = '', responseFormat = null }) {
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

${responseFormat || `Respond with ONLY a single JSON object (no markdown fences, no commentary):
{
  "files": {
    "<relative file path>": "<full corrected file content>"
  }
}
Include ONLY the files you actually changed, with their complete contents.`}`;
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

// How a repair answers when the caller reads delimited blocks (buildRepairPrompt
// responseFormat): one block per changed file, with a boundary token that is
// random per run (lib/file-stream.js), so a file is written exactly as it is -
// whole files inside JSON strings broke on a single mis-escaped quote in JSX.
const repairFormat = (token) => `OUTPUT FORMAT - answer with ONLY one block per file you changed, with no markdown fences and no commentary. The boundary token is ${token}; every marker line is exactly as shown, on a line of its own:
===${token}:FILE: src/app/index.tsx===
<the full corrected content of the file, written exactly as it is - no escaping>
===${token}:END src/app/index.tsx===
Include ONLY the files you actually changed, with their complete contents.`;

/** A repair answer's files (complete blocks; the old single-JSON shape is still read), or null. */
function readRepairAnswer(text, token) {
  const files = {};
  const parser = createBlockParser((b) => {
    if (b.kind === 'file' && b.path && !b.unterminated) files[b.path] = b.content;
  }, token);
  parser.push(String(text));
  parser.finish();
  if (Object.keys(files).length > 0) return files;
  const cleaned = String(text).trim().replace(/^```json\s*/i, '').replace(/^```\s*/, '').replace(/```\s*$/, '');
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first === -1 || last <= first) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(first, last + 1));
    return parsed && typeof parsed.files === 'object' ? parsed.files : null;
  } catch {
    return null;
  }
}

module.exports = {
  validateWithRepair,
  buildRepairPrompt,
  filesNamedInErrors,
  repairFormat,
  readRepairAnswer,
  repairProgressText,
  DEFAULT_REPAIR_ROUNDS,
  REPAIR_LOG,
};
