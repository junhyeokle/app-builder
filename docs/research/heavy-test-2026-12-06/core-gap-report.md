# Core-gap disclosure: report

> **현재 상태 (2026-12-11)** — 이 보고의 "못 만드는 것이 있으면 빌드를 막는" 관문은 2026-12-11 결정으로 없어졌다 (❌). 지금은 대화에서 알리고 대안을 제안한다 (`generator/lib/core-gaps.js`). 본문은 기록으로 두었다.

## NOT done
- Not run: app-wall-probe, app-data-regression (Docker in use by another agent).
- No paid check run yet; no real-model verification that the model classifies cafe/market/study as different_product (see check below).
- A model that mislabels a central gap as `reduced` is NOT caught by code (judged only by prompt). Code only guarantees: different_product -> blocked; omitted field -> never blocks.
- Reduced gaps on a first-turn finalize appear in the chat only with the finished app message (no question turn exists to carry them).
- Not committed. Platform UI not looked at in a browser (tsc + eslint only).
- freeform-modify.js untouched: it sees the gaps via spec.description (section appended) and spec.coreGaps; no "now possible" upgrade logic.

## Files
- generator/lib/core-gaps.js (new): prompt rule, GAPS reader/validator, fallback, choice classifier, fixed Korean/English confirmation texts, gap state file, assertBuildAllowed, description section.
- generator/freeform-analyze.js: ===GAPS=== block required in both reply formats + rule in system prompt; pre-model gate on an open confirmation; post-model gate replacing question/finalize; description section; assertBuildAllowed + state write right before execFileSync(freeform.js); RESULT_JSON `coreGaps` (question and complete), `gapChoices`.
- generator/lib/state-paths.js: sidecar `sessions/freeform-<slug>.gaps.json` (journalled for cancel/kill recovery, removed with the session). payment-policy.js: exports PAYMENT_WORDS.
- platform/lib/generated-projects.ts: sidecar added to deleted-project cleanup.
- platform/app/api/projects/[slug]/chat/route.ts: validates and stores coreGaps/gapChoices on the ai message (jsonb, no migration), returns them, saves spec.coreGaps.
- platform/app/projects/[slug]/project-workspace.tsx + globals.css: CoreGapBlock (red-tone warning block above the message for unconfirmed different_product; compact list for reduced/confirmed); choice buttons (last message only, disabled while busy) send the choice text via sendMessage(override).
- generator/scripts/core-gap-probe.js (new).

## Decisions
- State: sidecar file next to the session, not a new session-file shape (the array shape is read by 5 probes and the platform). Same dir, same journal/removal.
- Confirmation REPLACES the model's own message on that turn (question or finalize): one question at a time, warning block + 3 buttons. Cost: one extra turn only when a different_product gap exists. No gap -> identical flow and call count (probe A).
- Clear choice = the buttons' own words or one unambiguous phrase (줄어든/축소/그 버전/그대로 만들...). Bare "응/네/ㅇㅇ/만들어줘/go ahead" = unclear (that is the generic yes that caused the bug). Two choices in one reply = unclear. Long (>120 chars) reply with no choice = "rewrite" -> treated as change idea.
- Unclear: first time asked again (fixed text, no model call); second time "not approved" notice; stays blocked until a clear choice. "Wait": plain "not built now" reply, still pending. "Change": old gaps/acks cleared, model continues; the question right after is not re-gated, a finalize still is.
- Field OMITTED or unparsable: no retry (no extra call, no longer step, existing probes unchanged). If the model's own message has an impossibility sentence (non-payment) -> ONE `reduced` gap built from that sentence: shown, never blocks (code must not block on a guess about "central"). Else no gap.
- Gap item with valid texts but missing/unknown productChange -> different_product (fail toward telling the user). Items without the three texts are dropped.
- Acknowledged gaps match later reports by normalised feature OR whyMissing; prompt tells the model to keep wording stable. A reworded gap after confirmation would ask again (accepted).
- Gaps recorded: DESCRIPTION gets a "Core gaps" section (build exactly the reduced scope, no faking), spec.coreGaps, RESULT_JSON.coreGaps (`confirmedByUser` flag).

## Verification
- core-gap-probe: 52 checks, 0 failures (reader/fallback/classifier units; no gap = unchanged flow + call count; reduced listed + build proceeds; different_product blocked on question and finalize turns; generic replies -> asked once more then not approved, zero model calls; wait; change; reduced choice in a later process builds and records in RESULT_JSON/description/build prompt; omitted/malformed field; state file survives across processes; assert sits before freeform.js).
- Other probes green: generation-pipeline 81, llm-layer 89, payment-decline 37, device-link 275, data-spec 266, app-identity, phone-features, modification-guard, session-cancel, sql-guard. Skipped: app-wall, app-data.
- platform: npx tsc --noEmit clean, npx eslint . clean.

## Cheap paid check to run later (question step only, no build)
Run freeform-analyze.js turn 1 only for docs/research/heavy-test-2026-12-06/prompts/{cafe,market,study}.txt with the chat-role model (APP_BUILDER_CHAT_MODEL), against a scratch APP_BUILDER_STATE_DIR / GENERATED_PROJECTS_DIR. Expect: cafe and market -> result type question with coreGaps[0].productChange = different_product and 3 gapChoices (the model's finalize on turn 1 is intercepted, so freeform.js never runs and nothing is built); study -> different_product (groups) or at least a reduced list; a no-gap control prompt (e.g. the reading-log idea) -> no coreGaps. Cost: 4 single chat-role calls, roughly 6-10k input tokens each (system prompt + 5-8k char request), ~1-2k output: well under $1 total on a Sonnet/Opus-class chat model. Do not send a second turn (it would build).

## Review fixes (round 2)
Not done: L2 (old red block stays on a past message after confirming; stored coreGaps lack confirmedByUser), button touch size; modification gate is only as good as the model's `coreGap` flag (code declines when flagged different_product; no keyword guess); the `reduced` modify note path is not probe-tested; data-spec/app-wall/app-data probes not re-run (untouched).

- H1: classifyChoice and all keyword matching of typed text REMOVED. Consent comes only from (a) a button: platform sends `gapChoice` in the chat body (validated to reduced|wait|change) -> generator arg `--gap-choice=<id>`, honoured only while a confirmation is pending; (b) typed text: the model returns `===GAPDECISION===` (reduced|wait|change|unclear) judged from the user's latest message; missing/odd = unclear; only an explicit `reduced` approves. Questions ("그 버전이 뭔데요?") reach the model, which answers them while the gate stays closed (choices + block shown again). A short new idea is read as `change` by the model (clean state, no refusal loop). Second re-ask onward says plainly nothing is built until they choose. Files: lib/core-gaps.js, freeform-analyze.js, chat route, generator-runs.ts (extraArgs), project-workspace.tsx.
- H2: gaps are sticky. Gaps merged across all replies of a turn (a nudged reply with no/empty block cannot erase one); stored gaps are never removed by a later reply, only by an explicit decision (change clears; reduced acknowledges). The gate reads the sticky state. Nudge texts now say to keep the GAPS block.
- M1: missing/malformed block -> one re-check call for ONLY the block (history untouched). Still unusable -> no prose guessing (fallbackGap deleted); structured evidence instead: capabilities.js UNAVAILABLE_STATE_GAPS (messaging, media_upload, realtime except device apps; required + relevance high) -> different_product confirmation. Nothing structured -> proceeds. Cost: one extra model call only on a format failure; existing probe fixtures got `===GAPS===[]` blocks (device-link, payment, llm-layer, session-cancel).
- M2/M3/M4: gaps carry `capability` (id list GAP_CAPABILITIES in lib/capabilities.js, model must pick one, one gap per id). Identity and acknowledgement are per capability id; rewording never re-asks, a new capability does; empty/symbol-only text never matches ("other" uses feature text, non-empty only).
- M5: freeform-modify.js prompt has the core-gap check + `coreGap` in its answer; a different_product flag declines the change in plain words (code-built text, even if the model produced files); a reduced flag adds a one-line note.
- M6: see H1 (model answers questions, user can type a new idea).
- M7: readGapState validates shape; unreadable/malformed file = corrupt -> logged, state empty, and the gaps are re-established by the re-check call (acknowledgements lost, so it asks again): never a crash, never open.
- Probe: core-gap-probe now 53 checks, 0 failures; new cases: H1 repros (typed "이대로 만들어줘", "그 버전이 뭔데요?"), sticky across a nudge, re-check, structured evidence, no false positive on "바꿀 수 없어요", per-capability ack and reworded gap, new capability re-asks, typed reduced/wait/change, structured wait/change, corrupt and malformed sidecar, modify decline.
- Other probes green (generation-pipeline 81, llm-layer 89, payment 37, device-link 275, app-identity, phone-features, modification-guard, session-cancel, sql-guard). platform tsc + eslint clean.

## Round 2 fixes
N1 mergeGaps ratchets severity up (a "reduced" report never lowers a stored different_product). N2 over the cap, oldest reduced gaps are evicted first; different_product gaps are never evicted. N6 modify: `coreGap` required (one re-ask for just that field when absent); a gap counts only if its `evidence` quote appears in the request (unrelated edits proceed). N4 `--gap-choice` read only after slug+message. L2 old confirmation messages show "선택함 · <label>" (neutral block, no buttons). Probe 63 checks, 0 failures; modify fixtures in other probes got `coreGap: null`. N3 (real-model typed consent) needs the paid check - untouched.

## Buttons-only consent (owner decision 2026-12-07)
Consent for a product-changing (different_product) gap is given by the choice BUTTON only; typed text never counts, however it is phrased and whatever the model makes of it.
- Removed: the model's `===GAPDECISION===` block, its parser (`readDecision`), the typed reduced/wait/change branches and the probe cases for them. No other route reads the user's text for consent (the earlier keyword classifier was already gone).
- The only unlock is the structured choice: button -> `gapChoice` in the chat body (validated to reduced|wait|change) -> `--gap-choice=<id>`, read by the generator only after the slug and message and only while a confirmation is pending. The route also forwards it only while the stored conversation has an open confirmation, and the generator reports `gapChoiceUsed` so the route (and the UI) can close the old confirmation.
- Prompt: the model is told it can never accept consent, must not ask for a typed agreement phrase, answers a typed "응 만들어줘" with one or two sentences that the choice is made with the buttons under the warning, answers questions about the gap, and re-analyses a typed new/changed idea (GAPS block again). Gaps stay sticky and severity only ratchets up; only the "change the idea" button clears them. The fixed re-ask texts now say "press a button; a typed answer is not taken as a choice".
- UI: the newest confirmation's three buttons stay visible and usable across later typed messages and page reloads (stored messages carry `gapChoices`; open = no `gapResolved` on the newest such message). A pressed confirmation shows "선택함 · <label>" and no buttons; an older one shows "이후 대화로 이어갔어요". Reduced-only gap lists are unchanged (compact list, no block, no buttons).
- Probe (core-gap-probe.js, 70 checks): 11 typed phrasings (yes, exact button words, English, a description of the reduced app) against a model that finalizes and even writes the old decision block -> never built, buttons and pending state come back; the button then builds; forged/malformed/stale choice ids are not consumed; state survives across processes. Not covered by a probe: the platform's reload behaviour (no UI test harness; verified by reading: the buttons derive from stored messages).
