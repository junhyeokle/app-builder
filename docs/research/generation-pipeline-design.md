# Adaptive generation pipeline for freeform apps (design, 2026-12-06)

> **현재 상태 (2026-12-11)** — 1단계(파일 단위 스트리밍, 잘린 답 이어 받기, 멈춤 감지, 빌드 예산)는 구현됐다 (`generator/lib/generation-pipeline.js`, `generator/lib/file-stream.js`, `generator/scripts/generation-pipeline-probe.js`). 그 뒤 단계의 구현 여부는 확인 안 됨. 본문은 기록으로 두었다.

Status: design only. Nothing here has been implemented or run. Every claim about today's code cites file:line in
`generator/` unless another root is named. Numbers marked "measured" come from the heavy-app batches in
`scratchpad/heavy/out1/` (10-minute ceiling) and `scratchpad/heavy/out/` (45-minute ceiling, first five prompts).
Everything else is an estimate, and its arithmetic is shown.

---

## 0. What the measurements actually say (read this first)

1. **The 10-minute limit is not the only wall.** With the ceiling raised to 45 minutes (`run.js` sets
   `APP_BUILDER_GENERATION_TIMEOUT_MS=2700000`, read at `freeform.js:171`), 1 of 5 heavy apps finished: `market`
   took 870 s and wrote **115,823 output tokens** for $2.34 (`out/market.turn2.log`, LLM_USAGE_JSON). The other four
   (`aifood`, `aitutor`, `runner`, `match3`) ran 978–1,060 s and failed with an error object that carries a
   `partialText` property (`out/*.json`, the `... N more characters` dump). Only `LlmTruncatedError` carries
   `partialText` (`lib/llm/providers/claude.js:86-90`, `lib/llm/errors.js:25-30`). They hit **`max_tokens` =
   128,000**, the model ceiling (`claude.js:57`, `lib/llm/catalog.js:91`). At ~125 tok/s that is ~1,020 s, which
   matches. *Inference: the stored error is cut to its last 2,000 characters (`freeform-analyze.js:435`), so the
   error class name itself is not visible.*
   **Consequence:** a single response cannot hold a heavy app on any timeout. Thinking counts against `max_tokens`
   on Claude (comment at `freeform.js:165-166`). Splitting the output is required, not optional.
2. **Failed calls are not metered.** A usage entry is created only after a call succeeds (`lib/llm/index.js:205-240`).
   A timed-out, aborted or truncated call throws before line 227, so it reports nothing. The ten 10-minute runs
   reported $0.06–$0.12 each (`out1/batch.log`), all of it the discovery turn. Each one actually streamed roughly
   75k output tokens (600 s × 125 tok/s), about **$1.50 of unreported Opus output per run (~$15 for the batch)**,
   and another ~$10 in the four truncated 45-minute runs. That breaks the "cost is metered per call" rule today,
   and any multi-call design makes it worse. It is fixed in stage 1.
3. **Nothing written survives.** `callModel` returns only the final text (`freeform.js:160-175`). Claude's stream is
   collected with `finalMessage()` (`claude.js:76`). On abort or truncation the partial text exists only in the error
   (`claude.js:88-90`), and `freeform.js:337` does not catch it. Gemini is called non-streaming (`gemini.js:33-35`),
   so there is no partial text at all.
4. **Nothing is cached in generation today.** `freeform.js` passes the whole prompt as `prompt`, with no `system`
   (`freeform.js:161-173`). Only `system` gets `cache_control` (`claude.js:60`). `freeform-modify.js` does pass a
   `system` (`freeform-modify.js:207-219, 291`).
5. **The platform kills a run at 20 minutes** (`platform/lib/generator-runs.ts:66-68, 203-207`; clamp 1–120 at
   `:73-79`). The whole run, including discovery, generation, validation and repair, must fit under that, or the
   limit must move with the build budget (§5).

---

## 1. Deciding single-shot vs multi-call before spending

### 1.1 Shapes

- **Tier S (single-shot, streamed).** One generation call, as today, but in a new output format (§2.1), streamed to
  disk file by file. Used for small and medium apps, so their speed stays as it is today (390–460 s measured).
- **Tier M (multi-call).** One blueprint call, then 3–6 writer calls in parallel, then integration.

### 1.2 Decision rule (zero cost, deterministic, no model call)

New module `lib/build-scale.js` with `estimateOutputTokens({ description, userRequest, requirementState })`. It
returns `{ estimate, signals }`. Inputs already exist at finalize time: the DESCRIPTION (`freeform-analyze.js:390`),
the capped user turns (`:400`) and the requirement state (`parsed.state`, returned at `:473`).

```
F  = feature bullets in DESCRIPTION ("- ..." lines; heavy descriptions have 12–28, see 1.4)
Q  = explicit quantities in the user's words that imply generated content
     (/(\d+)\s*(개|stages?|levels?|레벨|스테이지|문제|lessons?|단어|곡)/, summed with a per-item token weight)
G  = 1 if the request is a real-time game (game loop / physics / match / arcade keywords, or a "game" category in the
     requirement state), else 0
R  = distinct user roles (owner/admin dashboard + customer = 2)
A  = high-relevance capabilities with status "required" (auth, data, realtime, ...)

estimate = 20k + 6.5k*F + 2.5k*A + 8k*(R-1) + 25k*G + Σ quantity weights
```

The coefficients are a starting point. They are calibrated in stage 2 with a zero-cost script over the recorded
descriptions (§7.1), never by guessing again.

**Rule:**
- `estimate ≤ 70k` → Tier S. Light apps measured 49–57k output tokens, so this leaves about 25% headroom below
  the point where a single call stops being the fastest option.
- `estimate > 70k` → Tier M.
- `APP_BUILDER_BUILD_SHAPE=single|multi` forces one shape, for tests and for the paid matrix.

The rule leans towards Tier S on purpose, because a wrong Tier S guess is recoverable (1.3) while a wrong Tier M
guess costs a small app about 90 s for the blueprint call. *Owner-visible effect: none. The user sends one request
either way.*

### 1.3 When the estimate is wrong (Tier S that is going to overflow)

Nothing written is discarded. These are the mechanisms, in the order they are built:

1. **Manifest first (stage 1).** The Tier S output begins with a `===MANIFEST===` block that lists every file the
   model will write, in writing order, each with its exports and a size class (S < 150 lines, M < 400, L < 900).
   Files follow as `===FILE: path===` blocks. This block format is already parsed by the template pipeline: see the
   `===FILE:` replies in `scripts/llm-layer-probe.js:606-610`. Because it is not one JSON object, every closed file
   block is complete and usable even if the response is cut off later.
2. **Stream to disk (stage 1).** Every completed `===FILE:` block is written to a staging directory
   `<project>/.build/files/` as soon as its closing delimiter arrives. The manifest is saved too. On truncation, a
   per-call ceiling, a stall or a crash, the completed files are still on disk.
3. **Continuation (stage 1).** If the call ends with files from the manifest still missing (stop_reason
   `max_tokens`, ceiling, or stall), a **continuation call** goes out. It carries the same cached prefix (rules +
   verbatim user request + decisions), the manifest, the full text of the completed files (as context, cached) and
   the list of missing paths. It is asked to write only those paths, in the same block format. This repeats up to 4
   times and stops early if a round produces no new file. Claude rejects assistant prefill (`claude.js:12`), so a
   continuation is always a new user turn, never a resumed assistant message.
4. **Escalation to parallel writers (stage 2).** When the manifest arrives (usually in the first 60–120 s),
   recompute `E' = Σ size-class tokens + 15k thinking`. If `E' > 110k`, the single stream keeps writing from the
   head of the manifest, and the tail files go to writers right away (§2), using the manifest plus foundation files
   as the blueprint. The stream is aborted (shared `AbortController`) when it reaches the first path a writer has
   already claimed. The writer's version wins, and the stream's partial block for that file is dropped. This
   "work-stealing" step saves the sequential continuation time and is optional: stage 1 is correct without it.

### 1.4 Evidence the signals separate light from heavy

Feature bullets per heavy description (`out1/*.json`): aifood 23, aitutor 18, cafe 25, ledger 20, market 17, match3
12, runner 28, runtrack 24, sounds 12, study 23. `match3` and `sounds` have only 12 bullets. They are heavy because
of generated content (30 levels, effects) and a game loop. That is why `G` and `Q` exist, and why bullets alone are
not a good enough rule. Light-app descriptions need to be collected for calibration (§7.1). None is on disk in the
scratchpad.

---

## 2. The multi-call shape (Tier M)

```
 blueprint call (1, structured JSON + foundation code)          ~10-15k out, ~90-120 s
     │  writes: .build/blueprint.json, foundation files, SQL/data spec
     ├─► schema apply (sql-guard, unchanged)  ─────────────────────────────┐ in parallel
     └─► writers W1..Wn (n = 3..6, semaphore), staggered for cache         │ ~180-450 s
             each: cached prefix + its group assignment + contracts        │
         ──► contract check (deterministic, TS compiler API, no model) ◄───┘
         ──► validateBuild: tsc → expo export → load check (build-validate.js:346-366)
         ──► targeted repair: only failing files, grouped, in parallel (≤ 2 rounds)
         ──► publishPreview / git commit (unchanged, freeform.js:449-461)
```

### 2.1 Blueprint call

- **Input:** the same request block as today, `userRequestSection` + DECISIONS (`freeform.js:104-112`), plus the
  platform rules (`freeform.js:117-144`).
- **Output** through structured outputs where the model supports them (`output_config.format`, `claude.js:48-49`;
  Opus 5.5 has `structuredOutput: true` at `catalog.js:136-138`; Gemini uses `responseSchema`, `gemini.js:25-27`):

```jsonc
{
  "appName": "...", "note": "...",
  "navigation": { "kind": "tabs|stack|...", "routes": [{ "path": "src/app/(tabs)/index.tsx", "params": {"id":"string"}, "title": "..." }] },
  "theme": { "colors": {"primary":"#...", ...}, "spacing": {...}, "radius": {...}, "font": {...} },
  "userLabels": [{ "key": "statusStale", "text": "<verbatim from the user>" }],
  "data": { "format": "sql", "sql": "<full schema>" },          // seam, see 2.6
  "files": [{
     "path": "src/features/orders/OrderList.tsx", "group": "orders",
     "purpose": "...", "sizeClass": "M",
     "exports": [{ "name": "OrderList", "signature": "export default function OrderList(): JSX.Element" }],
     "imports": ["src/lib/data/orders.ts#listOrders", "src/theme/tokens.ts#colors"],
     "features": ["<which of the user's numbered requirements this file implements>"]
  }],
  "foundation": { "<path>": "<full file content>" },          // written HERE, verbatim, not by writers
  "coverage": [{ "requirement": "<quote from the user's words>", "files": ["..."] }]
}
```

**Foundation files are code, written by the blueprint call itself:** `src/types/app.ts` (every shared type and
entity), `src/theme/tokens.ts`, `src/navigation/routes.ts` (a typed route-to-params map), `src/lib/data/api.ts`
(data-layer function signatures and their implementations against the schema), `src/lib/util/*.ts` (shared
helpers), and `src/copy.ts` (`userLabels` as constants). Writers may import from foundation files but may not
redefine them. This is what keeps prop names, route params, table and column names and the theme consistent:
there is exactly one place where each is defined, and that place exists before any writer starts.

**Validation before writers start (deterministic):** paths pass `resolveModelPath` (`lib/scaffold.js:82`);
`filterPlatformFiles` drops platform files (`scaffold.js:380`); every `files[].imports` target exists in `files` or
`foundation`; every user requirement appears in `coverage` (check `namedLabels` from `lib/user-request.js:77-90`
against `userLabels` + `coverage`); foundation compiles in isolation (`tsc --noEmit` on the foundation set only,
~10 s). On failure there is one blueprint repair call with the errors.

**Group partition (deterministic, in code, not by the model):** group files by `group`, then bin-pack the groups into
`n = clamp(ceil(Σ sizeTokens / 30k), 2, 6)` writer jobs by estimated tokens (S=2.5k, M=6k, L=14k incl. thinking
share), largest first, ties broken by path. The same blueprint always gives the same jobs.

### 2.2 Writer calls

- **Prompt layout (cache-friendly):**
  - `system` (cached): platform rules, the same bytes for every call in this build.
  - user content block 1 (cached, second breakpoint): verbatim user request + DECISIONS + blueprint JSON (keys
    sorted) + all foundation files.
  - user content block 2 (not cached): "You write exactly these files: [...] with exactly these exports; these
    files exist and you may import from them: [index of other files' contracts]".
- **Output:** `===FILE:` blocks for the assigned paths only. Any other path is dropped and logged as a contract
  violation.
- **Writer rules added to the prompt:**
  - Do not create files that are not assigned.
  - A helper that does not exist is written as a non-exported function in your own file.
  - Colours only from `tokens.ts`.
  - Visible text the user specified comes from `copy.ts` or verbatim from the request.
  - Every feature listed for your files must work end to end. No TODO, no placeholder data where the user asked for
    real behaviour.
- **max_tokens per writer:** 64k. Bin-packing aims at ~30k, so a writer that overruns still has room to finish, and
  continuation (1.3 step 3) covers the rest.
- **Effort:** `high`, the same as today (`lib/llm/index.js:36`). Test `medium` for writers as one arm of the paid
  matrix (§7.2): it cuts thinking tokens, which are billed output.

### 2.3 Prompt caching: what the code needs (verified against `claude.js` and the caching docs)

- **Today:** only `params.system` gets `cache_control: {type:'ephemeral'}` (`claude.js:60`). The user turn is a plain
  string (`claude.js:34-41`). Usage reports `cache_read_input_tokens` / `cache_creation_input_tokens`
  (`claude.js:92-104`). `costUsd` prices cache writes at 1.25× and reads at `cacheReadUsdPerMTok` (`index.js:121-135`;
  Opus 5.5 read price $0.20/M, `catalog.js:136`).
- **Change:** `generateText({ ..., cachedPrefix })`. When it is set, the Claude provider sends the user turn as
  `[{type:'text', text: cachedPrefix, cache_control:{type:'ephemeral'}}, {type:'text', text: prompt}]`. That makes
  2 of the 4 allowed breakpoints. Gemini concatenates `cachedPrefix + prompt` (no explicit caching in this layer).
  Also send `cacheWriteInputTokens` through to the usage entry (`index.js:229-238` currently drops it, so
  `costUsd(... usage)` is computed correctly but the entry does not show it).
- **Staggering:** a cache entry becomes readable only after the first response starts streaming. N writers fired
  together all pay full input price. So writer 1 goes first, the others wait for its first stream event, then start.
  The cost is a few seconds.
- **Minimum cacheable prefix** on Opus 5.5 / Sonnet 5.5 is 512 tokens. The prefix here is 20–40k, so this is no
  problem.
- **TTL:** the default 5 minutes is enough. Writers and repairs reuse the prefix within minutes, and blueprint →
  writers → repair rounds are each less than 5 minutes apart. Do not use the 1-hour TTL (2× write).
- **Prefix bytes must be stable:** sorted JSON keys, no timestamps, the same rules text. A change in the
  `tablePrefix`/`projectId` interpolation (`freeform.js:119, 130`) is fine because it is the same for a whole build.

### 2.4 Integration

1. **Contract check (new `lib/contract-check.js`, zero cost).**
   - Parse every written file with the TypeScript compiler API. The `typescript` package is already used by
     `build-validate.js` `fileProblems`, `:138`.
   - Check that the declared exports are present with matching names, that each import specifier resolves to a
     declared export, that route `params` used in `router.push`/`useLocalSearchParams` match `routes.ts`, and that
     there are no raw hex colours outside `tokens.ts` (warning only).
   - Output: a list of violations per file. These go into the same repair queue as tsc errors.
2. **validateBuild** unchanged (`build-validate.js:346-366`).
3. **Targeted repair (replaces the whole-app repair for Tier M).**
   - Today repair sends every file of the app (`freeform.js:423-427`) and asks for corrected full files in one
     response (`auto-repair.js:132-157`). For a 100–200k-token app that is a huge input and can hit the same output
     wall.
   - New: parse `path(line,col): error TS…` lines from tsc output. Map export/bundle/load errors to files from their
     stack or module path; if no file can be identified, fall back to the files that import the failing module.
     Group failing files by writer group.
   - For each group, run one repair call in parallel: cached prefix + the failing files in full + signatures of
     their imports + the errors for those files. Reuse `buildRepairPrompt` (`auto-repair.js:132`) with the subset
     and `extraRules`.
   - `validateWithRepair` (`auto-repair.js:69-124`) keeps its loop. Only `repair()` changes: it returns the merged
     files of all group repairs. The shrink check (`auto-repair.js:103-109`) stays per file, compared against the
     file's previous version.
   - Max 2 rounds, as today (`auto-repair.js:76`).

### 2.5 Risks and how each is handled

| Risk | Mechanism |
|---|---|
| Imports or exports differ across files | Foundation and contracts are written before writers start; contract check; repair is told the blueprint is the source of truth, so the deviating side gets fixed |
| Prop names, navigation params | Props interfaces live in `src/types/app.ts`; typed `routes.ts`; tsc catches the rest |
| Table and column names | Only `src/lib/data/api.ts` (foundation) touches Supabase; writers call its functions; with option A this is generated by the platform (2.6) |
| Duplicated or missing helpers | Helpers are foundation; a writer may not create shared files (dropped + logged); missing ones are local and non-exported, so they cannot collide |
| Writer invents a different design | Tokens and labels in foundation; verbatim user request in every writer prompt; hex-colour lint |
| Repeating request + blueprint N times | Cached prefix (2.3): ~$0.004 per extra writer for 20k tokens instead of $0.08 |
| Rate limits with N parallel streams | Semaphore `APP_BUILDER_MAX_PARALLEL_CALLS` (default 4); 429/529 already retried (`index.js:74-97`). Add: honour `retry-after`, and give each attempt its own deadline instead of one deadline over all retries (`index.js:103-112`). Six streams at ~125 tok/s ≈ 45k output tokens/minute per build. Check the org's OTPM tier before allowing 6. Several users building at once multiply this; the platform's run concurrency in `generator-runs.ts` is the outer bound |
| One group fails | Retried alone, twice; continuation for truncated writers; the other groups' files are kept |
| Determinism | Claude takes no sampling params (`catalog.js:42-44`), so outputs are not reproducible. The orchestration is: deterministic partition, sorted prompt bytes, fixed merge order, one recorded `.build/plan.json`. Gemini keeps temperature 0 / topK 1 (`index.js:45`) |
| Cancellation | One `AbortController` per build, passed as `signal` to every call (`index.js:197, 104-113`); SIGTERM aborts it before `exitFailed()` (`freeform.js:238-247`) |
| Metering lost on abort | §5.4 |

### 2.6 Data-layer seam (option A of `docs/research/isolation-options.md:41-66`)

- The blueprint's `data` field is `{ format: "sql", sql }` today. With option A it becomes
  `{ format: "spec", spec }` (tables, columns, access statements, server actions;
  `isolation-options.md:45-60`).
- One function `compileDataLayer(data, tablePrefix)` returns `{ ddl, clientFiles }`.
  - `sql`: `ddl = data.sql` passed through `assertSafeGeneratedSql` (`freeform.js:392`), and `clientFiles = {}`. The
    blueprint writes `src/lib/data/api.ts` itself.
  - `spec`: the platform compiler produces the DDL and a generated typed client `src/lib/data/api.ts`. The
    blueprint then must not write that file.
- Writers only ever see the data API's signatures, so they do not change when option A lands. Nothing in this design
  waits on option A.

### 2.7 Cost (catalogue prices, Opus 5.5: $4 in / $20 out / $0.20 cache read / ×1.25 cache write, `catalog.js:136`, `index.js:121-135`)

Assumptions: a prefix of 25k tokens (rules 6k + request ≤ 10k + blueprint and foundation 9k); writer thinking
overhead +15% on output; 1.5 repair calls per build, each 40k input (25k cached) and 10k output.

| | 100k-token app | 200k-token app |
|---|---|---|
| Single-shot (today's format) | $0.03 in + $2.00 out = **~$2.0** (measured `market`: $2.34 for 115.8k) | **impossible**: over the 128k `max_tokens` |
| Blueprint | 8k in $0.03 + 12k out $0.24 = $0.27 | 8k + 18k out = $0.39 |
| Writers (5 / 6) | prefix write $0.16 + reads $0.02 + 115k out $2.30 = $2.48 | $0.16 + $0.03 + 230k out $4.60 = $4.79 |
| Repairs | $0.36 | $0.50 |
| **Total** | **~$3.1** (≈1.55× single-shot) | **~$5.7** |

Without caching the writers would add about $0.5 (100k) to $0.6 (200k). Output dominates. The real levers are
effort on writers and fewer repair rounds, not input.

### 2.8 Wall-clock (~125 tok/s per stream, measured; parallel streams assumed not to slow each other, *unverified*)

| Step | 100k app, 5 writers | 100k, 3 writers | 200k, 6 writers | 200k, 4 writers |
|---|---|---|---|---|
| Blueprint (12–18k out) + foundation tsc | 110 s | 110 s | 160 s | 160 s |
| Writers: slowest job ≈ 1.4 × mean (bin-pack skew) | 115k/5×1.4/125 = 260 s | 430 s | 230k/6×1.4/125 = 430 s | 645 s |
| Stagger + schema | 15 s | 15 s | 15 s | 15 s |
| tsc + export + load check | 150 s | 150 s | 200 s | 200 s |
| 1–2 repair rounds (parallel) | 120 s | 120 s | 180 s | 180 s |
| **Total** | **~11 min** | **~14 min** | **~16.5 min** | **~20 min** |

For comparison, 100k single-shot took 870 s ≈ 14.5 min (measured) before validation. So Tier M is faster than
single-shot at 100k only with 5 or more writers, and it is the only option at 200k. Stage-1 sequential continuation
on a 200k app: about 27 min of generation plus about 6 min of validation. That is slow, but it completes.

---

## 3. Games and single-large-file apps

A "game in one file" is a choice the model makes, not a necessity. The blueprint enforces a size rule: **no file
estimated above class L (~900 lines / ~14k tokens)**. Anything bigger must be split. For games the prompt names the
split:

- `engine/board.ts` (pure grid logic and match detection)
- `engine/specials.ts` (line and colour bombs, cascades, combo scoring)
- `engine/levels.ts` (level generator)
- `engine/state.ts` (reducer: moves, goals, hearts)
- `ui/Board.tsx` (rendering and animation with reanimated)
- `audio/sfx.ts`
- `screens/*`

The pure engine files are good writer jobs. They only depend on `types/app.ts`.

**Bounded content:**
- **Levels are data generated by code plus a compact table.** One row per level, as a tuple:
  `[goal, target, moves, seed, iceMask]`, about 40–60 tokens. 30 levels ≈ 1.8k tokens. A seeded
  generator fills boards deterministically. The prompt forbids per-level object literals with repeated keys.
- **Content-heavy apps** (AI tutor dialogues, the study planner's content) work the same way: a `content/` writer
  group with a tuple format. Bulk content also counts in the estimator (`Q`).
- **Counts are checked.** If the user said "30 stages", the contract check reads `LEVELS.length` (or the table
  length) with the TS compiler API where the blueprint declared `"count": 30` in `coverage`. A shortfall goes to
  repair as an error, never silently.

**A single file that still overruns** (a writer stops at max_tokens mid-file): the partial file is not kept. The
continuation call gets the partial content up to the last complete top-level declaration, and is asked to finish it
by writing the remainder of the file after that declaration. The two parts are stitched together and tsc decides.
This is the riskiest mechanism in the design. The size rule should make it rare, and the matrix measures how often it
fires (§7.2).

---

## 4. Modification path (`freeform-modify.js`)

**Today:**
- It reads all of `src/` + `schema.sql` (`freeform-modify.js:140-162`) and puts them into one prompt
  (`:274-288`).
- The answer must contain every changed file in one JSON (`:126-137`), capped at 32,768 tokens on Gemini (`:216`).
- Repair re-sends all files (`:381-389`).

For a 150k-token app the input fits Claude's context, but a broad change (for example "rename the currency
everywhere") can exceed the output, and every call re-pays the full input.

**Design:**
1. **Persist the blueprint.** After a Tier M build, or after a Tier S build (whose manifest is a reduced blueprint),
   write `.platform/blueprint.json` into the project and commit it with the app (`freeform.js:454-460`). It lives
   outside `src/`, so `resolveModelPath` keeps model output away from it (`scaffold.js:82`). Contracts are
   regenerated after each modification from the code itself (TS compiler API: exports and signatures), so the
   blueprint cannot drift from the code.
2. **Fast path stays.** If `src/` totals ≤ 60k tokens (about 240 KB), the modification uses the current single
   call. The prompt is the same, except it uses the cached prefix layout and the `===FILE:` streamed format, so a
   truncated answer can be continued instead of thrown away.
3. **Large apps: plan, then edit.**
   - **Plan call** (cached prefix = rules + the original user words from `spec.userRequest` +
     `spec.description` + blueprint + a file index of paths, exports and sizes, but no file bodies). Output:
     `{ supported, declineReason, files: [{ path, action: "edit"|"create", why }], contractChanges, newTablesSql }`.
     The decline logic is kept as it is (`:304-321`).
   - **Edit calls** in parallel per file group. Each gets the full content of its files plus the signatures of the
     files they import and of the files that import them. Output: full files, as today.
   - If `contractChanges` alters an export, every importer of it (from the index) is added to the edit set by
     code, not by the model.
4. **Repair** uses the targeted repair of §2.4.
5. **Guard, commit and rollback** stay exactly as they are (`:356-441`).

Effect: a modification no longer needs the whole app in one response, and for large apps it no longer needs the
whole app in one input either.

---

## 5. Timeouts and ceilings (replacing the flat 10 minutes, `index.js:32`)

1. **Per-call hard ceiling**, derived from that call's `max_tokens`:
   `ceilingMs = 90 s + maxOutputTokens / 60 tok/s`. 60 tok/s is half the measured rate.
   - writer (64k) → 19.5 min
   - blueprint (24k) → 8 min
   - repair (32k) → 10.4 min
   - chat role keeps 90 s
   It is clamped by the build budget's remaining time (below). `APP_BUILDER_GENERATION_TIMEOUT_MS`
   (`freeform.js:171`) stays as an override.
2. **Stall detection on the stream** (new in `claude.js`).
   - Use `client.messages.stream(...)`, subscribe with `stream.on('streamEvent', …)` and `stream.on('text', …)`,
     and keep `finalMessage()` for the result.
   - **Stall = no stream event at all for 120 s, or no new output tokens for 300 s.** Opus 5.5 always thinks
     (`catalog.js:137`), and with the default omitted thinking display the thinking phase sends blocks without
     text, so "no text for N seconds" is not a stall during thinking.
   - On a stall, abort the request and retry once with continuation (the completed files are on disk).
   - *Unverified:* how often events arrive during a long thinking phase. Measure the longest gap between events in
     the paid matrix and set the threshold to about 3× that gap.
3. **Build budget.**
   - `APP_BUILDER_BUILD_BUDGET_MS`: Tier S 15 min, Tier M 30 min. It is checked before every new call: a call that
     cannot finish within the remaining budget is not started, and the build finishes as partial (§6).
   - The platform limit must be above it: set `APP_BUILDER_GENERATOR_TIMEOUT_MINUTES` default to 40
     (`generator-runs.ts:68`), and pass the budget down so the two cannot drift.
   - The discovery turn that runs the build is the same process (`freeform-analyze.js:417-422`), so the platform
     limit covers both.
4. **Gemini.**
   - Switch `gemini.js` from `generateContent` to `generateContentStream` (the `@google/generative-ai` SDK offers it
     on the same model object), aggregate the text, and apply the same stall detection and stream-to-disk.
   - Raise `maxOutputTokens` from the hard-coded 32,768 (`freeform.js:167`, `freeform-modify.js:216`) to
     `min(model.maxOutputTokens, jobBudget)`. The catalogue says 65,536 (`catalog.js:112`).
   - Gemini prices are null (`catalog.js:108-110`), so cost there stays `null`. Do not report it as 0.
   - Gemini implicit caching is not used by this layer. Whether it applies automatically is *unverified*.

### 5.4 Metering partial calls (required for honest cost)

- `lib/llm/index.js` keeps an in-flight registry. The Claude stream's `message_start` gives input usage (incl.
  cache read and write). `message_delta` events carry the cumulative `output_tokens`, and the last value seen is
  kept.
- On abort, truncation, stall or process exit, the call is logged with the last known `output_tokens`. If no delta
  arrived, it falls back to `ceil(chars/3)` with `estimated: true`, plus `outcome: "aborted"|"truncated"|"stalled"`.
- `reportUsageOnExit` (`index.js:162-173`) flushes in-flight entries too, so a SIGTERM still prints them (the exit
  handler is synchronous, and the registry is in memory).
- `LlmTruncatedError` already arrives with a final message, so its usage is real. Record it before throwing
  (`claude.js:86-91`).
- Probe check: a truncated call and an aborted call each produce exactly one usage entry with a non-zero cost.

---

## 6. Progress and failure UX

`setProgress` writes one text string (`lib/progress.js:13-27`). The design keeps that channel and sends only
statements it can back with a fact:

| Stage | Text (Korean, as today) | Backed by |
|---|---|---|
| Tier choice | (none: an internal decision) | |
| Blueprint | 앱 구조를 설계하고 있어요... (today `freeform.js:335`) | blueprint call in flight |
| Blueprint done | 화면 N개, 파일 M개로 설계했어요 | blueprint parsed |
| Writing | 코드를 작성하고 있어요 (k/M 파일) | completed `===FILE:` blocks on disk; Tier S uses the manifest count |
| Continuation | 남은 파일을 마저 작성하고 있어요 (k/M) | continuation call in flight |
| Schema | 데이터베이스를 준비하고 있어요... (`freeform.js:387`) | |
| Validate | 빌드를 확인하고 있어요... (`freeform.js:415`) | |
| Repair | 문제가 있는 파일 n개를 고치고 있어요 | failing-file count |

Throttle writes to at most one per 5 s, because each one opens a database connection (`progress.js:16`). An optional
structured field (`progress_detail jsonb { stage, done, total }`) is a platform change and can come later.

**If one group cannot be made to compile after repair:**
- Default (recommended): **the build fails honestly, but keeps its work.** The files stay in `.build/`, the error
  names the requirement that failed (quoted from the user's words via `coverage`), and the user's next message
  ("다시 해줘" or anything) resumes from `.build/plan.json`. Only the failed group and its importers are rewritten.
  Tables are dropped as today (`freeform.js:224-234`). Since a resumed build re-applies them idempotently
  (`sql-guard` `applyStatementsIdempotently`, `freeform.js:210`), nothing is lost.
- **Owner decision needed:** a "partial app" option. The app is published with the failing screen replaced by a
  platform-owned screen that says plainly which requested feature could not be built, and the result type is
  `freeform_partial`, listing the missing requirements in the note. This is visible, not silent. But it does ship
  an app where a requested feature does not work, which conflicts with "requested features must really work". So it
  should stay off unless the owner wants it. It is never used for core groups (navigation, foundation, data layer).

---

## 7. Verification plan

### 7.1 Zero-cost (fake provider)

Base it on the preload pattern of `scripts/llm-layer-probe.js:426-497`: `Module._load` swaps `@anthropic-ai/sdk`,
`@google/generative-ai`, `pg` and `dotenv`, and stubs `lib/progress.js` and `lib/build-validate.js`. Replies are
chosen by script from `PROBE_REPLIES` (`:435-437`).

New `scripts/pipeline-probe.js`. The fake's `stream()` returns an emitter that:
1. emits `message_start` (usage), then `text` chunks on timers, then `message_delta` (output_tokens), then resolves
   `finalMessage()`;
2. honours `options.signal`;
3. picks its reply by a marker in the prompt (`JOB: w3`, `BLUEPRINT`, `REPAIR: g2`), so parallel calls get
   deterministic replies;
4. can be told to stop with `max_tokens` after N chunks, to go silent (stall), or to fail with 429/529 K times.

Cases:
1. A small request → Tier S, one call, files written while streaming, the same result shape as today.
2. Tier S truncated after 3 of 7 manifest files → a continuation is sent with exactly the 4 missing paths;
   3 files are not rewritten; the build succeeds; 2 usage entries, both priced.
3. Tier M with 5 jobs: the first writer starts alone; the rest start only after its first event; at most
   `MAX_PARALLEL` are in flight; every writer prompt contains the user's words byte for byte (`missingLabels` = [],
   `user-request.js:88`) and the identical cached prefix.
4. A writer returns an unassigned path → dropped and logged; a writer misses an export → contract violation → repair
   for that group only.
5. One writer fails twice with 529, then succeeds → retry is per call; the other groups are untouched.
6. One group stays broken after 2 repair rounds → exit non-zero; `.build/plan.json` and the good files kept; the
   error names the requirement; tables rolled back (FakeClient records drops).
7. SIGTERM during writers (extend `scripts/session-cancel-probe.js`) → all streams see `signal.aborted`; no
   preview published; LLM_USAGE_JSON lists the aborted calls with `outcome: "aborted"`.
8. Stall: the fake goes silent → abort after the stall threshold (shortened by env for the probe) → continuation.
9. Modification on a 3-group fixture app larger than the fast-path threshold → plan call sees the index only; edit
   calls get only their files plus neighbours' signatures; an export rename pulls importers in.
10. The calibration script `scripts/scale-calibrate.js` runs `estimateOutputTokens` over the recorded descriptions
    (`scratchpad/heavy/out*/…json`) plus light-app descriptions to be collected from `platform_projects.spec`. It
    prints estimate vs measured output tokens. No model call.
11. Existing probes still pass: `llm-layer-probe.js`, `session-cancel-probe.js`, `modification-guard-probe.js`.

### 7.2 Paid matrix (Opus 5.5, real path through `freeform-analyze.js` via `scratchpad/heavy/run.js`)

- **Runs:**
  - the 10 heavy prompts × the new pipeline;
  - 3 light prompts (regression: must stay Tier S and as fast as today);
  - 2 forced-shape A/B runs (`APP_BUILDER_BUILD_SHAPE=single` on one heavy app to measure continuation, and writers
    at effort `medium` on two heavy apps).
- **Measure:** shape chosen; time to blueprint, to the last file, to the first successful tsc, to preview
  (= time to first preview); total wall time; output tokens per call; cache read share of input; cost per build
  from the usage log (incl. aborted calls); repair rounds; tsc, export and load-check pass on the first try and
  after repair; contract violations; how often the mid-file continuation of §3 fired; longest gap between stream
  events (for the stall threshold).
- **Feature coverage:** a requirement list extracted once per prompt from the user's words (by a human, or a
  Sonnet 5.5 judge with a human check) and scored present-and-working / present-broken / missing by driving the
  preview. Named labels are checked with `namedLabels` against the generated `src/`.
- **Pass criteria:**
  - 10/10 heavy apps build and pass the load check within the 30-minute budget;
  - median heavy wall time ≤ 18 min;
  - light apps ≤ +10% of today's 390–460 s;
  - mean heavy cost ≤ $6 with every call metered;
  - ≥ 90% of requirements present-and-working, and 0 requirements missing without being named in the result.
- **Budget:** about 15 builds × $3–6 ≈ $60–80 per round; plan for 2 rounds. *Note:* the owner's Claude credit
  ($100, expiring 2026-12-07 per project memory) does not cover two rounds. Decide before starting.

---

## 8. Staged implementation plan

### Stage 1 – make the ten heavy apps complete at all (sequential, slower, nothing new in parallel)

1. `lib/llm/providers/claude.js` `generate`:
   - add `onText(delta)` and `onEvent(evt)` callbacks through `stream.on('text')` / `stream.on('streamEvent')`;
   - track `message_start` / `message_delta` usage;
   - record usage on `max_tokens` before throwing;
   - add stall detection (`stallMs` param).
   - Also support `cachedPrefix` (2.3).
2. `lib/llm/index.js`:
   - pass `onText`, `cachedPrefix` and `stallMs` through;
   - per-call ceiling from `maxOutputTokens` (§5.1);
   - in-flight usage registry and partial metering (§5.4);
   - keep `cacheWriteInputTokens` in the entry.
3. `lib/llm/providers/gemini.js`: `generateContentStream`, with the same callbacks.
4. New `lib/file-stream.js`: an incremental parser for `===MANIFEST===` / `===FILE: path===` / `===SCHEMA===` /
   `===NOTE===` blocks that writes each closed file to `.build/files/` and reports `{done, total}`.
5. `freeform.js`:
   - `buildPrompt` (`:146-156`) switches to the block format with a manifest first, keeping the rules text unchanged
     otherwise;
   - rules go into `system` and the request into `cachedPrefix`;
   - `callModel` (`:160`) streams through `file-stream`;
   - `main` (`:334-369`) adds the continuation loop (1.3 step 3) until the manifest is covered;
   - `parseJsonResponse` stays only for repair answers;
   - the repair (`:422-437`) sends only the files named in the errors, plus their importers.
6. Raise the per-generation `maxOutputTokens` cap for Gemini (`freeform.js:167`). Set the platform default
   `APP_BUILDER_GENERATOR_TIMEOUT_MINUTES` to 40 (`generator-runs.ts:68`).
7. Probes: extend `llm-layer-probe.js` (streaming fake, partial metering) and add cases 1, 2, 7, 8 of §7.1.
8. Paid check: the 10 heavy prompts with `APP_BUILDER_BUILD_SHAPE=single` → expect completion in about 20–35 min
   each. This proves the safety net before parallelism is added.

### Stage 2 – Tier M (parallel)

- `lib/build-scale.js` (decision rule) plus the calibration script.
- `lib/blueprint.js`:
  - JSON schema;
  - validation;
  - foundation tsc;
  - deterministic partition.
- `lib/writers.js`:
  - semaphore;
  - staggered start;
  - per-job continuation and retry;
  - shared `AbortController`.
- `lib/contract-check.js`.
- `lib/auto-repair.js`: a targeted repair helper (`groupErrorsByFile`) next to the existing `validateWithRepair`.
- `freeform.js` `main`: branch S/M; save `.build/plan.json`; resume from it on the next attempt; progress strings
  per §6.
- `freeform-analyze.js:404-406`: also write `requirementState` into the request file, for the estimator.
- Probes: cases 3–6, 10. Then the paid matrix (§7.2).

### Stage 3 – modification for large apps

- Write and commit `.platform/blueprint.json`.
- In `freeform-modify.js`: index builder, plan and edit calls, export-change propagation, streamed block format,
  targeted repair.
- Probe case 9.

### Stage 4 – optional speedups

- Work-stealing escalation (1.3 step 4).
- Writers at `medium` effort, if the matrix shows equal coverage.
- `progress_detail` structured field on the platform.
- Option A data spec through `compileDataLayer`.

### Risks

1. Parallel streams may be throttled by OTPM. The org tier is unknown, so measure it in the matrix and default to
   4 writers.
2. Cross-file consistency still depends on the model following contracts. Contract check plus tsc catch structural
   errors, but not semantic ones (two screens interpreting "status" differently). The verbatim request plus
   `coverage` mitigate this; the coverage judge measures it.
3. The mid-file continuation stitch (§3) is fragile. The size rule should keep it rare.
4. The estimator coefficients are uncalibrated, but a miss costs time, not work (1.3).
5. Tier M costs about 1.5× single-shot at 100k. It is justified only above the threshold, which is why small apps
   stay Tier S.
6. Stage 1 alone makes heavy builds take about 25–35 minutes. That is acceptable as a safety net, not as the
   product: stage 2 is needed for the time target.
7. The partial-metering estimate (`chars/3`) is an approximation when no `message_delta` arrived, and it is
   labelled `estimated`.
