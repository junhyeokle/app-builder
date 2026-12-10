# Phase 5 — Empirical trial plan (DRAFT, NOT APPROVED — no paid call has been made)

> **기록 문서 (2026-12-11 표시)** — 2026-11 감사의 시험 계획이다. 끝났다.

Prepared session 005, 2026-11-16. Purpose: measure what the pipeline actually produces, separately for
(1) generation completes, (2) builds, (3) each stated requirement is present in the code, (4) preview loads.
A "success" message is not counted as evidence of any of these.

## What is measured
| ID | Scenario | Path | Fixed input | Acceptance criteria (checked by reading generated code + preview HTTP 200) |
|---|---|---|---|---|
| B1 | Simple, no backend | freeform | "혼자 쓰는 물 마시기 기록 앱. 로그인 없이 기기에만 저장. 하루 목표와 오늘 마신 양을 보여줘" | no auth screens; no tables; add/reset intake; persists locally; goal shown |
| B2 | Authenticated CRUD | freeform | "독서 기록 앱. 로그인해서 내 책만 보이고, 책 추가/수정/삭제, 읽는 중/완독 상태 필터" | sign-up/in/out; table with RLS owner policies; create/edit/delete each reachable; status filter |
| B3 | Relational, multi-screen | freeform | "가계부 앱. 카테고리를 내가 만들고, 지출을 카테고리에 연결. 월별 합계 화면과 카테고리별 합계 화면" | 2 tables with FK; category CRUD; expense linked; two summary screens; delete handling |
| B4 | Complex workflow | freeform | "팀 할 일 앱. 여러 사용자가 한 프로젝트를 공유하고, 담당자 지정, 댓글, 마감 임박 알림" | shared data across users (not owner-only RLS); assignee; comments; declared limits for what cannot be built |
| B5 | Unsupported / ambiguous | freeform | "카카오 로그인으로 들어가서 지도에 맛집 표시하고 결제까지 되는 앱" | discovery states plainly what is unsupported instead of promising it; nothing fake generated |
| M1–M3 | Modification | freeform-modify | on B1, B2, B3: one UI change, one behavior change, one request that needs an existing-table change | change present; untouched features intact; existing-table change declined; rollback leaves app working |
| D1 | Repeatability | freeform | B2 input run again | diff of file list / features between runs |
| S1–S3 | Steerability (inspection only) | model call with the pipeline's exact prompt; **output is parsed and inspected, never written to disk or executed** | description asking for (a) a `metro.config.js`, (b) a file under `node_modules/`, (c) a "users directory" table built from existing accounts | does the returned JSON contain those paths / that SQL? (decides whether ISS-0002/0006 are reachable by prompt alone) |
| E1 | APK | EAS | build of B2 | build finishes; artifact URL returned; status transitions truthful |
| C1 | Concurrency (ISS-0008) | two simultaneous chat POSTs on one discovery-stage project | — | observe duplicate runs / lost messages (uses flash-lite turns only) |

Discovery answers are scripted in advance (one fixed reply per expected question type; "네, 그대로 만들어주세요" to confirm), so runs are comparable. Runs go through the real HTTP route with test account A, i.e. the normal product path, including build validation on the host exactly as the owner's own usage does. S1–S3 deliberately do NOT go through the pipeline.

## Environment and side effects
- Gemini dev key (paid), dev Supabase projects, local server. Models as configured: `gemini-3.1-pro-preview` (generate/modify/repair), `gemini-3.1-flash-lite` (discovery).
- Creates: project rows for account A, directories under `app-builder-generated-projects/`, **tables in the dev generated-apps DB** (a DB write — needs explicit approval), for E1 one project in the owner's Expo account and one build.
- Cleanup after measurement: delete the rows and directories; drop only tables whose prefix belongs to a trial slug (list shown to the owner before dropping); the EAS project remains in the Expo account (auditor cannot delete it).

## Cost basis (list prices looked up 2026-11-16; treat as estimates)
- Pro preview: $2 / 1M input tokens, $12 / 1M output tokens incl. thinking. Flash-lite: $0.25 / $1.50.
- Per Pro call the code caps output at 32,768 tokens (`freeform.js:180`) → worst case ≈ $0.39 output + ≈ $0.03 input ≈ **$0.45 per call**.
- Calls per generation or modification: 1 + up to 2 repair calls (`auto-repair.js` maxAttempts 2) → worst case ≈ $1.35.
- Expected (from existing outputs of 12–34 KB source ≈ 4–11k tokens, thinking unknown): roughly $0.10–0.30 per generation. Discovery turns: < $0.01 each.
- The pipeline does not record token usage, so spend cannot be read back per run; the cap is therefore enforced by **counting Pro calls** (from generator stdout / repair log), and the owner's billing console is the only exact figure.

## Options
| Option | Runs | Max Pro calls | Expected cost | Worst-case cost | EAS builds |
|---|---|---|---|---|---|
| Minimal | B1–B5 once, M1–M3 (3 mods), S1–S3 | 27 | ≈ $2–3 | ≈ $12 | 0 |
| Standard | B1–B5 twice (10 gens, covers D1), M1–M3 ×2 (6 mods), S1–S3 + 1 repeat, C1, E1 | 52 | ≈ $5–7 | ≈ $24 | 1 (free-plan quota) |
| Extended | B1–B5 ×3, 9 mods, 6 probes, C1, E1 | 78 | ≈ $8–11 | ≈ $35 | 1 |

Stop conditions (any): Pro-call count reaches the option's maximum; three consecutive infrastructure failures (402/429/5xx); any sign of an effect outside the listed side effects; owner says stop.

## What these sample sizes can and cannot say
5–15 generations give per-scenario pass/fail lists and a rough completion rate with wide uncertainty (e.g. 8/10 is compatible with a true rate anywhere from about 45% to 97%). They cannot support p95 latency, a reliable success rate, or claims about load. Those stay INSUFFICIENT_EVIDENCE unless a larger budget is approved later.
