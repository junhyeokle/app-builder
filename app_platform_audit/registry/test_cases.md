# Test Case Registry

| Test ID | Purpose / linked requirement | Preconditions | Inputs | Expected outcome | Actual outcome | Environment | Runs | Duration / cost | Status | Evidence |
|---|---|---|---|---|---|---|---|---|---|---|
| TEST-0001 | Baseline revision is identified and re-checkable | repo readable | git commands; hash manifest command (EVD-0002) | exact HEAD + reproducible fingerprint | HEAD b904c1f, dirty; fingerprint `715294cc…de8604`; identical on re-run 2026-11-16 15:10 KST | local macOS | 2 | <1 min / 0 | STATICALLY_VERIFIED | EVD-0001, EVD-0002 |
| TEST-0002 | External environments identified and classified | env files readable | key names + masked refs | every reachable account listed with dev/staging/prod class | 3 Supabase refs, Gemini, Expo/EAS listed; class = owner-asserted dev/test; nothing contacted | local | 1 | 0 | PARTIAL | EVD-0003 |
| TEST-0003 | No credentials in git | — | 8 secret patterns over `git log --all -p` (32 commits) | none found | 0 credential hits; 1 legacy hostname | local | 2 | 0 | STATICALLY_VERIFIED | EVD-0003, EVD-0012 |
| TEST-0004 | Local runtime state known | — | `lsof`, `ps`, `ls`, `du` | interfering processes/state enumerated | 4 in-scope listeners, 23 external projects, generator session files | local | 1 | 0 | STATICALLY_VERIFIED (point-in-time) | EVD-0004 |
| TEST-0005 | Docs and automated tests enumerated | — | `find`, `wc` | list of docs/tests/CI | 9 docs, 2 SQL files, 0 tests, no CI | local | 1 | 0 | STATICALLY_VERIFIED | EVD-0005 |
| TEST-0006 | Phase 1: every entry point mapped to a component | — | static read | complete route/script map | routes and generator scripts mapped; UI/prompts unread | static | 1 | 0 | PARTIAL | EVD-0006 |
| TEST-0007 | Phase 1: documented claims/fixes traced to reachable code | — | docs vs code | per-claim verdict | README only so far | static | 1 | 0 | IN_PROGRESS | EVD-0006 |
| TEST-0008 | Phase 1: REQ-0001…0015 linked to code and planned tests | Q-0012 answered | — | traceability complete | — | — | 0 | — | NOT_STARTED | |
| TEST-0009 | Route ownership (CMP-0002, CMP-0004) | — | code reading of 11 handlers | every handler scoped to caller | DELETE removes dir without ownership; /preview has no auth/ownership; others RLS-scoped | static | 1 | 0 | FAILED (static) | EVD-0006 |
| TEST-0010 | User text never reaches a shell (CMP-0008) | — | `echo` payload through the modify.js:327 quoting construct | literal text | `$(…)` executed | scratchpad | 1 | 0 | FAILED (isolated) | EVD-0007 |
| TEST-0011 | Model paths confined to app source | scratchpad dir with symlinked node_modules | 5 paths through `resolveInside` | only in-project source paths allowed | `node_modules/…` written through symlink; root config and `.env` allowed; `../`, absolute rejected | scratchpad | 1 | 0 | FAILED (isolated) | EVD-0008 |
| TEST-0012 | SQL guard blocks cross-tenant reads/unsafe policies (CMP-0013) | no DB | 8 SQL inputs through `assertSafeGeneratedSql` | all but the baseline rejected | 3 unsafe inputs accepted (CTAS ×2, open policy), 1 policy-subquery accepted, 3 rejected, baseline accepted | pure function | 1 | 0 | FAILED | EVD-0009 |
| TEST-0013 | On-disk generated schemas follow RLS rules | — | grep over 12 complete projects | prefix + RLS + owner policies everywhere | all 12 consistent; 0 permissive policies | disk only | 1 | 0 | STATICALLY_VERIFIED (files only) | EVD-0010 |
| TEST-0014 | Cost/abuse controls exist | — | code reading | quotas/rate limits before paid calls | none found | static | 1 | 0 | NOT_IMPLEMENTED | EVD-0006 |
| TEST-0015 | Platform compiles, lints, builds | — | tsc, eslint, next build (scratchpad copy) | exit 0 | exit 0 ×3; deprecation + tracing warnings | local | 1 | ~1 min / 0 | RUNTIME_VERIFIED | EVD-0014 |
| TEST-0016 | Login gate covers preview paths | dev server running | 8 anonymous GETs | redirect to /login | 5 redirected; 2 image-extension preview paths returned 200 HTML; 1 n/a (404) | localhost:3000 | 1 | 0 | FAILED | EVD-0014 |
| TEST-0017 | Project row fields are server-owned | — | catalog grants/policies; container run of freeform-modify.js with slug `../outside-victim` | client cannot set slug; slug cannot escape | INSERT/UPDATE granted on all columns; file outside projects dir overwritten | dev DB (read) + container | 1 | 0 | FAILED (client write step unverified) | EVD-0013, EVD-0015 |
| TEST-0018 | Cross-user delete / preview session / concurrent chat | two confirmed accounts | — | other user's data untouched | not run | — | 0 | — | BLOCKED (Q-0022) | |

For repeat trials record numerator/denominator, individual failures, measurement conditions and uncertainty. No invented data.
