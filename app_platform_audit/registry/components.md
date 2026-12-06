# Component Inventory

Phase 0 skeleton: components are identified from file paths, exported route handlers and env-var names only (EVD-0004, EVD-0005, session 001 grep). **Responsibilities are INFERRED from names/comments and are not yet verified; behavior status for every row is NOT_STARTED.** Phase 1 must confirm, split or merge these.

| Component ID | Name | Responsibility | Entry points | Data stores / external dependencies | Owner / state | Related requirements | Tests |
|---|---|---|---|---|---|---|---|
| CMP-0001 | Platform web UI | Login, project list, workspace (chat, preview, code panel, sidebar) | `platform/app/page.tsx`, `login/page.tsx`, `projects/page.tsx`, `projects/[slug]/*` | Supabase A (anon, browser) | modified + untracked files in dirty tree | REQ-0001, REQ-0012 | TEST-0006 |
| CMP-0002 | Platform API routes | Project CRUD, chat turn, progress, cancel, code view, source download, APK trigger | `platform/app/api/projects/route.ts` (POST, GET); `[slug]/route.ts` (PATCH, DELETE); `[slug]/chat` (POST); `[slug]/progress` (GET); `[slug]/cancel` (POST); `[slug]/code` (GET); `[slug]/download` (GET); `[slug]/apk` (POST) | Supabase A; spawns generator; local FS | cancel/code/download untracked | REQ-0001…0010 | TEST-0006 |
| CMP-0003 | Platform auth/session | Supabase SSR session, route protection | `platform/middleware.ts`, `platform/lib/supabase/{client,server,middleware}.ts`, `lib/auth-messages.ts` | Supabase A Auth | | REQ-0012 | |
| CMP-0004 | Preview server | Serves static Expo-web export of a generated project | `platform/app/preview/[slug]/[[...path]]/route.ts` (GET) | external generated-projects dir | | REQ-0006 | |
| CMP-0005 | Generator run orchestration | Spawns `node <script> <slug> <message> --json`, tracks/cancels runs | `platform/lib/generator-runs.ts:64`, `apk/route.ts:19` | child processes; in-memory run state (to verify) | untracked file | REQ-0002, REQ-0008 | |
| CMP-0006 | Template requirement analyzer | Clarifying conversation → structured spec; chains to generate | `generator/analyze.js` (execs `generate.js` at :175) | Gemini; `.sessions/`; `specs/` | modified | REQ-0002, REQ-0003 | |
| CMP-0007 | Template generator | Fills scaffold from spec, creates tables, git-inits project | `generator/generate.js` | Gemini; Supabase B (pg); FS; git | modified | REQ-0004 | |
| CMP-0008 | Template modifier | ADD_FIELD / UI_CHANGE / BEHAVIOR_CHANGE with snapshot + rollback | `generator/modify.js` | Gemini; Supabase B; git | modified | REQ-0008 | |
| CMP-0009 | Freeform analyzer | Capability-discovery conversation; chains to freeform.js | `generator/freeform-analyze.js` (:267) | Gemini; `.sessions/` | modified | REQ-0009 | |
| CMP-0010 | Freeform generator | Whole-app generation from description | `generator/freeform.js` | Gemini; Supabase B; FS; git | modified | REQ-0009 | |
| CMP-0011 | Freeform modifier | Modification of freeform apps | `generator/freeform-modify.js` | Gemini; Supabase B; git | modified | REQ-0015 | |
| CMP-0012 | LLM client + policy | Gemini calls, sampling config, shared prompt constraints, language, capability declarations | `generator/lib/{gemini,model-config,env-constraints,app-language,capabilities}.js` | Gemini API (`@google/generative-ai` ^0.24.1) | gemini/app-language/capabilities untracked | REQ-0003, REQ-0009 | |
| CMP-0013 | SQL safety layer | Validates model-produced SQL / identifiers; DB rules | `generator/lib/{sql-guard,db-rules}.js` | Supabase B | | REQ-0011 | |
| CMP-0014 | Build validation + auto-repair + scaffold | `expo export` check, up to 2 repair rounds, project scaffolding, progress writes | `generator/lib/{build-validate,auto-repair,scaffold,progress}.js` | Expo toolchain; Supabase A (progress); `.repair-log.jsonl` | | REQ-0005, REQ-0010 | |
| CMP-0015 | APK build | EAS build + record URL | `generator/build-apk.js`, `build-apk-and-record.js` | EAS/Expo account; Supabase A; git | | REQ-0007 | |
| CMP-0016 | App template | Fixed Expo Router + Supabase scaffold copied per project | `app-template/` (52 tracked files), `app.json`, `eas.json` | Supabase B (anon) | index.tsx, login.tsx modified | REQ-0004, REQ-0011 | |
| CMP-0017 | Platform DB (Supabase A) | `platform_projects` + builder accounts; RLS owner policies | `platform/supabase/schema.sql` | ref `wyk***ks` | deployed schema NOT compared to file | REQ-0012, REQ-0013 | |
| CMP-0018 | Generated-apps DB (Supabase B) | Per-project prefixed tables + app end users | created at generation time; `app-template/supabase/schema.sql` | ref `bvv***vc` | actual tables unknown | REQ-0011 | |
| CMP-0019 | Generated project storage | On-disk projects, shared node_modules symlink, per-project git | `GENERATED_PROJECTS_DIR` default `../app-builder-generated-projects` | local FS (23 dirs, 84 MB) | outside repo; scope pending Q-0008 | REQ-0014 | |
| CMP-0020 | Project source/archive helpers | Read source for code panel, zip for download, user-facing errors, status labels | `platform/lib/{project-source,project-archive,user-errors,status-labels,generated-projects}.ts` | local FS; jszip | mostly untracked | REQ-0006 | |
