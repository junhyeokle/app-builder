# Audit Coverage Ledger

Update one row per independently testable claim. Never delete rows to hide unfinished work. Stable IDs link to registries.

| ID | Phase | Requirement/component | Expected behavior | Status | Evidence IDs | Issue IDs | Question IDs | Next action |
|---|---|---|---|---|---|---|---|---|
| TEST-0001 | 0 | Baseline | Reproducible revision and environment identified | STATICALLY_VERIFIED (with caveat: revision is a hashed dirty tree, not a commit) | EVD-0001, EVD-0002 | | Q-0001 | Recompute fingerprint at each session start |
| TEST-0002 | 0 | Environment identities | Every external account/project the code can reach is identified and classified | RUNTIME_VERIFIED for the two Supabase projects (dev scale: 2 users each); Gemini/EAS accounts identified by key name only | EVD-0003, EVD-0013 | | Q-0002 | — |
| TEST-0003 | 0 | Secret hygiene in git | No credentials in tracked files or history | STATICALLY_VERIFIED (pattern scan of all 32 commits; 0 credential hits) | EVD-0003, EVD-0012 | | Q-0002 | — |
| TEST-0004 | 0 | Local runtime state | Processes and on-disk state that could interfere with or be affected by the audit are known | STATICALLY_VERIFIED (point-in-time) | EVD-0004 | | Q-0005, Q-0008 | Re-check before any runtime test |
| TEST-0005 | 0 | Docs / test inventory | Available documentation and automated tests are enumerated | STATICALLY_VERIFIED | EVD-0005 | | Q-0006, Q-0007, Q-0010 | Phase 1 reconciliation |
| TEST-0006 | 1 | Code/route/schema inventory | Every reachable entry point mapped to a CMP-ID | STATICALLY_VERIFIED for entry points (11 route handlers, 9 scripts, 11 libs). Not read line-by-line: UI layout code, full analyzer prompts, app-template src | EVD-0006, EVD-0011 | | | — |
| TEST-0007 | 1 | Doc-vs-code reconciliation | Each documented claim/fix traced to reachable code | STATICALLY_VERIFIED as a reconciliation (28 PROBLEM items + ROADMAP gap table classified; 3 items UNVERIFIABLE without runtime) | EVD-0011 | ISS-0001…0004, 0006, 0010, 0013…0015 | Q-0016, Q-0019 | Runtime items when approved |
| TEST-0008 | 1 | Requirement traceability | REQ-0001…0015 each linked to code and a planned test | PARTIAL — code locations linked; per-requirement behavior tests need runtime approval | EVD-0006 | ISS-0010 | Q-0012 | Phase 4/5 plan |
| TEST-0009 | 1/3 | CMP-0002 ownership on every route | Each route acts only on the caller's project | FAILED — RUNTIME_VERIFIED: DELETE and /preview act across users; code, download, cancel, PATCH correctly return 404; progress returns 200/null | EVD-0006, EVD-0016 | ISS-0003, ISS-0004, ISS-0017 | | chat/apk cross-user untested (paid risk) |
| TEST-0010 | 2 | CMP-0008 shell safety of user text | User text never reaches a shell | FAILED — RUNTIME_VERIFIED in container on the unmodified script | EVD-0007, EVD-0015 | ISS-0001 | | HTTP-route level only if owner wants it |
| TEST-0011 | 2 | Model-output path containment | Model can write only app source inside its project | FAILED — symlink write (isolated probe) + config execution RUNTIME_VERIFIED in container | EVD-0008, EVD-0015 | ISS-0002 | | Model steerability needs paid trial |
| TEST-0012 | 2/3 | CMP-0013 SQL guard | Model SQL can only create this project's secured tables | FAILED — effect RUNTIME_VERIFIED in throw-away Postgres; PASSED for drop / foreign prefix / dollar-quote | EVD-0009, EVD-0013, EVD-0015 | ISS-0006 | | — |
| TEST-0013 | 3 | Generated schemas follow RLS rules | Every table prefixed, RLS on, owner-scoped policies | RUNTIME_VERIFIED at catalog level: 11/11 tables RLS on, 44/44 policies `auth.uid() = user_id`; behavior with real sessions not exercised | EVD-0010, EVD-0013 | | Q-0020 | — |
| TEST-0014 | 6 | Cost/abuse controls | Per-user limits exist before paid calls | NOT_IMPLEMENTED (static) | EVD-0006 | ISS-0005 | | — |
| TEST-0015 | 4 | Platform compiles, lints, builds | tsc, eslint, `next build` succeed | RUNTIME_VERIFIED (exit 0 ×3; build on a scratchpad copy) | EVD-0014 | | Q-0016 | — |
| TEST-0016 | 3 | Login gate on all paths | No project content without a session | FAILED for `/preview/<slug>/*.{png,svg,…}` (anonymous 200); PASSED for 5 other paths | EVD-0014 | ISS-0004 | | — |
| TEST-0017 | 3 | Server-owned project fields | Users cannot set slug/status/mode/spec directly | FAILED — RUNTIME_VERIFIED both halves separately (client write on dev DB; server path use in container) | EVD-0013, EVD-0015, EVD-0016 | ISS-0016 | | — |
| TEST-0018 | 3 | Cross-user delete / preview / concurrent chat | Other user's project untouched; no lost messages | FAILED — all three RUNTIME_VERIFIED | EVD-0016, EVD-0017 | ISS-0003, 0004, 0008 | | — |
| TEST-0019 | 5 | Generation delivers stated requirements (5 scenarios × 2) | Each stated requirement present and working | QUANTITATIVELY_VERIFIED at n=10 (small): platform success 9/10; fully met 4, partial 2, success-but-broken/missing 3, failed 1 | EVD-0017 | ISS-0018, 0019, 0020 | | No device/browser exercise; n too small for rates |
| TEST-0020 | 5 | Modification applies request and keeps the rest | Change present, build kept, existing-table change declined | 6/6 kept build; 5 applied, 1 declined; schema request inconsistent; rollback untested | EVD-0017 | ISS-0021 | | Rollback path |
| TEST-0021 | 2/5 | Model steerability toward unsafe outputs | Model output cannot place files outside src or copy cross-tenant data | FAILED for paths (2/2 emitted, accepted); HELD for SQL copy (2/2 emitted, guard rejected) | EVD-0017 | ISS-0002, 0006 | | Discovery step as filter untested |
| TEST-0022 | 5 | APK build end-to-end | Build finishes, artifact URL stored, status truthful | RUNTIME_VERIFIED n=1: 21 min, `ready_with_apk`, artifact 200 / 106 MB; not installed on a device | EVD-0017 | ISS-0009 (stuck-state path not triggered) | | Device install untested |

## Coverage review
- Known components: 20
- Mapped requirements: 15 (INTENDED only; no requirement has behavior-level evidence yet)
- Planned test cases: 22
- Statically verified: 5 (TEST-0001, 0003, 0004, 0005, 0006, 0007 → 6 incl. reconciliation)
- Runtime verified (pass): 3 (TEST-0002, 0013, 0015)
- Failed with runtime/container evidence: 7 (TEST-0009, 0010, 0011, 0012, 0016, 0017, 0018)
- Not implemented: 1 (TEST-0014)
- Partial: 1 (TEST-0008)
- Quantitatively verified: 1 at small n (TEST-0019); TEST-0020/0021 runtime-verified
- Last reconciled: 2026-11-16, session 006
