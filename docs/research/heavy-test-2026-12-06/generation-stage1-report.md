# Generation pipeline, stage 1: report

> **기록 문서 (2026-12-11 표시)** — 생성 1단계 작업 기록이다. 이 코드는 커밋됐다 (`a2d6a33`).

Branch `fix/p0-audit-findings`, nothing committed. No paid call, no network call to a model provider, no `.env` value read, no database touched, no `eas`, dev server on :3000 untouched.

## NOT done (read first)

- **Stage 2 (blueprint + parallel writers), stage 3 (large-app modification), stage 4** are not built. Stage 1 is sequential: a heavy build runs the first call, then continuations one after another (design estimate: 25-35 min per heavy app).
- **Mid-file stitching (design section 3)** is not done. A file cut in the middle is rewritten from its first line by the continuation. A single file larger than one call's output can therefore never finish; it ends as a clean "no progress" failure.
- **Resume on the next user message** is not done (design section 6). A failed build keeps its finished files in `<projects>/.generation-staging/<slug>/`, but the next attempt starts from scratch and wipes that directory.
- **Modification path `freeform-modify.js` is unchanged** (still one JSON answer, Gemini cap still 32,768, no continuation). It does get the shared layer improvements: per-call ceiling by output size, stall detection, metering of cut calls. Covered by 3 probe checks.
- **Targeted repair is the simple form only**: files named in the error plus their direct importers, else all files. No export-signature index, no grouping.
- **No paid run was made.** Real stall/ping timing of Claude streams is unmeasured (see decisions), the thresholds are guesses.
- The existing `generator/.repair-log.jsonl` (gitignored) gets one probe line from the `probe-repair` scenario.

## What changed, per file

`generator/lib/llm/`
- `providers/claude.js`: `stream.on('streamEvent' | 'text')`. `onText(delta)` callback; running usage kept in a `track` object (input and cache tokens from `message_start`, cumulative output from `message_delta`, characters received); final usage recorded before a refusal or `max_tokens` error is thrown; stall watchdog; `cachedPrefix` becomes the first user content block with its own `cache_control` (second breakpoint after `system`).
- `providers/gemini.js`: `generateContentStream` / `sendMessageStream` for the generation role (chat unchanged, non-streamed), same `onText`, `track`, stall watchdog; `cachedPrefix` is plain prompt start.
- `stall.js` (new): watchdog (no event for `eventMs`, no new output for `progressMs`) and an abort-controller chain.
- `index.js`: per-call ceiling `callCeilingMs` = 90 s + maxOutputTokens / 60 per s (128k -> 37 min), replaces the flat 10 min; stall defaults; in-flight registry; every call that cost something is metered, finished or not (`outcome`: completed, truncated, stalled, timeout, aborted, refused, failed; `estimated: true` when output is inferred from characters / 3); `cacheWriteInputTokens` now in the entry; `onUsage` and the exit `LLM_USAGE_JSON` line include cut calls and calls still running at exit; errors carry `llmOutcome`; a failure after text was delivered through `onText` is not retried (the caller continues instead). Reads no env.
- `errors.js`: `LlmStalledError` (`LLM_STALLED`, Korean user message).

`generator/lib/`
- `file-stream.js` (new): line-based block reader (`===MANIFEST===`, `===SCHEMA===`, `===FILE: path===`, `===NOTE===`, each closed by `===END===`) and the build store. A file is written (atomic rename) to staging only when its `===END===` arrives; a file cut off, or followed by another marker with no `===END===`, is never stored.
- `generation-pipeline.js` (new): the call/continuation loop, `finishedFilesContext`, `GenerationIncompleteError`.
- `auto-repair.js`: `filesNamedInErrors` (named files + direct importers, 300k char cap).

`generator/freeform.js`
- Prompt split: `system` = platform rules (identical bytes for the whole build), `cachedPrefix` = intro + the user's verbatim words + decisions, `task` = output format + "write now". Same split for continuations and repairs, so the user's words reach every code-writing call verbatim and cache.
- Streams to `<OUT_BASE>/.generation-staging/<slug>/`; assembles into the project only after the build is complete; staging removed after commit, kept on failure.
- Continuation loop (max 4), stops early when a round adds nothing; build budget `APP_BUILDER_BUILD_BUDGET_MS` (default 30 min) checked before every call and clamping each call's time limit; `APP_BUILDER_GENERATION_TIMEOUT_MS` still overrides the per-call ceiling; `APP_BUILDER_STALL_EVENT_MS` / `APP_BUILDER_STALL_PROGRESS_MS` for tests.
- SIGTERM/SIGINT abort a shared `AbortController` before the rollback, so streams stop and the aborted call is metered.
- Progress: "앱 구조를 설계하고 있어요..." until the manifest is parsed, then "코드를 작성하고 있어요 (k/M 파일)" from finished blocks only (written at most every 5 s), "남은 파일을 마저 작성하고 있어요 (k/M 파일)" during a continuation.
- Failure: stderr says `GENERATION INCOMPLETE: <reason>. Built N of M files; K missing: ...` plus a Korean sentence for the user, exit 1, usage line still printed.
- Gemini `maxOutputTokens` = the model's own 65,536 (was hard-coded 32,768). Repair: only the files named in the error plus importers, `max_tokens` 48,000.

`platform/lib/generator-runs.ts`: default run limit 20 -> 45 min; passes `APP_BUILDER_BUILD_BUDGET_MS` = limit - 15 min to the child (an explicit server value wins). `README.md` line updated.

Probes: `scripts/generation-pipeline-probe.js` (new), `scripts/fixtures/fake-llm-sdk.js` (new shared fake streams), and `llm-layer-probe.js`, `device-link-probe.js`, `payment-decline-probe.js` updated for the new transport (fakes stream, scripted freeform replies converted to blocks, rules now read from the system instruction).

## Decisions that deviate from the design (all choose the safer side)

1. **Platform default 45 min, not 40**, and the build budget is the limit minus 15 min. The budget covers all model calls (generation, continuations, repairs), while discovery, schema and the tsc/export/load check run outside it; 40 left too little for a 30 min budget plus those.
2. **One build budget, 30 min default, for every build** (no Tier S/M split exists in stage 1; Tier S 15 min would make the stage-1 safety net fail by design).
3. **Staging lives outside the project** (`<OUT_BASE>/.generation-staging/<slug>`), not `<project>/.build/files/`: the app tsconfig includes `**/*.ts`, so files inside the project would be type-checked, and the previous version of a project must survive until the new one is complete.
4. **Order is manifest, schema, files, note** (schema before the files, not after), so a cut never loses the schema and every continuation sees it. The note is optional: if the model never wrote it, "요청하신 앱을 만들었어요." is used.
5. **Unlisted files**: kept in the first call (added to the list, logged); **dropped in a continuation** (design: writers drop unassigned paths). A finished file is never overwritten.
6. **Stall limits are wider than the design's guess**: no event 120 s (Claude), no new output **600 s** (design 300 s). A false stall throws away a working thinking phase, a late one only waits; the real gap is unmeasured. Gemini: 600 s on both, it sends nothing while thinking. The paid matrix should log the longest event gap.
7. **A failure after text reached `onText` is never retried by `withRetry`**; the continuation handles it. Without `onText` (every other caller) retry behaviour is unchanged.
8. **Gemini streams only for the generation role**; chat stays non-streamed.
9. **Continuation context**: finished files in full up to 400k characters (earliest first, they are the shared types and data layer), after that only their `export` lines.
10. **Cut files are not kept** (no partial/stitching) - stage 3 of section 3 is left out on purpose.
11. Refused calls are metered too (they are billed).

## Probe counts (this machine, final run)

| probe | result |
|---|---|
| generation-pipeline-probe (new) | 62 checks, 0 failures |
| llm-layer-probe | 89 checks, 0 failures |
| device-link-probe | 275 checks, 0 failures |
| sql-guard-probe | 218 cases + 41 reserved-name cases + 21 apply checks, 0 mismatches |
| payment-decline-probe | 37 checks, 0 failures |
| modification-guard-probe | ALL PASS |
| session-cancel-probe | 0 failures |
| app-identity-probe | 0 failures |
| phone-features-probe | 0 failures |
| `npx tsc --noEmit` app-template / platform | clean / clean |

Scenarios in the new probe (all through the real `freeform.js` / `freeform-modify.js` as child processes, fake SDK streams): normal single answer (incl. unlisted file, progress strings, cached system, verbatim words); cut at max_tokens mid-file -> continuation asks for exactly the missing files, same cached prefix, partial never stored, both calls priced ($0.08 + $0.066); stall with no events and stall with only keep-alive pings -> continuation; two consecutive cuts that each progress; continuation returning an unlisted file and re-sending a finished one; no-progress failure (what was built is reported, cut file absent from staging, no project directory, both calls metered); build budget used up (no further call, 3 of 4 reported); answer with no manifest; SIGTERM mid-stream (exit 1, request aborted, call metered exactly once, nothing published); repair sending only the named file and its importer with the verbatim request; Gemini normal / cut / stall; modification applied / cut and metered; layer-level checks (ceiling values, metering of truncated, refused, stalled, timeout, aborted, estimated; no silent restart; cache breakpoints; exit flush of an in-flight call). `llm-layer-probe` still proves lib/llm reads no env beyond the two keys.

## One paid heavy build, to verify the net

```
cd /private/tmp/claude-501/-Users-junhyeokle-Desktop-mobile-app-dev-platform/0d20f092-6d18-4794-a509-82f30b7994c8/scratchpad/heavy && \
APP_BUILDER_BUILD_BUDGET_MS=2400000 node run.js match3
```
(`match3`, `runner`, `aifood` and `aitutor` are the four that hit 128k tokens before; run.js already sets Opus 5.5 for generation, Sonnet 5.5 for chat and a 45 min per-call ceiling, which the 40 min budget now clamps. It writes `out/match3.json` with seconds and usage; the new `outcome` field in `llmUsage` shows each cut.)

Expected cost, an estimate and not a measurement: output at $20/M for 90-130k tokens = $1.8-2.6, discovery turn $0.06-0.12, each continuation re-reads up to ~100-130k tokens of finished files ($0.1-0.5 per round, 1-2 rounds expected), repair if needed ~$0.3. **About $3 (range $2.2-4.5) and 25-35 minutes.** Check afterwards: `llmUsage` has a `truncated` entry (not the old silent $0.1), `out/match3.json` ends `generateOk: true`, and the longest gap between stream events is worth logging before trusting the stall limits.

## Review fixes

Not done / limits: (a) thinking that is billed but never streamed (display omitted) is invisible, so a call cut during a long silent thinking phase is still under-counted; estimates are `ceil(visible characters / 3)` and flagged `estimated: true`. (b) Cache hits were checked only for request shape (breakpoints, append-only blocks), not against the real API; the 512-token minimum cacheable size is taken from the design, not verified. (c) Repair allowance is time only (a quarter of the budget, max 10 min); the repair call count stays the existing 2 rounds. (d) L1 (path under an existing file) now rejects that one file; L3 (staging garbage collection) and L4 (repair cap 48k) are not changed.

Fact from the first paid run, kept: Opus 5.5 sent no stream event for over 120 s while thinking, so `STALL_MS.claude.eventMs` is 600,000 (lead's change in `lib/llm/index.js`, unchanged here).

- **H1 metering.** The fake now behaves like the API: `message_start` carries input usage and output 1, ONE `message_delta` at the very end. `track.outputTokens` is no longer set from `message_start`. A call that did not finish is metered as `max(last count, ceil((text + visible thinking characters) / 3))` with `estimated: true`; only a call whose final message arrived (max_tokens, refusal) is exact (`track.final`). Thinking deltas are counted. Files: `providers/claude.js`, `providers/gemini.js`, `index.js` (`partialEntry`), `fixtures/fake-llm-sdk.js`. Probe: stall after 600 characters -> 200 tokens, $0.02, estimated; exit flush and SIGTERM cases likewise.
- **M1 framing.** Every marker now carries a per-build random token stated in the prompt (`===<token>:FILE: path===`), and a file's end line names the file (`===<token>:END path===`). Text inside a file (`===END===`, `===FILE: x===`, another token's end line) is plain content; an end line that does not name its file leaves the file unfinished. `lib/file-stream.js`, `freeform.js` (`outputFormat(token)`). Probe: unit cases plus an end-to-end file containing those lines stored whole.
- **M2 schema.** A call that ended on its own with every announced file written and no schema block is taken as no tables (`schema.sql` empty); no continuation. Probe case "no schema block".
- **M3 manifest.** Files without a usable manifest: if the answer ended on its own, the received files become the list (one call); if it was cut, the build fails at once ("cut before its file list was complete"). No second whole-app call. `generation-pipeline.js`, `file-stream.js synthesizeManifest`. Two probe cases.
- **M4 repair allowance.** `buildLimits` keeps back `min(10 min, budget/4)`; generation and continuations see `generationRemainingMs`, repairs see all of it. Probe: a continuation is refused while the reserve is still unspent.
- **M5 cached continuation.** `cachedPrefix` accepts a list of blocks: request, a reference header (manifest, schema), then one block per earlier call with the files it finished (stable order, over-budget files shown by export lines, rendering independent of later rounds). Breakpoints: system, first block, and the last two blocks (4 max, enforced in `providers/claude.js cachedBlocks`); the earlier call's breakpoint is found again by the cache look-back. Gemini joins the blocks as plain text. Probe checks append-only bytes and the breakpoint count.
- Also: `appJsonToBlocks` and the older probes' scripted replies now take the token from the prompt; `device-link-probe`, `payment-decline-probe`, `llm-layer-probe` adjusted for that only.

Probe counts after the fixes: generation-pipeline-probe 72 checks / 0 failures; llm-layer-probe 89 / 0; payment-decline 37 / 0; sql-guard 218+41+21 / 0; modification-guard ALL PASS; session-cancel, app-identity 0 failures; device-link and phone-features and both tsc runs: see final message.

## Paid-run fixes

**Why every continuation read 0 from the cache.** Not a byte mismatch: the continuation's model, thinking, effort, system and first block are identical to the first call's (now asserted by a probe, byte for byte). The cause is the 5-minute cache life. A 128k-token first call streams for about 17 minutes; the entry it wrote at its start had expired before the continuation began. `study`'s third call (the repair) read 10,663 because it started within 5 minutes of the continuation, which had just rewritten the same prefix. `aifood`'s repair (after a ~14 min call) read 0 for the same reason. The continuation then wrote its whole 70-90k-token reference at 1.25x (about $0.1-0.3 per heavy build) for nothing, since the next call was too late to read it.

**What is actually achievable.** (1) System + request (~11k tokens) are now cached for 1 hour (`cacheTtl: '1h'` on the system prompt, `{ ttl: '1h' }` on the first block): written once at 2x by the first call (+$0.03 on Opus), then read at $0.20/M by every continuation and repair (saves about $0.04 each). Net gain only for builds that continue or repair; a one-call, no-repair build pays about $0.03 more. (2) The finished files (70-90k tokens) are cached only when the call just made lasted under 4 minutes (`APP_BUILDER_CACHE_FILES_WITHIN_MS`, default 240000), i.e. when the next call will start inside the entry's life; after a long call they are sent uncached, so no write premium is paid for nothing. After a first 128k call this means the first continuation pays full input for them (about $0.3 on Opus); there is no way to avoid that. The saving appears from the continuation after a short one.

**Other changes.**
- `APP_BUILDER_GENERATION_EFFORT` (low|medium|high|xhigh, case-insensitive, invalid ignored) is read in `lib/effort-override.js`, used by `freeform.js` (generation, continuations, repairs) and `freeform-modify.js`, and passed as the explicit `effort` argument of `generateText`; `lib/llm` still reads no env; default stays high.
- Every usage entry now has `thinkingChars` (summarized thinking text seen; 0 when the display is omitted or on Gemini); a cut call counts it in its estimate.
- `cachedPrefix` items may be `{ text, ttl, cache: false }`.
- Probes: generation-pipeline-probe 81 checks / 0 failures (adds: system + first block + model/thinking/effort identical between first call, continuation and repair, 1h TTL, file blocks cached after a short call and not after a long one, thinkingChars, effort env on freeform.js and freeform-modify.js, invalid effort ignored). Others unchanged: llm-layer 89, payment-decline 37, device-link 275, sql-guard 218+41+21, modification-guard ALL PASS, session-cancel, app-identity, phone-features 0 failures; both tsc clean.
