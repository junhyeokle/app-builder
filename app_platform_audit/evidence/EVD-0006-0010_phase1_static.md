CORRECTION 2026-11-16: an earlier draft of this file and EVD-0004 said 13 complete / 10 husks; the recount is 12 / 11.

# EVD-0006..0010 — Phase 1 (session 002) static review and isolated probes

Baseline: HEAD b904c1f + working tree fingerprint `715294cc…de8604` (re-verified 2026-11-16 15:21 KST, unchanged).
No server, build, DB connection or external call was made. Probes ran only pure functions from the repo against
throw-away inputs inside the session scratchpad.

## EVD-0006 — Source citations (read in full this session)
platform: `middleware.ts`, `lib/supabase/*`, `lib/generated-projects.ts`, `lib/generator-runs.ts`, `lib/project-source.ts`,
`lib/project-archive.ts`, `lib/user-errors.ts`, every `app/api/projects/**/route.ts`, `app/preview/[slug]/[[...path]]/route.ts`,
`app/page.tsx`, `app/login/page.tsx`, `app/projects/[slug]/page.tsx`, `supabase/schema.sql`.
generator: `freeform.js`, `freeform-modify.js`, `generate.js:20-330`, `build-apk.js`, `build-apk-and-record.js`,
`lib/{sql-guard,db-rules,scaffold,build-validate,auto-repair,gemini,progress,model-config}.js`; `analyze.js:105-192`,
`freeform-analyze.js:176-320`; `modify.js` by targeted lines (168-200, 318-332 + grep).
NOT yet read: `project-workspace.tsx` (except 752-766 and fetch call sites), `workspace-sidebar.tsx`, `code-panel.tsx`,
prompts in `analyze.js`/`freeform-analyze.js:1-175`, `modify.js:30-168, 200-317`, `lib/{capabilities,env-constraints,app-language}.js`,
app-template `src/`, ROADMAP/PROBLEM/MILESTONES bodies.

Key lines relied on by the issue registry:
- `platform/app/api/projects/[slug]/route.ts:54-63` — DELETE: RLS-scoped DB delete result is not checked for affected rows; `fs.rmSync(projectDir, {recursive, force})` runs regardless.
- `platform/app/preview/[slug]/[[...path]]/route.ts:23-59` — no `getUser`, no project lookup. `project-workspace.tsx:756-760` — `<iframe src="/preview/<slug>?v=…">` with no `sandbox` attribute. `next.config.ts` sets no headers/CSP.
- `platform/app/api/projects/route.ts:23` — `mode: mode === 'freeform' ? 'freeform' : 'template'` (template still creatable via API); `app/page.tsx:51-56` — UI only creates freeform.
- `platform/app/api/projects/[slug]/chat/route.ts:23,29,80,123,218,241` — message taken from body unvalidated, passed to generator scripts; no in-flight check; `grep hasGeneratorRun` → defined at `generator-runs.ts:167`, never called.
- `platform/app/api/projects/[slug]/apk/route.ts:34-43` — any existing own project, any status, spawns a detached build; no rate/status guard.
- `generator/modify.js:171-173, 326-328` — `execSync(\`git … commit -q -m ${JSON.stringify('Modification: ' + request)}\`)`.
- `generator/freeform.js:199-206, 257-260`, `freeform-modify.js:253-257, 281-284`, `generate.js:245-250, 275-278`, `modify.js:229, 248` — model-chosen paths written after `resolveInside` only; `lib/scaffold.js:17-29` creates `node_modules` as a symlink to the shared template BEFORE those writes; `lib/scaffold.js:39-54` is lexical (`path.resolve`), no `realpath`, no root allow-list.
- `generator/lib/build-validate.js:41,46` — `npx tsc --noEmit`, `npx expo export -p web` run on the host in the project dir; the generator process has loaded `generator/.env` via dotenv (all secrets in the child's environment).
- `generator/lib/sql-guard.js:19, 131-146` — create-table shape checks only the table-name prefix and an opening parenthesis; policy check is presence-only.
- `generator/freeform.js:226-248` then `250-287` — schema is applied to the apps DB before build validation; failure exits without dropping. `sql-guard.js:165-184` — existing tables/policies are silently skipped on re-apply.
- `generator/build-apk.js:80-88` — shell strings with `--value "${envVars[name]}"` read from the project's `.env`; `build-apk-and-record.js:35-43` — status written only by the detached process itself.

## EVD-0007 — Quoting used by modify.js does not stop shell command substitution
Command (cwd = scratchpad, harmless payload):
```
node -e 'const {execSync}=require("child_process"); const request="버튼 색 바꿔줘 $(echo INJECTED-$((6*7)))";
console.log(execSync(`echo ${JSON.stringify("Modification: "+request)}`).toString().trim());'
```
Output: `Modification: 버튼 색 바꿔줘 INJECTED-42`
Meaning: the same construction as `modify.js:327` executes `$(…)` contained in the user's message. Limitation: demonstrated on the
quoting construct, NOT end-to-end through the platform (that needs a running server, a template project in `ready` state and a Gemini call).

## EVD-0008 — `resolveInside` accepts paths that land outside the project via the node_modules symlink, and root config files
Setup in scratchpad: `proj/node_modules -> shared_nm` (symlink), then `require('generator/lib/scaffold.js').resolveInside(proj, p)`:
```
ALLOWED  node_modules/pkg/index.js -> proj/node_modules/pkg/index.js
ALLOWED  metro.config.js -> proj/metro.config.js
ALLOWED  .env -> proj/.env
REJECTED ../escape.txt
REJECTED /etc/x
file landed in shared dir: true
```
Meaning: a model-supplied path under `node_modules/` is written into the symlink target (in production: the template's
shared `node_modules`, used by every project's build); root-level build config is writable too. Limitation: that Metro/Babel/Expo
then load `metro.config.js` / `babel.config.js` / `app.config.js` during `expo export` is INFERRED from those tools' documented
conventions; it was not executed here. Whether the model can be steered to emit such paths was not tested (paid call).

## EVD-0009 — SQL guard probe (pure function, no database) — see `EVD-0009_sql_guard_probe.txt`
`assertSafeGeneratedSql(sql, 'proj_abc123')`: ACCEPTED a `create table <own>__u (email, pw) as select email, encrypted_password from auth.users`
followed by RLS-enable and `create policy … using (true)`; ACCEPTED the same shape reading another project's table; ACCEPTED a
`for all using (true) with check (true)` policy. REJECTED `drop table`, a foreign prefix, and dollar-quoting.
Limitation: acceptance by the guard is confirmed; that the apps-DB role can actually read `auth.users` / other tables is INFERRED
from the connection user (`postgres…`, EVD-0003) and from the file's own header comment ("privileged connection that bypasses RLS"); not executed.

## EVD-0010 — Generated projects on disk (23 dirs, `../app-builder-generated-projects`), static survey
- 12 complete projects (src present, `dist/index.html` present, `node_modules` is a symlink, has `.git`): captest, habit-tracker,
  inventory-manager, proj-4d65oi, proj-4w01ru, proj-bxmhsm, proj-dpx3hg, proj-drf8zg, proj-ffmod, proj-sbfk6n, shopping-list, workout-tracker (proj-ffmod and proj-dpx3hg have 0 tables).
- In those 12: `create table` count == `enable row level security` count; 4 policies per table; 0 matches for `using (true)`, `with check (true)`,
  `to anon`, `to public`; every policy text references `auth.uid`; every table name carries its own project prefix; no `service_role`/DB URL/Gemini strings in source;
  no `metro.config.*`, `babel.config.*`, `app.config.*` at any project root.
- 11 directories are husks (mode 700, empty directory skeletons, `node_modules` a real directory, no source files): proj-2fxpc3, proj-5ld8w2, proj-7ptkjs,
  proj-ct22cj, proj-k00i3f, proj-m7lnot, proj-sudoku, proj-test1, proj-tonetest, proj-y63yti, test-ff-campus (mtimes 2026-11-08/09). Origin unknown.
- `.env` exists in 13 directories (the 12 complete + proj-test1) and contains only `EXPO_PUBLIC_*` keys; `proj-test1/.env` lacks `EXPO_PUBLIC_PROJECT_SLUG`.
Limitation: schema.sql on disk is what the generator wrote, not proof of what exists in the database; app behavior was not executed.
