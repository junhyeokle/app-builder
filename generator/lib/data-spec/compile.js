// Spec -> SQL (design section B). One spec, two targets:
//   shared     the wall-and-roster database every pre-publication app lives in
//   dedicated  the app's own Supabase project after publication: the SAME
//              tables, columns, policies, triggers, helper functions and
//              actions; no app wall (the project is the wall), no registry
//              calls (assert_project / configure_app / set_expected / ...), and
//              the owner role and schema are created by the script itself.
//              apps-db/dedicated/base.sql supplies the few app_builder.* names
//              the policies call (uid, has_role, in_app, app_writable, require),
//              so a policy reads the same text in both databases.
//
// Every name and literal passes through sqlq.js; no text of the model ends up
// in SQL except as a quoted identifier, a quoted literal, or the validated
// BEGIN ATOMIC body of an action. Trigger function bodies are fixed templates
// with those values filled in.
//
// The script is meant to be run by the platform's admin connection, once.
// (shared: on an app that app_builder.provision_app(...) already created.) It
// sets its own search_path / standard_conforming_strings, so the result does
// not depend on the session it runs in (review X3, X7). Actions get a second
// check after CREATE FUNCTION: see apply.js (the stored definition through the
// JavaScript allow-list) and app_builder.assert_function (dependencies).
const { validateSpec } = require('./validate');
const { quoteIdent: q, quoteLiteral: lit } = require('./sqlq');
const { whichSql, NotCompiledYet } = require('./which');
const { ARG_TYPES } = require('./action-validator');

class SpecError extends Error {
  constructor(errors) {
    super(`invalid spec: ${errors.slice(0, 5).map((e) => `${e.path} ${e.code}`).join('; ')}${errors.length > 5 ? ` (+${errors.length - 5} more)` : ''}`);
    this.code = 'invalid_spec';
    this.errors = errors;
  }
}

const TYPE_SQL = { int: 'pg_catalog.int4', money: 'pg_catalog.int8', numeric: 'pg_catalog.numeric', bool: 'pg_catalog.bool', date: 'pg_catalog.date',
  timestamp: 'pg_catalog.timestamptz', text: 'pg_catalog.text', enum: 'pg_catalog.text', user: 'pg_catalog.uuid', ref: 'pg_catalog.uuid' };
// R13-1: what each type accepts that a declared rule would not expect, closed at the type level by ONE helper (a column check and the action-argument prologue both use it).
// numeric: NaN, Infinity, -Infinity. date / timestamptz: 'infinity', '-infinity'. int, money (int4/int8): bounded, overflow raises. bool, uuid: nothing extra.
// text: length capped per column, NUL bytes refused by the type. geo (float8): the lat/lng range check refuses NaN and +-Infinity. enum: IN list.
const finiteCond = (expr, type) => {
  const T = TYPE_SQL[type];
  if (type === 'numeric') return `${expr} <> 'NaN'::${T} and ${expr} <> 'Infinity'::${T} and ${expr} <> '-Infinity'::${T}`;
  if (type === 'date' || type === 'timestamp') return `${expr} <> 'infinity'::${T} and ${expr} <> '-infinity'::${T}`;
  return null;
};
const CMD = { read: 'select', create: 'insert', update: 'update', delete: 'delete' };
const CMD_TAG = { read: 'sel', create: 'ins', update: 'upd', delete: 'del' };
const ON_DELETE_SQL = { cascade: 'cascade', set_null: 'set null', restrict: 'restrict' };
const PER_SQL = { hour: 'pg_catalog.make_interval(hours => 1)', day: 'pg_catalog.make_interval(days => 1)', week: 'pg_catalog.make_interval(days => 7)', month: 'pg_catalog.make_interval(days => 30)' };
const EVERY_SECONDS = { second: 1, minute: 60, hour: 3600, day: 86400 };
// the short type names regprocedure accepts in a signature
const SIG_TYPES = { 'pg_catalog.uuid': 'uuid', 'pg_catalog.int4': 'int4', 'pg_catalog.int8': 'int8', 'pg_catalog.numeric': 'numeric', 'pg_catalog.bool': 'bool',
  'pg_catalog.date': 'date', 'pg_catalog.timestamptz': 'timestamptz', 'pg_catalog.text': 'text' };
// what a compiled action may depend on (assert_function): the platform names the guard and the body use
const ACTION_FUNCS = ['app_builder.uid', 'app_builder.has_role', 'app_builder.in_app', 'app_builder.app_writable', 'app_builder.require', 'app_builder.is_serializable'];

const everySeconds = (every) => { const m = /^(\d+) (second|minute|hour|day)s?$/.exec(every); return Number(m[1]) * EVERY_SECONDS[m[2]]; };

function assertCompilable(spec) {
  for (const k of ['automations', 'schedules', 'realtime', 'files']) {
    if (Array.isArray(spec[k]) && spec[k].length > 0) throw new NotCompiledYet(`"${k}" (later milestone)`);
  }
  for (const t of spec.tables) {
    if (t.softDelete) throw new NotCompiledYet(`table "${t.name}": softDelete`);
    for (const c of t.columns) if (c.type === 'file') throw new NotCompiledYet(`column "${t.name}.${c.name}": file`);
  }
  for (const t of spec.transitions || []) if (t.set !== undefined) throw new NotCompiledYet('transition "set"');
  for (const l of spec.limits || []) if (l.scope !== undefined) throw new NotCompiledYet('limit "scope"');
  for (const d of spec.derived || []) {
    if (d.kind === 'time_refill') continue;
    const [tn, cn] = d.of.split('.');
    const c = spec.tables.find((x) => x.name === tn).columns.find((x) => x.name === cn);
    if (['min', 'max'].includes(d.kind) && c && ['date', 'timestamp'].includes(c.type)) throw new NotCompiledYet(`derived "${d.name}": ${d.kind} of a ${c.type}`);
  }
  for (const a of spec.actions || []) if (a.returns === 'row') throw new NotCompiledYet(`action "${a.name}": returns row`);
}

// Physical column names of a spec column (geo -> two).
const physical = (c) => (c.type === 'geo' ? [`${c.name}_lat`, `${c.name}_lng`] : [c.name]);

function columnDdl(app, t, c, notNull = false) {
  const nn = c.required || notNull ? ' not null' : '';
  if (c.type === 'geo') {
    return [`${q(`${c.name}_lat`)} pg_catalog.float8${nn} check (${q(`${c.name}_lat`)} between -90 and 90)`,
            `${q(`${c.name}_lng`)} pg_catalog.float8${nn} check (${q(`${c.name}_lng`)} between -180 and 180)`];
  }
  let s = `${q(c.name)} ${TYPE_SQL[c.type]}${nn}`;
  if (c.default !== undefined) {
    s += ` default ${lit(c.default)}${['date', 'timestamp'].includes(c.type) ? `::${TYPE_SQL[c.type]}` : ''}`;
  }
  if (finiteCond(q(c.name), c.type)) s += ` check (${finiteCond(q(c.name), c.type)})`;
  if (c.type === 'text') s += ` check (pg_catalog.char_length(${q(c.name)}) <= ${c.max || 2000})`;
  if (c.type === 'enum') s += ` check (${q(c.name)} in (${c.values.map(lit).join(', ')}))`;
  if (c.type === 'user') s += ` references auth.users (id) on delete ${c.userOnDelete === 'set_null' ? 'set null' : 'cascade'}`;
  if (c.type === 'ref') s += ` references public.${q(`${app}__${c.ref.table}`)} (id) on delete ${ON_DELETE_SQL[c.ref.onDelete]}`;
  return [s];
}

function tableChecks(tname, t) {
  const out = [];
  let n = 0;
  const name = () => q(`${tname}_chk${++n}`);
  const colName = (c) => q(c);
  // R12-1, revised: an optional column a check covers may be empty (declared: `col is null or ...`); a value that is given must pass.
  // A required column stays NOT NULL and the check fails closed (coalesce ... false) as before.
  const optional = (n) => { const c = t.columns.find((x) => x.name === n); return !!c && !c.required; };
  const emptyOk = (names) => names.filter(optional).map((n) => `${colName(n)} is null or `).join('');
  (t.checks || []).forEach((c) => {
    if (c.kind === 'range') {
      const parts = [];
      if (c.min !== undefined) parts.push(`${colName(c.column)} >= ${lit(c.min)}`);
      if (c.max !== undefined) parts.push(`${colName(c.column)} <= ${lit(c.max)}`);
      out.push(`constraint ${name()} check (${emptyOk([c.column])}coalesce(${parts.join(' and ')}, false))`);
    } else if (c.kind === 'not_negative') out.push(`constraint ${name()} check (${emptyOk([c.column])}coalesce(${colName(c.column)} >= 0, false))`);
    else if (c.kind === 'compare') {
      const rightCol = typeof c.right === 'string' && t.columns.some((x) => x.name === c.right);
      const right = rightCol ? colName(c.right) : lit(c.right);
      out.push(`constraint ${name()} check (${emptyOk(rightCol ? [c.left, c.right] : [c.left])}coalesce(${colName(c.left)} ${c.op} ${right}, false))`);
    } else if (c.kind === 'required_if') {
      out.push(`constraint ${name()} check (coalesce(${colName(c.when.column)} is distinct from ${lit(c.when.equals)} or ${colName(c.column)} is not null, false))`);
    }
  });
  (t.unique || []).forEach((u, i) => out.push(`constraint ${q(`${tname}_uq${i + 1}`)} unique (${u.flatMap((n) => physical(t.columns.find((c) => c.name === n))).map(q).join(', ')})`));
  return out;
}

// Dollar-quoted function body whose tag does not occur inside the body (a
// literal from the spec may contain "$f$"; the tag must never be forgeable).
const dollarQuote = (body) => {
  let i = 0;
  let tag = '$f$';
  while (body.includes(tag)) tag = `$f${++i}$`;
  return `${tag}\n${body}\n${tag}`;
};

const sortRefs = (tables) => {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const out = [];
  const done = new Set();
  const visit = (t) => {
    if (done.has(t.name)) return;
    done.add(t.name);
    t.columns.filter((c) => c.type === 'ref').forEach((c) => visit(byName.get(c.ref.table)));
    out.push(t);
  };
  tables.forEach(visit);
  return out;
};

// S8: the app a script changes comes from the platform's provisioning record
// (`prefix`, `projectId`), never from the spec. A spec that names another app
// is rejected, and (shared) the script itself asserts the prefix belongs to
// the project.
// apiRole: the database role app requests run as. 'authenticated' (default, the probes) or 'app_builder_member' (the generator: shared-data
// apps get their own API role, security review F1 - the relay signs it, only it runs SERIALIZABLE, and it holds no privilege on older apps' tables).
function compile(spec, { target = 'shared', prefix, projectId, apiRole = 'authenticated' } = {}) {
  if (!['authenticated', 'app_builder_member'].includes(apiRole)) throw new SpecError([{ path: '$', code: 'bad_api_role', message: 'apiRole must be authenticated or app_builder_member' }]);
  const R = apiRole;
  if (typeof prefix !== 'string' || typeof projectId !== 'string' || !prefix || !projectId) {
    throw new SpecError([{ path: '$', code: 'app_not_bound', message: 'compile needs the provisioned prefix and project id (from the platform record)' }]);
  }
  const v = validateSpec(spec);
  if (!v.ok) throw new SpecError(v.errors);
  if (spec.app !== prefix) {
    throw new SpecError([{ path: '$.app', code: 'app_mismatch', message: `the spec names app "${spec.app}" but the provisioned app is "${prefix}"` }]);
  }
  if (target !== 'shared' && target !== 'dedicated') throw new NotCompiledYet(`target "${target}"`);
  assertCompilable(spec);
  const shared = target === 'shared';

  const app = prefix;
  const ownerRole = `app_${app}_owner`;
  const tables = new Map(spec.tables.map((t) => [t.name, t]));
  // R12: a column an invariant reads (sum, times, where field, via, a cap) or a check covers is NOT NULL whatever the spec says (the validator requires it too)
  const inputOf = (tname, cname) => (spec.invariants || []).some((inv) => (inv.of.table === tname && (inv.of.via === cname || inv.of.sum === cname || (inv.of.sum && (inv.of.sum.column === cname || inv.of.sum.times === cname)) || (inv.of.where && inv.of.where.field === cname)))
    || (inv.table === tname && inv.column === cname && inv.op === '<='));   // a check no longer forces NOT NULL: on an optional column it is written as "empty or passes" (tableChecks)
  const tn = (t) => `${app}__${t.name}`;                       // physical table name
  const rel = (t) => `public.${q(tn(t))}`;
  const fn = (name) => `${q(app)}.${q(name)}`;                 // function in schema P
  const out = [];
  const emit = (s) => out.push(s);
  const expected = { relations: [], policies: {}, triggers: {}, functions: [] };
  const ownerCheck = `current_user operator(pg_catalog.=) ${lit(ownerRole)}::pg_catalog.name`;

  // ---- helper functions (SQL-standard, definer, owned by the app owner role) ----------------------------------------------------------
  // Each answers one narrow question about other rows, so that a policy or trigger never reads another table through RLS (no
  // recursion, design B-4): chk_* parent row rule, mem_* group membership, blk_* block list, cpy_* copied column, cnt_* rows per person.
  // M5: the anonymous role may execute the read helpers only where some line lets anyone read (a policy for anon calls them)
  const helperRoles = spec.access.some((a) => a.who === 'anyone') ? `anon, ${R}` : R;
  const helpers = [];
  const helperByKey = new Map();
  const kindCount = {};
  const addHelper = (key, kind, label, args, ret, body, grantTo, opts = {}) => {
    if (!helperByKey.has(key)) {
      kindCount[kind] = (kindCount[kind] || 0) + 1;
      const name = `${kind}_${label}_${kindCount[kind]}`;
      helperByKey.set(key, name);
      helpers.push({ kind, name, args, ret, body: body(), grantTo, invoker: !!opts.invoker, volatile: !!opts.volatile });
    }
    return fn(helperByKey.get(key));
  };
  const whichCtx = (table, row, uid) => ({ tables, table, row, uid, parentFn, memberFn, blockFn });
  function parentFn(parentName, which) {
    return addHelper(`chk|${parentName}|${JSON.stringify(which)}`, 'chk', parentName, [['pid', 'pg_catalog.uuid']], 'pg_catalog.bool', () => {
      const pt = tables.get(parentName);
      return `select exists (select 1 from ${rel(pt)} x where x."id" = pid and ${whichSql(which, whichCtx(pt, 'x', 'app_builder.uid()'))});`;
    }, helperRoles);
  }
  function memberFn(g) {
    return addHelper(`mem|${g.membersTable}|${g.memberColumn}|${g.groupColumn}`, 'mem', g.membersTable, [['g', 'pg_catalog.uuid']], 'pg_catalog.bool',
      () => `select exists (select 1 from ${rel(tables.get(g.membersTable))} m where m.${q(g.groupColumn)} = g and m.${q(g.memberColumn)} = app_builder.uid());`, helperRoles);
  }
  function blockFn(nb) {
    return addHelper(`blk|${nb.table}|${nb.blocker}|${nb.blocked}`, 'blk', nb.table, [['a', 'pg_catalog.uuid'], ['b', 'pg_catalog.uuid']], 'pg_catalog.bool',
      () => `select exists (select 1 from ${rel(tables.get(nb.table))} x where ((x.${q(nb.blocker)} = a and x.${q(nb.blocked)} = b) or (x.${q(nb.blocker)} = b and x.${q(nb.blocked)} = a)) and (a = app_builder.uid() or b = app_builder.uid()));`, helperRoles);
  }
  const copyFn = (c, t) => {
    const f = c.serverSet.from;
    const src = tables.get(f.table).columns.find((x) => x.name === f.column);
    return addHelper(`cpy|${f.table}|${f.column}`, 'cpy', f.table, [['pid', 'pg_catalog.uuid']], TYPE_SQL[src.type],
      () => `select x.${q(f.column)} from ${rel(tables.get(f.table))} x where x."id" = pid;`, R, { invoker: true });
  };
  // H1: the copy is taken with the CALLER's rights (the helper is SECURITY INVOKER) and the trigger refuses a source the caller cannot read
  const readableBy = (tableName) => {
    const st = tables.get(tableName);
    const lines = spec.access.filter((a) => a.what === tableName && a.who !== 'nobody' && a.can.includes('read'));
    const ctx = whichCtx(st, 's', 'app_builder.uid()');
    return lines.length ? lines.map((a) => `(${cond([whoSql(a.who, 'trigger'), whichSql(a.which, ctx)])})`).join(' or ') : 'false';
  };
  const copySql = (c, t, varName) => {
    const f = c.serverSet.from;
    // N-A: the read right is evaluated for the ACTING user (app_builder.uid()) with the source table's own read lines, not through RLS (no acting user, i.e. a platform-side write such as seeding, is not checked): inside an
    // elevated action current_user is the app owner role and RLS does not restrict it
    return `    if app_builder.uid() is not null and not exists (select 1 from ${rel(tables.get(f.table))} s where s."id" = ${varName}.${q(f.via)} and (${readableBy(f.table)})) then\n      raise exception using errcode = 'P0001', message = 'source_not_readable';\n    end if;\n`
      + `    new.${q(c.name)} := ${copyFn(c, t)}(${varName}.${q(f.via)});`;
  };
  // M1: a limit counts rows CREATED (an append-only log the client cannot touch), not rows that still exist, so deleting a row gives no slot back.
  // Neither helper is executable by the API roles: only the definer trigger trg_<table>_lim (owned by the app owner role) calls them, so a client
  // can neither read the log nor write a record for somebody else.
  const logRel = `${q(app)}.limit_log`;
  const countFn = (t) => addHelper(`cnt|${t.name}`, 'cnt', t.name, [['p_user', 'pg_catalog.uuid'], ['p_since', 'pg_catalog.timestamptz']], 'pg_catalog.int4',
    () => `select pg_catalog.count(*)::pg_catalog.int4 from ${logRel} x where x."tbl" = ${lit(t.name)} and x."owner" = p_user and x."at" >= p_since;`, null);
  const recordFn = (t) => addHelper(`rec|${t.name}`, 'rec', t.name, [['p_user', 'pg_catalog.uuid'], ['p_at', 'pg_catalog.timestamptz']], 'void',
    () => `insert into ${logRel} ("tbl", "owner", "at") values (${lit(t.name)}, p_user, p_at);`, null, { volatile: true });

  emit(`-- Compiled by generator/lib/data-spec from the spec of app "${app}" (target ${target}). Run once, by the platform admin connection${shared ? `,\n-- after app_builder.provision_app('${app}', ...)` : ''}. Do not edit; change the spec and compile again.`);
  emit('begin;');
  emit('set local search_path = pg_catalog, pg_temp;');
  emit('set local standard_conforming_strings = on;');
  emit('set local check_function_bodies = on;');
  if (shared) {
    emit(`select app_builder.assert_project(${lit(app)}, ${lit(projectId)});`);
    // the login method rides in the app's join_config (public.app_builder_apps, platform-only): the relay reads it from there
    emit(`select app_builder.configure_app(${lit(app)}, ${lit(projectId)}, ${lit(JSON.stringify(spec.login ? { ...spec.join, login: spec.login } : spec.join))}::pg_catalog.jsonb, ${lit(JSON.stringify((spec.roles || []).map((r) => ({
      name: r.name, grantedBy: r.grantedBy, ...(r.max !== undefined ? { max: r.max } : {}), ...(r.canSuspend ? { canSuspend: true } : {}) }))))}::pg_catalog.jsonb);`);
  } else {
    // the project is the app's own: the script makes the owner role and the schema that provision_app makes in the shared database
    emit(`do $do$ begin if not exists (select 1 from pg_catalog.pg_roles r where r.rolname operator(pg_catalog.=) ${lit(ownerRole)}) then`
      + ` create role ${q(ownerRole)} nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication; end if; end $do$;`);
    emit(`grant ${q(ownerRole)} to current_user with inherit true, set true;`);
    emit(`create schema if not exists ${q(app)} authorization ${q(ownerRole)};`);
    emit(`revoke all on schema ${q(app)} from public;`);
    emit(`grant usage on schema ${q(app)} to ${helperRoles};`);
    // H2: the join rule travels with the app (the roster itself is apps-db/dedicated/base.sql)
    emit(`select app_builder.configure_dedicated(${lit(app)}, ${lit(JSON.stringify(spec.join))}::pg_catalog.jsonb);`);
  }
  emit(`grant create on schema public to ${q(ownerRole)};`);
  if ((spec.limits || []).length) {
    expected.relations.push('limit_log');
    emit(`create table ${logRel} (\n  "tbl" pg_catalog.text not null,\n  "owner" pg_catalog.uuid not null,\n  "at" pg_catalog.timestamptz not null\n);`);
    emit(`create index ${q('limit_log_idx')} on ${logRel} ("tbl", "owner", "at");`);
    emit(`alter table ${logRel} owner to ${q(ownerRole)};`);
    emit(`revoke all on table ${logRel} from public, anon, authenticated, service_role${R === 'authenticated' ? '' : `, ${R}`};`);
  }

  // ---- tables ------------------------------------------------------------
  const ordered = sortRefs(spec.tables);
  for (const t of ordered) {
    const cols = [`"id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid()`,
      `"created_at" pg_catalog.timestamptz not null default pg_catalog.now()`];
    t.columns.forEach((c) => cols.push(...columnDdl(app, t, c, (spec.transitions || []).some((x) => x.table === t.name && x.column === c.name) || inputOf(t.name, c.name))));   // R11-2: a governed column can never be empty (NULL would match no transition)
    cols.push(...tableChecks(tn(t), t));
    emit(`create table ${rel(t)} (\n  ${cols.join(',\n  ')}\n);`);
    emit(`alter table ${rel(t)} owner to ${q(ownerRole)};`);
    expected.relations.push(tn(t));
    expected.policies[tn(t)] = [];
    expected.triggers[tn(t)] = [];
  }

  // ---- helper functions need every table; collect them while building policies
  const linesByTable = new Map(spec.tables.map((t) => [t.name, []]));
  spec.access.forEach((a) => linesByTable.get(a.what).push(a));

  const whoSql = (who, mode) => {
    if (who === 'member' || who === 'anyone') return null;
    if (who === 'nobody') return 'false';
    return mode === 'policy' ? `(select app_builder.has_role(${lit(app)}, ${lit(who.role)}))` : `app_builder.has_role(${lit(app)}, ${lit(who.role)})`;
  };
  // a list of who entries (transitions, limits, actions, derived): any of them; "member" means every signed-in member
  const whoAnySql = (list) => {
    const parts = list.map((w) => whoSql(w, 'trigger'));
    return parts.some((x) => x === null) ? 'true' : parts.map((x) => `(${x})`).join(' or ');
  };
  const cond = (parts) => { const p = parts.filter((x) => x && x !== 'true'); return p.length ? p.join(' and ') : 'true'; };
  // R11: every emitted condition fails CLOSED. SQL's three-valued logic makes `if not (A or B)` pass when the condition is NULL; a check that refuses unless
  // something holds goes through this one helper, which turns NULL into false.
  const closed = (expr) => `coalesce((${expr}), false)`;
  const defaultLit = (c) => (c.default !== undefined ? lit(c.default) : 'null');

  const policySql = [];
  const triggerSql = [];
  const parts = { policies: [], triggers: [], helpers: [], views: [], actions: [] };       // structured copies of the statements below (used by the mutation tests)
  for (const t of ordered) {
    const lines = linesByTable.get(t.name);
    const pol = expected.policies[tn(t)];
    // wall (design B-2): restrictive, so it AND-s with every statement line. Shared target only: a dedicated project is its own wall.
    const wall = [
      ['app_builder_wall', 'all', R, `(select app_builder.in_app(${lit(app)}))`, `(select app_builder.in_app(${lit(app)}))`],
      // R7-3: every write fails closed when the request does not run SERIALIZABLE (a plain client write on a table with no limit or invariant included)
      ['app_builder_serial_i', 'insert', 'public', null, '(select app_builder.is_serializable())'],
      ['app_builder_serial_u', 'update', 'public', '(select app_builder.is_serializable())', '(select app_builder.is_serializable())'],
      ['app_builder_serial_d', 'delete', 'public', '(select app_builder.is_serializable())', null],
      ...(!shared ? [] : [['app_builder_open', 'select', 'public', `(select app_builder.app_open(${lit(app)}))`, null],
      ['app_builder_frozen_i', 'insert', 'public', null, `(select app_builder.app_writable(${lit(app)}))`],
      ['app_builder_frozen_u', 'update', 'public', `(select app_builder.app_writable(${lit(app)}))`, `(select app_builder.app_writable(${lit(app)}))`],
      ['app_builder_frozen_d', 'delete', 'public', `(select app_builder.app_writable(${lit(app)}))`, null]])];
    for (const [name, cmd, to, using, check] of wall) {
      pol.push(name);
      const sql = `create policy ${q(name)} on ${rel(t)} as restrictive for ${cmd} to ${to}${using ? ` using (${using})` : ''}${check ? ` with check (${check})` : ''};`;
      policySql.push(sql);
      parts.policies.push({ table: t.name, name, wall: true, cmd, to, using, check, sql,
        render: (u, k) => `create policy ${q(name)} on ${rel(t)} as restrictive for ${cmd} to ${to}${u ? ` using (${u})` : ''}${k ? ` with check (${k})` : ''};` });
    }
    const counters = { read: 0, create: 0, update: 0, delete: 0 };
    const uidP = '(select app_builder.uid())';
    const policyWhich = (w) => whichSql(w, whichCtx(t, '', uidP));
    lines.forEach((a) => {
      if (a.who === 'nobody') return;
      const to = a.who === 'anyone' ? `anon, ${R}` : R;
      const expr = cond([whoSql(a.who, 'policy'), policyWhich(a.which)]);
      a.can.forEach((c) => {
        const name = `${t.name}_${CMD_TAG[c]}_${++counters[c]}`;
        pol.push(name);
        const using = (c === 'read' || c === 'update' || c === 'delete') ? ` using (${expr})` : '';
        const check = (c === 'create' || c === 'update') ? ` with check (${expr})` : '';
        const sql = `create policy ${q(name)} on ${rel(t)} as permissive for ${CMD[c]} to ${to}${using}${check};`;
        policySql.push(sql);
        parts.policies.push({ table: t.name, name, wall: false, line: spec.access.indexOf(a), verb: c, cmd: CMD[c], to, using: using ? expr : null, check: check ? expr : null, sql,
          render: (u, k) => `create policy ${q(name)} on ${rel(t)} as permissive for ${CMD[c]} to ${to}${u ? ` using (${u})` : ''}${k ? ` with check (${k})` : ''};` });
      });
    });

    // ---- platform trigger templates -------------------------------------
    const governed = [...new Set((spec.transitions || []).filter((x) => x.table === t.name).map((x) => x.column))];
    const limits = (spec.limits || []).filter((l) => l.table === t.name);
    const stmts = [`  if not (${ownerCheck}) or app_builder.uid() is not null then\n    new."created_at" := pg_catalog.now();\n  end if;`];       // a client never chooses when a row was made (limits and ordering depend on it)
    for (const c of t.columns.filter((x) => x.serverSet)) {
      const k = c.serverSet.kind;
      if (k === 'uid') {
        // R9-1: the owner role (an action) may set another member only on a column declared forOthers; otherwise it is the caller (no acting member: a platform-side write, left as given)
        const ownerPart = c.serverSet.forOthers === true ? `    new.${q(c.name)} := coalesce(new.${q(c.name)}, app_builder.uid());`
          : `    if app_builder.uid() is not null and new.${q(c.name)} is not null and new.${q(c.name)} is distinct from app_builder.uid() then\n      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';\n    end if;\n    new.${q(c.name)} := coalesce(new.${q(c.name)}, app_builder.uid());`;
        stmts.push(`  if ${ownerCheck} then\n${ownerPart}\n  else\n    new.${q(c.name)} := app_builder.uid();\n  end if;`);
      } else if (k === 'now' || k === 'now_on_update') stmts.push(`  new.${q(c.name)} := pg_catalog.now();`);
      else if (k === 'action_only') stmts.push(`  if not (${ownerCheck}) then\n    new.${q(c.name)} := ${defaultLit(c)};\n  end if;`);
      else if (k === 'copy') stmts.push(`  if new.${q(c.serverSet.from.via)} is not null then\n${copySql(c, t, 'new')}\n  else\n    new.${q(c.name)} := null;\n  end if;`);
    }
    // a column that only transitions may change starts every client-made row in its default state
    for (const cn of governed) {
      const c = t.columns.find((x) => x.name === cn);
      stmts.push(`  if not (${ownerCheck}) then\n    new.${q(cn)} := ${defaultLit(c)};\n  elsif app_builder.uid() is not null and new.${q(cn)} is distinct from ${defaultLit(c)} then\n    raise exception using errcode = 'P0001', message = 'transition_not_allowed';\n  end if;`);
    }
    let limStmt = null;
    if (limits.length) {
      // every limit whose who fits the writer is checked against the same creation log; the row is recorded once if any applied
      const caller = `coalesce(app_builder.uid(), new.${q(t.owner)})`;
      const anyWho = whoAnySql(limits.map((l) => l.who));
      const checks = limits.map((limit) => {
        const per = limit.per === 'ever' ? `'-infinity'::pg_catalog.timestamptz` : `pg_catalog.now() operator(pg_catalog.-) ${PER_SQL[limit.per]}`;
        return `    if coalesce((${whoAnySql([limit.who])}), true) and ${countFn(t)}(${caller}, ${per}) >= ${limit.max} then\n      raise exception using errcode = 'P0001', message = 'limit_reached';\n    end if;\n`;
      }).join('');
      limStmt = `  if coalesce((${anyWho}), true) then\n    if not app_builder.is_serializable() then\n      raise exception using errcode = 'P0001', message = 'not_serializable';\n    end if;\n`
        + `${checks}    perform ${recordFn(t)}(${caller}, case when app_builder.uid() is null then new."created_at" else pg_catalog.now() end);\n  end if;`;
    }
    const biName = `trg_${t.name}_bi`;
    triggerSql.push(`create function ${fn(biName)}() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as ${dollarQuote(`begin\n${stmts.join('\n')}\n  return new;\nend`)};`);
    triggerSql.push(`create trigger ${q('trg_bi')} before insert on ${rel(t)} for each row execute function ${fn(biName)}();`);
    parts.triggers.push({ table: t.name, name: 'trg_bi', sql: triggerSql[triggerSql.length - 1] });
    expected.functions.push(`${app}.${biName}`);
    expected.triggers[tn(t)].push('trg_bi');
    if (limStmt) {
      // M1: the limit runs in its own SECURITY DEFINER trigger (fires after trg_bi, which has forced created_at): it is the only caller of the
      // counting and recording helpers, which no API role may execute
      const limName = `trg_${t.name}_lim`;
      triggerSql.push(`create function ${fn(limName)}() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as ${dollarQuote(`begin\n${limStmt}\n  return new;\nend`)};`);
      triggerSql.push(`create trigger ${q('trg_lim')} before insert on ${rel(t)} for each row execute function ${fn(limName)}();`);
      parts.triggers.push({ table: t.name, name: 'trg_lim', sql: triggerSql[triggerSql.length - 1] });
      expected.functions.push(`${app}.${limName}`);
      expected.triggers[tn(t)].push('trg_lim');
    }

    const updLines = lines.filter((a) => a.can.includes('update') && a.who !== 'nobody');
    // R8-A1: the rules that belong to the ROW (copy columns, now_on_update) run for every writer, the app owner role (elevated actions) included.
    // Only the client-facing checks (field list, transitions) are skipped for the owner role: an action's own `who` is its permission.
    const copyCols = t.columns.filter((c) => c.serverSet && c.serverSet.kind === 'copy');
    // R9: the same rules, for the acting member, when the owner role writes (an action). No acting member (uid() null: seeding, platform-side) is left as given.
    const ownerRules = [
      ...t.columns.filter((c) => c.serverSet && c.serverSet.kind === 'uid' && c.serverSet.forOthers !== true).map((c) => `    if app_builder.uid() is not null and new.${q(c.name)} is distinct from old.${q(c.name)} then\n      raise exception using errcode = 'P0001', message = 'owner_column_not_caller';\n    end if;`),
      `    if app_builder.uid() is not null then\n      new."created_at" := old."created_at";\n    end if;`,
      ...governed.map((cn) => {
        // R10-1: a `by` move needs the marker of one of the named actions; a who-based move needs the acting member's who AND the row scope of an update line that lets them change this column (what the table API would have asked)
        const scopeLines = lines.filter((a) => a.can.includes('update') && a.who !== 'nobody' && (!a.fields || a.fields.includes(cn)));
        const rowScope = scopeLines.length ? scopeLines.map((a) => `(${cond([whoSql(a.who, 'trigger'), whichSql(a.which, whichCtx(t, 'old', 'app_builder.uid()'))])})`).join(' or ') : 'false';
        const terms = (spec.transitions || []).filter((x) => x.table === t.name && x.column === cn).map((x) => {
          const byTerm = Array.isArray(x.by) && x.by.length ? `coalesce(pg_catalog.current_setting('app_builder.action', true), '') operator(pg_catalog.=) any (array[${x.by.map(lit).join(', ')}]::pg_catalog.text[])` : 'false';
          const whoTerm = x.who ? `(${whoAnySql(x.who)}) and (${rowScope})` : 'false';
          return `        (${x.from === '*' ? '' : `old.${q(cn)} = ${lit(x.from)} and `}new.${q(cn)} = ${lit(x.to)} and (${byTerm} or ${whoTerm}))`;
        });
        return `    if app_builder.uid() is not null and new.${q(cn)} is distinct from old.${q(cn)} then\n      if not ${closed(`\n${terms.join(' or\n')}\n      `)} then\n        raise exception using errcode = 'P0001', message = 'transition_not_allowed';\n      end if;\n    end if;`;
      }),
    ];
    const rowRules = [
      ...copyCols.map((c) => `    if new.${q(c.serverSet.from.via)} is distinct from old.${q(c.serverSet.from.via)} or new.${q(c.name)} is distinct from old.${q(c.name)} then\n      if new.${q(c.serverSet.from.via)} is not null then\n${copySql(c, t, 'new')}\n      else\n        new.${q(c.name)} := null;\n      end if;\n    end if;`),
      ...t.columns.filter((c) => c.serverSet && c.serverSet.kind === 'now_on_update').map((c) => `    new.${q(c.name)} := pg_catalog.now();`),
    ];
    if (updLines.length || rowRules.length || ownerRules.length) {
      const writable = t.columns.filter((c) => !c.serverSet).flatMap(physical);
      const rowCtx = whichCtx(t, 'old', 'app_builder.uid()');
      const blocks = updLines.map((a) => {
        const fields = (a.fields ? a.fields.flatMap((f) => physical(t.columns.find((c) => c.name === f))) : writable);
        const c = cond([whoSql(a.who, 'trigger'), whichSql(a.which, rowCtx)]);
        return `  if ${c} then\n    v_allowed := v_allowed operator(pg_catalog.||) array[${fields.map(lit).join(', ')}]::pg_catalog.text[];\n  end if;`;
      });
      // allowed changes of a state column: one term per transition; any other change is refused (B-2)
      const trans = governed.map((cn) => {
        const terms = (spec.transitions || []).filter((x) => x.table === t.name && x.column === cn).map((x) => {
          const from = x.from === '*' ? '' : `old.${q(cn)} = ${lit(x.from)} and `;
          return `      (${from}new.${q(cn)} = ${lit(x.to)} and (${x.who ? whoAnySql(x.who) : 'false'}))`;
        });
        return `  if new.${q(cn)} is distinct from old.${q(cn)} then\n    if not ${closed(`\n${terms.join(' or\n')}\n    `)} then\n      raise exception using errcode = 'P0001', message = 'transition_not_allowed';\n    end if;\n  end if;`;
      });
      const nou = t.columns.filter((c) => c.serverSet && c.serverSet.kind === 'now_on_update').map((c) => `  new.${q(c.name)} := pg_catalog.now();`);
      const cpy = t.columns.filter((c) => c.serverSet && c.serverSet.kind === 'copy' && writable.includes(c.serverSet.from.via))
        .map((c) => `  if new.${q(c.serverSet.from.via)} is distinct from old.${q(c.serverSet.from.via)} then\n    if new.${q(c.serverSet.from.via)} is not null then\n${copySql(c, t, 'new')}\n    else\n      new.${q(c.name)} := null;\n    end if;\n  end if;`);
      const fname = `trg_${t.name}_bu`;
      const buBody = ['declare', '  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];', 'begin', `  if ${ownerCheck} then`, ...ownerRules, ...rowRules, '    return new;', '  end if;', ...blocks,
        '  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then',
        "    raise exception using errcode = 'P0001', message = 'field_not_allowed';", '  end if;', ...trans, ...nou, ...cpy, '  return new;', 'end'].join('\n');
      triggerSql.push(`create function ${fn(fname)}() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as ${dollarQuote(buBody)};`);
      triggerSql.push(`create trigger ${q('trg_bu')} before update on ${rel(t)} for each row execute function ${fn(fname)}();`);
      parts.triggers.push({ table: t.name, name: 'trg_bu', sql: triggerSql[triggerSql.length - 1] });
      expected.functions.push(`${app}.${fname}`);
      expected.triggers[tn(t)].push('trg_bu');
    }
  }

  // ---- invariants (R5): one check function per invariant, run by DEFERRED constraint triggers on both tables ---------------------------
  // The check runs at commit, as the app owner role (so row level security never hides rows from it), in the transaction's own snapshot; under
  // SERIALIZABLE two transactions that each pass on their snapshot but would break the condition together make one of them fail with 40001 (retried).
  for (const inv of spec.invariants || []) {
    const pt = tables.get(inv.table);
    const ct = tables.get(inv.of.table);
    const sumExpr = inv.of.sum === undefined ? 'pg_catalog.count(*)'
      : `pg_catalog.sum(c.${q(typeof inv.of.sum === 'string' ? inv.of.sum : inv.of.sum.column)}${inv.of.sum.times !== undefined ? ` * c.${q(inv.of.sum.times)}` : ''})`;
    const agg = `(select ${sumExpr} from ${rel(ct)} c where c.${q(inv.of.via)} = p."id"${inv.of.where ? ` and c.${q(inv.of.where.field)} = ${lit(inv.of.where.equals)}` : ''})`;
    const rhs = inv.column !== undefined ? `p.${q(inv.column)}` : lit(inv.value);
    const holds = `coalesce(${agg}, 0) ${inv.op} ${rhs}`;
    // R12-1/R12-2: a child row whose input is empty is a violation (sum() would skip it); an empty cap makes `holds` NULL, which is a violation too
    const emptyIn = [inv.of.via, ...(inv.of.sum === undefined ? [] : [typeof inv.of.sum === 'string' ? inv.of.sum : inv.of.sum.column, ...(inv.of.sum.times !== undefined ? [inv.of.sum.times] : [])]), ...(inv.of.where ? [inv.of.where.field] : [])]
      .map((cn) => `c.${q(cn)} is null`).join(' or ');
    const viol = `((exists (select 1 from ${rel(ct)} c where c.${q(inv.of.via)} = p."id" and (${emptyIn}))) or not coalesce(${holds}, false))`;
    const test = inv.column !== undefined && inv.op === '=' ? `p.${q(inv.column)} is not null and ${viol}` : viol;
    const check = addHelper(`inv|${inv.name}`, 'inv', inv.name, [['pid', 'pg_catalog.uuid']], 'pg_catalog.bool',
      () => `select not exists (select 1 from ${rel(pt)} p where p."id" = pid and ${test});`, null, { volatile: true });
    const raise = `      raise exception using errcode = 'P0001', message = 'invariant_violated', detail = ${lit(inv.name)};`;
    const addTrigger = (table, suffix, when, body) => {
      const fname = `trg_${table.name}_inv_${inv.name}_${suffix}`;
      const tname = `trg_inv_${inv.name}_${suffix}`;
      triggerSql.push(`create function ${fn(fname)}() returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as ${dollarQuote(body)};`);
      triggerSql.push(`create constraint trigger ${q(tname)} after ${when} on ${rel(table)} deferrable initially deferred for each row execute function ${fn(fname)}();`);
      parts.triggers.push({ table: table.name, name: tname, sql: triggerSql[triggerSql.length - 1], invariant: inv.name });
      expected.functions.push(`${app}.${fname}`);
      expected.triggers[tn(table)].push(tname);
    };
    addTrigger(pt, 'p', inv.column !== undefined ? `insert or update of ${q(inv.column)}` : 'insert',
      `begin\n    if not app_builder.is_serializable() then\n      raise exception using errcode = 'P0001', message = 'not_serializable';\n    end if;\n    if not ${closed(`${check}(new."id")`)} then\n${raise}\n    end if;\n  return null;\nend`);
    const watched = [...new Set([inv.of.via, ...(inv.of.sum === undefined ? [] : [typeof inv.of.sum === 'string' ? inv.of.sum : inv.of.sum.column, ...(inv.of.sum.times !== undefined ? [inv.of.sum.times] : [])]),
      ...(inv.of.where ? [inv.of.where.field] : [])])];
    addTrigger(ct, 'c', `insert or update of ${watched.map(q).join(', ')} or delete`,
      `declare\n  v_new pg_catalog.uuid;\n  v_old pg_catalog.uuid;\nbegin\n  if not app_builder.is_serializable() then\n    raise exception using errcode = 'P0001', message = 'not_serializable';\n  end if;\n  if tg_op = 'DELETE' then\n    v_old := old.${q(inv.of.via)};\n  elsif tg_op = 'INSERT' then\n    v_new := new.${q(inv.of.via)};\n  else\n    v_new := new.${q(inv.of.via)};\n    v_old := old.${q(inv.of.via)};\n  end if;\n`
      + `  if v_new is not null and not ${closed(`${check}(v_new)`)} then\n${raise}\n  end if;\n  if v_old is not null and v_old is distinct from v_new and not ${closed(`${check}(v_old)`)} then\n${raise}\n  end if;\n  return null;\nend`);
  }

  // ---- privileges, RLS ---------------------------------------------------
  for (const t of ordered) {
    const lines = linesByTable.get(t.name).filter((a) => a.who !== 'nobody');
    const authCmds = new Set(lines.flatMap((a) => a.can.map((c) => CMD[c])));
    emit(`revoke all on table ${rel(t)} from public, anon, authenticated, service_role${R === 'authenticated' ? '' : `, ${R}`};`);
    if (authCmds.size) emit(`grant ${['select', 'insert', 'update', 'delete'].filter((c) => authCmds.has(c)).join(', ')} on table ${rel(t)} to ${R};`);
    if (lines.some((a) => a.who === 'anyone')) emit(`grant select on table ${rel(t)} to anon;`);
    emit(`alter table ${rel(t)} enable row level security;`);
  }

  // ---- derived values: views evaluated with the caller's rights (B-3) ---------------------------------------------------------------
  // built before the helpers are emitted: a where-clause may need one
  const viewSql = [];
  for (const d of spec.derived || []) {
    const vname = `${app}__${d.name}`;
    let select;
    if (d.kind === 'time_refill') {
      const t = tables.get(d.table);
      const vis = whoAnySql(d.visibleTo || ['member']);
      select = `select x."id" as "id", x.${q(t.owner)} as "grp",\n  coalesce(least(${d.max}, x.${q(d.stored)} + greatest(0, pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.now() operator(pg_catalog.-) x.${q(d.at)}) / ${everySeconds(d.every)})::pg_catalog.int4)), x.${q(d.stored)})::pg_catalog.int4 as "val"\n`
        + `  from ${rel(t)} x where (${vis})`;
    } else {
      const [tname, cname] = d.of.split('.');
      const t = tables.get(tname);
      const g = /^(?:day\(([a-z0-9_]+)\)|([a-z0-9_]+))$/.exec(d.groupBy);
      const gcol = g[1] || g[2];
      const gtype = gcol === 'created_at' ? 'timestamp' : t.columns.find((c) => c.name === gcol).type;
      const grp = g[1] ? (gtype === 'date' ? `x.${q(gcol)}` : `pg_catalog.timezone('UTC', x.${q(gcol)})::pg_catalog.date`) : `x.${q(gcol)}`;
      const agg = d.kind === 'count' ? `pg_catalog.count(x.${q(cname)})::pg_catalog.int8` : `pg_catalog.${d.kind}(x.${q(cname)})::pg_catalog.numeric`;
      const where = d.where ? whichSql(d.where, whichCtx(t, 'x', 'app_builder.uid()')) : 'true';
      select = `select ${grp} as "grp", ${agg} as "val"\n  from ${rel(t)} x where (${where}) and (${whoAnySql(d.visibleTo)})\n  group by 1`;
    }
    const sql = `create view public.${q(vname)} with (security_invoker = true) as\n${select};`;
    viewSql.push(sql, `alter view public.${q(vname)} owner to ${q(ownerRole)};`, `revoke all on table public.${q(vname)} from public, anon, authenticated, service_role${R === 'authenticated' ? '' : `, ${R}`};`,
      `grant select on table public.${q(vname)} to ${R};`);
    parts.views.push({ name: d.name, view: vname, sql });
    expected.relations.push(vname);
  }

  // ---- actions (A-6) ----------------------------------------------------------------------------------------------------------------------
  // One function per action: public.P__name. The platform's guard is prepended INSIDE the same BEGIN ATOMIC block, so there is no
  // unguarded inner function to call. Elevated = SECURITY DEFINER owned by the app owner role (RLS does not apply, only this app's
  // tables are reachable: the body allow-list says so); not elevated = SECURITY INVOKER (the caller's policies and triggers apply).
  const actionSql = [];
  const actionSigs = [];
  for (const a of spec.actions || []) {
    const fname = `${app}__${a.name}`;
    const args = (a.args || []).map((x) => `${x.name} ${ARG_TYPES[x.type]}`);
    const sigTypes = (a.args || []).map((x) => SIG_TYPES[ARG_TYPES[x.type]]);
    const ret = a.returns === undefined ? 'void' : (a.returns === 'void' ? 'void' : ARG_TYPES[a.returns]);
    // R6: refuses a transaction that is not SERIALIZABLE (fail closed). R5: no lock. Calls that read and then write cannot race because the API roles run SERIALIZABLE (apps-db: alter role ... set
    // default_transaction_isolation) and a conflict is retried by PostgREST; a calculated value is checked at commit by its declared invariant.
    // R10-1: the running action's name, as a transaction-local setting only this prologue sets (an action body cannot call set_config: the allow-list has no such function; a client has no SQL path)
    // R13-1: a numeric / date / timestamp argument that is not finite is refused before anything else runs (NULL is left to the body, as before)
    const finiteArgs = (a.args || []).filter((x) => finiteCond(x.name, x.type)).map((x) => `select app_builder.require(coalesce((${finiteCond(x.name, x.type)}), true), 'bad_value');`).join('\n  ');
    const guard = `select pg_catalog.set_config('app_builder.action', ${lit(a.name)}, true);\n  select app_builder.require(app_builder.is_serializable(), 'not_serializable');`
      + `${finiteArgs ? `\n  ${finiteArgs}` : ''}\n  select app_builder.require(app_builder.in_app(${lit(app)}) and app_builder.app_writable(${lit(app)}) and (${whoAnySql(a.who)}), 'not_allowed');`;
    const modelBody = a.body.trim().replace(/;\s*$/, '');
    const body = modelBody.replace(/^begin\s+atomic/i, `begin atomic\n  ${guard}\n`);
    const sql = `create function public.${q(fname)}(${args.join(', ')}) returns ${ret === 'void' ? 'void' : ret} language sql ${a.elevated ? 'security definer' : 'security invoker'} set search_path = pg_catalog, pg_temp\n${body};`;
    const sig = `public.${q(fname)}(${sigTypes.join(', ')})`;
    actionSql.push(sql, `alter function ${sig} owner to ${q(ownerRole)};`, `revoke all on function ${sig} from public, anon, authenticated, service_role${R === 'authenticated' ? '' : `, ${R}`};`,
      `grant execute on function ${sig} to ${R};`);
    if (shared) actionSql.push(`select app_builder.assert_function(${lit(app)}, ${lit(sig)}::pg_catalog.regprocedure, array[${ACTION_FUNCS.map(lit).join(', ')}]::pg_catalog.text[]);`);
    actionSigs.push({ name: a.name, fname, sig, text: `public.${fname}(${sigTypes.join(', ')})`, args: a.args || [] });
    parts.actions.push({ name: a.name, fname, sql, guard, who: a.who, elevated: a.elevated });
    expected.functions.push(`public.${fname}`);
  }

  // helper functions (created now that policies, triggers and views have asked for them)
  for (const h of helpers) {
    const sigArgs = h.args.map((x) => x[1]).join(', ');
    const sql = `create function ${fn(h.name)}(${h.args.map((x) => `${x[0]} ${x[1]}`).join(', ')}) returns ${h.ret} language sql ${h.volatile ? 'volatile' : 'stable'} security ${h.invoker ? 'invoker' : 'definer'} set search_path = pg_catalog, pg_temp\nbegin atomic\n  ${h.body}\nend;`;
    emit(sql);
    emit(`alter function ${fn(h.name)}(${sigArgs}) owner to ${q(ownerRole)};`);
    emit(`revoke all on function ${fn(h.name)}(${sigArgs}) from public, anon, authenticated, service_role${R === 'authenticated' ? '' : `, ${R}`};`);
    if (h.grantTo) emit(`grant execute on function ${fn(h.name)}(${sigArgs}) to ${h.grantTo};`);
    expected.functions.push(`${app}.${h.name}`);
    parts.helpers.push({ kind: h.kind, name: h.name, args: h.args, ret: h.ret, body: h.body, sql, invoker: h.invoker, grantTo: h.grantTo, volatile: h.volatile });
  }
  for (const s of triggerSql) {
    emit(s);
    const m = /^create function ("[^"]+"\."[^"]+")\(\)/.exec(s);
    if (m) {
      emit(`alter function ${m[1]}() owner to ${q(ownerRole)};`);
      emit(`revoke all on function ${m[1]}() from public, anon, authenticated, service_role${R === 'authenticated' ? '' : `, ${R}`};`);
    }
  }
  policySql.forEach(emit);
  viewSql.forEach(emit);
  actionSql.forEach(emit);

  expected.relations.sort();
  expected.functions.sort();
  if (shared) {
    emit(`select app_builder.set_expected(${lit(app)}, ${lit(projectId)}, ${lit(JSON.stringify(expected))}::pg_catalog.jsonb);`);
    emit(`select app_builder.record_oids(${lit(app)}, ${lit(projectId)});`);
  }
  emit(`revoke create on schema public from ${q(ownerRole)};`);
  if (shared) emit(`select app_builder.record_snapshot(${lit(app)}, ${lit(projectId)});`);
  else emit(`select app_builder.record_dedicated(${lit(app)});`);
  // apply.js runs everything up to here, checks the stored action definitions, and only then commits
  const head = `${out.join('\n\n')}\n`;
  emit('commit;');
  return { app, target, ownerRole, sql: `${out.join('\n\n')}\n`, sqlHead: head, expected, parts, actions: actionSigs, tableNames: spec.tables.map((t) => t.name),
    refColumns: [...new Set(spec.tables.flatMap((t) => t.columns.filter((c) => c.type === 'ref').map((c) => c.name)))] };
}

module.exports = { compile, SpecError, NotCompiledYet, assertCompilable, physical, everySeconds };
