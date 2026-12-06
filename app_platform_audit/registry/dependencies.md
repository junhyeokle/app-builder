# Dependency and Failure Propagation Map

Phase 0 skeleton. Edges below are INFERRED from spawn/exec call sites and env-var names found by grep in session 001; contracts and failure modes are to be established in Phase 1–2.

| Source component | Target component | Contract / data | Failure mode | State owner | Evidence | Related issue/question |
|---|---|---|---|---|---|---|
| CMP-0002 (chat route) | CMP-0005 | start/cancel a generator run for a slug | TBD | TBD | `platform/lib/generator-runs.ts:64` | Q-0005 |
| CMP-0005 | CMP-0006/0008/0009/0011 | `node <script> <slug> <message> --json`, stdout JSON | TBD (timeout, partial stdout, orphan child) | TBD | same | |
| CMP-0006 | CMP-0007 | `execFileSync('node', ['generate.js', slug])` | TBD | spec file / DB row | `generator/analyze.js:175` | |
| CMP-0009 | CMP-0010 | `execFileSync('node', ['freeform.js', id, description, '--json'])` | TBD | TBD | `generator/freeform-analyze.js:267` | |
| CMP-0007/0008/0010/0011 | CMP-0012 → Gemini API | prompt → code/SQL text | TBD (malformed, truncated, quota) | none | package.json | Q-0011 |
| CMP-0007/0008/0010/0011 | CMP-0013 → CMP-0018 | model-produced DDL executed over `APPS_DATABASE_URL` | TBD (DDL succeeds, code fails; or reverse) | Supabase B | EVD-0003 | Q-0004 |
| CMP-0007/0010 | CMP-0014 | scaffold → build validate → repair loop | TBD | project dir | `generator/lib/build-validate.js:14` | |
| CMP-0014 (progress) / CMP-0015 | CMP-0017 | writes status/progress/apk_url over `PLATFORM_DATABASE_URL` (bypassing RLS — to verify) | TBD (UI status vs real state) | Supabase A | EVD-0003 | Q-0004 |
| CMP-0002 (apk route) | CMP-0015 → EAS | `spawn('node', [script, slug])`, shell `execSync` inside build-apk.js | TBD | `platform_projects.status` | `apk/route.ts:19`, `generator/build-apk.js:28-32` | Q-0009 |
| CMP-0004, CMP-0020 | CMP-0019 | reads `dist/` and source by slug | TBD (path traversal claimed fixed in 8f9dfa8 — unverified) | FS | `platform/lib/generated-projects.ts:13-24` | Q-0010 |
| CMP-0016 (generated app at runtime) | CMP-0018 | anon key + end-user JWT, prefixed tables, RLS | TBD (cross-project read/write) | Supabase B | EVD-0003 | Q-0004 |
