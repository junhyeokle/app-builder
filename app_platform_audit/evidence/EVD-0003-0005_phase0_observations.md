# EVD-0003..0005 — Phase 0 read-only observations

Captured 2026-11-15 18:57–18:58 KST, session 001, on the working tree fingerprinted in EVD-0002.
All secret values withheld: only variable NAMES, value lengths and masked project refs are recorded.
Commands were read-only (`git`, `ls`, `find`, `stat`, `awk` over key names, `lsof`, `ps`, `shasum`).

## EVD-0003 — Environment / credential inventory (redacted)

| File (gitignored unless noted) | mtime | Keys present | Target (masked) |
|---|---|---|---|
| `platform/.env.local` | 2026-11-04 19:52 | NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY | Supabase ref `wyk***ks` ("platform", project A) |
| `generator/.env` | 2026-11-06 14:32 | GEMINI_API_KEY, EXPO_TOKEN, EAS_ACCOUNT, PLATFORM_DATABASE_URL, APPS_DATABASE_URL | PLATFORM → ref `wyk***ks`, APPS → ref `bvv***vc`; both via `*.pooler.supabase.com:5432`, DB user role prefix `postgres` |
| `generator/.env.bak.1793788971` | 2026-11-04 19:42 | GEMINI_API_KEY, DATABASE_URL, EXPO_TOKEN, EAS_ACCOUNT | DATABASE_URL → a THIRD ref `flw***aa`, pooler port 6543, role prefix `postgres` |
| `app-template/.env` | 2026-11-04 19:52 | EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY, EXPO_PUBLIC_PROJECT_SLUG | Supabase ref `bvv***vc` ("generated apps", project B) |
| `generator/.env.example` (tracked) | 2026-11-04 | same key names as `.env`, empty values | — |
| `app-template/.env.example` (tracked) | 2026-10-10 | placeholder values | — |

- Distinct Supabase projects referenced: 3 (`wyk***ks`, `bvv***vc`, and legacy `flw***aa` only in the `.bak`).
- No staging/production split is visible in the repository: one credential set per service.
- Owner statement (2026-11-15, session 001): the two active Supabase projects and the Gemini/EAS accounts are **development/test only**. This is OWNER-ASSERTED, not independently observed (no DB was contacted).
- Git history: `git log --all --diff-filter=A` for `.env*` paths shows only the two `.env.example` files ever added. Pattern scan of tracked files (`AIza…`, `eyJhbGciOi…`, `postgres://user:pass@`, `sb_secret_`, `service_role`) returned 0 files. LIMITATION: this is a filename-history check plus a current-tree pattern scan, not a content scan of every historical blob.
- Whether the credentials in the `.bak` file are still valid was NOT tested (would be an external call).

## EVD-0004 — Local runtime state

Listening node processes (`lsof -iTCP -sTCP:LISTEN`, all bound to `*`, i.e. all interfaces):

| Port | Started | Process | cwd |
|---|---|---|---|
| 3000 | 2026-11-14 22:44 | `next dev` → next-server v16.4.5 | `platform/` (this repo) |
| 8082 | 2026-10-06 17:52 | expo (shopping-list) | `generator/generated-projects/shopping-list` (path no longer exists in repo dir listing) |
| 8083 | 2026-10-06 20:19 | expo (workout-tracker) | `../app-builder-generated-projects/workout-tracker` |
| 8084 | 2026-10-06 20:57 | expo (habit-tracker) | `../app-builder-generated-projects/habit-tracker` |
| 8099, 4000 | 2026-10-01 | unrelated project (other Desktop folder) | out of scope |

- `generator/generated-projects/` in the repo is empty (0 B). Generated output lives OUTSIDE the repo at `../app-builder-generated-projects` (default of `GENERATED_PROJECTS_DIR` in `platform/lib/generated-projects.ts:13-14`, `generator/generate.js:27`, `generator/freeform.js:51`): 23 project directories, 84 MB, mtimes 2026-11-04 … 2026-11-15 18:27; 11 of them mode `drwx------`, 12 mode `drwxr-xr-x` (corrected in session 002; first recorded as 10/13).
- `generator/specs/` holds 7 spec JSON files (one untracked: `proj-drf8zg.json`).
- Generator runtime state on disk (gitignored): `generator/.sessions/` (3 JSON files), `generator/.repair-log.jsonl` (8 lines, last written 2026-11-15 18:27).
- Local tooling: node v24.16.0, npm 11.13.0, docker present; `supabase`, `eas`, `expo`, `adb`, `emulator` not on PATH.
- No Docker containers were inspected beyond `docker ps` (none relevant listed).

## EVD-0005 — Documentation and test inventory

| Doc | Lines | Note |
|---|---|---|
| `README.md` | 97 | "MVP V0.2 (in progress)"; scope lists; unchanged vs HEAD |
| `ROADMAP.md` | 489 | 244 uncommitted added lines (sections dated 2026-11-12…15) |
| `PROBLEM.md` | 180 | includes "2026-11-04 전체 코드 감사 (Opus 5)" with P0/P1 marked "전부 해결" |
| `MILESTONES.md` | 83 | dated 2026-10-10 |
| `THOUGHT.md` | 22 | |
| `platform/README.md`, `platform/AGENTS.md`, `app-template/README.md`, `app-template/AGENTS.md` | 36 / 9 / 56 / 41 | |
| `platform/supabase/schema.sql`, `app-template/supabase/schema.sql` | 70 / 35 | only SQL files in repo; no migrations directory |

- Automated tests: `find` for `*.test.*`, `*.spec.*`, `__tests__` (excluding node_modules) → 0 files. `generator/package.json` `test` script is the npm stub. No `.github/` or other CI config.
- Tracked files: app-template 52, generator 26, platform 35, root 6 (120 total at HEAD).
- README "Still out of scope" item 5 says freeform apps cannot be modified; HEAD commit b904c1f is titled "Add modification for freeform apps…" and `generator/freeform-modify.js` exists. Contradiction logged as Q-0006 (not yet analysed).
