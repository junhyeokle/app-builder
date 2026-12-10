# App services backend: design (2026-12-01)

> **기록 문서 (2026-12-11 표시)** — 2026-12-01 설계 기록이다. 이 문서의 앱 서비스(서버 중계, 앱 안 AI, 결제)는 아직 만들어지지 않았다 (⬜). 현황은 [docs/STATUS.md](../STATUS.md).

Read-only design. Repo: `mobile_app_dev_platform`, branch `fix/p0-audit-findings`, working tree as of 2026-12-01.
Evidence is cited as `path:line`. Anything marked **[unverified]** I did not check against a live source. Claude API facts come from the bundled Claude API reference (model table cached 2026-11-03). Gemini facts are not verified against Google docs.

---

## 0. What exists today (the starting point)

- Two Supabase projects: platform (A) holds `platform_projects` and builder accounts. Generated apps (B) hold every app's tables and every app's end users in **one** `auth.users` pool (`README.md` "Two Supabase projects"; `platform/supabase/schema.sql:1-13`).
- Every generated app ships the same anon key and URL, plus `EXPO_PUBLIC_PROJECT_SLUG`. These are written into the project `.env` (`generator/freeform.js:272-280`) and pushed to EAS as plaintext env (`generator/build-apk.js:115-121`). The template client reads them in `app-template/src/lib/supabase.ts:5-32`.
- The app's identity per project: `writeAppIdentity` sets a per-slug Android package, iOS bundle id and URL scheme (`generator/lib/scaffold.js:144-153`). This matters later for attestation and for deep-link redirects.
- Models write only under `src/` (`generator/lib/scaffold.js:82-93`). Freeform does not copy the template's `src/` at all (`generator/freeform.js:58`, SKIP_DIRS contains `src`). So any platform client library has to be injected by the generator, not inherited from the template.
- Packages are fixed. One shared `node_modules` is symlinked into every project (`generator/lib/capabilities.js:51-53`), and the model cannot change `app.json`. There is no image picker, notifications, WebView, maps or SVG package (`app-template/package.json:5-35`).
- Prompts forbid third-party APIs, server code, uploads and push (`generator/lib/capabilities.js:66-76`).
- LLM calls: 6 scripts each construct `new GoogleGenerativeAI(process.env.GEMINI_API_KEY)` themselves (`generator/analyze.js:162`, `freeform-analyze.js:234`, `freeform.js:232`, `generate.js:283`, `freeform-modify.js:243`, `modify.js:224`). Shared policy: model names, timeouts and retry live in `generator/lib/gemini.js:25-89`; sampling (temperature 0, topK 1) lives in `generator/lib/model-config.js:30-44`. Responses are parsed as free text JSON (`freeform.js:238-247`). Generation uses `maxOutputTokens: 32768` (`freeform.js:234`).
- Usage limits are counts, not money. `platform_usage_events` takes one row per paid action, keyed by a salted HMAC of the e-mail (`platform/lib/usage-limits.ts:119-129`). Each claim is insert-then-count (`usage-limits.ts:235-274`). The kind is constrained to 4 values (`schema.sql:99-110`). There are no credits.
- Generator runs are local child processes (`platform/lib/generator-runs.ts:132`). The result comes back as a `RESULT_JSON:` line on stdout (`generator-runs.ts:276`).
- Preview runs on a separate site with a per-slug origin, `https://{slug}.<preview-domain>` (`platform/lib/preview-origin.ts:12-16`). Its CSP allows `connect-src https: http: wss: ws:`, i.e. anything (`preview-origin.ts:293`).
- The README says the platform needs a long-lived server, not serverless (`README.md` Known Risk Areas, last bullet).

---

## A. Where the service runs

| Option | For | Against (for one developer, Supabase, local child processes) |
|---|---|---|
| **1. Route handlers inside the existing Next.js platform** (`platform/app/api/v1/...`, served on its own host name the way preview hosts are split by `Host`, `preview-origin.ts:175-187`) | No new deploy. Shares `usage-limits.ts`, the admin client and the env. Fastest first version. | Same process as the builder: end-user traffic from every published app, including abuse, competes with generation and the chat UI. The process holds the most dangerous secrets (EAS token, `APPS_DATABASE_URL` DDL connection, generator keys). The internet-facing surface with the highest volume would run next to them. Next 16 has its own conventions (`platform/AGENTS.md`), and streaming plus CORS per origin works against the framework. |
| **2. Separate small Node service in the same repo** (`app-services/`, Hono or Fastify on Node 22) | Separate process and blast radius. Its own minimal secrets. Plain SSE streaming. CORS per app origin is simple. Same language as `generator/`, so the LLM layer is shared by `require`. Can start on the same machine as the platform, then move. | One more process to run, monitor and deploy. You need a shared package layout (`packages/`) so code is not duplicated. |
| **3. Supabase Edge Functions in the apps project (B)** | Managed and close to B's DB and Storage. JWTs from the apps pool verify natively. Research note: 2M invocations/mo on Pro, then $2/M. | Deno, not Node: the generator's CommonJS LLM layer would need porting or `npm:` specifiers **[unverified compat]**. The credits ledger lives in project A, so B's functions need a cross-project privileged credential, which concentrates risk in the project that runs untrusted SQL. Limits: 2 s CPU, 256 MB (research note). Local testing and deploy add a second toolchain. Any secret stored in project B shares a blast radius with model-written SQL running there. |
| **4. Cloudflare Workers** | Edge latency, cheap, good isolation; Workers for Platforms if per-app code ever comes ($25/mo base, research note). | New vendor, account and runtime (no Node APIs by default). Credits and DB need HTTP access to Supabase. Nothing else in the stack uses it, and one developer then has three platforms to operate. |

**Recommendation: option 2, a separate Node service `app-services/`, deployed first as a second process on the same host as the platform, behind its own host name on the user-content site (e.g. `api.<preview-domain>`).**
1. Isolation where it matters. The service is the only component that untrusted end users reach at volume. It must not share a process with `EXPO_TOKEN`, `APPS_DATABASE_URL` or the generator.
2. Code is shared, not duplicated. The LLM layer (section F) is Node CommonJS today, so the generator and the service can both import it.
3. Moving off is cheap. Nothing in the design ties the service to Node hosting, and it can move to a container host later without code changes.
4. Edge Functions remain the right tool for the later "per-app server code" problem (FEATURE_GAPS section 3) and are not excluded. App-services is the platform-owned gateway, which is a different job.

Steelman for option 1: one developer, and "one more process" is real operational cost. If the owner refuses a second process, option 1 is acceptable **only** with (a) a distinct host name, (b) its own secrets allow-list (no generator secrets readable in that code path; in one process this cannot be enforced, only reviewed), and (c) global concurrency caps so app traffic cannot starve generation. I would still split before public launch.

---

## B. Identity and trust model

### B.1 Credentials an app carries

| Credential | Where | Proves | Secret? |
|---|---|---|---|
| **App key** `ak_prev_<22 base32>` / `ak_live_<22 base32>` | `EXPO_PUBLIC_APP_KEY` in the bundle | "This request claims to come from app X" | No. It is public. It works like a publishable key: identifies the app, revocable, rate-limited |
| **End-user JWT** | `Authorization: Bearer` from `supabase.auth.getSession()` (project B pool) | "A confirmed account in the shared pool is signed in" | Short-lived bearer token |
| **Install id** | random UUID generated on first launch, stored in AsyncStorage, sent as `X-Install-Id` | Nothing (client-chosen). Only a quota key for no-login apps | No |

Use both the app key and the JWT. The app key is always required. The JWT is required for anything that touches an end user's own data or identity (storage, push registration, e-mail to self) and is optional for AI/geo/data. Without a JWT, quotas fall back to install id plus IP and are much tighter.

JWT verification: verify locally against project B's JWKS if B uses asymmetric signing keys **[unverified: confirm B's Auth settings use the asymmetric JWT signing keys and the JWKS path]**. Otherwise call `auth.getUser(jwt)` against B and cache the result for 60 s. Never accept `user_metadata` claims as identity (end users can write them).

### B.2 Mapping a request to money
`X-App-Key` → `sha256(key)` lookup in `app_service_keys` (platform DB A) → `project_slug`, `env` (preview|live), `revoked_at` → `platform_projects.user_id` (owner) → `platform_credit_accounts` (owner's balance). Cache in memory for 60 s. Revocation takes effect within that TTL, or immediately when the kill-switch notify (B.5) fires.

### B.3 What an attacker who extracts the key can do, and the bound

The key is public by design (anyone can unzip an APK or read the web bundle). An attacker can call every endpoint the app is entitled to, as that app, spending the **creator's** credits. Bounds:

| Endpoint class | Per request | Per end user (JWT `sub`, else install id) | Per IP | Per app | Global |
|---|---|---|---|---|---|
| AI text | input ≤ 16k chars, `max_output_tokens` ≤ 1024 by default (creator may raise to 4096) | 50 calls/day with login, 15/day anonymous | 120/hour | creator-set daily credit cap (default ≈ 1/30 of balance), hard rpm 60 | `APP_SERVICES_MAX_DAILY_COST_USD` |
| AI vision | image ≤ 5 MB, ≤ 1 image | 20/day | 60/hour | in daily credit cap | same |
| Storage URL | ≤ 10 MB/object, MIME allow-list | 100 uploads/day, 500 MB total per user | 200/hour | GB cap per plan | Supabase spend cap |
| E-mail | recipient = signed-in user's own confirmed address, or the creator | 5/day | 20/hour | 200/day | 2,000/day |
| Geo search | q ≤ 100 chars | 200/day | 600/hour | 5,000/day | provider quota minus margin |
| Data proxy | fixed operations only | 200/day | 600/hour | 5,000/day | cached, provider quota |
| Push send | only to self or from a scheduled job | 20/day | n/a | 1,000/day | n/a |

All numbers are starting defaults in env/config, not measured.

Further bounds:
- **Prepaid only.** A call reserves its maximum possible cost before it runs. The creator can never go below zero by more than the in-flight reservations (section D).
- **Origin binding for web.** A `preview` key is accepted only with `Origin: https://<slug>.<preview-domain>` (`previewOriginFor`, `preview-origin.ts:191-195`). A `live` key accepts no browser Origin, or the app's future hosted web origin. This stops other websites from embedding a stolen key in browsers. It does nothing against scripts (curl sets any Origin).
- **Package attestation (later).** Play Integrity / App Attest bound to `com.appbuilder.<slug>` (`scaffold.js:150`). This needs a native module and Play Console setup and is not v1. Until then the honest statement is: **a determined attacker can spend a creator's daily cap, and nothing more.** The cap is the security boundary.
- **Kill switches**, checked on every request from cache: per key (`revoked_at`), per app (`app_service_settings.disabled_at`, per-feature `features` JSON), per creator (credit account `frozen_at`), global (`APP_SERVICES_DISABLED_FEATURES=ai,email` env plus a `platform_service_flags` row so no restart is needed).
- **Preview keys spend real credits** but have their own small daily cap (default 10% of the app cap), so a leaked preview link cannot drain the production budget.
- Key rotation for a `live` key requires a new APK: there is no OTA (FEATURE_GAPS section 7). Revocation is therefore "kill and rebuild". Owners need to be told this.

### B.4 Does the shared auth pool need fixing first?
**For v1 services: no. For anything that shares data between users or trusts "is a member of app X": yes.**

Today any account in pool B gets a JWT that is equally valid for every app. For metered services, that changes little: the attacker could just sign up in the target app (sign-up is open), and quotas are keyed on `(app, sub)`, so one account is still bounded per app. What it does break:
1. Per-end-user caps are only as strong as account creation is expensive. The pool's built-in mailer allows about 2 confirmations/hour across all apps (FEATURE_GAPS section 2, row 47), which today throttles sybils and legitimate users alike. Once custom SMTP is configured, account creation becomes cheap, and the per-app and per-IP caps carry the load.
2. "Send to my users" (push broadcast, e-mail list, admin screens) needs to know which pool users belong to app X. Without that, a send could target another app's users.

**Minimal fix (v1.5, before push broadcast or owner dashboards):** sign-up goes through `POST /v1/auth/signup` on app-services. It calls B's admin API `createUser`, or an invite flow that preserves e-mail confirmation **[unverified: check that admin-created users can still require confirmation]**, setting `app_metadata.apps = [slug]`. Any later "join" from another app appends via `/v1/auth/join`. `app_metadata` is server-writable only and is included in the JWT **[verify claim presence in B's JWT]**. App-services and new RLS templates can then check `auth.jwt() -> 'app_metadata' -> 'apps' ? '<slug>'`. Record it also in table B `public.app_members(app_slug text, user_id uuid, joined_at, primary key(app_slug,user_id))`, which is only writable by service role, for owner-side queries. Changes: `app-template/src/contexts/auth-context.tsx:40-41` (signUp calls the SDK instead of `supabase.auth.signUp`), `generator/lib/db-rules.js` (a later "members" policy shape). Not required: separate Supabase projects per app.

### B.5 Kill-switch propagation
Admin route `POST /api/admin/app-services/disable` on the platform writes the DB flag and calls `POST /internal/flush` on app-services (shared secret `APP_SERVICES_INTERNAL_SECRET`, bound to a private interface). The cache TTL of 60 s is the fallback.

---

## C. Service surface v1

Base: `${EXPO_PUBLIC_APP_SERVICES_URL}/v1`. Common headers: `X-App-Key`, optional `Authorization`, `X-Install-Id`, `X-SDK-Version`.
Common error body: `{ "error": { "code": "...", "message": "<Korean, end-user safe>", "retryAfterSec"?: n } }`.
Codes: `app_disabled`, `feature_disabled`, `creator_out_of_credits` (402), `app_daily_cap` (429), `user_quota` (429), `rate_limited` (429), `login_required` (401), `invalid_request` (400), `refused` (422; model or provider safety), `upstream_unavailable` (503).
Every successful response carries `usage: { credits: number }` for the SDK's debug log. There is no balance information (the creator's balance is not the end user's business).

### C.1 AI
- `POST /v1/ai/chat`
  Request: `{ messages: [{role:'user'|'assistant', content: string}], instructions?: string (≤ 4k chars, app-supplied system text), maxOutputTokens?: number, json?: { schema: JSONSchema } , stream?: boolean, quality?: 'fast'|'smart' }`.
  Response (non-stream): `{ text, json?, stopReason: 'end'|'length'|'refused', usage }`.
  Response (stream): `text/event-stream` with `event: delta data:{"text":"..."}`, then `event: done data:{stopReason, usage}`, or `event: error data:{error}`.
  The service prepends its own fixed policy system prompt ahead of `instructions`. App instructions are untrusted text from the bundle. `quality` maps to the catalogue via the app's settings (`fast` = a cheap model, `smart` = mid-tier). The model id is never taken from the client.
- `POST /v1/ai/vision`: `{ image: { uploadPath } | { base64, mimeType }, prompt, json? }` → same as chat. OCR is vision with an OCR prompt preset: `{ preset: 'ocr' }` returns `{ text }`. Both Claude and Gemini accept image input. Claude image input shape verified (`type: image`, base64 or URL source).
- `POST /v1/ai/image` (**later**): image generation. Claude does not generate images, so this needs a different provider (Gemini image model or another) **[unverified: model name, price, Korean text rendering quality]**.
- `POST /v1/ai/transcribe` and `POST /v1/ai/speech` (**later**): STT/TTS. Provider not chosen (Google Cloud STT/TTS, Naver CLOVA, OpenAI) **[unverified pricing]**. Recording needs `expo-audio` in the template **[unverified package name for SDK 57]**.

### C.2 Storage (v1, second)
Bucket `app-files` in project B, private. Object path `<slug>/<sub-or-install>/<uuid>.<ext>`, generated by the service and never by the client.
- `POST /v1/storage/uploads` `{ contentType, size, purpose?: 'image'|'file' }` → `{ path, uploadUrl, token, expiresAt }`. Uses Supabase `createSignedUploadUrl`. Requires a JWT (no anonymous uploads in v1). Checks: MIME allow-list (`image/jpeg|png|webp|heic`, `application/pdf`), declared size ≤ 10 MB, per-user and per-app quotas.
- A signed upload URL does not itself bound size **[unverified: whether Supabase signed uploads honour bucket `file_size_limit`; set the bucket limit to 10 MB as a backstop either way]**. After upload, the client calls `POST /v1/storage/uploads/complete {path}`. The service reads the object metadata, deletes anything over the limit or with the wrong type, and records bytes.
- `GET /v1/storage/url?path=` → `{ url, expiresAt }` (signed download URL, 1 h). Allowed if the caller owns the path prefix, or the app marked the object `public` at completion. Public sharing is in the same app only.
- `DELETE /v1/storage/object?path=`, own prefix only.
- Metering: per upload, plus a nightly job summing `storage.objects` size per `<slug>/` prefix → GB-day charge.
- Template needs `expo-image-picker` (camera/library) added once for all apps **[unverified web support details for SDK 57]**.

### C.3 Places and maps (v1, third)
- Provider: **Kakao Local REST API** for Korean keyword, address and coordinate search. One platform-owned Kakao Developers app; the REST key is held only in app-services (`KAKAO_REST_API_KEY`) **[unverified: daily quota and commercial-use terms for a platform reselling to many apps]**.
- `GET /v1/places/search?q=&lat=&lng=&radius=&page=` → `{ places: [{ id, name, category, address, roadAddress, phone, lat, lng, distanceM }] }`.
- `GET /v1/places/geocode?address=` → `{ results: [{ address, roadAddress, lat, lng }] }`; `GET /v1/places/reverse?lat=&lng=` → `{ address, roadAddress, region }`.
- Responses are cached 24 h by normalised query (cost and quota).
- **Map rendering:** a platform-hosted page `https://maps.<preview-domain>/embed?markers=...&center=...` that loads the Kakao Map JS SDK with a JavaScript key registered for that **one** domain. That avoids per-app domain registration (the research note's "-401 on unregistered domain" problem). On web the SDK renders it as an `<iframe>`, on native as a WebView. The same component, `<PlatformMap markers onPress>`, works on both and in preview. It needs `react-native-webview` added to the template **[unverified: SDK 57 version, web fallback behaviour]**. Marker taps go back via `postMessage`.
- The device location (`expo-location`) is a separate template addition with a location permission in `app.json` for every app. Defer until there is a validated `app.json` change path (FEATURE_GAPS section 1, row 26).
- Alternative considered: MapLibre + OpenFreeMap (no key). Rejected for v1: the native module needs a dev build, the OpenFreeMap commercial terms are unconfirmed (research note), and Korean POI data is weaker.

### C.4 E-mail (v1, fourth)
- `POST /v1/email/send` `{ to: 'me' | 'owner', subject (≤ 120), text (≤ 10k), replyTo?: 'me' }`. No free-form recipient in v1: that would turn the platform into a spam relay with the platform's sending domain reputation. Requires a JWT for `me` (the address comes from the verified JWT `email` claim, never from the body). `owner` sends to the creator's platform account address (read server-side).
- From: `"<App name> (via <Platform>)" <noreply@mail.<platform-domain>>`. The footer names the app and has a report link.
- Provider: Resend or Amazon SES (owner decision; price **[unverified]**). Needs a sending domain with SPF/DKIM/DMARC.
- Later: `to: { userIds: [...] }`, members of the same app only, after B.4. Arbitrary addresses only with review. SMS later: Korean sender-number pre-registration means all apps would send from the platform's number **[legal question]**.

### C.5 Public-data proxy (v1, fifth)
- `GET /v1/data/:provider/:operation?...`, where `provider/operation` is a key in a **code-defined registry** (`app-services/src/data/registry.ts`), e.g. `kma/forecast` (KMA short-term forecast via data.go.kr), `airkorea/realtime`, `holidays/kr`, `exim/fx`. Each entry: fixed `https://` upstream URL template, a zod schema for allowed params (types, ranges, enums), the server-held key name, cache TTL, response normaliser, unit cost.
- **SSRF defence:** (1) the client never supplies a host, path or URL, only registry keys and validated scalar params, and params go through `URLSearchParams`, never string concatenation into the path; (2) outbound `fetch` uses an agent that resolves DNS and refuses private, loopback, link-local and metadata ranges (10/8, 172.16/12, 192.168/16, 127/8, 169.254/16, ::1, fc00::/7) before connecting; (3) `redirect: 'manual'`, and any redirect is an error; (4) 5 s timeout, 1 MB response cap, JSON or XML only; (5) the upstream host must equal the registry host after DNS (no wildcard). It is not an open proxy because there is no generic route.
- data.go.kr keys are free but per-API applications are needed **[unverified: per-key daily quotas]**.

### C.6 Push and scheduled jobs (v1, sixth; APK only)
- `POST /v1/push/devices` `{ expoPushToken, platform }` (JWT required) → stored in B `public.app_push_devices(app_slug, user_id, token, platform, updated_at)`, service role only.
- `POST /v1/push/send` `{ to: 'me', title, body, data? }`: self only (reminders).
- `POST /v1/jobs` `{ kind: 'push_reminder'|'email_digest', runAt? , cron?: '0 9 * * *', tz: 'Asia/Seoul', payload: {title, body} }` → `{ jobId }`; `GET /v1/jobs`, `DELETE /v1/jobs/:id`. Own jobs only, ≤ 20 per user, minimum interval 1 h. Jobs are **declarative templates, never code**. The runner (in app-services, polling `app_service_jobs` every 60 s with `for update skip locked`) executes them and charges each run.
- Needs `expo-notifications` in the template, a Firebase project with credentials uploaded to EAS, and an EAS build. Expo Go has no push since SDK 53, and web preview has none (research note). Preview shows a stub: the SDK returns `{ previewOnly: true }` and the UI says "설치한 앱에서 동작해요".
- Whether one FCM sender can serve many package names is unconfirmed (research note). It may require registering each `com.appbuilder.<slug>` in the Firebase project **[unverified]**.

### C.7 Later
Kakao login (platform-owned Kakao app + per-app scheme redirect, after B.4), image generation, STT/TTS, SMS, payments in test mode with a one-button connect (Toss/PortOne; separate design, legal review), members-only e-mail and push broadcast.

### C.8 v1 order (each ships something a creator can use)
0. Foundations, invisible to creators: LLM layer, credits ledger, app-services skeleton with keys, quotas and kill switches.
1. **AI text + vision/OCR**: works in web preview, needs no new template package.
2. **Photo/file upload**: one template package (`expo-image-picker`). Web works.
3. **Place search + map**: Kakao Local and the embed page (`react-native-webview`).
4. **E-mail to self or creator**.
5. **Weather and public data**.
6. **Push reminders + scheduled jobs**: APK only.

---

## D. Metering and credits

All tables are in **platform project A** (owner and money live there). App-services connects with a dedicated Postgres role `app_services` (granted only the functions and tables below), not the full service-role key **[verify Supabase permits a custom login role via the pooler; else use service role scoped by code review]**.

```sql
-- balance cache + freeze flag; one row per creator
create table platform_credit_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  balance_micro bigint not null default 0,   -- credits * 1e6
  reserved_micro bigint not null default 0,
  frozen_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint balance_nonneg check (balance_micro >= 0)
);
-- append-only money ledger (grants, purchases, charges, refunds)
create table platform_credit_ledger (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users(id) on delete set null,
  usage_key text not null,                   -- same salted HMAC as usage-limits.ts:121
  delta_micro bigint not null,
  reason text not null check (reason in ('signup_grant','purchase','generation','app_service','refund','adjustment')),
  project_slug text,
  ref text,                                  -- request id / payment id
  created_at timestamptz not null default now()
);
-- in-flight holds
create table platform_credit_reservations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null, amount_micro bigint not null,
  project_slug text not null, feature text not null,
  created_at timestamptz not null default now(), settled_at timestamptz
);
-- one row per app-service call (or per job run); high volume, partition by month later
create table app_service_usage (
  id bigint generated always as identity primary key,
  request_id uuid not null unique,
  project_slug text not null, owner_user_id uuid, env text not null,       -- preview|live
  end_user_key text,                         -- 'u:'||sub or 'i:'||install hash; never raw e-mail
  feature text not null, provider text, model text,
  units jsonb not null,                      -- {inputTokens, outputTokens, cachedInputTokens} | {bytes} | {calls}
  provider_cost_micro_usd bigint not null, charged_micro bigint not null,
  status text not null,                      -- ok|refused|error|cancelled
  created_at timestamptz not null default now()
);
-- fast quota counters (daily buckets), upserted per call
create table app_service_counters (
  project_slug text, day date, feature text, subject text,  -- subject: 'app' | end_user_key | 'ip:'||hash
  calls int not null default 0, charged_micro bigint not null default 0,
  primary key (project_slug, day, feature, subject)
);
create table app_service_keys (
  key_hash text primary key, key_prefix text not null, project_slug text not null,
  env text not null check (env in ('preview','live')),
  created_at timestamptz not null default now(), revoked_at timestamptz
);
create table app_service_settings (
  project_slug text primary key references platform_projects(slug) on delete cascade,
  features jsonb not null default '{}'::jsonb,   -- {"ai":{"enabled":true,"quality":"fast","maxOutputTokens":1024},...}
  daily_cap_micro bigint, per_user_daily_calls int, disabled_at timestamptz,
  updated_at timestamptz not null default now()
);
create table app_service_prices (                  -- non-LLM unit prices; LLM prices come from packages/llm catalogue
  feature text, provider text, unit text, cost_micro_usd bigint, price_micro bigint,
  effective_from timestamptz, primary key (feature, provider, unit, effective_from)
);
```

- **Writers:** `platform_credit_*` change only through `security definer` functions `platform_credit_reserve(p_user, p_amount, p_slug, p_feature) returns uuid` and `platform_credit_settle(p_reservation, p_actual, p_usage jsonb)`. Each locks the account row, checks `balance - reserved >= amount` and `frozen_at is null`, writes the ledger and the usage row in one transaction. They are executable by `service_role` and `app_services` only. The platform server writes grants, purchases and generation charges. App-services writes service charges.
- **RLS:** creators may `select` their own `platform_credit_accounts`, `platform_credit_ledger`, `app_service_usage` (for a usage page), and `app_service_settings` for their projects. No user write grants, the same pattern as `schema.sql:76-81`. Settings writes go through platform routes with ownership checks. `app_service_keys` and `app_service_counters` are server-only.
- **Cost attribution:** LLM cost = input × in-price + cached × cache-read price + output (thinking tokens are billed as output on Claude) × out-price, from the catalogue in `packages/llm/catalog.js`. Charged = cost × `APP_SERVICES_MARKUP` converted to credits (FX and markup are owner decisions). Reserve = the maximum possible cost (input estimate + `maxOutputTokens` at output price), settle with actual usage. Non-LLM: a unit price from `app_service_prices`. Failed upstream calls: settle at provider cost if the provider charged (e.g. a refusal mid-stream on Claude is billed **[per Claude refusal docs, verify for the chosen model]**), else 0.
- **Joining `usage-limits.ts`:** keep `platform_usage_events` as it is. It is a count-based abuse limit for builder actions, and its `kind` constraint (`schema.sql:109`) should not take app-service volume. Add:
  1. Generation and modification runs return LLM usage in `RESULT_JSON` (`generator-runs.ts:276`). The platform settles a `generation` ledger entry, so builder actions also spend credits once pricing is turned on. Until then they are recorded at 0 charge for visibility.
  2. The signup grant is keyed by `usageKey(user)` (`usage-limits.ts:121`): one grant per normalised e-mail ever, so deleting and re-creating an account cannot farm free credits. Same rationale as the existing comment (`usage-limits.ts:105-112`).
  3. A global daily spend cap across app services in `app-services` (`APP_SERVICES_MAX_DAILY_COST_USD`), sharing the "server-wide backstop" idea of `usage-limits.ts:85-100`.
- **Hard caps:** prepaid balance (cannot go negative), app daily cap, per-user caps, global cap, provider-side caps (Anthropic workspace spend limit; Google Cloud budgets **alert** but do not cap **[unverified for Gemini API keys]**).
- **What the end user sees when the creator is out of credits:** HTTP 402 `creator_out_of_credits`. The SDK throws `AppServiceError{code}`. Generated UI must render inline (prompt rule, `env-constraints.js:19` style): "이 기능은 지금 사용할 수 없어요. 잠시 후 다시 시도해주세요." No mention of credits or billing to end users. The creator gets a dashboard banner and an e-mail at 20%, 5% and 0% balance (rate-limited), plus a per-app "paused: out of credits" state on the project page.

---

## E. Generator integration

### E.1 Client library
- Canonical source: `app-template/platform-sdk/appbuilder.ts` (outside `src/`, so neither pipeline's model can write it). The generator copies it to `<project>/src/platform/appbuilder.ts` **after** writing model files (freeform: after `freeform.js:259-264`; template and modify paths likewise). `resolveModelPath` (`scaffold.js:82`) additionally refuses `src/platform/**`. The validator checks that the file's sha256 equals the canonical one.
- Exports (all return Promises, all throw `AppServiceError {code, message, retryAfterSec}`):
  - `ai.chat({messages, instructions?, json?, maxOutputTokens?, quality?})`, `ai.chatStream(opts, onText)` → `{text, stopReason}`, `ai.vision({image, prompt})`, `ai.ocr(image)`
  - `files.pick({camera?})` (wraps `expo-image-picker` when it lands), `files.upload(asset)` → `{path}`, `files.url(path)`, `files.remove(path)`
  - `places.search(q, near?)`, `places.geocode(address)`, `places.reverse(lat,lng)`, component `PlatformMap`
  - `email.sendToMe({subject,text})`, `email.sendToOwner(...)`
  - `data.weather({lat,lng})`, `data.airQuality(...)`, `data.holidays(year)`
  - `push.enable()`, `push.sendToMe(...)`, `jobs.schedule(...)`, `jobs.list()`, `jobs.cancel(id)`
  - `isAvailableHere(feature)` → false on web for push/jobs
- It reads `process.env.EXPO_PUBLIC_APP_SERVICES_URL` and `EXPO_PUBLIC_APP_KEY`, and attaches the Supabase session from `src/lib/supabase.ts` when present. In freeform there is no `src/lib/supabase.ts` from the template, so the SDK takes an optional `getAccessToken` hook, or the generator also injects a canonical `src/platform/supabase.ts`.
- Streaming on React Native: plain RN `fetch` historically has no streaming body. `expo/fetch` provides one **[unverified for SDK 57; probe before shipping `chatStream`; fallback = non-stream]**.

### E.2 Keys and URL at build time
- `.env` written in `freeform.js:276-280` (and `generate.js:85`) gains `EXPO_PUBLIC_APP_SERVICES_URL=<APP_SERVICES_PUBLIC_URL>` and `EXPO_PUBLIC_APP_KEY=<preview key>`. The generator gets the preview key from the platform: the platform mints keys at project creation (`project-store.ts:66`) and passes the key to the child via env `APP_BUILDER_PREVIEW_APP_KEY`. The generator never touches DB A for keys.
- APK: `build-apk.js:115` stops pushing `.env` values blindly. It pushes `EXPO_PUBLIC_APP_KEY=<live key>` (minted on first APK build, passed by the platform as `APP_BUILDER_LIVE_APP_KEY`) and the services URL. The preview key never ships in an APK.
- `build-validate.js:29` already allows `EXPO_PUBLIC_*` into the bundler env, so no change is needed there.

### E.3 Prompt and capability changes
- New `generator/lib/services-manifest.js`, a single source read by `capabilities.js`, the generation prompts and app-services (`app-services` reads it as JSON via `packages/services-manifest/manifest.json`). Each entry: `id`, `enabled` (from env `APP_SERVICES_ENABLED_FEATURES`), `plain` (Korean description for discovery), `sdk` (signature lines for generation), `web: true|false`, `requiresLogin`, `costHint`.
- `capabilities.js:66-76`: delete the "no third-party APIs" and "no upload" lines when the matching feature is enabled. Generate their replacement text from the manifest (the drift principle stated at `capabilities.js:21-29`). Discovery gets an instruction to tell the creator, in plain words, that in-app AI, messages and so on use their credits, and that push works only in the installed app.
- `env-constraints.js` adds:
  - Use only `@/platform/appbuilder` for AI, files, places, e-mail, data, push. Never call any external URL with `fetch`, `XMLHttpRequest` or `WebSocket`, and never write an API key, token or secret into code.
  - Every SDK call must catch `AppServiceError` and show `err.message` inline (no `Alert`, consistent with line 19). Show a loading state while waiting.
  - For features where `isAvailableHere()` is false, render a short notice instead of the control.
  - Never pass a model name. Use `quality: 'fast'|'smart'`.
- `db-rules.js`: a column storing a file must store the SDK `path`, never a URL (signed URLs expire).

### E.4 Validator
New `generator/lib/services-check.js`, called from `validateBuild` (`build-validate.js:117`) before `tsc`. Failures go into auto-repair like compile errors.
1. `src/platform/appbuilder.ts` hash equals the canonical file.
2. Scan `src/**/*.{ts,tsx,js}` (excluding `src/platform/`) for: provider hosts (`api.anthropic.com`, `generativelanguage.googleapis.com`, `api.openai.com`, `dapi.kakao.com`, `maps.googleapis.com`, `apis.data.go.kr`, ...), key shapes (`AIza[0-9A-Za-z_-]{35}`, `sk-[A-Za-z0-9_-]{20,}`, `sk-ant-`, `KakaoAK `, `Bearer [A-Za-z0-9._-]{20,}`), `fetch(`, `XMLHttpRequest`, `new WebSocket`, `axios`, and `process.env.` names other than the three allowed. A literal `https?://` URL is allowed only for links opened with `expo-web-browser`/`Linking` (flag, don't fail).
3. After `expo export`, scan `dist/**/*.js` for the key shapes (this catches code built through string tricks). Fail closed.
4. Emit `servicesUsed: ['ai.chat', ...]` (from SDK imports) into `RESULT_JSON`, so the project page can show "이 앱은 AI 기능을 사용해요 (크레딧 차감)".

This is a best-effort static check against a non-adversarial model. It is not a security boundary (the boundary is the server, B.3). Runtime backstop in preview: tighten the preview CSP `connect-src` (`preview-origin.ts:293`) to `'self' <APP_SERVICES origin> <apps Supabase origin>`. Then a model-written direct call fails visibly in preview.

### E.5 What preview can and cannot exercise
Preview (web export, per-slug origin, preview key, real credits under a small cap): AI chat/vision/OCR, uploads (web file input through image-picker **[verify]**), place search, map (iframe), e-mail, data proxy. **Not on web:** push, scheduled push delivery (jobs can be created, but nothing is delivered to a browser), camera capture quality, device location prompts, attestation. These need the APK (around 21 min, FEATURE_GAPS section 7) until a dev-client or update channel exists.

---

## F. Provider-neutral LLM layer

### F.1 Boundaries
New package `packages/llm/` (CommonJS + `index.d.ts`), referenced as `"@appbuilder/llm": "file:../packages/llm"` from `generator/package.json` and `app-services/package.json`. The platform imports only `catalog` (for the model picker and price display), possible via `transpilePackages` or a JSON export.
```
packages/llm/
  catalog.js      model id -> {provider, label, tier, contextTokens, maxOutputTokens, price:{inPerM, cachedInPerM, outPerM, currency:'USD'},
                  caps:{sampling, structuredOutput, vision, thinkingControl:'effort'|'level'|null, refusalFallback}}
                  + purposes: {chat, generation, appAi_fast, appAi_smart} -> default model ids
  policy.js       timeouts (from gemini.js:28-31), retryable classification (gemini.js:61-65 + Anthropic typed errors/529), withRetry (gemini.js:69-80), deadline signal (gemini.js:48-53)
  usage.js        normalise provider usage -> {inputTokens, cachedInputTokens, outputTokens}; cost(modelId, usage) -> micro-USD
  errors.js       LlmError {kind: 'retryable'|'refused'|'truncated'|'auth'|'quota'|'bad_request'|'timeout', provider, raw}
  providers/gemini.js     (@google/generative-ai today; consider @google/genai for seed support, model-config.js:19-21)
  providers/anthropic.js  (@anthropic-ai/sdk)
  index.js        generate(req) / stream(req, onText)
```
Request: `{ model, purpose, system, messages:[{role:'user'|'assistant', content: string | [{type:'text'|'image', ...}]}], maxOutputTokens, output?: {type:'json', schema}, effort?: 'low'|'medium'|'high', determinism?: 'max'|'default', signal, metadata:{projectSlug, kind} }`.
Result: `{ text, json?, stopReason: 'end'|'length'|'refused', refusal?: {category}, usage, costMicroUsd, model, provider }`.
`gemini.js` and `model-config.js` become thin re-exports during migration. Then the six call sites switch to `llm.generate` and the per-script retry loops go away.

### F.2 Differences the layer hides (Claude facts from the bundled Claude API reference)
| Concern | Gemini (repo today) | Claude (current models) | Layer behaviour |
|---|---|---|---|
| Sampling | `temperature: 0, topK: 1` (`model-config.js:30,44`) | `temperature/top_p/top_k` rejected with 400 on Opus 4.7+ / Sonnet 5.5 / Haiku 5.5 (non-default) / Opus 5.5. With API version `2026-10-21`, rejected on every model | `determinism:'max'` sets them on Gemini only and omits them on Claude. The catalogue's `caps.sampling` decides. **Consequence:** the determinism principle (`model-config.js:1-21`) is weaker on Claude. Record that in ROADMAP rather than promising it. |
| Long output | `maxOutputTokens: 32768`, non-streamed (`freeform.js:234`) | SDKs require streaming for large `max_tokens` (HTTP timeouts). Use `.stream()` + `finalMessage()`. Max output 128K on current models | Generation always streams internally on Claude. Callers get one result. |
| Structured output | Text then `parseJsonResponse`; Gemini `responseMimeType`/`responseSchema` **[unverified in SDK 0.24.1]** | `output_config: {format: {type:'json_schema', ...}}`; the old `output_format` is deprecated. Not combinable with citations | `output:{type:'json',schema}` maps per provider. Falls back to text+parse where unsupported. Validates against the schema either way. |
| Refusal | `finishReason: SAFETY` / `promptFeedback.blockReason` (already classified in `platform/lib/user-errors.ts`, ROADMAP:297) | HTTP 200, `stop_reason: 'refusal'`, `stop_details.category`. Server-side `fallbacks` (beta `server-side-fallback-2026-07-01`) available on Opus 5.5 / Sonnet 5.5 / Fable 5.2 | Normalise to `stopReason:'refused'`. For generation, enable `fallbacks:"default"` on Claude. For app AI, return `refused` (422) to the app. |
| Thinking / effort | Gemini 3 thinking controls **[unverified names]** | Adaptive thinking. Opus 5.5 cannot disable thinking (400). Effort `low..max` via `output_config.effort`; default `medium` on Opus 5.5 / Haiku 5.5, `high` on Sonnet 5.5. Thinking tokens billed as output | `effort` maps per provider. Chat purpose = `low`, generation = `high` (measure). Reserve credits assuming output includes thinking. |
| Prefill | n/a | Assistant prefill returns 400 on current models | The layer refuses prefill input. |
| Roles | `model` / `systemInstruction` | `assistant` / `system` | Mapped. |
| Retries | own loop (`gemini.js:69`) | SDK retries 2× by default, 10 min default timeout | Set the SDK `maxRetries: 0` and use one policy. Add 529 (overloaded) as retryable. |

Claude catalogue entries (cached 2026-11-03, $/1M in/out): `claude-opus-5-5` 4/20, `claude-sonnet-5-5` 2/10, `claude-haiku-5-5` 0.10/0.50 (≤ 100K-token prompts), `claude-fable-5-2` 8/40. Gemini prices **[unknown; fill from Google's pricing page]**. Model names in repo: `gemini-3.1-pro-preview`, `gemini-3.1-flash-lite` (`gemini.js:25-26`).

### F.3 Model choice per project
- `platform_projects.generation_model text null`. Null = the catalogue default for `generation`. Written only by the platform route, validated against `catalog.selectable` (an env allow-list `APP_BUILDER_SELECTABLE_MODELS`), and added to the `authenticated` select grant list (`schema.sql:85-88`).
- The platform passes it to the child as env `APP_BUILDER_MODEL` (not argv). The generator re-validates against the same catalogue and fails closed.
- Discovery chat stays on the cheap `chat` purpose regardless of choice (the reason in `gemini.js:15-24` still holds).
- In-app AI: `app_service_settings.features.ai.quality` → `appAi_fast` / `appAi_smart` purposes. The creator chooses quality, not model ids. The platform remaps when models retire.
- "Automatic routing" later: a `purpose → model` function in `catalog.js`, the only place that changes.

---

## G. Migration path (each step shippable alone)

| # | Step | Files | Verify | Owner decisions / accounts / cost |
|---|---|---|---|---|
| 1 | Extract `packages/llm` with the Gemini provider only; switch 6 call sites | add `packages/llm/*`; change `generator/{analyze,freeform-analyze,freeform,generate,modify,freeform-modify}.js`, `generator/lib/gemini.js`, `model-config.js`; update `generator/scripts/session-cancel-probe.js` mock (it mocks `GoogleGenerativeAI`, line 46) | Same spec generated before and after: same files modulo known variance (`model-config.js:8-15`). Cancel probe passes. Timeout and retry still fire (abort test) | none, $0 |
| 2 | Anthropic provider + per-project model | `packages/llm/providers/anthropic.js`, `catalog.js`; migration adding `platform_projects.generation_model`; `platform/lib/generator-runs.ts` passes env; model picker in the project page | 3 freeform generations on Claude compile. JSON output parses. Refusal path is forced (mock). Streaming used when `maxOutputTokens` > 16k. No sampling params sent | Anthropic API organisation; set a workspace spend limit; choose the default generation model. Usage cost only |
| 3 | Usage and credits ledger (record only, charge 0) | migration `platform/supabase/migrations/2026-12-xx_credits.sql` (tables D); generator prints `usage` in `RESULT_JSON`; `generator-runs.ts` settles | Concurrency test: 20 parallel reserves on a small balance never go negative. Account deletion keeps the ledger by `usage_key` (like `schema.sql:93-97`) | credit unit, markup, FX policy, free grant size: **owner decisions** |
| 4 | App-services skeleton + keys + AI chat (non-stream) + SDK + validator | `app-services/` (Hono), `packages/services-manifest/`, `app-template/platform-sdk/appbuilder.ts`, `generator/lib/services-check.js`, `.env` writers (`freeform.js:276`, `generate.js:85`), `build-apk.js:115`, key minting in `platform/lib/project-store.ts`, settings UI | Probe script: missing, revoked and wrong-env key → 401. Preview key from a foreign Origin → 403. Per-user and app caps → 429 at the right count. 402 when the balance is 0. Kill switch within 60 s. Validator rejects a planted `fetch('https://api.openai.com')` and an `AIza...` literal. A generated "AI diary" app works in preview | host name + TLS for `api.<preview-domain>`; process supervisor; `APP_SERVICES_*` env. Fixed cost: none beyond the existing host **[unless a separate host is chosen]** |
| 5 | Streaming + vision/OCR; prompts and capabilities from the manifest; discovery explains credits | `capabilities.js`, `env-constraints.js`, generation prompts; SDK `chatStream` | `expo/fetch` streaming probe on Android APK and web. 3 measured generations of AI apps. Preview CSP tightened (`preview-origin.ts:293`) without breaking existing previews | none |
| 6 | Uploads | template adds `expo-image-picker`; storage bucket + policies in B; `/v1/storage/*` | Over-size object deleted after complete. Cross-user path → 403. Nightly GB sum matches the bucket | Supabase plan/egress for B **[cost unknown]** |
| 7 | Places + map | Kakao Developers app; `maps.<preview-domain>` embed page; template adds `react-native-webview` | Map renders in preview iframe and in APK WebView. Search cache hit rate. Quota alarms | Kakao app registration, terms review for platform use **[quota and terms unverified]** |
| 8 | E-mail | provider SDK in app-services; sending domain DNS | SPF/DKIM/DMARC pass. `to` can only be self or owner. Daily caps | Resend or SES account; domain **[price unknown]** |
| 9 | Public data proxy | `app-services/src/data/registry.ts`, safe-fetch agent | SSRF tests: private IP via DNS rebinding name, redirect to 169.254.169.254, oversize response, all refused | data.go.kr API applications (free) |
| 10 | Push + jobs | template adds `expo-notifications` and plugin config; FCM credentials to EAS; jobs runner | Reminder delivered on a real Android device from an APK. Job cancellation. Per-user job limit | Firebase project; iOS later needs Apple Developer Program (USD 99/yr, **[verify]**) |
| 11 | Per-app membership (B.4) and Kakao login | `/v1/auth/signup|join`, `auth-context.tsx`, `db-rules.js` members shape | A user of app A cannot obtain app B membership claims. E-mail confirmation still required | Kakao Biz app if e-mail scope is needed; custom SMTP for B |
| 12 | Payments test mode | separate design | none yet | PG contract, legal |

Steps 1 to 3 change nothing a creator sees except the model choice (step 2). Step 4 is the first creator-visible service.

---

## H. Risks and open questions (ranked)

1. **The creator's bill is drainable by anyone who reads the bundle.** This is accepted by design and bounded only by caps and prepaid balance. Defaults must be conservative, and creators must see per-app spend live. Attestation is the real fix and is not in v1.
2. **Legal and terms exposure of reselling provider APIs and sending on behalf of creators.** Kakao API platform use, the LLM providers' terms for end-user-facing resale, the platform as e-mail sender (Korean anti-spam law on advertising messages), personal data of end users sent to overseas LLM providers (PIPA cross-border transfer notice; creators' privacy policies). **Needs legal review before public launch** (not researched).
3. **Shared auth pool.** Sybil accounts defeat per-user caps once SMTP is cheap, and no "my users" concept exists until B.4. Fixing the B pool's SMTP (needed anyway) and B.4 should be scheduled together.
4. **Template-wide native packages and permissions** (`expo-image-picker`, `react-native-webview`, `expo-notifications`, later location) land in every app, because packages are global (`capabilities.js:51-53`). That means more permissions declared in every APK's Play listing, and `app.json` plugin config that the generator cannot vary per app yet (FEATURE_GAPS section 1 row 26). Each addition needs an APK regression build.
5. **One developer operating an always-on, internet-facing service** with money attached: monitoring, alerting on spend and on-call. The in-memory rate limiter is correct only with one instance. Add Redis or Postgres-only counters before scaling out.
6. **Determinism regression on Claude** (sampling params rejected) and quality differences per model. The generation success rate needs re-measuring per model before offering a choice.
7. **Streaming on React Native** (`expo/fetch`) unverified for SDK 57. The fallback is non-streaming.
8. **Key rotation requires an APK rebuild** (no OTA). A revoked live key breaks installed apps until reinstall.
9. **Provider quotas** (Kakao, data.go.kr) are per platform account, shared by all apps. One popular app can starve the others, so per-app shares are needed.
10. **The validator is heuristic.** A creator can instruct the model to obfuscate. That is acceptable because the server is the boundary, but say so in docs.

Open questions for the owner: credit unit, markup, FX and free grant size. Whether no-login apps may use paid services (and at what anonymous cap). Separate host for app-services or the same machine. E-mail provider. Default in-app AI model tier. Whether preview usage is charged or platform-subsidised.

## Not verified
Gemini API details and prices; Supabase JWKS/asymmetric keys, admin-created-user confirmation, signed-upload size enforcement, custom DB roles via pooler; `expo/fetch` streaming, `expo-image-picker` web, `react-native-webview` web fallback on SDK 57; Kakao quotas, terms and static map; FCM multi-package; e-mail, SMS, STT/TTS and image-generation provider prices; Supabase B plan costs; Apple fee. Claude facts are from the bundled reference cached 2026-11-03, not a live fetch.
