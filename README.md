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
2. **Freeform generation** (`generator/freeform-analyze.js` -> `freeform.js`) — for apps the template shape cannot represent at all. A discovery conversation reasons about the technical capabilities a plain-language request implies and confirms them one at a time, then the model designs the whole app from scratch. Still experimental: lower first-attempt success rate than the template path, and not yet wired to the modification feature.
3. **Automatic repair** (`generator/lib/auto-repair.js`) — a failed build hands the compiler error back to the model to fix its own output, up to twice, before giving up. Silent to the user when it succeeds (a passing build is the proof); logged either way so recurring errors can earn a permanent prompt rule.

### Still out of scope
1. iOS builds.
2. App store submission (Play Store / App Store review and publishing).
3. Automatic cloud infrastructure provisioning for running/hosting the deployed app (beyond producing an installable APK).
4. Support for arbitrary frontend/backend frameworks — the stack stays fixed.
5. Modification of freeform-generated apps (generation only, for now).
6. Apps complex enough that generating them exceeds the model's output-token budget in one call — this is what actually limits the ceiling today, not model capability. Staged/per-screen generation is the planned answer (ROADMAP.md).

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
- Preview is served as a static snapshot: `expo export -p web` already runs as part of build validation, and the platform serves that `dist/` output directly (`platform/app/preview/[slug]/...`). No live dev server/container per session is run for V0.1 — since there's no post-generation modification yet, a one-time static build is sufficient. (Originally planned as a live per-session container; turned out unnecessary — see MILESTONES.md M5 5-3.)
- Real-device verification (Expo Go + QR) is available as a secondary/optional check, not the default preview path.

### Known Risk Areas
- Build validation proves a generated app **compiles and exports**, never that it does what was asked. A screen whose button does the wrong thing passes every check — the preview is what catches that, and it is why the preview is not optional.
- Native-device-only behavior may not be fully represented in the Expo Web preview; APK installation remains the final verification step before considering a generation "done."
- Generation quality degrades as an app gets more complex, and past a point the single generation call exceeds the output-token budget and fails outright. Automatic repair does not help there (a retry truncates again).
- The platform shells out to the generator scripts and depends on the Expo toolchain, git, and local disk state, so it needs a long-lived server — it cannot be deployed to a serverless host as-is.
