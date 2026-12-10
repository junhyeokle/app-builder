// Where operational state lives: discovery-conversation sessions, template
// specs and APK build logs. It used to be written inside this repo
// (generator/.sessions/, generator/specs/), mixing per-user runtime data into
// the source tree.
//
// Default: a hidden directory under the generated-projects root. No slug can
// name it (slugs have no dots), so the platform's preview/code/download
// routes, which resolve paths under that root by slug, cannot reach it.
// Overridable with APP_BUILDER_STATE_DIR. Must match
// platform/lib/generated-projects.ts (STATE_DIR, projectStateFiles).
//
// Reads fall back to the old in-repo location so projects whose state was
// written there keep working; writes always go to the new one.
const fs = require('fs');
const path = require('path');
const { assertValidSlug } = require('./slug');

const ROOT = path.resolve(__dirname, '..', '..');
const GENERATED_PROJECTS_DIR =
  process.env.GENERATED_PROJECTS_DIR || path.join(ROOT, '..', 'app-builder-generated-projects');
const STATE_DIR = process.env.APP_BUILDER_STATE_DIR || path.join(GENERATED_PROJECTS_DIR, '.state');
const LEGACY_DIR = path.resolve(__dirname, '..');

// pipeline: 'template' (analyze.js) or 'freeform' (freeform-analyze.js) - the
// file names are unchanged from the old layout.
function sessionName(slug, pipeline) {
  assertValidSlug(slug);
  if (pipeline === 'template') return `${slug}.json`;
  if (pipeline === 'freeform') return `freeform-${slug}.json`;
  throw new Error(`Unknown session pipeline: ${pipeline}`);
}

/** Where this session is written. Creates the directory. */
function sessionWritePath(slug, pipeline) {
  const dir = path.join(STATE_DIR, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, sessionName(slug, pipeline));
}

// The core-gap state (lib/core-gaps.js) of a freeform conversation: next to
// the session, journalled and removed with it.
function gapStateName(slug) {
  assertValidSlug(slug);
  return `freeform-${slug}.gaps.json`;
}

function gapStateWritePath(slug) {
  const dir = path.join(STATE_DIR, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, gapStateName(slug));
}

function gapStateReadPath(slug) {
  return firstExisting([path.join(STATE_DIR, 'sessions', gapStateName(slug))]);
}

// The agreed plan of a freeform conversation (freeform-analyze.js --plan):
// the DESCRIPTION, requirement state and device contract the design sheet was
// made from, read again by --build. Next to the session, journalled and
// removed with it.
function planName(slug) {
  assertValidSlug(slug);
  return `freeform-${slug}.plan.json`;
}

function planPath(slug) {
  const dir = path.join(STATE_DIR, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, planName(slug));
}

/** The existing session file (new location first, then legacy), or null. */
function sessionReadPath(slug, pipeline) {
  const name = sessionName(slug, pipeline);
  return firstExisting([path.join(STATE_DIR, 'sessions', name), path.join(LEGACY_DIR, '.sessions', name)]);
}

/** Delete this session in both locations. */
function removeSession(slug, pipeline) {
  const name = sessionName(slug, pipeline);
  fs.rmSync(path.join(STATE_DIR, 'sessions', name), { force: true });
  fs.rmSync(path.join(LEGACY_DIR, '.sessions', name), { force: true });
  if (pipeline === 'freeform') {
    fs.rmSync(path.join(STATE_DIR, 'sessions', gapStateName(slug)), { force: true });
    fs.rmSync(path.join(STATE_DIR, 'sessions', planName(slug)), { force: true });
  }
}

// Write via a temp file and a rename, so a process killed mid-write (the
// platform SIGKILLs a cancelled run after its grace period) leaves either
// the old file or the new one - never a truncated one that the next turn's
// JSON.parse fails on. Synchronous, so it can run in a signal handler.
function writeFileAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

// A discovery turn the user cancels must leave the conversation exactly as
// it was: the platform drops the cancelled message from the chat, so a
// session file that already holds it (and the model's reply) made the next
// turn answer a message the user no longer sees. The template pipeline also
// writes the spec (build-apk.js reads the app name from it) and removes the
// session before the long generate.js run.
//
// beginTurn records the pre-turn bytes of those files - in memory, AND in a
// journal file written before anything changes - and returns:
//   restore(): put them back, drop the journal (signal handler; synchronous);
//   finish():  the turn's outcome stands, drop the journal.
// A turn killed outright (SIGKILL after the platform's grace period, a
// crash) runs neither; recoverTurn() at the start of the next turn finds
// its journal and restores the pre-turn state then.
function turnFiles(slug, pipeline) {
  const name = sessionName(slug, pipeline);
  const files = [path.join(STATE_DIR, 'sessions', name), path.join(LEGACY_DIR, '.sessions', name)];
  if (pipeline === 'freeform') files.push(path.join(STATE_DIR, 'sessions', gapStateName(slug)), path.join(STATE_DIR, 'sessions', planName(slug)));
  if (pipeline === 'template') {
    files.push(path.join(STATE_DIR, 'specs', `${slug}.json`), path.join(LEGACY_DIR, 'specs', `${slug}.json`));
  }
  return files;
}

function journalPath(slug, pipeline) {
  return path.join(STATE_DIR, 'journal', sessionName(slug, pipeline));
}

function restoreFiles(saved) {
  for (const [file, content] of saved) {
    if (content === null) fs.rmSync(file, { force: true });
    else writeFileAtomic(file, content);
  }
}

function beginTurn(slug, pipeline) {
  const saved = turnFiles(slug, pipeline).map((file) => [file, fs.existsSync(file) ? fs.readFileSync(file) : null]);
  const journal = journalPath(slug, pipeline);
  writeFileAtomic(
    journal,
    JSON.stringify(saved.map(([file, content]) => ({ file, content: content === null ? null : content.toString('base64') })))
  );
  return {
    restore() {
      restoreFiles(saved);
      fs.rmSync(journal, { force: true });
    },
    finish() {
      fs.rmSync(journal, { force: true });
    },
  };
}

/** Restores the state before an interrupted earlier turn, if one left a journal. Returns whether it did. */
function recoverTurn(slug, pipeline) {
  const journal = journalPath(slug, pipeline);
  if (!fs.existsSync(journal)) return false;
  // Only the files this slug's turn can touch are restored, whatever the
  // journal names.
  const expected = new Set(turnFiles(slug, pipeline));
  let entries;
  try {
    entries = JSON.parse(fs.readFileSync(journal, 'utf8'));
  } catch {
    entries = null; // unreadable (cannot happen with the atomic write): drop it
  }
  if (Array.isArray(entries)) {
    restoreFiles(
      entries
        .filter((e) => e && expected.has(e.file))
        .map((e) => [e.file, e.content === null ? null : Buffer.from(String(e.content), 'base64')])
    );
  }
  fs.rmSync(journal, { force: true });
  return true;
}

/** Where this template spec is written. Creates the directory. */
function specWritePath(slug) {
  assertValidSlug(slug);
  const dir = path.join(STATE_DIR, 'specs');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${slug}.json`);
}

/** The existing spec file (new location first, then legacy), or null. */
function specReadPath(slug) {
  assertValidSlug(slug);
  return firstExisting([path.join(STATE_DIR, 'specs', `${slug}.json`), path.join(LEGACY_DIR, 'specs', `${slug}.json`)]);
}

function firstExisting(paths) {
  return paths.find((p) => fs.existsSync(p)) ?? null;
}

module.exports = {
  STATE_DIR,
  sessionWritePath,
  sessionReadPath,
  gapStateWritePath,
  gapStateReadPath,
  planPath,
  removeSession,
  beginTurn,
  recoverTurn,
  writeFileAtomic,
  specWritePath,
  specReadPath,
};
