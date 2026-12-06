# EVD-0011 — Reconciliation of documented claims against the current tree (session 003, 2026-11-16)

Baseline fingerprint `715294cc…de8604` (re-verified at session start). Static reading only.
Verdict column: HOLDS = current code matches the claim; PARTIAL = the described fix exists but the underlying risk is still reachable another way;
STALE = doc says unresolved but code now addresses it; OPEN = doc says unresolved and it still is; UNVERIFIABLE = needs runtime/DB/history.

## PROBLEM.md "2026-11-04 전체 코드 감사" items

| # | Claim in PROBLEM.md | Verdict | Basis |
|---|---|---|---|
| 1 | Supabase split into two projects | HOLDS (config level) | EVD-0003: two refs; schema.sql header. Deployed state UNVERIFIABLE (Q-0019) |
| 2 | Chat-box command injection fixed via execFile + argv | PARTIAL | `platform/lib/generator-runs.ts:64` is argv-based (HOLDS for the route). The same class remains in `generator/modify.js:326-328`, reached with the same message → ISS-0001 |
| 3 | Second injection path (freeform-analyze → freeform) fixed | HOLDS | `freeform-analyze.js:267` execFileSync argv |
| 4 | Path traversal / arbitrary directory delete fixed | PARTIAL | Slug validation holds (`generated-projects.ts:22-30`). The item itself notes "DB 삭제가 0건 매칭돼도 rmSync는 그대로 실행됨"; that half was not changed → ISS-0003 |
| 5 | Model SQL allow-listed; "악성 12종 전부 차단" | PARTIAL | Listed shapes are blocked (drop/`$$`/foreign prefix re-confirmed, EVD-0009). CTAS and open policies were not among the 12 → ISS-0006 |
| 6 | Model file paths validated by `resolveInside()` | PARTIAL | `../` and absolute paths rejected (EVD-0008); symlink traversal and root build config not covered → ISS-0002 |
| 7 | Field-name SQL injection + text default fixed | HOLDS | `modify.js:116-124` pattern, `:158-162` escapeLiteral/escapeIdentifier |
| 8 | Next.js upgraded to 16.4.5; prod audit 0 | HOLDS for the manifest (`platform/package.json`); advisory status UNVERIFIABLE without a registry call |
| 9 | Production build succeeds | UNVERIFIABLE (no build run; needs approval). Only `next dev` observed running (EVD-0004) |
| 10 | Deleted projects' files are now removed | HOLDS in code (`route.ts:54-63` + single path source) — and is what makes ISS-0003 effective |
| 11 | Modify prompt shares env constraints | HOLDS (`modify.js:263`, imports) |
| 12 | Freeform + APK crash fixed | HOLDS (`build-apk.js:51-52`) |
| 13–16 | Failures no longer terminal (regeneration, building_apk stuck, failed/apk_failed blocked, history lost) | PARTIAL | Idempotent apply, throw-not-exit, MODIFIABLE_STATUSES and kept session all present; `building_apk` can still stick if the detached process dies → ISS-0009; idempotent skip introduces schema drift → ISS-0007 |
| 17 | Frontend async error handling | HOLDS by grep (`project-workspace.tsx:240-255, 324-325`); not exercised |
| 18 | node_modules symlink | HOLDS (`scaffold.js:17-29`; 12/12 complete projects use a link, EVD-0010) — and is the carrier for ISS-0002(a) |
| 19 | setProgress connection leak fixed | HOLDS (`progress.js:21-25`); still one new connection per call |
| 20 | Path computation deduplicated | PARTIAL | Platform: one source. Generator: the default path literal still appears in 5 generator files + 1 platform file (grep count 6) |
| 21 | schema.sql includes progress_stage/last_error | HOLDS (`platform/supabase/schema.sql:45-49`) |
| 22 | `.env*` ignored | HOLDS (`.gitignore`); the `.env.bak` file itself still exists on disk (Q-0002) |
| 23 | Korean progress strings used as control signal — unresolved | OPEN | `project-workspace.tsx:51,165` |
| 24 | Preview has no ownership check — unresolved | OPEN → ISS-0004 (which adds the same-origin script consequence) |
| 25 | Raw errors shown to users — unresolved | STALE | `lib/user-errors.ts` + chat route now return a mapped sentence. Residual: `projects/[slug]/page.tsx:13` selects `*`, so `last_error` (raw text, up to 4000 chars) and `spec` are serialised to the browser though not rendered |
| 26 | 16 of 22 projects had no spec | UNVERIFIABLE now; 7 spec files, 23 dirs (EVD-0004) |
| 27 | Not deployable serverless | OPEN (design constraint) |
| 28 | `middleware.ts` deprecated | OPEN (Q-0016) |
| ✅ | "git 히스토리 전체 스캔 … 0건" | Not re-run in full (TEST-0003 PARTIAL). Note: PROBLEM.md itself (tracked) contains the full ref of the deleted legacy Supabase project |
| ✅ | "RLS가 올바름" | HOLDS for files (TEST-0013); DB UNVERIFIABLE |

Summary: of the 8 P0 items marked "전부 해결", 4 are PARTIAL (2, 4, 5, 6) — the reported instance was fixed, the class was not.

## ROADMAP.md "출시 기준 갭 분석" (lines 319-334) — owner's own launch-gap list
Each row was checked against code and is CORROBORATED, with one exception:
- 비용 통제 전무 → corroborated (ISS-0005).
- 인프라 소유 / shared `auth.users` ("앱A 가입자가 앱B에 같은 계정으로 로그인됨") → corroborated from prompts and config (Q-0015 is owner-acknowledged).
- 보안: "주입·traversal·SQL은 11/04에 해결" → NOT corroborated (ISS-0001, 0002, 0006; ISS-0003).
- 품질 보증: tests 0, CI none, success rate never measured → corroborated (EVD-0005). "21개 중 8개 src 없음" → now 23 dirs / 11 without source (EVD-0010).
- 운영: never deployed, no Dockerfile, no logs/monitoring/backups, tables remain after delete → corroborated (EVD-0001/0004/0005, ISS-0007).
- 플랫폼 기본기: no password reset, no account deletion, no terms/privacy → corroborated: grep for `resetPasswordForEmail|updateUser|deleteUser|이용약관|개인정보|privacy|terms` in `platform/app`, `platform/lib` = 0 matches.

## ROADMAP.md 397-432 (stage-1 prompt lacked platform constraints)
Claimed next step: give discovery the platform's capabilities. Current tree: `generator/lib/capabilities.js` (untracked) exports `discoveryConstraints`, imported at `freeform-analyze.js:44`; the DESCRIPTION rule at `:117` requires "a React Native / Expo app using only the packages listed". IMPLEMENTED in the working tree (uncommitted); effect on output quality UNVERIFIED (needs generation trials).

## Other observations this session
- Code panel renders model-written source with `dangerouslySetInnerHTML` (`code-panel.tsx:250`). Probe: `Prism.highlight` on a string containing `</span><img onerror>` and `<script>` returned only entity-encoded `&lt;` in text positions. No injection found; relies on Prism's encoding and on `toLines` (`highlight.ts:49-74`) only re-emitting Prism's own tags.
- Template `modify.js` rollback cleans only `src` (`:279-280`): a model-written file outside `src/` survives a rolled-back modification (adds persistence to ISS-0002 on that path).
- `.repair-log.jsonl`: 8 lines = 4 repair episodes (1 synthetic test, 3 real: proj-4d65oi generate, proj-4d65oi modify, captest generate), all typecheck-stage, all repaired on attempt 1. n=3 real; no failure-rate claim possible.
- Model IDs in use: `gemini-3.1-flash-lite` (chat, template generate/modify), `gemini-3.1-pro-preview` (freeform generate/modify) — a "preview" model as the production generator (availability/pricing stability is a Phase 6 question).
