// Guard for the schema SQL the model writes.
//
// Both generation pipelines take `schemaSql` straight from the model and run
// it with APPS_DATABASE_URL, which is a privileged connection that bypasses
// RLS - and node-postgres' query() happily runs multiple statements. So a
// model that hallucinates (or is steered by a crafted app description) into
// emitting "drop table platform_projects;" had that executed verbatim. That
// is the largest data-loss path in the system.
//
// This is an ALLOW-list of statement shapes, not a deny-list of scary words,
// because legitimate generated SQL is full of scary words: every table has
// "on delete cascade" and every RLS policy set includes "for delete". A
// substring deny-list would reject all of it. Instead each statement must
// match one of the shapes the generators actually produce, and must target a
// table belonging to this project.

const ALLOWED = [
  // create table [if not exists] [public.]<project table> ( ... )
  { name: 'create table', re: /^create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\s*\.\s*)?("?)([a-z0-9_]+)\1\s*\(/i, tableGroup: 2 },
  // alter table [public.]<project table> enable row level security
  { name: 'alter table ... enable rls', re: /^alter\s+table\s+(?:public\s*\.\s*)?("?)([a-z0-9_]+)\1\s+enable\s+row\s+level\s+security\s*$/i, tableGroup: 2 },
  // alter table [public.]<project table> add column ...
  { name: 'alter table ... add column', re: /^alter\s+table\s+(?:public\s*\.\s*)?("?)([a-z0-9_]+)\1\s+add\s+column\s+/i, tableGroup: 2 },
  // create policy "..." on [public.]<project table> for ...
  { name: 'create policy', re: /^create\s+policy\s+(?:"[^"]*"|'[^']*'|[a-z0-9_]+)\s+on\s+(?:public\s*\.\s*)?("?)([a-z0-9_]+)\1\s+for\s+/i, tableGroup: 2 },
  // create [unique] index [if not exists] [name] on [public.]<project table> ( ... )
  { name: 'create index', re: /^create\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?(?:(?:"[^"]*"|[a-z0-9_]+)\s+)?on\s+(?:public\s*\.\s*)?("?)([a-z0-9_]+)\1\s*(?:using\s+[a-z0-9_]+\s*)?\(/i, tableGroup: 2 },
];

// Split on semicolons that are NOT inside a string/identifier literal or a
// comment. Naive splitting breaks on a policy name or default value that
// happens to contain a semicolon, and getting that wrong is how a guard ends
// up validating a different statement than the one that runs.
function splitStatements(sql) {
  const statements = [];
  let current = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      current += ch;
      i++;
      while (i < sql.length) {
        if (sql[i] === quote && sql[i + 1] === quote) { current += quote + quote; i += 2; continue; }
        if (sql[i] === quote) { current += quote; i++; break; }
        current += sql[i];
        i++;
      }
      continue;
    }
    if (ch === '$') {
      // Dollar-quoting ($$ ... $$ / $tag$ ... $tag$) is how a function body or
      // DO block smuggles arbitrary code past a statement splitter. Nothing
      // the generators legitimately emit uses it, so refuse outright rather
      // than try to parse it.
      throw new Error('Generated SQL rejected: dollar-quoted block ($$) is not allowed.');
    }
    if (ch === ';') { statements.push(current); current = ''; i++; continue; }
    current += ch;
    i++;
  }
  statements.push(current);
  return statements.map((s) => s.trim()).filter((s) => s.length > 0);
}

// Throws on anything not recognised. tablePrefix is the project's prefix
// WITHOUT the trailing "__" (e.g. "proj_abc123").
//
// Returns the number of statements, which may legitimately be ZERO: an empty
// schema is the correct answer for an app that needs no database at all -
// a single-player game, or a notepad that stores everything on the device.
// Rejecting empty here (which it did at first) contradicted the whole point
// of letting freeform decide an app needs no backend, and failed generation
// for exactly the simple apps it was supposed to make easy.
function assertSafeGeneratedSql(sql, tablePrefix) {
  if (sql === null || sql === undefined) return 0;
  if (typeof sql !== 'string') {
    throw new Error(`Generated SQL rejected: expected a string, got ${typeof sql}.`);
  }
  const required = `${tablePrefix}__`;
  const statements = splitStatements(sql);

  // Tracked so a table cannot be created without being secured. Enforced in
  // code and not left to the prompt, because the prompt got this wrong once
  // already and the result was a world-readable table.
  const created = new Set();
  const rlsEnabled = new Set();
  const policied = new Set();

  for (const stmt of statements) {
    const flat = stmt.replace(/\s+/g, ' ').trim();
    const match = ALLOWED.map((a) => ({ a, m: flat.match(a.re) })).find((x) => x.m);
    if (!match) {
      throw new Error(
        `Generated SQL rejected: statement is not an allowed shape ` +
          `(only create table / alter table ... enable row level security / ` +
          `alter table ... add column / create policy / create index): ` +
          `"${flat.slice(0, 120)}"`
      );
    }
    const table = match.m[match.a.tableGroup].toLowerCase();
    if (!table.startsWith(required)) {
      throw new Error(
        `Generated SQL rejected: "${match.a.name}" targets "${table}", which is not ` +
          `prefixed with "${required}" - a generated app may only touch its own tables.`
      );
    }
    if (match.a.name === 'create table') created.add(table);
    if (match.a.name === 'alter table ... enable rls') rlsEnabled.add(table);
    if (match.a.name === 'create policy') policied.add(table);
  }

  // Every generated app shares one database AND one public anon key, so a
  // table without RLS is readable and writable by every other generated app
  // and by anyone who pulls that key out of an app bundle. The prefix only
  // avoids name collisions - RLS is the only access boundary there is. See
  // lib/db-rules.js.
  for (const table of created) {
    if (!rlsEnabled.has(table)) {
      throw new Error(
        `Generated SQL rejected: table "${table}" is created without ` +
          `"alter table ... enable row level security". Every generated app shares ` +
          `one database and one public anon key, so a table without RLS is readable ` +
          `and writable by every other app.`
      );
    }
    if (!policied.has(table)) {
      throw new Error(
        `Generated SQL rejected: table "${table}" has row level security enabled but ` +
          `no policies, which denies all access through the anon key and makes the ` +
          `table useless. Add policies (scoped to auth.uid() = user_id for per-user data).`
      );
    }
  }

  return statements.length;
}

// Postgres has no "create policy if not exists", so re-running a generated
// schema against a project whose tables already exist fails on the first
// policy with 42710 (duplicate_object) - which made regenerating an existing
// project impossible, and regeneration is exactly what retry-after-failure
// needs to do. "create table if not exists" was already idempotent; this
// makes the rest of it so, by applying statements one at a time and treating
// "it already exists" as success.
//
// Only these two codes are tolerated, and only because both mean the desired
// end state is already in place:
//   42710 duplicate_object    - policy/index of that name exists
//   42P07 duplicate_table     - relation exists
// Anything else still throws.
const IDEMPOTENT_ERROR_CODES = new Set(['42710', '42P07']);

async function applyStatementsIdempotently(client, sql) {
  const statements = splitStatements(sql);
  let applied = 0;
  let skipped = 0;
  for (const stmt of statements) {
    try {
      await client.query(stmt);
      applied++;
    } catch (err) {
      if (IDEMPOTENT_ERROR_CODES.has(err.code)) {
        skipped++;
        continue;
      }
      throw err;
    }
  }
  return { applied, skipped };
}

module.exports = { assertSafeGeneratedSql, splitStatements, applyStatementsIdempotently };
