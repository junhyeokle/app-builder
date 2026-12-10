// App data admin CLI for the platform dashboard. The platform spawns it ONLY
// after it has checked that the signed-in user owns <slug>; this script then
// keeps every query inside that app's own tables (lib/app-data.js).
// It prints exactly one line
//   RESULT_JSON:{"ok":true, ...}                                exit 0
//   RESULT_JSON:{"ok":false,"error":"<code>","message":"..."}   exit 1 (2 for usage errors)
//
//   overview <slug>                   -> tables [{key, rows, columns, hasKey, timeline}],
//                                        users {count, list [{label, rows, lastAt}]}, days [{day, count}]
//   rows     <slug> <table> [--page=N] [--size=N]
//                                     -> columns, total, page, size, rows [{id, values, locked}]
//   impact   <slug> <table> <id>      -> exists, cascades/setsNull/blocks [{key, count}], unknown
//   delete-row <slug> <table> <id>    -> deleted (one row, in a transaction)
//   reset-owner <slug>                -> cleared: the owner seat is empty again (the owner code works again)
//   set-login <slug> <none|simple|email|id> -> login: the login method only (registry + project files), no data touched
//   remake-data <slug>                -> tables, changed, requests: this app's data made again from its spec (+ noted changes)
//   update-row <slug> <table> <id> '<json [{column, value, expect}]>'
//                                     -> updated (one row; refused if a value changed in between)
//
// <table> is the part after "<prefix>__" and is only looked up in the app's
// own table list read from the catalog. Read commands run read-only.
// Personal data: no e-mail or anything from auth.users is read; user ids
// leave as "사용자 N"; contact-looking values are masked. Database:
// APPS_DATABASE_URL. Errors never print driver messages (they can quote
// connection details): stderr gets `app-data-admin failed (<code>)`.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { Client } = require('pg');
const { assertValidSlug } = require('../lib/slug');
const A = require('../lib/app-data');
const D = require('../lib/dashboard-spec');

const CONNECT_TIMEOUT_MS = 8000;
const STATEMENT_TIMEOUT_MS = 8000;
const DAYS = 14;
const MAX_USERS_LISTED = 200;
const UNREACHABLE = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH']);

function emit(result, exitCode) {
  console.log('RESULT_JSON:' + JSON.stringify(result));
  process.exitCode = exitCode;
}

class UsageError extends Error {}

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (const arg of argv) {
    const m = arg.match(/^--([a-z-]+)=(\d{1,6})$/);
    if (m) flags[m[1]] = Number(m[2]);
    else if (arg.startsWith('--')) throw new UsageError(`unknown flag ${arg.slice(0, 20)}`);
    else positional.push(arg);
  }
  return { flags, positional };
}

async function withClient(readOnly, fn) {
  if (!process.env.APPS_DATABASE_URL) throw new A.AppDataError('config', 'APPS_DATABASE_URL is not set');
  const client = new Client({
    connectionString: process.env.APPS_DATABASE_URL,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    query_timeout: STATEMENT_TIMEOUT_MS + 2000,
    application_name: 'app-data-admin',
  });
  client.on('error', () => {});
  await client.connect();
  try {
    await client.query("set lock_timeout = '3s'");
    if (readOnly) await client.query('set default_transaction_read_only = on');
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

// ---------------------------------------------------------------- catalog

/** The app's tables with columns, key column and owner columns, from the catalog. */
async function loadApp(c, slug) {
  const prefix = A.tablePrefix(slug);
  const { rows: rels } = await c.query(
    `select c.oid::text as oid, c.relname as name
       from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and left(c.relname, length($1)) = $1`,
    [prefix]
  );
  const tables = A.appTablesOf(slug, rels.map((r) => r.name));
  const oidOf = new Map(rels.map((r) => [r.name, r.oid]));
  for (const t of tables) t.oid = oidOf.get(t.name);
  const oids = tables.map((t) => t.oid);
  if (oids.length === 0) return [];

  // One query at a time on this client (pg runs them in sequence anyway).
  const { rows: cols } = await c.query(
    `select a.attrelid::text as oid, a.attname as name, pg_catalog.format_type(a.atttypid, a.atttypmod) as type, not a.attnotnull as nullable
       from pg_catalog.pg_attribute a
      where a.attrelid = any($1::oid[]) and a.attnum > 0 and not a.attisdropped
      order by a.attrelid, a.attnum`,
    [oids]
  );
  const { rows: pks } = await c.query(
    `select i.indrelid::text as oid, a.attname as name
       from pg_catalog.pg_index i join pg_catalog.pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
      where i.indisprimary and i.indnkeyatts = 1 and i.indrelid = any($1::oid[])`,
    [oids]
  );
  const { rows: owners } = await c.query(
    `select con.conrelid::text as oid, a.attname as name
       from pg_catalog.pg_constraint con join pg_catalog.pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
      where con.contype = 'f' and con.confrelid = to_regclass('auth.users') and array_length(con.conkey, 1) = 1
        and con.conrelid = any($1::oid[])`,
    [oids]
  );
  // Single-column references from one of this app's tables to another (row ids, shown as they are).
  const { rows: refs } = await c.query(
    `select con.conrelid::text as oid, a.attname as name
       from pg_catalog.pg_constraint con join pg_catalog.pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
      where con.contype = 'f' and array_length(con.conkey, 1) = 1
        and con.conrelid = any($1::oid[]) and con.confrelid = any($1::oid[])`,
    [oids]
  );
  // Fixed value lists: CHECK (col IN (...)) constraints and enum types.
  const { rows: checks } = await c.query(
    `select con.conrelid::text as oid, a.attname as name, pg_catalog.pg_get_constraintdef(con.oid) as def
       from pg_catalog.pg_constraint con join pg_catalog.pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
      where con.contype = 'c' and array_length(con.conkey, 1) = 1 and con.conrelid = any($1::oid[])`,
    [oids]
  );
  const { rows: enums } = await c.query(
    `select a.attrelid::text as oid, a.attname as name, e.enumlabel as label
       from pg_catalog.pg_attribute a join pg_catalog.pg_enum e on e.enumtypid = a.atttypid
      where a.attrelid = any($1::oid[]) and a.attnum > 0 and not a.attisdropped
      order by a.attrelid, a.attnum, e.enumsortorder`,
    [oids]
  );
  // Tables with their own triggers enforce rules a privileged write would
  // bypass (or that refuse it): the dashboard does not change their rows.
  const { rows: triggers } = await c.query(
    `select distinct tg.tgrelid::text as oid from pg_catalog.pg_trigger tg where not tg.tgisinternal and tg.tgrelid = any($1::oid[])`,
    [oids]
  );
  for (const t of tables) {
    const raw = cols.filter((r) => r.oid === t.oid);
    const allowed = new Map();
    for (const ck of checks.filter((r) => r.oid === t.oid)) {
      const values = A.allowedFromCheck(ck.def, ck.name);
      if (values) allowed.set(ck.name, values);
    }
    for (const e of enums.filter((r) => r.oid === t.oid)) {
      if (!allowed.has(e.name)) allowed.set(e.name, []);
      if (allowed.get(e.name).length < 20) allowed.get(e.name).push(e.label);
    }
    t.ruleChecked = triggers.some((r) => r.oid === t.oid);
    const pk = pks.find((r) => r.oid === t.oid)?.name ?? null;
    const ownerColumns = new Set(owners.filter((r) => r.oid === t.oid).map((r) => r.name));
    const userId = raw.find((r) => r.name === 'user_id' && A.columnKind(r.type) === 'uuid');
    if (userId) ownerColumns.add('user_id');
    t.rawColumns = raw;
    t.pk = pk && A.columnKind(raw.find((r) => r.name === pk)?.type ?? '') !== 'other' ? pk : null;
    const refColumns = new Set(refs.filter((r) => r.oid === t.oid).map((r) => r.name));
    t.columns = A.describeColumns(raw, { pk: t.pk, ownerColumns, refColumns, tableKey: t.key, allowed });
    t.hasUserId = !!userId;
    const created = raw.find((r) => r.name === 'created_at' || r.name === 'inserted_at');
    t.created = created && A.columnKind(created.type) === 'time' ? created : null;
    const updated = raw.find((r) => r.name === 'updated_at');
    t.updated = updated && A.columnKind(updated.type) === 'time' ? updated.name : null;
    t.timeCol = t.created && /with time zone/.test(t.created.type) ? t.created.name : null;
  }
  return tables;
}

const q = A.quoteIdent;

/** Per-user rows / first / last over the app's user_id tables; labels by first appearance. */
async function loadUsers(c, tables) {
  const perUser = new Map();
  for (const t of tables.filter((x) => x.hasUserId)) {
    const first = t.created ? `min(${q(t.created.name)})` : 'null';
    const lastCols = [t.created?.name, t.updated].filter(Boolean).map(q);
    const last = lastCols.length === 0 ? 'null' : lastCols.length === 1 ? `max(${lastCols[0]})` : `max(greatest(${lastCols.join(', ')}))`;
    const { rows } = await c.query(
      `select "user_id"::text as u, count(*)::int8 as n, ${first} as first, ${last} as last
         from public.${q(t.name)} where "user_id" is not null group by 1`
    );
    for (const r of rows) {
      const cur = perUser.get(r.u) ?? { rows: 0, first: null, last: null };
      cur.rows += Number(r.n);
      const f = r.first ? new Date(r.first) : null;
      const l = r.last ? new Date(r.last) : null;
      if (f && (!cur.first || f < cur.first)) cur.first = f;
      if (l && (!cur.last || l > cur.last)) cur.last = l;
      perUser.set(r.u, cur);
    }
  }
  const ordered = [...perUser.entries()].sort(([ua, a], [ub, b]) => {
    if (a.first && b.first && a.first.getTime() !== b.first.getTime()) return a.first - b.first;
    if (!!a.first !== !!b.first) return a.first ? -1 : 1;
    return ua < ub ? -1 : 1;
  });
  const labels = new Map(ordered.map(([u], i) => [u.toLowerCase(), `사용자 ${i + 1}`]));
  return { ordered, labels };
}

/** How ids leave this process (lib/app-data.js idScrubber); keyed with a server-side secret. */
async function idsFor(c, slug, tables) {
  const { labels } = await loadUsers(c, tables);
  const secret = require('crypto').createHash('sha256').update(`app-data-ids:${process.env.APPS_DATABASE_URL}`).digest('hex');
  return A.idScrubber({ labels, slug, secret });
}

// ---------------------------------------------------------------- commands

async function overview(c, slug) {
  const tables = await loadApp(c, slug);
  const dayCounts = new Map();
  // Counts of every kind in one statement (each name from the checked list).
  const counts = new Map();
  if (tables.length > 0) {
    const { rows } = await c.query(
      tables.map((t, i) => `select ${i} as i, count(*)::int8 as n from public.${q(t.name)}`).join(' union all ')
    );
    for (const r of rows) counts.set(Number(r.i), Number(r.n));
  }
  const timed = tables.filter((t) => t.created && /with time zone/.test(t.created.type));
  if (timed.length > 0) {
    const since = `(date_trunc('day', now() at time zone 'Asia/Seoul') - interval '${DAYS - 1} days') at time zone 'Asia/Seoul'`;
    const { rows: days } = await c.query(
      `select d, sum(n)::int8 as n from (${timed
        .map(
          (t) =>
            `select to_char((${q(t.created.name)} at time zone 'Asia/Seoul')::date, 'YYYY-MM-DD') as d, count(*) as n ` +
            `from public.${q(t.name)} where ${q(t.created.name)} >= ${since} group by 1`
        )
        .join(' union all ')}) x group by d`
    );
    for (const d of days) dayCounts.set(d.d, Number(d.n));
  }
  const out = tables.map((t, i) => ({ key: t.key, rows: counts.get(i) ?? 0, columns: t.columns, hasKey: !!t.pk, timeline: timed.includes(t) }));
  const { ordered, labels } = await loadUsers(c, tables);
  const { rows: today } = await c.query(`select to_char((now() at time zone 'Asia/Seoul')::date, 'YYYY-MM-DD') as d`);
  const days = [];
  const end = new Date(`${today[0].d}T00:00:00Z`);
  for (let i = DAYS - 1; i >= 0; i--) {
    const d = new Date(end.getTime() - i * 86400000).toISOString().slice(0, 10);
    days.push({ day: d, count: dayCounts.get(d) ?? 0 });
  }
  return {
    tables: out,
    users: {
      count: ordered.length,
      list: ordered.slice(0, MAX_USERS_LISTED).map(([u, v]) => ({ label: labels.get(u), rows: v.rows, lastAt: v.last ? v.last.toISOString() : null })),
    },
    days,
    hasTimeline: out.some((t) => t.timeline),
  };
}

async function listRows(c, slug, key, flags) {
  const tables = await loadApp(c, slug);
  const t = A.resolveTable(tables, key);
  const size = Math.min(A.MAX_PAGE_SIZE, Math.max(1, flags.size ?? 20));
  const page = Math.max(0, flags.page ?? 0);
  if (page * size > 100000) throw new A.AppDataError('bad_page', 'page too far');
  const order = [t.created ? `${q(t.created.name)} desc nulls last` : null, t.pk ? `${q(t.pk)} desc` : null].filter(Boolean);
  const { rows: total } = await c.query(`select count(*)::int8 as n from public.${q(t.name)}`);
  const { rows } = await c.query(
    `select * from public.${q(t.name)}${order.length ? ` order by ${order.join(', ')}` : ''} limit $1 offset $2`,
    [size, page * size]
  );
  const ids = await idsFor(c, slug, tables);
  const pkCol = t.columns.find((col) => col.name === t.pk);
  const idVisible = pkCol && !pkCol.masked && !pkCol.secret && !pkCol.owner;
  return {
    key: t.key,
    columns: t.columns,
    total: Number(total[0].n),
    page,
    size,
    rows: rows.map((r) => {
      const values = {};
      const locked = [];
      for (const col of t.columns) {
        values[col.name] = A.outValue(r[col.name], col, ids);
        // A value shown shortened or partly hidden cannot be edited from what was shown (enforced again in updateRow).
        if (col.editable && !A.editableAsShown(col, r[col.name], ids)) locked.push(col.name);
      }
      // A key that is itself a user id is never handed out.
      const rawId = idVisible && r[t.pk] !== null ? String(r[t.pk]) : null;
      return { id: rawId !== null && ids.label(rawId) === null ? rawId : null, values, locked };
    }),
  };
}

async function impact(c, slug, key, id) {
  const tables = await loadApp(c, slug);
  const t = A.resolveTable(tables, key);
  const rowId = A.checkRowId(t.columns.find((col) => col.name === t.pk), id);
  const { rows: found } = await c.query(`select 1 from public.${q(t.name)} where ${q(t.pk)} = $1`, [rowId]);
  const result = { exists: found.length === 1, cascades: [], setsNull: [], blocks: [], unknown: false };
  if (!result.exists) return result;
  const { rows: fks } = await c.query(
    `select con.conrelid::text as oid, con.confdeltype as action, array_length(con.conkey, 1) as n,
            ca.attname as child_col, pa.attname as parent_col
       from pg_catalog.pg_constraint con
       join pg_catalog.pg_attribute ca on ca.attrelid = con.conrelid and ca.attnum = con.conkey[1]
       join pg_catalog.pg_attribute pa on pa.attrelid = con.confrelid and pa.attnum = con.confkey[1]
      where con.contype = 'f' and con.confrelid = $1::oid`,
    [t.oid]
  );
  for (const fk of fks) {
    const child = tables.find((x) => x.oid === fk.oid);
    if (!child || fk.n !== 1 || fk.parent_col !== t.pk) {
      result.unknown = true;
      continue;
    }
    const { rows } = await c.query(`select count(*)::int8 as n from public.${q(child.name)} where ${q(fk.child_col)} = $1`, [rowId]);
    const n = Number(rows[0].n);
    if (n === 0) continue;
    const entry = { key: child.key, count: n };
    if (fk.action === 'c') result.cascades.push(entry);
    else if (fk.action === 'n' || fk.action === 'd') result.setsNull.push(entry);
    else result.blocks.push(entry);
  }
  return result;
}

async function inTransaction(c, fn) {
  await c.query('begin');
  try {
    const out = await fn();
    await c.query('commit');
    return out;
  } catch (err) {
    await c.query('rollback').catch(() => {});
    throw err;
  }
}

// SEAM (multi-user apps with their own rules, generator/lib/data-spec): a
// change there must be made "as the app's owner, through the app's own
// rules" (its transition functions), not by a privileged write. Until that
// path exists every dashboard write to such a table stops here.
function refuseRuleChecked(t) {
  if (t.ruleChecked) throw new A.AppDataError('rule_checked', 'this table changes only through the app');
}

async function deleteRow(c, slug, key, id) {
  const tables = await loadApp(c, slug);
  const t = A.resolveTable(tables, key);
  refuseRuleChecked(t);
  const rowId = A.checkRowId(t.columns.find((col) => col.name === t.pk), id);
  return inTransaction(c, async () => {
    const res = await c.query(A.buildDelete(t.name, t.pk), [rowId]);
    if (res.rowCount !== 1) throw new A.AppDataError('not_found', 'row not found');
    return { deleted: 1 };
  });
}

async function updateRow(c, slug, key, id, changesText) {
  let changes;
  try {
    changes = JSON.parse(changesText);
  } catch {
    throw new UsageError('changes are not valid JSON');
  }
  if (!Array.isArray(changes) || changes.length === 0 || changes.length > 20) throw new A.AppDataError('bad_value', 'changes must be a list');
  const tables = await loadApp(c, slug);
  const t = A.resolveTable(tables, key);
  refuseRuleChecked(t);
  const rowId = A.checkRowId(t.columns.find((col) => col.name === t.pk), id);
  const seen = new Set();
  const checked = changes.map((ch) => {
    const col = t.columns.find((x) => x.name === ch?.column);
    if (!col || seen.has(col.name)) throw new A.AppDataError('not_editable', 'column cannot be edited');
    seen.add(col.name);
    const value = A.checkEditValue(col, ch.value);
    const expect = ch.expect === null ? null : A.checkEditValue(col, ch.expect);
    return { column: col.name, value, expect };
  });
  const { sql, params, idIndex } = A.buildUpdate(t.name, t.pk, checked);
  params[idIndex] = rowId;
  const ids = await idsFor(c, slug, tables);
  return inTransaction(c, async () => {
    // Server-side: every changed column must be shown to the owner exactly as
    // stored. Decided from the stored row only, so a refused column gives the
    // same answer whatever value was guessed.
    const { rows: current } = await c.query(`select * from public.${q(t.name)} where ${q(t.pk)} = $1 for update`, [rowId]);
    if (current.length !== 1) throw new A.AppDataError('changed', 'row changed or gone');
    for (const ch of checked) {
      const col = t.columns.find((x) => x.name === ch.column);
      if (!A.editableAsShown(col, current[0][col.name], ids)) throw new A.AppDataError('not_editable', 'column cannot be edited');
    }
    const res = await c.query(sql, params);
    if (res.rowCount !== 1) throw new A.AppDataError('changed', 'row changed or gone');
    return { updated: 1 };
  });
}

// ---------------------------------------------------------------- dashboard

/** The app's schema as the dashboard spec sees it (lib/dashboard-spec.js). */
function schemaOf(tables) {
  return {
    tables: tables.map((t) => ({ key: t.key, name: t.name, pk: t.pk, timeCol: t.timeCol, ruleChecked: t.ruleChecked, columns: t.columns })),
  };
}

async function schemaCommand(c, slug) {
  const s = schemaOf(await loadApp(c, slug));
  return { schema: { tables: s.tables.map(({ name: _n, ...rest }) => (void _n, rest)) }, fallback: D.fallbackSpec(s) };
}

/** Every section's numbers / rows for a spec (validated again here). */
async function widgets(c, slug, specText) {
  let raw;
  try {
    raw = JSON.parse(specText);
  } catch {
    throw new UsageError('spec is not valid JSON');
  }
  const tables = await loadApp(c, slug);
  const schema = schemaOf(tables);
  const { spec } = D.validateSpec(raw, schema);
  if (!spec) return { sections: [] };
  const ids = await idsFor(c, slug, tables);
  const { ordered } = await loadUsers(c, tables);
  const { rows: today } = await c.query(`select to_char((now() at time zone 'Asia/Seoul')::date, 'YYYY-MM-DD') as d`);
  const out = [];
  for (const w of spec.sections) {
    try {
      if (w.type === 'people') {
        out.push({
          id: w.id,
          count: ordered.length,
          users: ordered.slice(0, 10).map(([u, v]) => ({ label: ids.label(u) ?? '다른 사용자', rows: v.rows, lastAt: v.last ? v.last.toISOString() : null })),
        });
        continue;
      }
      const t = tables.find((x) => x.key === w.table);
      const query = D.buildWidgetQuery(w, t);
      const { rows } = await c.query(query.sql, query.params);
      const colOf = (name) => t.columns.find((x) => x.name === name);
      if (w.type === 'stat') {
        out.push({ id: w.id, value: rows[0].v === null ? (w.agg === 'avg' ? null : 0) : Number(rows[0].v) });
      } else if (w.type === 'trend') {
        const byDay = new Map(rows.map((r) => [r.d, Number(r.v)]));
        const end = new Date(`${today[0].d}T00:00:00Z`).getTime();
        const days = [];
        for (let i = w.days - 1; i >= 0; i--) {
          const d = new Date(end - i * 86400000).toISOString().slice(0, 10);
          days.push({ day: d, value: byDay.get(d) ?? 0 });
        }
        out.push({ id: w.id, days });
      } else if (w.type === 'breakdown') {
        const col = colOf(w.column);
        out.push({
          id: w.id,
          items: rows.slice(0, w.top).map((r) => ({ value: r.k, label: A.outValue(r.k, col, ids), count: Number(r.n) })),
          more: rows.length > w.top,
        });
      } else {
        const { rows: total } = await c.query(query.countSql, query.params);
        const pkCol = colOf(t.pk);
        const idVisible = pkCol && !pkCol.masked && !pkCol.secret && !pkCol.owner;
        const shownCols = w.type === 'action' ? [...w.columns, w.column] : w.columns;
        out.push({
          id: w.id,
          total: Number(total[0].n),
          ...(w.type === 'action'
            ? { readOnly: t.ruleChecked, choices: colOf(w.column).type === 'boolean' ? [true, false] : colOf(w.column).allowed }
            : {}),
          rows: rows.map((r) => {
            const rawId = idVisible && r[t.pk] !== null ? String(r[t.pk]) : null;
            const values = {};
            for (const name of shownCols) values[name] = A.outValue(r[name], colOf(name), ids);
            return { id: rawId !== null && ids.label(rawId) === null ? rawId : null, values };
          }),
        });
      }
    } catch (err) {
      if (err && err.code && !(err instanceof A.AppDataError)) console.error(`app-data-admin widget failed (${err.code})`);
      out.push({ id: w.id, error: true });
    }
  }
  return { spec, sections: out };
}

// ---------------------------------------------------------------- shared-data apps

/**
 * Whether this is a multi-user (shared-data) app and, read-only, its roles,
 * member counts and whether the owner seat is taken - from the registry the
 * shared-data migration creates (public.app_builder_*, app_builder.role_defs).
 * Without that migration, or for an app it does not list: { shared: false }.
 * No user id, e-mail or name leaves; only counts.
 */
async function members(c, slug) {
  const prefix = A.tablePrefix(slug).slice(0, -2);
  const { rows: present } = await c.query(
    `select to_regclass('public.app_builder_apps') is not null as apps, to_regclass('public.app_builder_app_users') is not null as users,
            to_regclass('public.app_builder_app_roles') is not null as roles, to_regclass('app_builder.role_defs') is not null as defs`
  );
  const has = present[0];
  if (!has.apps) return { shared: false };
  const { rows: app } = await c.query("select app_prefix, closed_at is not null as closed, join_config->>'login' as login, join_method from public.app_builder_apps where app_slug = $1", [slug]);
  if (app.length !== 1 || app[0].app_prefix !== prefix) return { shared: false };
  const roles = has.defs
    ? (await c.query('select role, max_count from app_builder.role_defs where app_prefix = $1 order by role', [prefix])).rows.map((r) => ({
        role: r.role,
        max: r.max_count === null ? null : Number(r.max_count),
        count: 0,
      }))
    : [];
  let membersOut = null;
  if (has.users) {
    const { rows } = await c.query(
      `select count(*) filter (where status = 'active' and seat = 'member')::int8 as active,
              count(*) filter (where status = 'suspended')::int8 as suspended,
              count(*) filter (where seat = 'creator')::int8 as creator
         from public.app_builder_app_users where app_prefix = $1`,
      [prefix]
    );
    membersOut = { active: Number(rows[0].active), suspended: Number(rows[0].suspended), creatorSeat: Number(rows[0].creator) > 0 };
  }
  if (has.roles) {
    const { rows } = await c.query('select role, count(*)::int8 as n from public.app_builder_app_roles where app_prefix = $1 group by role', [prefix]);
    for (const r of rows) {
      const hit = roles.find((x) => x.role === r.role);
      if (hit) hit.count = Number(r.n);
      else roles.push({ role: r.role, max: null, count: Number(r.n) });
    }
  }
  const owner = roles.find((r) => r.role === 'owner');
  return { shared: true, closed: app[0].closed, roles, members: membersOut, hasOwnerRole: !!owner, ownerClaimed: !!owner && owner.count > 0,
    login: ['none', 'simple', 'email', 'id'].includes(app[0].login) ? app[0].login : 'email', joinMethod: app[0].join_method || 'anyone' };
}

// ---------------------------------------------------------------- the creator's tools for shared-data apps (write)
// reset-owner / set-login / remake-data change ONLY this slug's app: lib/shared-data/provision.js locks the registry row of the
// prefix derived from the slug and refuses it when it belongs to another project; remake-data drops objects through
// app_builder.teardown_app (exact-name ownership), all in one transaction.

const GENERATED_PROJECTS_DIR = process.env.GENERATED_PROJECTS_DIR || require('path').join(__dirname, '..', '..', '..', 'app-builder-generated-projects');

function sharedProjectDir(slug) {
  const fs = require('fs');
  const path = require('path');
  const dir = path.join(path.resolve(GENERATED_PROJECTS_DIR), slug);
  if (!fs.existsSync(path.join(dir, 'supabase', 'data-spec.json'))) throw new A.AppDataError('not_shared', 'this project has no shared data spec');
  return dir;
}

function sharedOpError(err) {
  const codes = { not_provisioned: 'not_shared', not_this_project: 'not_shared', no_migration: 'config', bad_login_method: 'bad_value', spec_invalid: 'spec_invalid' };
  if (err && codes[err.code]) return new A.AppDataError(codes[err.code], String(err.message || '').slice(0, 600));
  return err;
}

async function sharedOp(slug, fn) {
  if (!process.env.APPS_DATABASE_URL) throw new A.AppDataError('config', 'APPS_DATABASE_URL is not set');
  try {
    return await fn({ databaseUrl: process.env.APPS_DATABASE_URL, prefix: slug.replace(/-/g, '_'), slug, projectId: slug });
  } catch (err) {
    throw sharedOpError(err);
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { flags, positional } = parseArgs(rest);
  const slug = positional[0];
  if (!command || !slug) throw new UsageError('usage: app-data-admin.js <overview|rows|impact|delete-row|update-row|schema|widgets|members|reset-owner|set-login|remake-data> <slug> ...');
  try {
    assertValidSlug(slug);
  } catch (err) {
    throw new UsageError(err.message);
  }
  const need = (n) => {
    if (positional.length !== n) throw new UsageError(`${command} takes ${n - 1} argument(s) after the command`);
  };
  switch (command) {
    case 'overview':
      need(1);
      return withClient(true, (c) => overview(c, slug));
    case 'rows':
      need(2);
      return withClient(true, (c) => listRows(c, slug, positional[1], flags));
    case 'impact':
      need(3);
      return withClient(true, (c) => impact(c, slug, positional[1], positional[2]));
    case 'delete-row':
      need(3);
      return withClient(false, (c) => deleteRow(c, slug, positional[1], positional[2]));
    case 'update-row':
      need(4);
      return withClient(false, (c) => updateRow(c, slug, positional[1], positional[2], positional[3]));
    case 'members':
      need(1);
      return withClient(true, (c) => members(c, slug));
    case 'schema':
      need(1);
      return withClient(true, (c) => schemaCommand(c, slug));
    case 'widgets':
      need(2);
      return withClient(true, (c) => widgets(c, slug, positional[1]));
    case 'reset-owner':
      need(1);
      return sharedOp(slug, (o) => require('../lib/shared-data/provision').resetOwner(o));
    case 'set-login':
      need(2);
      return sharedOp(slug, () => require('../lib/shared-data').changeLogin({ projectDir: sharedProjectDir(slug), slug, login: positional[1] }));
    case 'remake-data':
      need(1);
      return sharedOp(slug, () => require('../lib/shared-data').remakeData({ projectDir: sharedProjectDir(slug), slug }));
    default:
      throw new UsageError(`unknown command "${String(command).slice(0, 20)}"`);
  }
}

module.exports = { withClient, loadApp, schemaOf };

if (require.main === module) {
  main()
    .then((out) => emit({ ok: true, ...out }, 0))
    .catch((err) => {
      if (err instanceof UsageError) return emit({ ok: false, error: 'usage', message: err.message }, 2);
      if (err instanceof A.AppDataError) return emit({ ok: false, error: err.code, message: err.message }, 1);
      const code = err && err.code ? String(err.code) : '';
      console.error(code ? `app-data-admin failed (${code})` : 'app-data-admin failed');
      // No code: the driver's own connect / query timeout or a dropped connection.
      if (UNREACHABLE.has(code) || (!code && /timeout|terminated|connect/i.test(String(err && err.message)))) {
        return emit({ ok: false, error: 'unreachable', message: 'apps database not reachable' }, 1);
      }
      // Postgres codes the dashboard explains in plain words.
      const known = {
        '23503': 'in_use',
        '22003': 'out_of_range',
        '22P02': 'bad_value',
        '57014': 'timeout',
        '55P03': 'busy',
        '23505': 'duplicate',
        '23514': 'rule',
        '23502': 'required',
        '42501': 'denied',
        '25006': 'denied',
      };
      return emit({ ok: false, error: known[code] ?? 'internal', message: 'app data operation failed' }, 1);
    });
}
