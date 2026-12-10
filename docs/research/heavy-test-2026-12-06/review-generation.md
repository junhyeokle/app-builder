# Review: generation pipeline stage 1 (uncommitted). Verdict: APPROVE WITH FIXES

> **기록 문서 (2026-12-11 표시)** — 생성 1단계 검토 기록이다. 개별 지적의 현재 상태는 확인 안 됨.

Checks run: all probes except app-wall (9 probes: 0 failures), tsc app-template + platform clean.
Own tests: scratchpad/meter-test.js (metering), scratchpad/parse-test.js (parser/paths).

## HIGH
H1 Cut calls are under-metered (stall, timeout, abort, SIGTERM). generator/lib/llm/providers/claude.js:111-118, lib/llm/index.js partialEntry (~line 222)
  The real Messages stream sends ONE message_delta, at the very end (SDK MessageStream.js only snapshots it then). During the answer track.outputTokens is the
  message_start value (1). partialEntry treats any non-zero outputTokens as a real count: estimated stays false and output = 1 token, chars (and thinking tokens) ignored.
  The fake (scripts/fixtures/fake-llm-sdk.js:50) emits message_delta after EVERY chunk, so the probes cannot see this.
  Repro: scratchpad/meter-test.js. Stream with message_start(output_tokens 1), 150k chars of text, no message_delta, then silence ->
    stalled entry: outputTokens 1, costUsd 0.02, estimated absent. Same via exit hook for an in-flight call (SIGTERM) -> "aborted", outputTokens 1.
  Real cost of such a call is up to ~50k+ tokens (~$1-3 on Opus). Only the max_tokens path (final message arrives) is right.
  Fix: outputTokens = max(track.outputTokens, ceil(chars/3), ...) and mark estimated whenever the last count came from message_start; also count thinking_delta
  characters (billed, never reach 'text'). Make the fake realistic (message_delta only at the end) and add a stall-after-text metering check.

## MEDIUM
M1 Marker line inside a file silently truncates it and stores it as complete. lib/file-stream.js:49-54
  A file whose body has a line exactly `===END===` (e.g. in a template string or a markdown file) closes at that line; the remainder is dropped silently
  (lines outside a block are ignored, line 46) and the stub is written as finished. complete=true in parse-test.js. tsc/repair usually catches it, but a repair
  gets the truncated file as "finished". Fix: log and treat non-blank text between blocks (after an END, before the next marker) as a parse error -> keep the file
  out of the store (unterminated) so a continuation rewrites it. `===FILE:` inside a file is handled correctly (earlier file marked unterminated).
M2 A finished build with no ===SCHEMA=== block counts as incomplete. file-stream.js:246, generation-pipeline.js:126
  If the model writes all files and the note but omits the schema block (the prompt says "leave empty"), the build needs a continuation (an extra call that re-sends all finished
  files uncached); if the model omits it again the build FAILS with "a continuation added nothing new" despite complete files. Small-app regression risk.
  Fix: after a call that ended end_turn with all files closed, treat missing schema as ''.
M3 Manifest missing/invalid JSON but files arrive -> generation-pipeline.js:93. kind stays 'first', so the next round resends the whole-app prompt (a second full paid call);
  files are duplicates and ignored; ends in "added nothing new". Bounded (2 calls) but wasteful. Fix: if files exist without a manifest, synthesise the manifest from them or fail at once.
M4 Repair calls share the 30 min build budget. freeform.js callModel (budget gate) -> a heavy app that uses the budget for generation gets a plain Error
  ("the build time budget is used up") in the repair, not a GenerationIncomplete message; repair is skipped exactly for the apps most likely to need it. Consider a separate small repair reserve.
M5 Finished-files context (up to 400k chars, ~130k tokens) is in the uncached `task`, so each of up to 4 continuations pays it at full input price (~$0.5 each on Opus). Add a cache breakpoint
  on that block (append-only across rounds) or note it in cost estimates.

## LOW
L1 Model paths a/b with a as a file: staging write throws ENOTDIR -> state.error -> whole build crashes (file-stream.js:127-133). Was a crash before too; better: reject that file.
L2 Platform-file check at staging time (freeform.js:446-452) looks at stagingDir, so the on-disk PLATFORM_MARKER test never fires there (src/lib/supabase.ts is accepted into staging, shown to continuations
  as finished, counted done). It IS dropped at assembly (writeModelFiles(destDir) re-runs filterPlatformFiles against destDir), so no platform file is overwritten. Verified with parse-test: ../, absolute, src/../metro.config.js,
  SRC/, node_modules, .git, src/lib/platform/*, Platform/ case variants, device.ts all rejected; ./src/a.ts and src\b.ts normalised.
L3 Staging for a failed build is never removed except by the next build of the same slug; no GC (disk growth). Two concurrent builds of one slug share the dir, but assembly uses the in-memory map, so no corruption.
L4 REPAIR_MAX_TOKENS 48000 (was model max): a repair of several large files can be cut -> JSON parse fails -> repair wasted.
L5 Second cache breakpoint (cachedPrefix) is short and gives little by itself; it is valid for SDK 1.15.0 (cache_control on a user text block, 2 breakpoints). Gemini gets it as plain text.
L6 Probe edits (device-link, payment-decline) only move the rules to systemInstruction and prepend it for freeform.js; assertions are unchanged, not weakened.

## Answers to the focus list
1 Parser: CRLF handled; markers split across chunks handled (chunk size 7 tested); duplicates keep first; paths safe; platform files protected at assembly. Only M1/L1.
2 Money: every exit path meters, once (no double count seen), but amounts are wrong for stall/timeout/abort (H1). Continuations capped at 4 and need progress; retry never fires after text (partialOutput) or on stall/timeout. Bounded.
3 Rollback: GenerationIncomplete happens before the schema is applied, so nothing to roll back; after schema, exitFailed -> dropTablesCreatedByRun unchanged. Staging kept on failure, removed on commit.
4 Verbatim request is in cachedPrefix for first, continuation and repair calls. Claude streamEvent/text/max_tokens handling matches SDK 1.15.0.
5 freeform-modify unchanged; gets stall + per-call ceiling (covered by probe). Small apps: M2.
6 generation-pipeline-probe runs the real freeform.js/llm layer as child processes; only the SDK is faked, and the fake is more generous than the real API (H1).
