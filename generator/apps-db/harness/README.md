# App-wall test harness (local only)

A throwaway `postgres:17-alpine` container with a stand-in for the parts of the
generated-apps Supabase database that the app wall depends on. Used by
`generator/scripts/app-wall-probe.js`. Nothing here reads `.env` or touches a
real database.

- `harness.js` starts the container (`--pull never`, name `zz-wall-<random>`,
  port bound to `127.0.0.1` only, random passwords), loads the stand-in as the
  real superuser, and removes the container on `stop()` and on process exit.
- `supabase-standin.sql` creates the roles and objects, as stage 0 measured
  them on the real project (2026-12-06):

| Stand-in | As on the real project |
|---|---|
| `postgres`: login, CREATEROLE, BYPASSRLS, **not superuser**, owns the database, member of anon/authenticated/service_role | measured (stage 0) |
| `supabase_admin` is the real superuser, used only to build the stand-in | Supabase's superuser |
| `anon`, `authenticated`, `service_role` (BYPASSRLS), `authenticator` (login, NOINHERIT, member of the three, `statement_timeout = lock_timeout = 8s`) | measured |
| schema `auth` owned by `supabase_auth_admin`; `postgres` has USAGE **without grant option** (so granting it on is a silent no-op) | measured |
| `auth.users` (with `email_confirmed_at`, `is_anonymous`), `auth.uid()/role()/email()/jwt()` with Supabase's definitions (read `request.jwt.claims`, no `search_path`) | Supabase's definitions |
| default privileges: what `postgres` creates in `public` is granted to anon/authenticated/service_role; what an app role creates gets nothing | measured (stage 0: API answered 401) |
| `extensions` schema with pgcrypto and uuid-ossp | Supabase installs these there |
| publication `supabase_realtime`, owned by the superuser | measured (app role: "must be owner") |
| `supautils_sim.create_extension(name, schema)`: SECURITY DEFINER owned by the superuser, executable by PUBLIC | **simulation** of supautils' privileged CREATE EXTENSION (stage 0: an app role's `create extension dblink` succeeded) |

## PostgREST emulation

`harness.request(client, claims, fn)` runs `fn` in one transaction on an
`authenticator` connection after
`set_config('role', 'anon'|'authenticated', true)` and
`set_config('request.jwt.claims', <claims>, true)`.
`harness.rpc(client, claims, 'schema.fn', args)` refuses schemas other than
`public` and `graphql_public` with `PGRST106`, like PostgREST's exposed-schema
list.

## What the stand-in cannot reproduce

- **supautils.** No privileged-extension path, no reserved-role checks, no
  `supautils.privileged_extensions` setting. The simulated helper rolls back
  with the build transaction because it is ordinary Postgres; whether the real
  supautils path does the same is **unverified** (design A-5 1-e, F-1 0b).
  Whether event triggers fire on the supautils path is also unverified (the
  migration does not use event triggers).
- **The pooler (Supavisor).** Login as `app_<prefix>.<project-ref>` on ports
  5432/6543, connection limits per role, transaction-mode behaviour. The
  harness connects directly.
- **PostgREST itself.** No HTTP, no JWT verification, no schema cache, no
  `db-pre-request`, no GraphQL. Requests are simulated at the SQL level as
  above; the exact `set_config` sequence PostgREST uses was not copied from its
  source.
- **GoTrue.** Users are inserted into `auth.users` directly; no sign-up,
  anonymous sign-in or rate limits.
- **Supabase's exact grants** on `auth.users` to `postgres` (assumed:
  SELECT and REFERENCES, no grant option) and whether `postgres` has
  CREATEDB/REPLICATION (assumed: no). The migration does not depend on them
  beyond `references auth.users`.
- **Realtime, Storage, Vault, pg_graphql, pg_net, pg_cron.** Not installed.
- Version: the container runs PostgreSQL 17.12; stage 0 measured 17.11.

## A second database (dedicated target)

`env.openDatabase(name)` in `generator/lib/data-spec/test-env.js` creates another
database in the same container, loads the per-database part of the stand-in and
`apps-db/dedicated/base.sql`, and returns connections to it. It stands for an app's
own Supabase project after hand-over: no platform migration, no registry, no
wall. Roles are cluster-wide here, as in PostgreSQL, so an app owner role that
exists in both databases is dropped only after its objects are gone from both.
