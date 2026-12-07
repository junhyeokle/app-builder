// Incremental reader for a streamed freeform answer, and the store that keeps
// what it finishes.
//
// The model answers in blocks, not in one JSON object. Every marker carries a
// boundary token that is random per build (and stated in the prompt), so text
// inside a file can never be mistaken for a marker:
//
//   ===<token>:MANIFEST===            {"appName": "...", "files": [{"path": "src/app/_layout.tsx", ...}, ...]}
//   ===<token>:END===
//   ===<token>:SCHEMA===              the SQL script (may be empty)
//   ===<token>:END===
//   ===<token>:FILE: src/app/_layout.tsx===
//   ...the whole file...
//   ===<token>:END src/app/_layout.tsx===     (a file's end names its path)
//   ===<token>:NOTE===                a sentence or two for the user
//   ===<token>:END===
//
// A marker is a whole line. A block is complete only when its own end line
// has arrived (for a file: with its own path), so every closed block is usable even if the answer is cut
// off later, and a file that was cut in the middle - or that was followed by
// another marker without its ===END=== - is NEVER stored as if it were whole.
// Complete files are written to a staging directory the moment they close
// (lib/generation-pipeline.js decides what to ask for next).
const fs = require('fs');
const path = require('path');

const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Feeds text in with push(); onBlock gets { kind: 'manifest'|'schema'|'note'|'file',
 * path?, content } for each closed block, or { ..., unterminated: true } (no
 * content) for a block that another marker, a mismatching end line or the end
 * of the answer cut short. `token` is the build's boundary token.
 */
function createBlockParser(onBlock, token) {
  const open = new RegExp(`^===${escapeRe(token)}:(MANIFEST|SCHEMA|NOTE|FILE:[ \\t]*(.+?))===[ \\t]*$`);
  const close = new RegExp(`^===${escapeRe(token)}:END(?:[ \\t]+(.+?))?===[ \\t]*$`);
  let buffer = '';
  let current = null;
  const start = (m) => ({
    kind: m[1].startsWith('FILE') ? 'file' : m[1].toLowerCase(),
    path: m[2] ? m[2].trim() : undefined,
    lines: [],
  });
  const closeWith = (block, extra) => onBlock({ kind: block.kind, ...(block.path ? { path: block.path } : {}), ...extra });
  const line = (raw) => {
    const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const o = open.exec(text);
    const c = close.exec(text);
    if (!current) {
      if (o) current = start(o);
      return;
    }
    if (c) {
      const block = current;
      current = null;
      // A file's end line must name that file; any other end is not this block's.
      const named = c[1] ? c[1].trim() : undefined;
      if (block.kind === 'file' ? named !== block.path : named !== undefined) closeWith(block, { unterminated: true });
      else closeWith(block, { content: block.lines.length ? `${block.lines.join('\n')}\n` : '' });
      return;
    }
    if (o) {
      closeWith(current, { unterminated: true });
      current = start(o);
      return;
    }
    current.lines.push(text);
  };
  return {
    push(chunk) {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const raw = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        line(raw);
      }
    },
    /** The answer ended. A last line without a newline still counts; an open block is unterminated. */
    finish() {
      if (buffer) {
        const last = buffer;
        buffer = '';
        line(last);
      }
      if (current) {
        const block = current;
        current = null;
        closeWith(block, { unterminated: true });
      }
    },
  };
}

const posix = (rel) => path.posix.normalize(String(rel).replace(/\\/g, '/')).replace(/^\.\//, '');

/**
 * What a build has finished so far, kept in memory and (each file) in a
 * staging directory.
 *
 *   dir          staging directory; a file is written there when its block closes
 *   acceptPath   (relPath) => { ok: true } | { ok: false, reason } - the caller's rule for a
 *                model-chosen path (inside src/, not a platform file)
 *   log          (message) => void
 *   onProgress   ({ done, total }) => void, after each finished file
 *
 * beginCall() / push() / endCall() wrap one model call. In the first call a
 * file the manifest did not list is still kept (it is part of one coherent
 * answer) and added to the list; in a continuation only the paths asked for
 * are taken - anything else is dropped. A finished file is never overwritten.
 */
function createBuildStream({ dir, token, acceptPath, log = () => {}, onProgress = () => {} }) {
  const state = {
    manifest: null,
    appName: null,
    expected: [],
    files: new Map(),
    schemaSql: null,
    note: null,
    rejected: [],
    dropped: [],
    unannounced: [],
    duplicates: [],
    unterminated: [],
    error: null,
  };
  let mode = 'first';
  let wanted = null;
  let parser = null;

  const total = () => state.expected.length;
  const doneCount = () => state.expected.filter((p) => state.files.has(p)).length;

  function writeStaged(rel, content) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, dest);
  }

  function takeManifest(content) {
    if (state.manifest) return;
    let parsed;
    try {
      parsed = JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, ''));
    } catch (err) {
      log(`  manifest is not valid JSON (${err.message}) - ignored`);
      return;
    }
    const entries = Array.isArray(parsed?.files) ? parsed.files : [];
    const paths = [];
    for (const entry of entries) {
      const raw = typeof entry === 'string' ? entry : entry?.path;
      if (typeof raw !== 'string' || !raw.trim()) continue;
      const rel = posix(raw.trim());
      const verdict = acceptPath(rel);
      if (!verdict.ok) {
        state.rejected.push({ path: rel, reason: verdict.reason });
        log(`  manifest lists ${rel}: ${verdict.reason} - not expected`);
        continue;
      }
      if (!paths.includes(rel)) paths.push(rel);
    }
    if (paths.length === 0) {
      log('  manifest lists no usable file - ignored');
      return;
    }
    state.manifest = parsed;
    state.appName = typeof parsed.appName === 'string' && parsed.appName.trim() ? parsed.appName.trim() : null;
    state.expected = paths;
    onProgress({ done: doneCount(), total: total() });
  }

  function takeFile(block) {
    const rel = posix(block.path);
    const verdict = acceptPath(rel);
    if (!verdict.ok) {
      state.rejected.push({ path: rel, reason: verdict.reason });
      log(`  ignored model output for ${rel} (${verdict.reason})`);
      return;
    }
    if (state.files.has(rel)) {
      state.duplicates.push(rel);
      log(`  ${rel} was already finished - the earlier version is kept`);
      return;
    }
    const listed = state.expected.includes(rel);
    if (mode === 'continuation' && !wanted.has(rel)) {
      state.dropped.push(rel);
      log(`  ${rel} was not asked for in the continuation - dropped`);
      return;
    }
    if (!listed && state.manifest) {
      state.unannounced.push(rel);
      state.expected.push(rel);
      log(`  ${rel} is not in the announced list - kept and added to it`);
    }
    try {
      writeStaged(rel, block.content);
    } catch (err) {
      // e.g. a path under a name that is already a file: that file is lost, the build goes on.
      state.rejected.push({ path: rel, reason: err.code || err.message });
      log(`  could not store ${rel} (${err.code || err.message}) - treated as unfinished`);
      return;
    }
    state.files.set(rel, block.content);
    onProgress({ done: doneCount(), total: total() });
  }

  function onBlock(block) {
    if (block.unterminated) {
      const name = block.path || block.kind;
      state.unterminated.push(name);
      log(`  ${name} was cut off before its end - not kept`);
      return;
    }
    try {
      if (block.kind === 'manifest') {
        if (mode === 'first') takeManifest(block.content);
      } else if (block.kind === 'schema') {
        if (state.schemaSql === null) state.schemaSql = block.content;
      } else if (block.kind === 'note') {
        if (state.note === null) state.note = block.content.trim();
      } else {
        takeFile(block);
      }
    } catch (err) {
      // A disk problem must not throw into the SDK's stream handler; the
      // build checks state.error when the call ends.
      state.error ??= err;
    }
  }

  return {
    state,
    beginCall({ continuation = false, wanted: wantedPaths = [] } = {}) {
      mode = continuation ? 'continuation' : 'first';
      wanted = new Set(wantedPaths);
      parser = createBlockParser(onBlock, token);
    },
    push(delta) {
      try {
        parser.push(delta);
      } catch (err) {
        state.error ??= err;
      }
    },
    endCall() {
      try {
        parser.finish();
      } catch (err) {
        state.error ??= err;
      }
    },
    /**
     * The model wrote files but no usable manifest: the finished files become
     * the list, so a clean answer completes. (Only for an answer that ended on
     * its own - after a cut nobody knows what is missing.)
     */
    synthesizeManifest() {
      state.manifest = { synthesized: true };
      state.expected = [...state.files.keys()];
      onProgress({ done: doneCount(), total: total() });
    },
    missing: () => state.expected.filter((p) => !state.files.has(p)),
    hasManifest: () => state.manifest !== null,
    /** Everything the manifest announced is written and the schema block has arrived (the note is optional). */
    isComplete() {
      return state.manifest !== null && state.schemaSql !== null && state.expected.every((p) => state.files.has(p));
    },
    /** A number that goes up whenever a call finishes something new. */
    progressMark: () => state.files.size + (state.schemaSql !== null ? 1 : 0) + (state.manifest ? 1 : 0),
    counts: () => ({ done: doneCount(), total: total() }),
    filesObject() {
      const out = {};
      for (const [p, c] of state.files) out[p] = c;
      return out;
    },
  };
}

module.exports = { createBlockParser, createBuildStream };
