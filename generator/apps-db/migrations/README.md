# Apps-database migrations

Migrations for the **generated-apps database** (the one Supabase project that
every generated app shares, with one public anon key) - not the platform
database, whose migrations live in `platform/supabase/migrations/`.

Nothing here is applied automatically. The owner applies each file by hand,
in filename (date) order, after review. Each `.sql` file states at the top
whether it has been applied, and carries its own rollback statements in a
comment. A `.notes.md` next to a migration holds its threat table, the
assumptions that could not be checked without a database, and a manual test
script to run after applying.

Objects created here use the `app_builder_` name prefix. Model-written SQL
(checked by `generator/lib/sql-guard.js`) can only target tables named
`<project prefix>__...`, so it cannot reach these names; see the notes file
for exactly what the guard does and does not reserve.

## 2026-12-07_app_data_v2.sql (DRAFT, never applied)

Supersedes `2026-12-06_app_wall.sql` (the draft the security review broke);
never apply both, the new file refuses to run when the old one is present.
Platform part of the typed app-data design (`docs/research/data-spec-design.md`
B-1, F): claims-based identity, app-scoped wall, roster/roles/join methods,
TEMP revoked, `verify_app`/`teardown_app` by name. Compiled apps come from
`generator/lib/data-spec/`. Probes: `generator/scripts/app-data-regression.js`
and `generator/scripts/data-spec-probe.js` (both need Docker).

Security-review fixes (S1-S8) in the same draft: ownership of an app's objects
is decided by exact name equality (`app_builder.owns_name`, no LIKE anywhere),
the creator has a reserved seat outside the cap and receives the `firstMember`
roles at provisioning, every roster function takes the app from the verified
token claim, enrolment refuses anonymous accounts, a valid proof never spends
the failure budget, and the platform scripts are bound to the provisioned
project (`assert_project`). The `provision_app`, `configure_app`,
`set_expected`, `set_rules` and `teardown_app` signatures changed accordingly.

M2 additions in the same draft: removal is a ban (`app_builder.bans`,
`app_builder_forgive`, `app_builder_members`; leaving is not a ban), enrolment
needs a confirmed address, an app that anybody may join takes at most
`join_rate` (default 10) new members per hour, `assert_function` (the
in-script half of the action check), views allowed by `verify_app` (derived
values: security_invoker, SELECT for authenticated only) and a view definition
in the content snapshot, `owns_name` also checks the part after `__` against
the same grammar as the JavaScript (`lib/data-spec/names.js`). Real-project
checks still open: `email_confirmed_at` is the column the confirmed-address test
reads (phone sign-ups confirm another column), and security_invoker views need
PostgreSQL 15+ (the project runs 17).

`apps-db/dedicated/base.sql` is not part of this migration: it is the small
base (six `app_builder.*` functions and one role table) that a dedicated app
project gets before a compiled script with `target: "dedicated"` is applied.
