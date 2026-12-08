// Applies a compiled script the way the platform pipeline will: the script
// runs up to (not including) its COMMIT, then every compiled action is read
// back as the DATABASE stored it (pg_get_functiondef, with the script's own
// search_path = pg_catalog, pg_temp so that names print qualified) and run
// through the same allow-list validator as the model's text (design A-6,
// review S5: what the planner bound is what is judged, not what was typed).
// Only then COMMIT. A function that fails the second check takes the whole
// script back (one transaction). app_builder.assert_function (inside the
// script) is the dependency half of the same check.
const { validateDeparsedFunction } = require('./action-validator');

class ApplyError extends Error {
  constructor(message, details) { super(message); this.code = 'apply_refused'; this.details = details; }
}

async function applyCompiled(client, compiled) {
  try {
    await client.query(compiled.sqlHead);
    for (const a of compiled.actions) {
      const def = (await client.query(`select pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure($1)) d`, [a.text])).rows[0].d;
      const r = validateDeparsedFunction({ app: compiled.app, tables: compiled.tableNames, definition: def, refColumns: compiled.refColumns });
      if (!r.ok) throw new ApplyError(`action ${a.name}: the stored definition fails the allow-list (${r.errors.map((e) => e.code).join(', ')})`, { definition: def, errors: r.errors });
    }
    await client.query('commit');
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  }
}

module.exports = { applyCompiled, ApplyError };
