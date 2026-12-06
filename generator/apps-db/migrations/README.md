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
