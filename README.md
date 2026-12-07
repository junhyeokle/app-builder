MVP V0.2 (in progress)

App Develop SAAS

## 1. Overview
This platform make user able to develop mobile app without any Coding knowledge.
Not only this platform make app but also it maintence and deploy the result.

## 2. Problem
These days the vibe coding is booming and lots of developer and non-devloper is jump into coding.
But without coding knowledge, it is really hard to make complex and perfect app or program.
Lots of coding AIs are good at making Frontend and Backend but not really good at connecting both.
Also these AIs are not able to make cloud backend. If there is no cloud backend, you can't deploy it on online.
But non-devlopers don't know how to make this kind of things.
So this SAAS help them to build App without any of this knowledge or skills.

## 3. Goals
1. Make sure users are able to build app without any coding knowledge or skills.
2. Not only do this platform make Frontend and Backend code, they also connect both of them and build infrastructure.
3. This platform can able to maintance the result app.
4. The deployment must be really comfortable and easy.
5. Non-developers friendly UI/UX.

## 4. Mvp Scope

### In Scope (V0.1)
1. Natural-language app description input.
2. Requirement analysis with follow-up clarification questions when the request is insufficient.
3. Structured application specification (screens, data models, features) generated from the clarified request.
4. Template-based app generation: a fixed React Native (Expo) + Supabase scaffold (navigation, auth, data layer) with AI filling in app-specific screens/data models into that scaffold.
5. Build validation after generation (the generated project must actually build before being shown to the user).
6. In-browser live preview via Expo Web (react-native-web), rendered inside the platform immediately after generation — no device/QR step required for the default flow.
7. One-click APK build via EAS Build, downloadable by the user.

### Added since V0.1 (see ROADMAP.md for the decisions behind each)
1. **Post-generation modification** (`generator/modify.js`) — follow-up natural-language requests edit an existing app. Scope is a versioned allow-list (currently ADD_FIELD / UI_CHANGE / BEHAVIOR_CHANGE); anything outside it is declined rather than half-attempted. Protected by a git snapshot, build validation, and automatic rollback.
2. **Freeform generation** (`generator/freeform-analyze.js` -> `freeform.js`) — for apps the template shape cannot represent at all. A discovery conversation reasons about the technical capabilities a plain-language request implies and confirms them one at a time, then the model designs the whole app from scratch. This is now the only path the platform UI creates new projects with; the template pipeline above remains in the code and still serves existing template projects. Freeform apps can be modified through the same chat (`generator/freeform-modify.js`): additive changes only (screens, new tables, new nullable columns), with build validation and automatic rollback. A passing build means the app compiles and bundles, not that it does what was asked. First-attempt success rate is lower than the template path's.
3. **Automatic repair** (`generator/lib/auto-repair.js`) — a failed build hands the compiler error back to the model to fix its own output, up to twice, before giving up. Silent to the user when it succeeds (a passing build is the proof); logged either way so recurring errors can earn a permanent prompt rule.

### Still out of scope
1. iOS builds.
2. App store submission (Play Store / App Store review and publishing).
3. Automatic cloud infrastructure provisioning for running/hosting the deployed app (beyond producing an installable APK).
4. Support for arbitrary frontend/backend frameworks — the stack stays fixed.
5. Apps complex enough that generating them exceeds the model's output-token budget in one call — this is what actually limits the ceiling today, not model capability. Staged/per-screen generation is the planned answer (ROADMAP.md).

## 5. User Flow
1. User logins to web platform.
2. User makes project.
3. User types the prompt about app which he wants to make.
4. The system analying the request.
5. If the system thinks the request is not enough it asks more details.
6. The system builds the app.
7. If the user wants to add more function, then system will check and add it if it possible.
8. Deploy by one-click.
9. Maintence.


## 6. System Architecture

### Generated App Stack (fixed)
- Frontend: React Native via Expo
- Backend/DB: Supabase (Postgres, Auth, Row Level Security for per-project data isolation)

### Two Supabase projects, on purpose
- **Platform project** — `platform_projects` plus the accounts of people using the builder.
- **Generated-apps project** — every generated app's tables (prefixed per project) plus those apps' own end users.

Connection strings (`generator/.env`): `PLATFORM_DATABASE_URL` and `APPS_DATABASE_URL`. `APPS_DATABASE_URL` must be a **session-mode** connection (Supabase pooler on port 5432, or direct), not the transaction pooler (6543): applying generated SQL sets `lock_timeout` / `statement_timeout` on the connection (`generator/lib/sql-guard.js`), and on a transaction pooler that setting would leak to other clients' queries.

Generation models (`generator/.env`): `GEMINI_API_KEY` for Gemini and `ANTHROPIC_API_KEY` for Claude. Put keys in that file only, never in a chat, an issue or a commit. `APP_BUILDER_GENERATION_MODEL` picks the model that writes and repairs apps, and `APP_BUILDER_CHAT_MODEL` picks the one that runs the discovery conversation. Each takes an exact id from `generator/lib/llm/catalog.js`; `node generator/scripts/print-model-catalog.js` lists them as JSON. If they are unset, today's models are used (`gemini-3.1-pro-preview` and `gemini-3.1-flash-lite`; the template pipeline keeps `gemini-3.1-flash-lite`). An unknown or non-selectable id stops the script before any work. Every script reports token usage and cost per call in `llmUsage` (in RESULT_JSON) and in an `LLM_USAGE_JSON:` line on exit. Gemini prices are not in the catalogue yet, so their cost is `null`.

Preview isolation (`platform/.env.local`, server-only): `PREVIEW_ORIGIN`, `PLATFORM_ORIGIN`, `PREVIEW_TOKEN_SECRET`, `ALLOW_SAME_ORIGIN_PREVIEW`. Generated apps are untrusted, model-written JavaScript; served from the platform's own origin they could read the owner's session cookie and call the platform API as them. With `PREVIEW_ORIGIN` set, previews are served only from the preview origin, at `/preview/<slug>/<token>/…`, where `<token>` is an HMAC-signed link (slug + 2 h expiry) that the platform mints for the project owner (`GET /api/projects/<slug>/preview-url`; the workspace renews it shortly before expiry, which reloads the preview once). Preview hosts refuse every non-preview route; the platform host refuses `/preview/*`.
- `PREVIEW_ORIGIN`: preferably a per-project pattern with `{slug}` as the whole first host label, e.g. `https://{slug}.example-preview.com` (wildcard DNS + TLS certificate for `*.example-preview.com`, pointed at the same Next.js server). Each project then gets its own origin and its own browser storage. A fixed origin (`https://example-preview.com`) makes all previews share one origin, so any preview's script — including one from a link another user sends — can read the others' localStorage (where generated apps keep their Supabase sessions); it is accepted in development, but in production it is refused (503, reason logged) unless `ALLOW_SHARED_PREVIEW_ORIGIN=1` is set. Either way it must be a different **site** from the platform — a separate registrable domain, not a subdomain of the platform's — because a same-site host would still have the platform's SameSite=Lax cookies attached to requests it makes; a configuration where both share the last two host labels is refused.
- `PLATFORM_ORIGIN`: the platform's public origin (e.g. `https://app.example.com`), required with `PREVIEW_ORIGIN`; only it may frame previews (CSP `frame-ancestors`).
- `PREVIEW_TOKEN_SECRET`: at least 32 random bytes as hex or base64 (`openssl rand -hex 32`).
- Any of these invalid → previews return 503 and the reason is logged. Without `PREVIEW_ORIGIN`, previews stay on the platform origin with a logged warning in development; in production (`NODE_ENV=production`) they are refused with 503 unless `ALLOW_SAME_ORIGIN_PREVIEW=1` is set explicitly.
- Reverse proxy: preview and platform hosts are told apart by the `Host` header, so the proxy must pass the client's original Host through (nginx: `proxy_set_header Host $host;` — nginx's default `$proxy_host` makes every preview request 404).
- Local dev: open the platform at `http://localhost:3000` and set `PLATFORM_ORIGIN=http://localhost:3000`, `PREVIEW_ORIGIN=http://{slug}.localhost:3000` (browsers resolve `*.localhost` to the loopback address) or the fixed `http://127.0.0.1:3000`, and a `PREVIEW_TOKEN_SECRET`.
- Logic and an offline check: `platform/lib/preview-origin.ts`, `node platform/scripts/probe-preview-token.mjs [<generated-project>/dist]`.

Server-only writes, usage limits and account deletion (`platform/.env.local`, server-only, never `NEXT_PUBLIC_`):
- `SUPABASE_SERVICE_ROLE_KEY`: every project-row write, the usage ledger and account deletion go through it (`platform/lib/supabase/admin.ts`). **Required when the platform database was created from `platform/supabase/schema.sql`**, which already revokes users' writes. Without it, development falls back to the user's own session with a warning; production (`NODE_ENV=production`) refuses those requests with 503 unless `APP_BUILDER_ALLOW_NO_SERVICE_KEY=1` is set explicitly.
- `APP_BUILDER_USAGE_KEY_SALT`: required once the key is set, at least 32 characters (`openssl rand -hex 32`); missing or shorter → paid work is refused with 503 and one error is logged. Usage is counted per salted hash of the normalised e-mail, so deleting and re-creating an account does not reset limits. Changing the salt resets everyone's counts.
- Per user, rolling 24 h (defaults): `APP_BUILDER_MAX_QUESTIONS_PER_DAY` (60, discovery turns), `APP_BUILDER_MAX_GENERATIONS_PER_DAY` (10, turns that build an app), `APP_BUILDER_MAX_MODIFICATIONS_PER_DAY` (30), `APP_BUILDER_MAX_APK_BUILDS_PER_DAY` (3), `APP_BUILDER_MAX_PROJECTS_PER_USER` (20).
- Server-wide: `APP_BUILDER_MAX_GLOBAL_PAID_TURNS_PER_DAY` (300, generations + modifications), `APP_BUILDER_MAX_GLOBAL_APK_BUILDS_PER_DAY` (20), `APP_BUILDER_MAX_CONCURRENT_GENERATIONS` (3 chat turns at once), `APP_BUILDER_MAX_CONCURRENT_TURNS_PER_USER` (1), `APP_BUILDER_GENERATOR_TIMEOUT_MINUTES` (45, clamped to 1–120; a run past it is killed and reported as a timeout; the generator's model-call budget is this minus 15 minutes unless `APP_BUILDER_BUILD_BUDGET_MS` is set).
- Activation order: apply `platform/supabase/migrations/2026-12-01_usage_events.sql`, then set the key and the salt and restart, then apply `2026-12-01_server_only_project_writes.sql`. Interrupted account deletions are finished by the next deletion request or by `node --env-file=.env.local scripts/sweep-account-deletions.mjs` (from `platform/`). Offline check: `node platform/scripts/probe-server.mjs`.

Model picker: creators choose the **generation** model (the one that writes and modifies the app) from the model name just before the send button, on the start screen and in the workspace (one column per provider, newest first; hovering a model shows a detail card with its prices per 1M tokens and max output, inline on touch screens); the discovery conversation keeps its fixed model. The list comes from the generator's catalogue only — the platform runs `generator/scripts/print-model-catalog.js` and caches its JSON for 5 minutes (`platform/lib/model-catalog.ts`, served at `GET /api/models`). Hidden models are not listed; premium ones (Fable) are shown locked as "상위 요금제 전용"; a model whose provider key is not set in `generator/.env` shows as "준비 중". The chosen id is validated on every chat request and passed to the generator as `APP_BUILDER_GENERATION_MODEL` (sending none uses the platform default, `PLATFORM_DEFAULT_MODEL_ID` = `claude-sonnet-5-5` in `platform/lib/model-catalog.ts`, when the Claude key is set, and otherwise the generator's own default; the default is not stored as the project's choice). The project remembers the choice in `platform_projects.generation_model` (`platform/supabase/migrations/2026-12-02_project_generation_model.sql`, optional — without it the browser remembers it), and each result names the model that actually served it.

Launch checklist (platform accounts):
- E-mail change must stay **disabled** in the platform project's Supabase Auth settings (or the usage key must be pinned at sign-up): the usage key is derived from the current address, so changing it starts every daily limit from zero.
- Sign-in is e-mail + password only; account deletion asks for the current password. Adding another sign-in method (OAuth, magic link) needs another way to confirm deletion.

These were one project until 2026-11-04, which meant a single shared `auth.users` pool: anyone who signed up inside a generated app could log into the builder with the same credentials, and auth settings could not differ between the builder and the apps it generates. Generated apps still share one project with each other — that part is intended, and table-name prefixing keeps them isolated.

### Platform Web App Stack
- The platform itself (login, project creation, chat, preview, download) is built with **Next.js** — chosen so the existing Node-based generator scripts can be absorbed directly as backend API routes, and the preview/chat UI stays in the same React ecosystem.

### Pipeline
```
User prompt
  -> Requirement Analyzer (asks clarifying questions if needed)
  -> Structured Spec (screens, data models, features)
  -> Template Generator (AI fills app-specific slots into the fixed Expo+Supabase scaffold)
  -> Build Validation (project must build successfully)
  -> In-browser Preview (Expo Web / react-native-web, rendered in the platform)
  -> [user reviews preview; APK build is NOT automatic here]
  -> User clicks "Download APK" -> EAS Build triggered on demand -> user downloads APK
```
APK building is a deliberately separate, explicit step (not bundled into every generation) so EAS Build minutes/quota aren't spent until the user is actually satisfied with the preview.

### Storage & Execution
- Each generated project lives outside the platform's own repo (user content, not platform source — see MILESTONES.md M5 5-1), under a configurable `GENERATED_PROJECTS_DIR`.
- Preview is served as a static snapshot: `expo export -p web` already runs as part of build validation, and the platform serves that `dist/` output directly (`platform/app/preview/[slug]/...`). No live dev server/container per session is run: every modification re-runs the export, and the new output replaces `dist/` only once the change is committed (`generator/lib/build-validate.js`), so a failed or cancelled change keeps the previous preview. (Originally planned as a live per-session container; turned out unnecessary — see MILESTONES.md M5 5-3.)
- Real-device verification (Expo Go + QR) is available as a secondary/optional check, not the default preview path.
- **Load check — production needs Chrome or Chromium on the generator host.** After the web export, `validateBuild` opens the exported app in headless Chrome (`generator/lib/load-check.js`): the first route, then the app's other fixed routes (screen files under `src/app` without `[param]` segments) within a total budget of about 60 seconds; routes left over are named in the build log. A route fails the build, and goes to auto-repair like a compile error, when it throws, when the platform's root error boundary (`app-template/platform-entry.js`) catches an error, when the app does not finish starting (endless loop, a page that stops responding: 25 s for the first route, 10 s for the others), or when the page navigates away from the app. Dialogs (`alert`) are dismissed. Backend calls get a fixed offline answer (Supabase reads return no rows, writes write nothing, sign-in state is "signed out", edge functions and storage return an error), so an app is checked against empty data, not against a dead network. Isolation: a throwaway profile with Chrome's sandbox on, driven over a pipe (no debugging port); all traffic goes to a black-hole proxy with the loopback bypass removed, so the page reaches nothing but the export's own address (no other port on the host, no outside host, including WebSocket, images, navigation and WebRTC); service workers are refused; the page's error text reaches the repair prompt only as one line of at most 300 characters. `APP_BUILDER_CHROME` names the binary; otherwise the usual macOS and Linux install paths are tried. Every result says how the check went (`loadCheck`: `passed`, `passed (first screen blank)`, `skipped: no browser`, `skipped: <reason>`, `failed`), in the build log and in the `RESULT_JSON` of freeform, freeform-modify and modify (and `freeform_discovery_complete`). **Set `APP_BUILDER_REQUIRE_LOAD_CHECK=1` in production:** a missing or broken browser then fails the build (not retried by auto-repair) instead of skipping the check. Without it, a skipped check lets a web-only crash reach the preview, where the error boundary shows "화면을 여는 중에 문제가 생겼어요" instead of the app. Not covered: screens behind `[param]` routes, screens reached only after signing in or tapping, timers longer than the 10-second (first route) / 3-second (other routes) virtual-time budget, and crashes that only happen with real data.
- Phone features (sound, camera, location, reminders, ...): on the web, the packages that throw there are replaced by platform stand-ins (`app-template/platform-stubs/`, through `metro.config.js`). The risky features go through platform-owned helpers in `src/lib/platform/`. `generator/lib/scaffold.js` `syncPlatformSetup` copies all of these into every project. Before an APK build, `build-apk.js` bundles the app for Android and keeps only the permissions of the device packages that bundle contains.

### Known Risk Areas
- Build validation proves a generated app **compiles and exports**, never that it does what was asked. A screen whose button does the wrong thing passes every check — the preview is what catches that, and it is why the preview is not optional.
- Native-device-only behavior may not be fully represented in the Expo Web preview; APK installation remains the final verification step before considering a generation "done."
- Generation quality degrades as an app gets more complex, and past a point the single generation call exceeds the output-token budget and fails outright. Automatic repair does not help there (a retry truncates again).
- The platform shells out to the generator scripts and depends on the Expo toolchain, git, and local disk state, so it needs a long-lived server — it cannot be deployed to a serverless host as-is.

### Deployment condition: exactly one server process
The platform must run as **one** long-lived Next.js server process: one instance and one Node process, with no cluster mode, no second replica and no blue/green overlap that serves traffic from both. Several safety guarantees are held in that process's memory:
- **Generator run registry and per-user turn slots** (`platform/lib/generator-runs.ts`): cancelling a run, waiting for it to exit, and the concurrent-generation limits.
- **Account "deleting" marker** (`platform/lib/account-marker.ts`): blocks new chat turns, APK builds, project creation and device actions while an account is being deleted.
- **Device-link state** (`platform/lib/device-link.ts`):
  - the per-user issuing lock (device cap; project and account deletion wait for an in-flight provision);
  - the per-project spec-write queue;
  - the device-admin process queue (4 slots, one reserved for provisioning and removal);
  - the 10 s status cache and the 60 s `info` cache;
  - the device request budgets.
- **Model-catalogue cache** (5 min, `platform/lib/model-catalog.ts`).
- **Disk state shared by every request:** generated projects, `.state/` (sessions, logs, account-deletion tombstones, `orphan-devices/`).

What breaks with two instances:
- Two parallel provisions can both pass the device cap.
- A delete on one instance does not wait for a provision on the other, so a device can be left that no project tracks.
- Concurrent spec writes can drop each other's device marks.
- An account being deleted can still start work on the other instance.
- Cancel cannot reach a run on the other instance, and the concurrency limits double.
- Without a shared disk, previews, tombstones and orphan records are split between the instances.

To lift the condition, move to the database:
- the issuing lock (a row lock or advisory lock per user, held across cap check, provision and record);
- the device-feed writes (single-statement `jsonb_set` updates instead of read-modify-write);
- the deleting marker and the run/turn registry (rows with expiry);
- the rate budgets.

The caches can stay per process. Generated projects and `.state/` also need shared storage.

Interrupted deletions and devices left behind are retried by the next account-deletion request or by `node --env-file=.env.local scripts/sweep-account-deletions.mjs` (from `platform/`). In production, run that script on a schedule, for example every 15 minutes.
