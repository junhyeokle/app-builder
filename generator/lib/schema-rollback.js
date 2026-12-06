// Generation applies the schema BEFORE build validation (freeform.js,
// generate.js), so a generation that then fails used to leave its tables
// behind (ISS-0007). Stop-gap until schema application moves after
// validation: record which tables did not exist before the run, and on a
// failed GENERATION drop exactly those.
//
// Never used by the modify flows - there the tables hold the user's data.
const { Client } = require('pg');
const { createdTableNames, limitModelSqlTime } = require('./sql-guard');

/**
 * The tables this schema would create that do not exist yet. Call on the
 * apply connection right before applying.
 */
async function tablesNotYetCreated(client, sql) {
  const names = createdTableNames(sql);
  if (names.length === 0) return [];
  const { rows } = await client.query(
    "select table_name from information_schema.tables where table_schema = 'public' and table_name = any($1)",
    [names]
  );
  const existing = new Set(rows.map((r) => r.table_name));
  return names.filter((name) => !existing.has(name));
}

/**
 * Drop tables a failed run created. Only names under this project's prefix
 * are touched. Never throws: the generation's own failure is what gets
 * reported, so a drop failure is only logged.
 */
async function dropTablesCreatedByRun(connectionString, tables, tablePrefix) {
  const required = `${tablePrefix}__`;
  const own = tables.filter((t) => /^[a-z0-9_]+$/.test(t) && t.startsWith(required));
  if (own.length === 0) return;
  let client;
  try {
    client = new Client({ connectionString });
    await client.connect();
    // Same lock/statement timeouts as the apply, so a drop queued behind
    // another transaction cannot outlast the platform's SIGKILL grace.
    await limitModelSqlTime(client);
    // Reverse creation order, so a table goes before one it references. No
    // CASCADE: if anything else depends on a table now, its drop fails and is
    // logged rather than taking the dependent object with it.
    for (const table of [...own].reverse()) {
      try {
        await client.query(`drop table if exists public."${table}"`);
        console.error(`  dropped table ${table} (created by this failed generation)`);
      } catch (err) {
        console.error(`  could not drop table ${table}: ${err.message}`);
      }
    }
  } catch (err) {
    console.error(`  could not drop the tables this failed generation created: ${err.message}`);
  } finally {
    await client?.end().catch(() => {});
  }
}

module.exports = { tablesNotYetCreated, dropTablesCreatedByRun };
