// Runs one freeform generation to completion across as many model calls as it
// takes, keeping everything finished so far.
//
// A heavy app does not fit in one answer (measured 2026-12-06: apps of
// 70-128k output tokens hit the model's max_tokens, ~17 minutes of output).
// The first call announces the file list and streams the files; each finished
// file is saved as it closes (lib/file-stream.js). When a call is cut - out of
// tokens, past its time limit, stalled, the stream dropped - or simply ends
// with files still missing, a continuation call writes only what is missing.
// It stops when the build is complete, or fails cleanly when: a round added
// nothing new, the continuation limit is used up, the build budget has run
// out, or the build was cancelled.
const { LlmError } = require('./llm');

const MAX_CONTINUATIONS = 4;
// Characters of already-finished files a continuation prompt carries in full
// (~130k tokens); beyond it a finished file is shown by its export lines.
const CONTEXT_CHARS = 400_000;

class GenerationIncompleteError extends Error {
  constructor(reason, { done, total, missing, rounds }) {
    super(`GENERATION INCOMPLETE: ${reason}`);
    this.name = 'GenerationIncompleteError';
    this.reason = reason;
    this.done = done;
    this.total = total;
    this.missing = missing;
    this.rounds = rounds;
  }
}

// A call that ended before its answer did, with whatever it had streamed
// already delivered to the build: out of tokens, past its time limit,
// stalled, or the connection dropped mid-answer. Anything else (a refusal, a
// missing key, a rejected request) fails the build as it always did.
function isCut(err) {
  if (err instanceof LlmError) return ['truncated', 'stalled', 'timeout'].includes(err.llmOutcome);
  return err?.llmOutcome === 'timeout' || err?.partialOutput === true;
}

/** Export lines of a file: what other files need of it when its body is not shown. */
function exportLines(content) {
  return content
    .split('\n')
    .filter((l) => /^export\b/.test(l))
    .map((l) => l.slice(0, 200))
    .join('\n');
}

/**
 * The finished files as reference text for a continuation, one block per call
 * that finished some (so the blocks only ever grow at the end and a cached
 * block stays byte-identical in the next round). Files are whole while the
 * character budget lasts - in writing order, the earliest are the shared
 * types, theme and data layer, which the rest must match - then export lines
 * only. A file's rendering depends only on what came before it, so it never
 * changes between rounds.
 */
function finishedFilesBlocks(roundFiles, files, budget = CONTEXT_CHARS) {
  let used = 0;
  const blocks = [];
  for (const paths of roundFiles) {
    const parts = [];
    for (const p of paths) {
      const content = files[p];
      if (content === undefined) continue;
      if (used + content.length <= budget) {
        used += content.length;
        parts.push(`---FILE: ${p}---\n${content}`);
      } else {
        parts.push(`---FILE: ${p} (body left out for length; its exports)---\n${exportLines(content)}`);
      }
    }
    if (parts.length) blocks.push(parts.join('\n\n'));
  }
  return blocks;
}

/**
 * @param {object}   o
 * @param {object}   o.build            lib/file-stream.js createBuildStream()
 * @param {string}   o.initialPrompt    the first call's prompt
 * @param {function} o.continuationPrompt  ({ missing, files, roundFiles, lastCallMs, schemaSql, noteWritten, manifest }) => { blocks, prompt }:
 *                                      blocks = cached reference text (append-only), prompt = this call's job
 * @param {function} o.callModel        async ({ prompt, cachedBlocks, onText, remainingMs, kind }) => void; throws
 *                                      with err.llmOutcome set (lib/llm) when a call fails
 * @param {function} o.remainingMs      ms left of the build budget
 * @param {number}   o.minCallMs        a call is not started with less than this left
 * @param {AbortSignal} [o.signal]      the build's cancellation
 * @param {function} [o.onStage]        ({ kind: 'first'|'continuation', round, done, total }) before each call
 * @param {function} [o.log]
 * @param {number}   [o.maxContinuations]
 * @returns {Promise<{ rounds: object[] }>} once build.isComplete()
 * @throws {GenerationIncompleteError} with what was built; any non-cut model error as it is
 */
async function generateAllFiles({ build, initialPrompt, continuationPrompt, callModel, remainingMs, minCallMs, signal, onStage = () => {}, log = () => {}, maxContinuations = MAX_CONTINUATIONS }) {
  const rounds = [];
  const roundFiles = [];
  let lastCallMs = 0;
  const incomplete = (reason) => {
    const { done, total } = build.counts();
    return new GenerationIncompleteError(reason, { done, total, missing: build.missing(), rounds });
  };

  for (let round = 0; ; round++) {
    const kind = build.hasManifest() ? 'continuation' : 'first';
    const before = build.progressMark();
    const filesBefore = build.state.files.size;
    const job =
      kind === 'first'
        ? { prompt: initialPrompt, blocks: [] }
        : continuationPrompt({
            missing: build.missing(),
            files: build.filesObject(),
            roundFiles,
            lastCallMs,
            schemaSql: build.state.schemaSql,
            noteWritten: build.state.note !== null,
            manifest: build.state.manifest,
          });
    await onStage({ kind, round, ...build.counts() });
    build.beginCall({ continuation: kind === 'continuation', wanted: build.missing() });

    let ended = 'ended';
    const callStart = Date.now();
    try {
      await callModel({ prompt: job.prompt, cachedBlocks: job.blocks, onText: (delta) => build.push(delta), remainingMs: remainingMs(), kind });
    } catch (err) {
      build.endCall();
      // Cancelled: nothing more to do, and the caller must see the cancel.
      if (signal?.aborted) throw err;
      if (!isCut(err)) throw err;
      ended = err.llmOutcome || 'stream error';
      log(`  call ${round + 1} was cut (${ended}); ${build.counts().done} file(s) are finished`);
    }
    if (ended === 'ended') build.endCall();
    lastCallMs = Date.now() - callStart;
    if (build.state.error) throw build.state.error;
    roundFiles.push([...build.state.files.keys()].slice(filesBefore));

    // Files but no usable manifest: the answer's own files are the list - if
    // it ended on its own. After a cut nobody knows what is missing, and
    // asking again would pay for the whole app twice.
    if (!build.hasManifest() && build.state.files.size > 0) {
      if (ended !== 'ended') throw incomplete(`the answer was cut before its file list was complete (${ended}), so what is missing is unknown`);
      log('  no usable manifest - the files received are taken as the list');
      build.synthesizeManifest();
    }
    // An answer that ended on its own with every announced file written and
    // no schema block had no tables to create (the prompt allows an empty
    // schema): no backend is a valid app.
    if (ended === 'ended' && build.hasManifest() && build.missing().length === 0 && build.state.schemaSql === null) {
      log('  no schema block - taken as no tables');
      build.state.schemaSql = '';
    }

    const gained = build.progressMark() - before;
    rounds.push({ round, kind, ended, gained });
    if (build.isComplete()) return { rounds };

    if (gained <= 0) throw incomplete(round === 0 ? `the first answer produced no finished file (${ended})` : `a continuation added nothing new (${ended})`);
    if (round >= maxContinuations) throw incomplete(`still unfinished after ${maxContinuations} continuation calls`);
    if (remainingMs() < minCallMs) throw incomplete('the build time budget is used up');
    log(`  ${build.missing().length} file(s) still missing - continuing`);
  }
}

module.exports = { generateAllFiles, finishedFilesBlocks, exportLines, isCut, GenerationIncompleteError, MAX_CONTINUATIONS, CONTEXT_CHARS };
