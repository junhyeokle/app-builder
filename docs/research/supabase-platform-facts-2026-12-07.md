# Supabase as creator-owned backend for a third-party app builder (verified 2026-12-07)

> **기록 문서 (2026-12-11 표시)** — 2026-12-07에 확인한 Supabase 사실이다. 그 뒤 바뀌었는지는 확인 안 됨.

Sources: official supabase.com / github.com pages fetched directly. DOC = https://supabase.com/docs/guides

## 1. Third-party connection (OAuth apps)
- Official OAuth path exists: "manage users' organizations and projects on their behalf." Returns "an access and refresh token." (DOC/integrations/build-a-supabase-oauth-integration)
- Flow: authorize at https://api.supabase.com/v1/oauth/authorize (PKCE recommended); exchange code at POST https://api.supabase.com/v1/oauth/token (same endpoint refreshes). organization_slug / project_ref preselect on consent screen. Revoked access => refresh fails.
- Registration: "your organization's settings... OAuth Apps tab... Publish OAuth app." No approval, cost or eligibility rules stated for the basic app.
- Scopes (DOC/.../oauth-scopes): read/write per area: Auth config, Database ("Create a SQL query"), Edge Functions, Projects ("Create a project"), Secrets ("Retrieve a project's API keys"), Storage (read: "Retrieve a project's storage buckets"). Organizations write is "N/A". "Existing OAuth app users will need to re-authorize" after a scope change.
- Scoped access (DOC/.../scoped-access): "Scoped access is in private beta." Needs support ticket. Without it, "an Owner or Administrator authorizes your app for the whole organization."
- Trusted Partner database token access (DOC/.../database-token-access-for-trusted-partners): connecting without the DB password is "in private alpha and open only to partners Supabase approves."
- Otherwise: "you cannot retrieve the database password via the management API." Plain OAuth apps can still run SQL via POST /v1/projects/{ref}/database/query and /database/migrations.
- Token lifetime: "Tokens generated via OAuth2 are short-lived." No number stated. (https://supabase.com/docs/markdown/reference/api.md)
- Claim flow (DOC/integrations/supabase-for-platforms): GET /v1/oauth/authorize/project-claim. "claim the project that currently lives in your org." User is sent to Supabase UI to "Create a new Supabase account or sign in to an existing one", picks/creates an organisation, reviews scopes, confirms transfer. Platform keeps access "through an OAuth integration."
- Stripe Projects page: "confirming creates a new Supabase organization on your behalf" (Stripe-specific). (DOC/integrations/stripe-projects)

## 2. Management API (https://supabase.com/docs/markdown/reference/api.md)
- Endpoints: POST /v1/projects; GET /v1/projects/available-regions; GET /v1/projects/{ref}/health; POST /v1/projects/{ref}/pause and /restore; POST /v1/projects/{ref}/database/query and /database/migrations; GET/POST /v1/projects/{ref}/api-keys; GET/PATCH /v1/projects/{ref}/config/auth (incl. smtp_* fields); GET /v1/projects/{ref}/storage/buckets and GET/PATCH /config/storage; POST /v1/projects/{ref}/secrets; GET /v1/projects/{ref}/analytics/endpoints/logs, usage.api-counts, metrics; POST /v1/organizations.
- Rate limits: only one stated: "heavy rate-limited to allow for 10 request within 60 seconds" (webhook delivery retry). No general limit stated.
- Project creation time: not stated. Docs say poll health until "ACTIVE_HEALTHY."
- Plans/roles for the API: not stated.

## 3. Free plan lifecycle
- Count: "You are granted two free projects... across all organizations where you are an Owner or Administrator." "Paused projects do not count." (DOC/platform/billing-on-supabase)
- Auto-pause: "pauses Free Plan projects that show low activity over a 7-day period." Warning email about a week before. "a few user requests to the database each day... is enough." (DOC/platform/free-project-pausing)
- Restore: "Open the Supabase Dashboard... Click Resume project." Window "up to 1 year." API: POST /v1/projects/{ref}/restore.
- After 1 year: Studio restore no longer works; backups can be downloaded and moved to a new project; "Once a project is deleted... backups is permanently removed." (https://supabase.com/kb/troubleshooting/restore-project-after-90-days-pause)
- Keep awake: documented methods are "generate activity" or upgrade to Pro ("cannot be paused").
- Free limits (https://supabase.com/pricing): 50,000 MAU; 500 MB database; 5 GB egress; 1 GB file storage; 500,000 edge function invocations; Realtime 200 concurrent connections, 2 million messages/month; unlimited API requests.

## 4. Project transfer (DOC/platform/project-transfer, .../requirements, .../what-changes)
- Who: "You're an Owner of the source organization. An Administrator can't transfer projects." Whole-organisation role in target; "the same account in both organizations."
- Blockers: GitHub connection, project-scoped roles, overdue invoice (source Free/Pro), free-project limit, feature target lacks, usage restriction when both orgs Free.
- Preserved: "A transfer doesn't copy or move data." Ref, URL, API keys, JWT secret, connection strings, region unchanged.
- Downtime: "None" same plan, Free->Pro, Pro->Pro. Pro->Free with compute above Nano: "About a minute."
- Tokens scoped to source org "stop working"; OAuth apps "might" need re-authorisation.
- API: POST /v2/projects/{ref}/transfers/previews and /transfers; needs access token with org settings read/write. "A token with Project access can't preview or transfer a project." Not stated whether OAuth tokens can call it.

## 5. Supabase for Platforms / Platform Kit
- DOC/integrations/supabase-for-platforms is a technical guide; assumes "projects are in a Supabase organization that you own." "Supabase is commonly used as a platform by AI Builders." Covers create project, API keys, config PATCH endpoints, branches, migrations, claim flow. Scale-to-zero Nano pricing and restore points need a form: "Only select customers have access." Pricing/application terms for the program: not stated.
- Platform Kit (https://supabase.com/library/docs/platform/platform-kit): "a single dialog" for database, auth, storage, users, secrets, logs, performance. shadcn install, Next.js form, API proxy, uses "your personal access token." "Never expose your Management API token to the client." You must add per-user checks.

## 6. Self-hosting (https://supabase.com/docs/guides/self-hosting)
- Licences (GitHub API): Apache-2.0 for supabase/supabase, storage, realtime; MIT for supabase/auth; PostgreSQL licence for supabase/postgres.
- "Studio doesn't support multiple organizations or projects."
- Not available: "branching, advanced metrics beyond logs, managed backups and PITR, analytics... and the Management API."
- "Self-hosted Supabase is community-supported."

## 7. Official partner statements
- Lovable page: "Connect your own Supabase project and you keep full ownership: your account, your billing." (https://supabase.com/partners/integrations/lovable)
- Bolt page: "In the Supabase row, click Connect... Authorize Bolt, then choose an existing project or create a new one." (https://supabase.com/partners/integrations/bolt)
- Neither names OAuth/provisioning internals. Replit, v0: not found.

## Not found / unclear
- Approval, cost, eligibility for the basic OAuth app.
- OAuth token lifetime in seconds; general Management API rate limit.
- Project creation duration.
- Whether OAuth tokens can use transfer/pause/restore endpoints (no scope listed for them).
- Whether an OAuth app can create an organisation (POST /v1/organizations exists; Organizations write scope is "N/A").
- Terms/pricing of the Platforms program.
- Any supported way to keep a Free project awake other than activity.

## Conclusion
1. Lowest-friction official path: a published OAuth app, one "Connect Supabase" consent screen, then POST /v1/projects in the creator's organisation and migrations via API.
2. A user without an account signs up inside Supabase's flow; the platform cannot pre-create the account.
3. Alternative: create the project in the platform's own organisation and use the claim flow (includes account creation), but the platform pays for projects until claimed.
4. Blockers: DB password unobtainable unless Trusted Partner (private alpha), so generate and store it at creation; Free accounts get 2 active projects and 7-day auto-pause; scoped access is private beta.
5. Platform Kit-style embedded dashboard is feasible with a server-side proxy holding the OAuth token and enforcing per-user checks.
