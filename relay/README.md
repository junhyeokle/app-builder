# Relay (one service for the whole platform)

A shared-data app never holds a session of the shared apps project (B). Every
account action goes through the relay, which talks to B's auth server
(GoTrue) itself. The app only ever gets two things:

- a **handle**: AES-256-GCM sealed `{app, sub, GoTrue refresh token}`, keyed
  from `APPS_JWT_SECRET`. It opens only in the relay and only for the app it was
  issued to. This keeps Cloud Run stateless: no table, nothing on disk.
- a 10-minute **app token** `{role: app_builder_member, sub, app}`. It reaches
  only shared-data apps' tables, behind the wall on the `app` claim. It holds no
  privilege on the older private-per-user apps' tables.

Endpoints (all POST, body includes `app` and `credential`):

- `/v1/auth/signup {email, password}`: signs up through GoTrue. With e-mail
  confirmation on, the answer is `needsConfirmation`, and the confirmation link
  goes wherever B sends it today.
- `/v1/auth/signin {email, password}`, `/v1/auth/signout {handle}`
- `/v1/session/refresh {handle, join?, proof?}`: rotates the GoTrue session and
  returns a new handle plus the app token. `join` enrols the user through
  `public.app_builder_enrol`, called as `app_builder_member` with the verified
  user and app as claims.
- `/v1/owner/claim {handle, code}`: the creator's owner code. It is an HMAC of
  app and day, valid today and tomorrow. It grants `owner`
  (`app_builder.admin_grant_role`, max 1) and makes the account the app's
  creator (`app_builder.admin_set_creator`).
- `GET /healthz`

No endpoint accepts a raw B access token from a client. A session whose access
token is relay-issued, or has no `session_id`, is refused.

**One e-mail = one shared-data app (product limitation, re-review N1).** B has
one login pool, and a password is typed into screens that the app's creator
controls. So every account is bound to the app it was created in
(`app_builder.accounts`, written by the relay at sign-up). Sign-in, refresh,
enrolment and the owner claim are refused for any other app with the same
answer as a wrong password (`bad_login`). Accounts of the older private apps
(no binding) are refused the same way. Signing up for a second app with the
same address gives `email_unavailable` ("이 이메일로는 가입할 수 없어요. 다른
이메일을 써 주세요"), or, with B's e-mail confirmation on, the usual "확인 메일을
보냈어요" with no mail sent, which is B's own non-enumerating answer. The proper
next step is per-app accounts: the relay creates one auth identity per app and
sends the confirmation mail itself.

**Residual risk.** A malicious app can still phish a password that the user types
into it. All apps share one login pool on B, so a password typed into app X also
works for app Y through the relay. The fix for that is per-app accounts, which
is the next step. Within that limit, an app's code can no longer take a user's
general session to another app: it never has one.

`core.js` holds all of the logic. There are three entry points:

- `server.js`: this service.
- `generator/scripts/relay-admin.js`: spawned by the platform route
  `platform/app/api/relay/v1/...` on the laptop.
- `generator/lib/shared-data/local-stack.js`: the local stand-in.

Generated apps reach the relay at `RELAY_BASE_URL`. That is one setting, read
by the generator and written into every shared-data app's `.env` as
`EXPO_PUBLIC_RELAY_URL`. When it is unset, apps use
`<PLATFORM_ORIGIN or http://localhost:3000>/api/relay`. Moving the relay from
the laptop to the cloud means changing only this setting and regenerating or
rebuilding the apps.

## Environment

| name | what |
|---|---|
| `PORT` | set by Cloud Run (default 8787) |
| `APPS_DATABASE_URL` | B, admin connection (as `generator/.env`) |
| `APPS_SUPABASE_URL`, `APPS_SUPABASE_ANON_KEY` | B's API URL and public anon key |
| `APPS_JWT_SECRET` | B's JWT secret (Project Settings -> API -> JWT secret, legacy HS256) |
| `RELAY_ALLOWED_ORIGINS` | comma-separated preview origins for CORS (requests with no Origin, i.e. native apps, are always allowed) |
| `RELAY_TRUSTED_PROXY_HOPS` | proxies that append to X-Forwarded-For (Cloud Run: 1, the default). The client address is that entry from the end, never the client-supplied first one |

Why the database URL: the relay checks the app credential, reads and writes the
roster (`app_builder_enrol` as `app_builder_member`), grants the owner role and
sets the creator. A least-privilege login role works if it is a member of
`app_builder_member` (SET) and has EXECUTE on `app_builder.check_app_credential`,
`admin_grant_role` and `admin_set_creator`, plus SELECT on
`app_builder_app_users` and `app_builder_app_roles`. That is not built tonight:
the relay uses B's `postgres` connection, like the generator.

The service is stateless and writes nothing to disk. It logs only the route and
an outcome code, never a token, handle, password or secret. Rate limits are kept in memory per
instance: 30 requests per minute per client address, 10 sign-ins or sign-ups per minute per e-mail, and 20 per minute per verified account.
B's own enrolment throttles apply on top of these.

## Hosted setting the owner must change (re-review N2)

Every GoTrue call (sign-up, sign-in, refresh, logout) now comes from the relay's
address, so B's per-IP auth limits would count all users of all shared-data
apps as one client. Change them in **Supabase dashboard → project B →
Authentication → Rate Limits**:

- Token refreshes (per 5 min per IP): 1800 → **18000**. Each signed-in user
  refreshes about every 10 minutes through the relay.
- Sign-ups and sign-ins (per 5 min per IP): 30 → **600**. The relay itself
  limits failures to 10 per 15 minutes per e-mail and client address.
- Verifications (OTP / magic links): leave unchanged (not used).
- Emails sent per hour: unchanged (B's SMTP limit; confirmation mails still
  come from B).

Re-check these after the first day of real use. If B's plan does not allow
the values, the relay must be given its own GoTrue rate-limit exemption
(not possible on hosted Supabase today). The alternative is to stay below the
limits by lengthening the app-token TTL.

## Run locally

```sh
cd relay && npm ci && APPS_DATABASE_URL=... APPS_SUPABASE_URL=... APPS_SUPABASE_ANON_KEY=... APPS_JWT_SECRET=... node server.js
# or
docker build -t app-builder-relay . && docker run --rm -p 127.0.0.1:8787:8080 -e PORT=8080 --env-file relay.env app-builder-relay
```

## Deploy to Cloud Run (not done; commands for the owner)

```sh
PROJECT=<gcp-project-id>; REGION=asia-northeast3
gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com --project $PROJECT
# secrets (values typed or piped in, never on the command line history)
printf %s "$APPS_DATABASE_URL" | gcloud secrets create apps-database-url --data-file=- --project $PROJECT
printf %s "$APPS_JWT_SECRET"   | gcloud secrets create apps-jwt-secret   --data-file=- --project $PROJECT
SA=$(gcloud projects describe $PROJECT --format='value(projectNumber)')-compute@developer.gserviceaccount.com
for s in apps-database-url apps-jwt-secret; do gcloud secrets add-iam-policy-binding $s --member serviceAccount:$SA --role roles/secretmanager.secretAccessor --project $PROJECT; done
gcloud run deploy app-builder-relay --source relay --region $REGION --project $PROJECT \
  --allow-unauthenticated --min-instances 0 --max-instances 3 --concurrency 40 --memory 256Mi \
  --set-env-vars APPS_SUPABASE_URL=<B url>,APPS_SUPABASE_ANON_KEY=<B anon key>,RELAY_ALLOWED_ORIGINS=<preview origins> \
  --set-secrets APPS_DATABASE_URL=apps-database-url:latest,APPS_JWT_SECRET=apps-jwt-secret:latest
# then: RELAY_BASE_URL=<the service URL> in generator/.env, and regenerate / rebuild the apps
```

The runtime service account needs `roles/secretmanager.secretAccessor` on both
secrets. On Cloud Run, use B's pooler URL (port 6543, transaction mode) for
`APPS_DATABASE_URL`. The relay uses only `set_config(..., true)` inside its own
transactions, which is safe in transaction mode.
