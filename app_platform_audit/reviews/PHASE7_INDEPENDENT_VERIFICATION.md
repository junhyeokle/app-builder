# Phase 7 — Independent verification and synthesis (session 006, 2026-11-16)

## Method
A separate verifier agent with no access to `app_platform_audit/` was given ten claims (the CRITICAL/HIGH findings restated neutrally) and told to refute them from the code. Constraints: read-only, no `.env`, no network, no DB, no generator/npm runs; only `node -e` probes of pure library modules. Its evidence is independent in method (own code reading, own probes) but shares the same repository snapshot.

## Result
| Claim | Issue | Verifier verdict | Reconciliation |
|---|---|---|---|
| C1 shell injection in modify.js | ISS-0001 | HOLDS (own probe: `$()` and backticks expand inside the JSON-quoted string) | Adds reachability preconditions now recorded on the issue: template mode + modifiable status (both user-settable via ISS-0016), an existing `generator/specs/<slug>.json` (a prior successful template generation), and the model accepting the request and the build passing. Freeform path not affected (argv arrays) |
| C2 lexical path containment + symlinked node_modules | ISS-0002 | HOLDS; 8 call sites, no `src/` restriction anywhere | Consistent |
| C3 DELETE removes other users' directories | ISS-0003 | HOLDS | Consistent; also runtime-confirmed (EVD-0016) |
| C4 preview: no owner check, image-extension bypass, unsandboxed same-origin iframe | ISS-0004 | HOLDS (all parts) | Consistent; verifier flagged cookie `httpOnly` as unverified → checked: `@supabase/ssr` default is `httpOnly: false`, `path: "/"`, so script served under `/preview/` can read the session cookie. Not executed in a browser |
| C5 SQL guard acceptance | ISS-0006 | HOLDS; additionally accepted: `for all using (true) with check (true)`, `to public`, `add column … default (pg_sleep(100)::text)`, quoted upper-case table name; policy bodies never inspected | Extends the issue (DoS-capable expression, case-variant name) |
| C6 client-writable row + unvalidated slug in generator scripts | ISS-0016 | HOLDS; `user_id` cannot be reassigned; slug validated only in preview/DELETE/code/download routes | Consistent with EVD-0013/0015/0016 |
| C7 no quotas/limits; apk route has no status guard | ISS-0005 | HOLDS | Consistent |
| C8 no in-flight guard, last-write-wins | ISS-0008 | HOLDS | Consistent; runtime-confirmed (EVD-0017) |
| C9 validation = typecheck + export, no timeout, secrets inherited | ISS-0002/0018/0022 | PARTLY — facts hold; wording understates that these commands execute model-written config | No disagreement on facts; already recorded as ISS-0002(b) |
| C10 missing account/legal/ops basics | ISS-0013/0014 | HOLDS | Consistent |
No claim was refuted. False positives found: none. Verifier's extra observations: slugs are `Math.random()` base-36 × 6 (~2^31, non-cryptographic) and are the only thing standing between users for ISS-0003/0004 (added to both issues); the rest duplicated ISS-0009, 0012.

Not independently reproduced (single-source): ISS-0018 (trial results + one container test), ISS-0020 (inferred), ISS-0022 (code reading), ISS-0023 (structure + EVD-0019). ISS-0018/0023 each have a runnable test file; ISS-0020 needs one approved sign-up; ISS-0022 needs sandbox failure injection.

## Shared root causes
1. **Syntactic checks in front of full privilege.** User text and model output cross into a shell, the filesystem, a build tool and a superuser-like DB role after checks that look only at shape (JSON quoting, lexical path, statement regex). Instances: ISS-0001, 0002, 0006, 0016; functional twin: ISS-0018 (validation = "it compiles").
2. **No single owner of project state.** Platform row, apps-DB tables, project directory, in-memory run registry and detached processes are updated independently, with no job record. Instances: ISS-0003, 0007, 0008, 0009, 0011, 0016, 0022.
3. **One shared trust domain for all tenants.** One origin for platform and previews, one apps database/auth pool/anon key, one host, one model key, one Expo account. Instances: ISS-0004, 0005, 0006, 0020, 0023. This multiplies the blast radius of every instance of 1 and 2.
4. **Prototype scope presented at launch scope.** Account lifecycle, legal, deployment, tests, monitoring, cost controls absent (ISS-0005, 0013, 0014, 0022).

## Risks that fixes could introduce (for later, not decisions)
- Tightening the SQL guard further increases ISS-0019-type failures unless discovery's capability list and the guard share one source.
- Restricting model paths to `src/` breaks any legitimate need for root config; none was observed in 10 generations.
- Moving previews to a separate origin changes the generated apps' storage-key isolation assumptions (prompt rule 2).
- Per-app Supabase projects change cost structure and make generation asynchronous (project provisioning).
