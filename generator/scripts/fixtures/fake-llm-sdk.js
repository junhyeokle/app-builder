// Fake model streams for the zero-cost probes (no network, nothing billed).
// Shared by scripts/llm-layer-probe.js and scripts/generation-pipeline-probe.js.
//
// A Claude stream is built from a spec:
//   text         the whole answer (split into `chunks` pieces unless `chunks` is given)
//   chunks       the pieces, in order
//   stopReason   'end_turn' (default) | 'max_tokens' | 'refusal'
//   usage        { input, output, cacheRead, cacheWrite }; `output` is the count
//                at the END of what is emitted (a cut answer reports its real count)
//   model        the id reported as served
//   chunkDelayMs pause before each piece (default 0)
//   stall        true: after the pieces nothing more ever arrives (until aborted)
//   pingMs       while stalled, send a keep-alive event this often (default: none)
//   error        an Error to fail with after the pieces
//   thinking     list of summarized-thinking pieces, streamed before the text
//   noUsageEvents true: send no message_start / message_delta (a bare stream)
// It honours options.signal exactly like the SDK: finalMessage() rejects with
// an APIUserAbortError.
const abortError = () => Object.assign(new Error('Request was aborted.'), { name: 'APIUserAbortError' });

function claudeStream(spec, options = {}) {
  const handlers = {};
  const emit = (name, ...args) => (handlers[name] || []).forEach((fn) => fn(...args));
  const signal = options.signal;
  const pieces = spec.chunks || (spec.text ? spec.text.match(/[\s\S]{1,40}/g) : []) || [];
  const u = spec.usage || {};
  const usage = (output) => ({
    input_tokens: u.input ?? 1000,
    output_tokens: output,
    cache_read_input_tokens: u.cacheRead ?? 0,
    cache_creation_input_tokens: u.cacheWrite ?? 0,
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitAbort = () =>
    new Promise((_, reject) => {
      if (signal?.aborted) return reject(abortError());
      signal?.addEventListener('abort', () => reject(abortError()), { once: true });
    });

  const stream = {
    on(name, fn) {
      (handlers[name] ||= []).push(fn);
      return stream;
    },
    async finalMessage() {
      return done;
    },
  };
  const done = (async () => {
    await new Promise((r) => setImmediate(r));
    const total = u.output ?? 100;
    if (!spec.noUsageEvents) emit('streamEvent', { type: 'message_start', message: { model: spec.model, usage: usage(1) } });
    for (const t of spec.thinking || []) {
      emit('streamEvent', { type: 'content_block_delta' });
      emit('thinking', t);
    }
    for (let i = 0; i < pieces.length; i++) {
      if (signal?.aborted) throw abortError();
      if (spec.chunkDelayMs) await Promise.race([sleep(spec.chunkDelayMs), waitAbort()]);
      emit('streamEvent', { type: 'content_block_delta' });
      emit('text', pieces[i]);
    }
    if (spec.stall) {
      const ping = spec.pingMs ? setInterval(() => emit('streamEvent', { type: 'ping' }), spec.pingMs) : null;
      // A real socket keeps the process alive while it waits; so does this.
      const hold = setInterval(() => {}, 1000);
      try {
        await waitAbort();
      } finally {
        if (ping) clearInterval(ping);
        clearInterval(hold);
      }
    }
    if (spec.error) throw spec.error;
    if (signal?.aborted) throw abortError();
    // Like the real API: ONE message_delta with the output count, at the very
    // end. Until then the only count a stream has seen is message_start's 1.
    if (!spec.noUsageEvents) emit('streamEvent', { type: 'message_delta', usage: { output_tokens: total } });
    return {
      model: spec.model,
      content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: pieces.join('') }],
      stop_reason: spec.stopReason || 'end_turn',
      stop_details: spec.stopDetails || null,
      usage: usage(total),
    };
  })();
  done.catch(() => {});
  return stream;
}

/**
 * The scripted probes write {{T}} where the build's boundary token goes (the
 * build picks it at random and states it in the prompt); the fake reads it
 * from the request it was sent and fills it in, before the text is cut into
 * pieces.
 */
function tokenFrom(requestText) {
  const m = /boundary token is ([0-9a-f]+)/.exec(String(requestText));
  return m ? m[1] : null;
}
function resolveSpec(spec, requestText) {
  const token = tokenFrom(requestText);
  if (!token) return spec;
  const sub = (t) => String(t).replaceAll('{{T}}', token);
  const out = { ...spec };
  if (spec.text !== undefined) out.text = sub(spec.text);
  if (spec.chunks) out.chunks = spec.chunks.map(sub);
  else if (out.text) out.chunks = out.text.match(/[\s\S]{1,200}/g);
  return out;
}

/** A spec from a finished message object (the shape the older probes build). */
function specFromMessage(message) {
  const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const u = message.usage || {};
  return {
    text,
    chunks: text ? [text] : [],
    model: message.model,
    stopReason: message.stop_reason,
    stopDetails: message.stop_details,
    usage: { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens },
  };
}

// A Gemini streamed answer: { stream, response } as generateContentStream
// returns it. `response` is the final response object (text(), candidates,
// usageMetadata); the chunks are its text in one or more pieces. Options:
// { signal, stall, chunkDelayMs } - after the chunks nothing more arrives
// (stall) until the request is aborted, which ends the iteration with an AbortError.
function geminiStream(response, pieces = null, { signal, stall = false, chunkDelayMs = 0 } = {}) {
  const texts = pieces || [response.text()];
  const aborted = () => Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' });
  const waitAbort = () =>
    new Promise((_, reject) => {
      if (signal?.aborted) return reject(aborted());
      signal?.addEventListener('abort', () => reject(aborted()), { once: true });
    });
  return {
    stream: (async function* () {
      for (const t of texts) {
        if (chunkDelayMs) await new Promise((r) => setTimeout(r, chunkDelayMs));
        if (signal?.aborted) throw aborted();
        yield { text: () => t };
      }
      if (stall) {
        const hold = setInterval(() => {}, 1000);
        try {
          await waitAbort();
        } finally {
          clearInterval(hold);
        }
      }
    })(),
    response: Promise.resolve(response),
  };
}

/** A Gemini final response from a claudeStream-style spec (text, stopReason, usage). */
function geminiResponseFromSpec(spec) {
  const text = spec.chunks ? spec.chunks.join('') : spec.text || '';
  const u = spec.usage || {};
  return {
    text: () => text,
    candidates: [{ finishReason: spec.stopReason === 'max_tokens' ? 'MAX_TOKENS' : 'STOP' }],
    usageMetadata: { promptTokenCount: u.input ?? 1000, candidatesTokenCount: u.output ?? 100 },
  };
}

/**
 * freeform.js answers in blocks (lib/file-stream.js). Older probes still
 * script its reply as the JSON object they were written with
 * ({ appName, note, files, schemaSql }); this turns that into the block
 * format, so they exercise the same behaviour over the new transport.
 * Anything that is not such an object is returned unchanged.
 */
function appJsonToBlocks(text, requestText) {
  let app;
  try {
    app = JSON.parse(text);
  } catch {
    return text;
  }
  if (!app || typeof app !== 'object' || !app.files || typeof app.files !== 'object') return text;
  const token = tokenFrom(requestText);
  if (!token) return text;
  const nl = (t) => (t === '' || t.endsWith('\n') ? t : `${t}\n`);
  const paths = Object.keys(app.files);
  return (
    `===${token}:MANIFEST===\n${JSON.stringify({ appName: app.appName, files: paths.map((p) => ({ path: p })) })}\n===${token}:END===\n` +
    `===${token}:SCHEMA===\n${nl(String(app.schemaSql || ''))}===${token}:END===\n` +
    paths.map((p) => `===${token}:FILE: ${p}===\n${nl(String(app.files[p]))}===${token}:END ${p}===\n`).join('') +
    `===${token}:NOTE===\n${app.note || ''}\n===${token}:END===\n`
  );
}

module.exports = { appJsonToBlocks, resolveSpec, tokenFrom, claudeStream, specFromMessage, geminiStream, geminiResponseFromSpec, abortError };
