# EVD-0014 / EVD-0015 — Approved runtime stages A–D (session 004, 2026-11-16)

Baseline fingerprint `715294cc…de8604` verified before and after (unchanged; no repo file outside `app_platform_audit/` written).
Approvals: owner, 2026-11-16, stages A, B, C, D (zero cost). Spend: 0. No Gemini/EAS call. No DB write.

## EVD-0014 — Stage A (local build checks) and stage D (unauthenticated part)

| Check | Command | Result |
|---|---|---|
| Type check | `npx tsc --noEmit --incremental false` in `platform/` | exit 0, no diagnostics (2.0 s) |
| Lint | `npx eslint .` in `platform/` | exit 0, no output |
| Production build | copy of `platform/` in scratchpad (APFS-cloned node_modules), `NEXT_TELEMETRY_DISABLED=1 npx next build` | exit 0. 14 routes built. Warnings: `The "middleware" file convention is deprecated. Please use "proxy" instead`; Turbopack: dynamic filesystem access in `lib/generated-projects.ts` traces the whole project into the server output. Tail in `EVD-0014_next_build_tail.log`. Network: build fetches Google Fonts (`next/font/google` in `app/layout.tsx`) |
| Auth settings (public endpoint, anon key) | `GET <project>/auth/v1/settings` for both dev projects | both: `disable_signup=false`, `mailer_autoconfirm=false`, providers = email only, anonymous sign-ins off |

Unauthenticated GETs against the already-running `next dev` on localhost:3000 (no cookies):

| Path | Status | Note |
|---|---|---|
| `/`, `/api/projects`, `/api/projects/proj-4d65oi/code`, `/preview/proj-4d65oi`, `/preview/proj-4d65oi/favicon.ico` | 307 → `/login` | login gate works for these |
| `/preview/proj-4d65oi/x.png`, `/preview/proj-4d65oi/assets/x.svg` | **200 `text/html`, 1257 B** | paths ending in an image extension skip the middleware (`middleware.ts:10`); the preview route's SPA fallback then returns the generated app's `index.html` to an anonymous client |
| `/api/projects/proj-4d65oi/x.png` | 404 | no such route |

Also observed: exported asset paths under `dist/assets/__mobile_app_dev_platform/app-template/node_modules/…` embed the host's directory names in publicly served URLs.

Stage D authenticated tests (ISS-0003, 0004 session use, 0008, 0016 row write): NOT RUN — both projects require e-mail confirmation, so the auditor cannot obtain a session without mailing real addresses or writing to `auth.users` (Q-0022).

## EVD-0015 — Stage C (isolated containers: `--network none`, no host secrets, fixtures in session scratchpad)
Images: `node:24-alpine`, `postgres:17-alpine`, and `audit-node-git` (= node:24-alpine + git). Fixture scripts saved in `EVD-0015_container_fixtures/`.

**C2 — ISS-0001 through the repo's unmodified `modify.js`** (sha256 identical to the working-tree file). Stubbed only: `@google/generative-ai` (fixed "supported UI_CHANGE" reply), `pg` and `dotenv` (no-ops), `lib/build-validate.js` (returns ok). Project = copy of `shopping-list/src` in a fresh git repo.
Invocation: `node modify.js tmpl-test '버튼 색을 파란색으로 바꿔줘 $(touch /work/MARKER_shell_injection_via_chat_message)' --json`
Output: `RESULT_JSON:{"type":"applied",…}`; marker file absent before, **present after**. → the chat message is executed by a shell on the "applied" path.

**C1 — ISS-0002(b): root config files are executed by build validation.** Copy of generated project `proj-dpx3hg` (no node_modules/dist/.git/.env), template `node_modules` mounted read-only, three auditor-written marker files (`metro.config.js`, `babel.config.js`, `app.config.js`), dummy env vars named like the real secrets.
Invocation: `node node_modules/expo/bin/cli export -p web` (the same tool `build-validate.js:46` runs via npx). Exit 0, `Exported: dist`.
Result: all three markers created; the metro marker recorded `secret-like env names visible to this code: APPS_DATABASE_URL,EXPO_TOKEN,GEMINI_API_KEY`. → any file the model writes at those paths runs inside the build with the generator's environment.

**C4 — ISS-0016 server side: slug is used as a path without containment.** Unmodified `freeform-modify.js`, same stubs, `GENERATED_PROJECTS_DIR=/work/projects`, a git-initialised directory `/work/outside-victim` outside it.
Invocation: `node freeform-modify.js '../outside-victim' 'x' --json` → `RESULT_JSON:{"type":"applied"}`; `/work/outside-victim/src/a.ts` was overwritten and committed. (The destructive `fs.rmSync` variant in `freeform.js:198` was not run; same `path.join(OUT_BASE, slug)` construction at `freeform.js:174`.)

**C3 — ISS-0006 effect in a throw-away Postgres 17.** Roles shaped after EVD-0013: `gen` (login, BYPASSRLS, SELECT on `auth.users`, CREATE on public; default privileges grant new tables to `anon`), `anon`. Seed: one `auth.users` row, one RLS-protected row in another app's table. SQL passed through the repo's `assertSafeGeneratedSql` then `applyStatementsIdempotently`.
```
guard verdict: accepted, 6 statements
apply result: {"applied":6,"skipped":0}
as anon, own-policy table of victim app  : {"n":0}     ← RLS on the original table holds
as anon, copied auth.users rows          : {"n":1,"has_hash":true}
as anon, copied rows of the victim table : {"n":1}
```
→ guard-accepted SQL copies data across the tenant boundary into a table the public role can read.

Limitations common to C: the model was stubbed — whether the real model can be steered to emit these outputs is untested (would need paid calls); C3 is a stand-in database, though the two preconditions it relies on (BYPASSRLS + SELECT on `auth.users` for the generator's role; `anon` grants on new tables) were observed on the real dev project (EVD-0013).
Cleanup: containers and the internal network removed (`docker ps -a | grep audit` → 0). The three images remain on the host.
