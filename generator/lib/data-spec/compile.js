// Spec -> SQL (design section B). One spec, one target: 'shared' is the
// wall-and-roster database every pre-publication app lives in. 'dedicated'
// (the app's own Supabase project after publication) is the seam the design
// keeps open; it throws not_compiled_yet until that milestone.
//
// Every name and literal passes through sqlq.js; no text of the model ends up
// in SQL except as a quoted identifier or a quoted literal. Trigger function
// bodies are fixed templates with those values filled in.
//
// The script is meant to be run by the platform's admin connection, once, on
// an app that app_builder.provision_app(...) already created. It sets its own
// search_path / standard_conforming_strings, so the result does not depend on
// the session it runs in (review X3, X7).
const { validateSpec } = require('./validate');
const { quoteIdent: q, quoteLiteral: lit } = require('./sqlq');
const { whichSql, NotCompiledYet } = require('./which');

class SpecError extends Error {
  constructor(errors) {
    super(`invalid spec: ${errors.slice(0, 5).map((e) => `${e.path} ${e.code}`).join('; ')}${errors.length > 5 ? ` (+${errors.length - 5} more)` : ''}`);
    this.code = 'invalid_spec';
    this.errors = errors;
  }
}

const TYPE_SQL = { int: 'pg_catalog.int4', money: 'pg_catalog.int8', numeric: 'pg_catalog.numeric', bool: 'pg_catalog.bool', date: 'pg_catalog.date',
  timestamp: 'pg_catalog.timestamptz', text: 'pg_catalog.text', enum: 'pg_catalog.text', user: 'pg_catalog.uuid', ref: 'pg_catalog.uuid' };
const CMD = { read: 'select', create: 'insert', update: 'update', delete: 'delete' };
const CMD_TAG = { read: 'sel', create: 'ins', update: 'upd', delete: 'del' };
const ON_DELETE_SQL = { cascade: 'cascade', set_null: 'set null', restrict: 'restrict' };

const whichKinds = (w, acc = new Set()) => {
  if (w.and) w.and.forEach((x) => whichKinds(x, acc));
  else if (w.or) w.or.forEach((x) => whichKinds(x, acc));
  else if (w.parent !== undefined) { acc.add('parent'); whichKinds(w.which, acc); } else acc.add(Object.keys(w)[0]);
  return acc;
};

function assertCompilable(spec) {
  for (const k of ['transitions', 'limits', 'derived', 'actions', 'automations', 'schedules', 'realtime', 'files']) {
    if (Array.isArray(spec[k]) && spec[k].length > 0) throw new NotCompiledYet(`"${k}" (later milestone)`);
  }
  for (const t of spec.tables) {
    if (t.softDelete) throw new NotCompiledYet(`table "${t.name}": softDelete`);
    if (t.group) throw new NotCompiledYet(`table "${t.name}": group`);
    for (const c of t.columns) {
      if (c.type === 'file') throw new NotCompiledYet(`column "${t.name}.${c.name}": file`);
      if (c.serverSet && ['copy', 'action_only'].includes(c.serverSet.kind)) throw new NotCompiledYet(`column "${t.name}.${c.name}": serverSet ${c.serverSet.kind}`);
    }
  }
  for (const a of spec.access) {
    for (const kind of whichKinds(a.which)) if (['member', 'notBlocked'].includes(kind)) throw new NotCompiledYet(`access which "${kind}"`);
  }
}

// Physical column names of a spec column (geo -> two).
const physical = (c) => (c.type === 'geo' ? [`${c.name}_lat`, `${c.name}_lng`] : [c.name]);

function columnDdl(app, t, c) {
  const nn = c.required ? ' not null' : '';
  if (c.type === 'geo') {
    return [`${q(`${c.name}_lat`)} pg_catalog.float8${nn} check (${q(`${c.name}_lat`)} between -90 and 90)`,
            `${q(`${c.name}_lng`)} pg_catalog.float8${nn} check (${q(`${c.name}_lng`)} between -180 and 180)`];
  }
  let s = `${q(c.name)} ${TYPE_SQL[c.type]}${nn}`;
  if (c.default !== undefined) {
    s += ` default ${lit(c.default)}${['date', 'timestamp'].includes(c.type) ? `::${TYPE_SQL[c.type]}` : ''}`;
  }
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
  (t.checks || []).forEach((c) => {
    if (c.kind === 'range') {
      const parts = [];
      if (c.min !== undefined) parts.push(`${colName(c.column)} >= ${lit(c.min)}`);
      if (c.max !== undefined) parts.push(`${colName(c.column)} <= ${lit(c.max)}`);
      out.push(`constraint ${name()} check (${parts.join(' and ')})`);
    } else if (c.kind === 'not_negative') out.push(`constraint ${name()} check (${colName(c.column)} >= 0)`);
    else if (c.kind === 'compare') {
      const right = typeof c.right === 'string' && t.columns.some((x) => x.name === c.right) ? colName(c.right) : lit(c.right);
      out.push(`constraint ${name()} check (${colName(c.left)} ${c.op} ${right})`);
    } else if (c.kind === 'required_if') {
      out.push(`constraint ${name()} check (${colName(c.when.column)} is distinct from ${lit(c.when.equals)} or ${colName(c.column)} is not null)`);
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
// is rejected, and the script itself asserts the prefix belongs to the project.
function compile(spec, { target = 'shared', prefix, projectId } = {}) {
  if (typeof prefix !== 'string' || typeof projectId !== 'string' || !prefix || !projectId) {
    throw new SpecError([{ path: '$', code: 'app_not_bound', message: 'compile needs the provisioned prefix and project id (from the platform record)' }]);
  }
  const v = validateSpec(spec);
  if (!v.ok) throw new SpecError(v.errors);
  if (spec.app !== prefix) {
    throw new SpecError([{ path: '$.app', code: 'app_mismatch', message: `the spec names app "${spec.app}" but the provisioned app is "${prefix}"` }]);
  }
  if (target !== 'shared') throw new NotCompiledYet(`target "${target}"`);
  assertCompilable(spec);

  const app = prefix;
  const ownerRole = `app_${app}_owner`;
  const tables = new Map(spec.tables.map((t) => [t.name, t]));
  const tn = (t) => `${app}__${t.name}`;                       // physical table name
  const rel = (t) => `public.${q(tn(t))}`;
  const fn = (name) => `${q(app)}.${q(name)}`;                 // function in schema P
  const out = [];
  const emit = (s) => out.push(s);
  const expected = { relations: [], policies: {}, triggers: {}, functions: [] };

  // parent functions (SQL-standard, definer, owned by the app owner role): the
  // parent's rule is evaluated without RLS recursion (design B-4).
  const parentFns = new Map();     // key -> { name, sql }
  const parentFn = (parentName, which) => {
    const key = `${parentName}|${JSON.stringify(which)}`;
    if (!parentFns.has(key)) {
      const name = `chk_${parentName}_${parentFns.size + 1}`;
      const pt = tables.get(parentName);
      const body = whichSql(which, { tables, table: pt, row: 'x', uid: 'app_builder.uid()', parentFn });
      parentFns.set(key, { name, parent: pt, body });
    }
    return fn(parentFns.get(key).name);
  };

  emit(`-- Compiled by generator/lib/data-spec from the spec of app "${app}" (target shared). Run once, by the platform admin connection,`);
  emit(`-- after app_builder.provision_app('${app}', ...). Do not edit; change the spec and compile again.`);
  emit('begin;');
  emit('set local search_path = pg_catalog, pg_temp;');
  emit('set local standard_conforming_strings = on;');
  emit('set local check_function_bodies = on;');
  emit(`select app_builder.assert_project(${lit(app)}, ${lit(projectId)});`);
  emit(`select app_builder.configure_app(${lit(app)}, ${lit(projectId)}, ${lit(JSON.stringify(spec.join))}::pg_catalog.jsonb, ${lit(JSON.stringify((spec.roles || []).map((r) => ({
    name: r.name, grantedBy: r.grantedBy, ...(r.max !== undefined ? { max: r.max } : {}), ...(r.canSuspend ? { canSuspend: true } : {}) }))))}::pg_catalog.jsonb);`);
  emit(`grant create on schema public to ${q(ownerRole)};`);

  // ---- tables ------------------------------------------------------------
  const ordered = sortRefs(spec.tables);
  for (const t of ordered) {
    const cols = [`"id" pg_catalog.uuid primary key default pg_catalog.gen_random_uuid()`,
      `"created_at" pg_catalog.timestamptz not null default pg_catalog.now()`];
    t.columns.forEach((c) => cols.push(...columnDdl(app, t, c)));
    cols.push(...tableChecks(tn(t), t));
    emit(`create table ${rel(t)} (\n  ${cols.join(',\n  ')}\n);`);
    emit(`alter table ${rel(t)} owner to ${q(ownerRole)};`);
    expected.relations.push(tn(t));
    expected.policies[tn(t)] = [];
    expected.triggers[tn(t)] = [];
  }

  // ---- parent functions need every table; collect them while building policies
  const linesByTable = new Map(spec.tables.map((t) => [t.name, []]));
  spec.access.forEach((a) => linesByTable.get(a.what).push(a));

  const whoSql = (who, mode) => {
    if (who === 'member' || who === 'anyone') return null;
    if (who === 'nobody') return 'false';
    return mode === 'policy' ? `(select app_builder.has_role(${lit(app)}, ${lit(who.role)}))` : `app_builder.has_role(${lit(app)}, ${lit(who.role)})`;
  };
  const cond = (parts) => { const p = parts.filter((x) => x && x !== 'true'); return p.length ? p.join(' and ') : 'true'; };

  const policySql = [];
  const triggerSql = [];
  const parts = { policies: [], triggers: [] };       // structured copies of the statements below (used by the mutation test)
  for (const t of ordered) {
    const lines = linesByTable.get(t.name);
    const pol = expected.policies[tn(t)];
    // wall (design B-2): restrictive, so it AND-s with every statement line
    const wall = [
      ['app_builder_wall', 'all', 'authenticated', `(select app_builder.in_app(${lit(app)}))`, `(select app_builder.in_app(${lit(app)}))`],
      ['app_builder_open', 'select', 'public', `(select app_builder.app_open(${lit(app)}))`, null],
      ['app_builder_frozen_i', 'insert', 'public', null, `(select app_builder.app_writable(${lit(app)}))`],
      ['app_builder_frozen_u', 'update', 'public', `(select app_builder.app_writable(${lit(app)}))`, `(select app_builder.app_writable(${lit(app)}))`],
      ['app_builder_frozen_d', 'delete', 'public', `(select app_builder.app_writable(${lit(app)}))`, null]];
    for (const [name, cmd, to, using, check] of wall) {
      pol.push(name);
      const sql = `create policy ${q(name)} on ${rel(t)} as restrictive for ${cmd} to ${to}${using ? ` using (${using})` : ''}${check ? ` with check (${check})` : ''};`;
      policySql.push(sql);
      parts.policies.push({ table: t.name, name, wall: true, cmd, to, using, check, sql,
        render: (u, k) => `create policy ${q(name)} on ${rel(t)} as restrictive for ${cmd} to ${to}${u ? ` using (${u})` : ''}${k ? ` with check (${k})` : ''};` });
    }
    const counters = { read: 0, create: 0, update: 0, delete: 0 };
    const uidP = '(select app_builder.uid())';
    const policyWhich = (w) => whichSql(w, { tables, table: t, row: '', uid: uidP, parentFn });
    lines.forEach((a) => {
      if (a.who === 'nobody') return;
      const to = a.who === 'anyone' ? 'anon, authenticated' : 'authenticated';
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
    const serverCols = t.columns.filter((c) => c.serverSet);
    const ownerCheck = `current_user operator(pg_catalog.=) ${lit(ownerRole)}::pg_catalog.name`;
    if (serverCols.length) {
      const stmts = [];
      for (const c of serverCols) {
        if (c.serverSet.kind === 'uid') {
          stmts.push(`  if ${ownerCheck} then\n    new.${q(c.name)} := coalesce(new.${q(c.name)}, app_builder.uid());\n  else\n    new.${q(c.name)} := app_builder.uid();\n  end if;`);
        } else if (['now', 'now_on_update'].includes(c.serverSet.kind)) stmts.push(`  new.${q(c.name)} := pg_catalog.now();`);
      }
      const fname = `trg_${t.name}_bi`;
      triggerSql.push(`create function ${fn(fname)}() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as ${dollarQuote(`begin\n${stmts.join('\n')}\n  return new;\nend`)};`);
      triggerSql.push(`create trigger ${q('trg_bi')} before insert on ${rel(t)} for each row execute function ${fn(fname)}();`);
      parts.triggers.push({ table: t.name, name: 'trg_bi', sql: triggerSql[triggerSql.length - 1] });
      expected.functions.push(`${app}.${fname}`);
      expected.triggers[tn(t)].push('trg_bi');
    }
    const updLines = lines.filter((a) => a.can.includes('update') && a.who !== 'nobody');
    if (updLines.length) {
      const writable = t.columns.filter((c) => !c.serverSet).flatMap(physical);
      const rowCtx = { tables, table: t, row: 'old', uid: 'app_builder.uid()', parentFn };
      const blocks = updLines.map((a) => {
        const fields = (a.fields ? a.fields.flatMap((f) => physical(t.columns.find((c) => c.name === f))) : writable);
        const c = cond([whoSql(a.who, 'trigger'), whichSql(a.which, rowCtx)]);
        return `  if ${c} then\n    v_allowed := v_allowed operator(pg_catalog.||) array[${fields.map(lit).join(', ')}]::pg_catalog.text[];\n  end if;`;
      });
      const nou = t.columns.filter((c) => c.serverSet && c.serverSet.kind === 'now_on_update').map((c) => `  new.${q(c.name)} := pg_catalog.now();`);
      const fname = `trg_${t.name}_bu`;
      const buBody = ['declare', '  v_allowed pg_catalog.text[] := array[]::pg_catalog.text[];', 'begin', `  if ${ownerCheck} then`, '    return new;', '  end if;', ...blocks,
        '  if (pg_catalog.to_jsonb(new) operator(pg_catalog.-) v_allowed) is distinct from (pg_catalog.to_jsonb(old) operator(pg_catalog.-) v_allowed) then',
        "    raise exception using errcode = 'P0001', message = 'field_not_allowed';", '  end if;', ...nou, '  return new;', 'end'].join('\n');
      triggerSql.push(`create function ${fn(fname)}() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as ${dollarQuote(buBody)};`);
      triggerSql.push(`create trigger ${q('trg_bu')} before update on ${rel(t)} for each row execute function ${fn(fname)}();`);
      parts.triggers.push({ table: t.name, name: 'trg_bu', sql: triggerSql[triggerSql.length - 1] });
      expected.functions.push(`${app}.${fname}`);
      expected.triggers[tn(t)].push('trg_bu');
    }
  }

  // ---- privileges, RLS ---------------------------------------------------
  for (const t of ordered) {
    const lines = linesByTable.get(t.name).filter((a) => a.who !== 'nobody');
    const authCmds = new Set(lines.flatMap((a) => a.can.map((c) => CMD[c])));
    emit(`revoke all on table ${rel(t)} from public, anon, authenticated, service_role;`);
    if (authCmds.size) emit(`grant ${['select', 'insert', 'update', 'delete'].filter((c) => authCmds.has(c)).join(', ')} on table ${rel(t)} to authenticated;`);
    if (lines.some((a) => a.who === 'anyone')) emit(`grant select on table ${rel(t)} to anon;`);
    emit(`alter table ${rel(t)} enable row level security;`);
  }

  // parent helper functions (created now that policies are rendered)
  for (const { name, parent, body } of parentFns.values()) {
    emit(`create function ${fn(name)}(pid pg_catalog.uuid) returns pg_catalog.bool language sql stable security definer set search_path = pg_catalog, pg_temp\nbegin atomic\n  select exists (select 1 from ${rel(parent)} x where x."id" = pid and ${body});\nend;`);
    emit(`alter function ${fn(name)}(pg_catalog.uuid) owner to ${q(ownerRole)};`);
    emit(`revoke all on function ${fn(name)}(pg_catalog.uuid) from public, anon, authenticated, service_role;`);
    emit(`grant execute on function ${fn(name)}(pg_catalog.uuid) to anon, authenticated;`);
    expected.functions.push(`${app}.${name}`);
  }
  for (const s of triggerSql) {
    emit(s);
    const m = /^create function ("[^"]+"\."[^"]+")\(\)/.exec(s);
    if (m) {
      emit(`alter function ${m[1]}() owner to ${q(ownerRole)};`);
      emit(`revoke all on function ${m[1]}() from public, anon, authenticated, service_role;`);
    }
  }
  policySql.forEach(emit);

  expected.relations.sort();
  expected.functions.sort();
  emit(`select app_builder.set_expected(${lit(app)}, ${lit(projectId)}, ${lit(JSON.stringify(expected))}::pg_catalog.jsonb);`);
  emit(`select app_builder.record_oids(${lit(app)}, ${lit(projectId)});`);
  emit(`revoke create on schema public from ${q(ownerRole)};`);
  emit('commit;');
  return { app, target, ownerRole, sql: `${out.join('\n\n')}\n`, expected, parts };
}

module.exports = { compile, SpecError, NotCompiledYet, assertCompilable, physical };
