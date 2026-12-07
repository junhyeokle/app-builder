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
