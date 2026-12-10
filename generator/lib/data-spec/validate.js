// Spec validator (docs/research/data-spec-design.md section A). Closed
// grammar: anything not described there is an error, including unknown keys.
// validateSpec never throws on bad input; it returns every error it finds
// with a path, so the model (later) or a reviewer can fix them in one pass.
//
// What it accepts is the full grammar of section A. What the compiler can
// emit today is narrower (see compile.js `assertCompilable`); the rest is
// rejected THERE with `not_compiled_yet`, never silently dropped.
const { SQL_RESERVED, AUTO_COLUMNS, RESERVED_APPS, RESERVED_ROLE_WORDS } = require('./reserved');
const { validateActionBody } = require('./action-validator');

const { IDENT } = require('./names');
const MAX = { tables: 40, columns: 40, access: 200, roles: 20, enumValues: 50, which: 3 };
const COLUMN_TYPES = ['text', 'int', 'money', 'numeric', 'bool', 'date', 'timestamp', 'enum', 'user', 'ref', 'geo', 'file'];
const TOP_KEYS = ['specVersion', 'app', 'roles', 'join', 'tables', 'access', 'transitions', 'limits', 'derived', 'actions', 'automations', 'schedules', 'realtime', 'files'];
const COMMANDS = ['read', 'create', 'update', 'delete'];
const ON_DELETE = ['cascade', 'set_null', 'restrict'];
const CMP_OPS = ['<', '<=', '=', '<>', '>=', '>'];
const PRINTABLE = /^[^\u0000-\u001f\u007f]*$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isLiteral = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

function validateSpec(spec) {
  const errors = [];
  const err = (path, code, message) => errors.push({ path, code, message });
  const unknownKeys = (obj, allowed, path) => {
    for (const k of Object.keys(obj)) if (!allowed.includes(k)) err(`${path}.${k}`, 'unknown_key', `unknown key "${k}"`);
  };
  const ident = (v, path, what, { max = 31 } = {}) => {
    if (typeof v !== 'string' || !IDENT.test(v) || v.length > max) { err(path, 'bad_identifier', `${what} must match ${IDENT} and be at most ${max} characters`); return false; }
    if (SQL_RESERVED.has(v) || /^(app_builder|pg_)/.test(v)) { err(path, 'reserved_name', `"${v}" is reserved`); return false; }
    return true;
  };
  const label = (v, path, max = 60) => {
    if (typeof v !== 'string' || v.length === 0 || v.length > max || !PRINTABLE.test(v)) err(path, 'bad_label', `must be printable text of 1 to ${max} characters`);
  };

  if (!isObj(spec)) return { ok: false, errors: [{ path: '$', code: 'not_object', message: 'the spec must be an object' }] };
  unknownKeys(spec, TOP_KEYS, '$');
  if (spec.specVersion !== 1) err('$.specVersion', 'bad_version', 'specVersion must be 1');
  if (ident(spec.app, '$.app', 'app', { max: 30 }) && RESERVED_APPS.has(spec.app)) err('$.app', 'reserved_name', `"${spec.app}" is a reserved schema name`);

  // ---- roles -------------------------------------------------------------
  const roleNames = new Set();
  const roles = spec.roles === undefined ? [] : spec.roles;
  if (!Array.isArray(roles) || roles.length > MAX.roles) err('$.roles', 'bad_roles', `roles must be an array of at most ${MAX.roles}`);
  else {
    roles.forEach((r, i) => {
      const p = `$.roles[${i}]`;
      if (!isObj(r)) return err(p, 'bad_role', 'a role must be an object');
      unknownKeys(r, ['name', 'label', 'grantedBy', 'max', 'canSuspend'], p);
      if (ident(r.name, `${p}.name`, 'role name')) {
        if (RESERVED_ROLE_WORDS.has(r.name)) err(`${p}.name`, 'reserved_name', `"${r.name}" cannot be a role name`);
        else if (roleNames.has(r.name)) err(`${p}.name`, 'duplicate', `role "${r.name}" is defined twice`);
        roleNames.add(r.name);
      }
      label(r.label, `${p}.label`);
      if (r.max !== undefined && (!Number.isInteger(r.max) || r.max < 1 || r.max > 1000)) err(`${p}.max`, 'bad_max', 'max must be an integer from 1 to 1000');
      if (r.canSuspend !== undefined && typeof r.canSuspend !== 'boolean') err(`${p}.canSuspend`, 'bad_flag', 'canSuspend must be true or false');
      const g = r.grantedBy;
      if (!isObj(g) || Object.keys(g).length !== 1) err(`${p}.grantedBy`, 'bad_granted_by', 'grantedBy must be {code:true}, {role:"x"} or {firstMember:true}');
      else if (g.code !== undefined && g.code !== true) err(`${p}.grantedBy`, 'bad_granted_by', 'code must be true');
      else if (g.firstMember !== undefined && g.firstMember !== true) err(`${p}.grantedBy`, 'bad_granted_by', 'firstMember must be true');
      else if (g.role === undefined && g.code === undefined && g.firstMember === undefined) err(`${p}.grantedBy`, 'bad_granted_by', 'unknown grantedBy form');
    });
    // granted-by roles must exist and the chain must reach a root (no cycles)
    const byName = new Map(roles.filter((r) => isObj(r) && typeof r.name === 'string').map((r) => [r.name, r]));
    roles.forEach((r, i) => {
      if (isObj(r) && isObj(r.grantedBy) && typeof r.grantedBy.role === 'string') {
        if (!byName.has(r.grantedBy.role)) err(`$.roles[${i}].grantedBy.role`, 'unknown_role', `role "${r.grantedBy.role}" is not defined`);
        else {
          const seen = new Set([r.name]);
          let cur = byName.get(r.grantedBy.role);
          while (cur && isObj(cur.grantedBy) && typeof cur.grantedBy.role === 'string') {
            if (seen.has(cur.name)) { err(`$.roles[${i}].grantedBy`, 'role_cycle', 'roles grant each other in a cycle'); break; }
            seen.add(cur.name);
            cur = byName.get(cur.grantedBy.role);
          }
        }
      }
    });
  }

  // ---- join --------------------------------------------------------------
  if (!isObj(spec.join)) err('$.join', 'bad_join', 'join is required');
  else {
    const j = spec.join;
    if (j.method === 'anyone' || j.method === 'invite_code') unknownKeys(j, ['method'], '$.join');
    else if (j.method === 'approval') {
      unknownKeys(j, ['method', 'approverRole'], '$.join');
      if (typeof j.approverRole !== 'string' || !roleNames.has(j.approverRole)) err('$.join.approverRole', 'unknown_role', 'approverRole must be a defined role');
    } else if (j.method === 'email_domain') {
      unknownKeys(j, ['method', 'domains'], '$.join');
      if (!Array.isArray(j.domains) || j.domains.length < 1 || j.domains.length > 20
          || !j.domains.every((d) => typeof d === 'string' && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d) && d.length <= 100)) {
        err('$.join.domains', 'bad_domains', 'domains must be 1 to 20 lowercase domain names');
      }
    } else err('$.join.method', 'bad_join', 'method must be anyone, invite_code, approval or email_domain');
  }

  // ---- tables ------------------------------------------------------------
  const tables = new Map();   // name -> table
  const tableList = Array.isArray(spec.tables) ? spec.tables : null;
  if (!tableList || tableList.length < 1 || tableList.length > MAX.tables) err('$.tables', 'bad_tables', `tables must be an array of 1 to ${MAX.tables}`);
  else {
    tableList.forEach((t, i) => {
      if (isObj(t) && ident(t.name, `$.tables[${i}].name`, 'table name', { max: 31 })) {
        if (tables.has(t.name)) err(`$.tables[${i}].name`, 'duplicate', `table "${t.name}" is defined twice`);
        else tables.set(t.name, t);
      }
    });
    tableList.forEach((t, i) => {
      const p = `$.tables[${i}]`;
      if (!isObj(t)) return err(p, 'bad_table', 'a table must be an object');
      unknownKeys(t, ['name', 'label', 'columns', 'owner', 'group', 'unique', 'checks', 'public', 'softDelete'], p);
      label(t.label, `${p}.label`);
      if (t.public !== undefined && !['read', 'none'].includes(t.public)) err(`${p}.public`, 'bad_public', 'public must be "read" or "none"');
      if (t.softDelete !== undefined && typeof t.softDelete !== 'boolean') err(`${p}.softDelete`, 'bad_flag', 'softDelete must be true or false');
      if (!Array.isArray(t.columns) || t.columns.length < 1 || t.columns.length > MAX.columns) return err(`${p}.columns`, 'bad_columns', `columns must be an array of 1 to ${MAX.columns}`);
      const cols = new Map();
      const physical = new Set(AUTO_COLUMNS);
      t.columns.forEach((c, ci) => {
        const cp = `${p}.columns[${ci}]`;
        if (!isObj(c)) return err(cp, 'bad_column', 'a column must be an object');
        unknownKeys(c, ['name', 'label', 'type', 'max', 'values', 'ref', 'userOnDelete', 'required', 'default', 'serverSet'], cp);
        if (!ident(c.name, `${cp}.name`, 'column name')) return;
        if (AUTO_COLUMNS.has(c.name)) return err(`${cp}.name`, 'reserved_name', `"${c.name}" is added by the platform`);
        if (cols.has(c.name)) return err(`${cp}.name`, 'duplicate', `column "${c.name}" is defined twice`);
        cols.set(c.name, c);
        const phys = c.type === 'geo' ? [`${c.name}_lat`, `${c.name}_lng`] : [c.name];
        phys.forEach((n) => { if (physical.has(n)) err(`${cp}.name`, 'duplicate', `"${n}" collides with another column`); physical.add(n); });
      });
      t.columns.forEach((c, ci) => {
        const cp = `${p}.columns[${ci}]`;
        if (!isObj(c) || typeof c.name !== 'string') return;
        label(c.label, `${cp}.label`);
        if (!COLUMN_TYPES.includes(c.type)) return err(`${cp}.type`, 'bad_type', `type must be one of ${COLUMN_TYPES.join(', ')}`);
        if (c.required !== undefined && typeof c.required !== 'boolean') err(`${cp}.required`, 'bad_flag', 'required must be true or false');
        if (c.max !== undefined && (c.type !== 'text' || !Number.isInteger(c.max) || c.max < 1 || c.max > 20000)) err(`${cp}.max`, 'bad_max', 'max is an integer 1..20000 and only for text');
        if (c.type === 'enum') {
          if (!Array.isArray(c.values) || c.values.length < 1 || c.values.length > MAX.enumValues
              || !c.values.every((v) => typeof v === 'string' && v.length >= 1 && v.length <= 40 && PRINTABLE.test(v))
              || new Set(c.values).size !== c.values.length) err(`${cp}.values`, 'bad_values', `values must be 1 to ${MAX.enumValues} distinct printable strings of at most 40 characters`);
        } else if (c.values !== undefined) err(`${cp}.values`, 'bad_values', 'values only apply to enum');
        if (c.type === 'ref') {
          if (!isObj(c.ref) || typeof c.ref.table !== 'string' || !tables.has(c.ref.table) || !ON_DELETE.includes(c.ref.onDelete)) err(`${cp}.ref`, 'bad_ref', 'ref needs {table: <a table of this spec>, onDelete: cascade|set_null|restrict}');
          else {
            unknownKeys(c.ref, ['table', 'onDelete'], `${cp}.ref`);
            if (c.ref.onDelete === 'set_null' && c.required) err(`${cp}.ref`, 'bad_ref', 'set_null needs a column that is not required');
          }
        } else if (c.ref !== undefined) err(`${cp}.ref`, 'bad_ref', 'ref only applies to the ref type');
        if (c.type === 'user') {
          if (c.userOnDelete !== undefined && !['cascade', 'set_null'].includes(c.userOnDelete)) err(`${cp}.userOnDelete`, 'bad_ref', 'userOnDelete must be cascade or set_null');
          if (c.userOnDelete === 'set_null' && c.required) err(`${cp}.userOnDelete`, 'bad_ref', 'set_null needs a column that is not required');
        } else if (c.userOnDelete !== undefined) err(`${cp}.userOnDelete`, 'bad_ref', 'userOnDelete only applies to user');
        if (c.default !== undefined) {
          const d = c.default;
          const okDefault = (c.type === 'text' && typeof d === 'string' && d.length <= (c.max || 2000) && PRINTABLE.test(d))
            || ((c.type === 'int' || c.type === 'money') && Number.isInteger(d))
            || (c.type === 'numeric' && typeof d === 'number' && Number.isFinite(d))
            || (c.type === 'bool' && typeof d === 'boolean')
            || (c.type === 'date' && typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
            || (c.type === 'timestamp' && typeof d === 'string' && /^\d{4}-\d{2}-\d{2}[T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?$/.test(d))
            || (c.type === 'enum' && Array.isArray(c.values) && c.values.includes(d));
          if (!okDefault) err(`${cp}.default`, 'bad_default', `default must be a constant of the column's type (no functions)`);
        }
        if (c.serverSet !== undefined) {
          const s = c.serverSet;
          if (!isObj(s) || typeof s.kind !== 'string') err(`${cp}.serverSet`, 'bad_server_set', 'serverSet needs a kind');
          else if (s.kind === 'uid') { unknownKeys(s, ['kind'], `${cp}.serverSet`); if (c.type !== 'user') err(`${cp}.serverSet`, 'bad_server_set', 'uid only fits a user column'); }
          else if (s.kind === 'now' || s.kind === 'now_on_update') { unknownKeys(s, ['kind'], `${cp}.serverSet`); if (c.type !== 'timestamp') err(`${cp}.serverSet`, 'bad_server_set', `${s.kind} only fits a timestamp column`); }
          else if (s.kind === 'action_only') {
            unknownKeys(s, ['kind'], `${cp}.serverSet`);
            if (['geo', 'file'].includes(c.type)) err(`${cp}.serverSet`, 'bad_server_set', 'action_only does not fit this type');
            // a client insert is answered with the column default (or null): a required column without a default could never be inserted by a client
            if (c.required && c.default === undefined) err(`${cp}.serverSet`, 'bad_server_set', 'an action_only column that is required needs a default (clients insert the default)');
          }
          else if (s.kind === 'copy') {
            unknownKeys(s, ['kind', 'from'], `${cp}.serverSet`);
            const f = s.from;
            const via = isObj(f) ? t.columns.find((x) => isObj(x) && x.name === f.via) : null;
            const ft = isObj(f) ? tables.get(f.table) : null;
            const src = isObj(f) && ft && Array.isArray(ft.columns) ? ft.columns.find((x) => isObj(x) && x.name === f.column) : null;
            if (!isObj(f) || !via || via.type !== 'ref' || !via.ref || via.ref.table !== f.table || !ft || !src) {
              err(`${cp}.serverSet.from`, 'bad_server_set', 'copy needs {table, via: <a ref column to that table>, column: <a column of it>}');
            } else if (src.type !== c.type || ['geo', 'file'].includes(c.type) || (c.type === 'enum' && JSON.stringify(src.values) !== JSON.stringify(c.values))) {
              err(`${cp}.serverSet.from`, 'bad_server_set', 'the copied column must have the same type as this one (same values for an enum)');
            }
          } else err(`${cp}.serverSet`, 'bad_server_set', 'kind must be uid, now, now_on_update, copy or action_only');
        }
      });
      if (t.owner !== undefined) {
        const oc = cols.get(t.owner);
        if (!oc || oc.type !== 'user' || !isObj(oc.serverSet) || oc.serverSet.kind !== 'uid') err(`${p}.owner`, 'bad_owner', 'owner must name a user column with serverSet {kind:"uid"}');
      }
      if (t.group !== undefined) {
        const g = t.group;
        if (!isObj(g) || !['column', 'membersTable', 'memberColumn', 'groupColumn'].every((k) => typeof g[k] === 'string')) err(`${p}.group`, 'bad_group', 'group needs column, membersTable, memberColumn, groupColumn');
        else if ((g.column !== 'id' && !cols.has(g.column)) || !tables.has(g.membersTable)) err(`${p}.group`, 'bad_group', 'group refers to a column or table that does not exist');
        else {
          unknownKeys(g, ['column', 'membersTable', 'memberColumn', 'groupColumn'], `${p}.group`);
          const mt = tables.get(g.membersTable);
          const mc = (Array.isArray(mt.columns) ? mt.columns : []).find((x) => isObj(x) && x.name === g.memberColumn);
          const gc = (Array.isArray(mt.columns) ? mt.columns : []).find((x) => isObj(x) && x.name === g.groupColumn);
          const here = g.column === 'id' ? null : cols.get(g.column);
          // the group is a row of one table: this table's `column` (or its own id) and the members table's groupColumn must both point at it
          const target = here ? (here.type === 'ref' && here.ref ? here.ref.table : null) : t.name;
          if (!mc || mc.type !== 'user' || !gc || gc.type !== 'ref' || !gc.ref || (here && here.type !== 'ref') || !target || gc.ref.table !== target) {
            err(`${p}.group`, 'bad_group', 'group needs memberColumn (a user column of the members table) and groupColumn (a ref column of the members table to the same group table that this table\'s column, or its own id, points at)');
          }
        }
      }
      if (t.unique !== undefined) {
        if (!Array.isArray(t.unique) || t.unique.length > 10 || !t.unique.every((u) => Array.isArray(u) && u.length >= 1 && u.length <= 5 && u.every((n) => cols.has(n) && cols.get(n).type !== 'geo') && new Set(u).size === u.length)) {
          err(`${p}.unique`, 'bad_unique', 'unique must be a list of lists of 1 to 5 existing, non-geo column names');
        }
      }
      if (t.checks !== undefined) {
        if (!Array.isArray(t.checks) || t.checks.length > 20) err(`${p}.checks`, 'bad_checks', 'checks must be an array of at most 20');
        else {
          t.checks.forEach((c, ki) => {
            const kp = `${p}.checks[${ki}]`;
            const col = (n) => cols.get(n);
            const numeric = (n) => col(n) && ['int', 'money', 'numeric'].includes(col(n).type);
            if (!isObj(c)) return err(kp, 'bad_check', 'a check must be an object');
            if (c.kind === 'range') {
              unknownKeys(c, ['kind', 'column', 'min', 'max'], kp);
              if (!numeric(c.column)) err(`${kp}.column`, 'bad_check', 'range needs an int, money or numeric column');
              if ((c.min === undefined && c.max === undefined) || [c.min, c.max].some((x) => x !== undefined && !Number.isFinite(x))) err(kp, 'bad_check', 'range needs a numeric min and/or max');
            } else if (c.kind === 'not_negative') {
              unknownKeys(c, ['kind', 'column'], kp);
              if (!numeric(c.column)) err(`${kp}.column`, 'bad_check', 'not_negative needs an int, money or numeric column');
            } else if (c.kind === 'compare') {
              unknownKeys(c, ['kind', 'left', 'op', 'right'], kp);
              if (!col(c.left) || !CMP_OPS.includes(c.op) || !(typeof c.right === 'string' ? (col(c.right) || true) : isLiteral(c.right))) err(kp, 'bad_check', 'compare needs left column, op and right column or literal');
              else if (typeof c.right === 'string' && !col(c.right) && col(c.left).type !== 'text' && col(c.left).type !== 'enum') err(kp, 'bad_check', 'a string on the right must be a column name or a text literal');
            } else if (c.kind === 'required_if') {
              unknownKeys(c, ['kind', 'column', 'when'], kp);
              if (!col(c.column) || !isObj(c.when) || !col(c.when.column) || !isLiteral(c.when.equals)) err(kp, 'bad_check', 'required_if needs column and when {column, equals}');
            } else err(`${kp}.kind`, 'bad_check', 'kind must be range, not_negative, compare or required_if');
          });
        }
      }
    });
    // ref cycles (creation order must exist)
    const edges = new Map([...tables].map(([n, t]) => [n, (Array.isArray(t.columns) ? t.columns : []).filter((c) => isObj(c) && c.type === 'ref' && isObj(c.ref) && tables.has(c.ref.table)).map((c) => c.ref.table)]));
    const state = new Map();
    const visit = (n) => {
      if (state.get(n) === 2) return;
      if (state.get(n) === 1) { err('$.tables', 'ref_cycle', `tables reference each other in a cycle through "${n}" (self references included)`); return; }
      state.set(n, 1);
      for (const m of edges.get(n) || []) visit(m);
      state.set(n, 2);
    };
    for (const n of edges.keys()) visit(n);
  }

  // ---- access ------------------------------------------------------------
  const colOf = (tname, cname) => {
    const t = tables.get(tname);
    return t && Array.isArray(t.columns) ? t.columns.find((c) => isObj(c) && c.name === cname) : undefined;
  };
  const checkWhich = (w, tname, path, depth) => {
    const t = tables.get(tname);
    if (!isObj(w)) return err(path, 'bad_which', 'which must be an object');
    const keys = Object.keys(w);
    const only = (...allowed) => { for (const k of keys) if (!allowed.includes(k)) err(`${path}.${k}`, 'unknown_key', `unknown key "${k}"`); };
    if (keys.includes('all')) { only('all'); if (w.all !== true) err(path, 'bad_which', 'all must be true'); return; }
    if (keys.includes('own')) {
      only('own');
      if (w.own !== true || !t || !t.owner) err(path, 'bad_which', `own needs the table "${tname}" to have an owner column`);
      return;
    }
    if (keys.includes('member')) {
      only('member');
      if (w.member !== true || !t || !t.group) err(path, 'bad_which', `member needs the table "${tname}" to have a group`);
      return;
    }
    if (keys.includes('field')) {
      only('field', 'equals');
      const c = colOf(tname, w.field);
      if (!c) return err(`${path}.field`, 'unknown_column', `"${w.field}" is not a column of "${tname}"`);
      if (w.equals === '$me') { if (c.type !== 'user') err(`${path}.equals`, 'bad_which', '$me only compares with a user column'); }
      else if (!isLiteral(w.equals) || w.equals === null) err(`${path}.equals`, 'bad_which', 'equals must be a literal or "$me"');
      else if ((c.type === 'bool') !== (typeof w.equals === 'boolean') || (['int', 'money', 'numeric'].includes(c.type) && typeof w.equals !== 'number')
               || (c.type === 'enum' && !(c.values || []).includes(w.equals)) || (['text', 'date', 'timestamp'].includes(c.type) && typeof w.equals !== 'string')
               || ['user', 'ref', 'geo', 'file'].includes(c.type)) err(`${path}.equals`, 'bad_which', `the literal does not fit the type of "${w.field}"`);
      return;
    }
    if (keys.includes('fieldIn')) {
      only('fieldIn', 'values');
      const c = colOf(tname, w.fieldIn);
      if (!c) return err(`${path}.fieldIn`, 'unknown_column', `"${w.fieldIn}" is not a column of "${tname}"`);
      if (!Array.isArray(w.values) || w.values.length < 1 || w.values.length > 50 || !w.values.every((v) => isLiteral(v) && v !== null && (typeof v === 'string' || typeof v === 'number'))
          || !['text', 'enum', 'int', 'money', 'numeric'].includes(c.type)
          || (c.type === 'enum' && !w.values.every((v) => (c.values || []).includes(v)))) err(`${path}.values`, 'bad_which', 'values must be 1 to 50 literals that fit the column');
      return;
    }
    if (keys.includes('participant')) {
      only('participant');
      if (!Array.isArray(w.participant) || w.participant.length !== 2 || !w.participant.every((n) => colOf(tname, n) && colOf(tname, n).type === 'user')) err(path, 'bad_which', 'participant needs two user columns');
      return;
    }
    if (keys.includes('parent')) {
      only('parent', 'via', 'which');
      if (depth >= MAX.which) return err(path, 'too_deep', `which nests deeper than ${MAX.which}`);
      const via = colOf(tname, w.via);
      if (!via || via.type !== 'ref' || !via.ref || via.ref.table !== w.parent || !tables.has(w.parent)) return err(path, 'bad_which', 'parent needs via = a ref column of this table that points at that parent table');
      return checkWhich(w.which, w.parent, `${path}.which`, depth + 1);
    }
    if (keys.includes('notBlocked')) {
      only('notBlocked');
      const nb = w.notBlocked;
      if (!isObj(nb) || !tables.has(nb.table) || !['blocker', 'blocked'].every((k) => colOf(nb.table, nb[k]) && colOf(nb.table, nb[k]).type === 'user') || !colOf(tname, nb.rowUser) || colOf(tname, nb.rowUser).type !== 'user') {
        err(path, 'bad_which', 'notBlocked needs {table, blocker, blocked, rowUser} with user columns');
      }
      return;
    }
    if (keys.includes('and') || keys.includes('or')) {
      const k = keys.includes('and') ? 'and' : 'or';
      only(k);
      if (depth >= MAX.which) return err(path, 'too_deep', `which nests deeper than ${MAX.which}`);
      if (!Array.isArray(w[k]) || w[k].length < 1 || w[k].length > 6) return err(`${path}.${k}`, 'bad_which', `${k} needs 1 to 6 conditions`);
      w[k].forEach((x, i) => checkWhich(x, tname, `${path}.${k}[${i}]`, depth + 1));
      return;
    }
    err(path, 'bad_which', 'unknown which form');
  };

  const anyoneRead = new Set();
  if (!Array.isArray(spec.access) || spec.access.length > MAX.access) err('$.access', 'bad_access', `access must be an array of at most ${MAX.access}`);
  else {
    spec.access.forEach((a, i) => {
      const p = `$.access[${i}]`;
      if (!isObj(a)) return err(p, 'bad_access', 'an access line must be an object');
      unknownKeys(a, ['who', 'can', 'what', 'which', 'fields', 'text', 'source'], p);
      const who = a.who;
      if (!(who === 'anyone' || who === 'member' || who === 'nobody' || (isObj(who) && Object.keys(who).length === 1 && typeof who.role === 'string' && roleNames.has(who.role)))) err(`${p}.who`, 'bad_who', 'who must be "anyone", "member", "nobody" or {role:<a defined role>}');
      if (!Array.isArray(a.can) || a.can.length < 1 || !a.can.every((c) => COMMANDS.includes(c)) || new Set(a.can).size !== a.can.length) err(`${p}.can`, 'bad_can', `can must be distinct values of ${COMMANDS.join(', ')}`);
      if (who === 'anyone' && Array.isArray(a.can) && (a.can.length !== 1 || a.can[0] !== 'read')) err(`${p}.who`, 'bad_who', '"anyone" can only read');
      if (typeof a.what !== 'string' || !tables.has(a.what)) { err(`${p}.what`, 'unknown_table', `"${a.what}" is not a table of this spec`); }
      else {
        checkWhich(a.which, a.what, `${p}.which`, 0);
        if (who === 'anyone' && Array.isArray(a.can) && a.can.includes('read')) anyoneRead.add(a.what);
        if (a.fields !== undefined) {
          const t = tables.get(a.what);
          const writable = (Array.isArray(t.columns) ? t.columns : []).filter((c) => isObj(c) && !c.serverSet);
          if (!Array.isArray(a.can) || !a.can.includes('update')) err(`${p}.fields`, 'bad_fields', 'fields only apply to lines that can update');
          else if (!Array.isArray(a.fields) || a.fields.length < 1 || new Set(a.fields).size !== a.fields.length
                   || !a.fields.every((f) => writable.some((c) => c.name === f))) err(`${p}.fields`, 'bad_fields', 'fields must be distinct columns that the server does not set');
        }
      }
      if (typeof a.text !== 'string' || a.text.length < 1 || a.text.length > 300 || !PRINTABLE.test(a.text)) err(`${p}.text`, 'bad_text', 'text is the board sentence: 1 to 300 printable characters');
      if (!['user', 'confirmed', 'ai'].includes(a.source)) err(`${p}.source`, 'bad_source', 'source must be user, confirmed or ai');
    });
  }
  if (tableList) {
    tableList.forEach((t, i) => {
      if (!isObj(t)) return;
      const pub = t.public === 'read';
      if (pub && !anyoneRead.has(t.name)) err(`$.tables[${i}].public`, 'public_mismatch', 'public "read" needs an access line {who:"anyone", can:["read"]} for this table');
      if (!pub && anyoneRead.has(t.name)) err(`$.tables[${i}].public`, 'public_mismatch', 'an "anyone" read line needs the table to say public:"read"');
    });
  }

  // ---- shapes of the sections that compile later (automations, schedules, realtime, files) --------------------------------------------
  for (const k of ['transitions', 'limits', 'derived', 'actions', 'automations', 'schedules', 'realtime', 'files']) {
    if (spec[k] !== undefined && (!Array.isArray(spec[k]) || spec[k].length > 100)) err(`$.${k}`, 'bad_shape', `${k} must be an array of at most 100`);
  }
  const whoList = (list, path) => {
    if (!Array.isArray(list) || list.length < 1 || list.length > 10 || !list.every((w) => w === 'member' || (isObj(w) && Object.keys(w).length === 1 && typeof w.role === 'string' && roleNames.has(w.role)))) {
      err(path, 'bad_who', 'who must be a list of "member" and {role:<a defined role>}');
    }
  };

  // ---- transitions (A-5): allowed changes of an enum column ---------------------------------------------------------------------------
  if (Array.isArray(spec.transitions)) {
    const seenT = new Set();
    spec.transitions.forEach((t, i) => {
      const p = `$.transitions[${i}]`;
      if (!isObj(t)) return err(p, 'bad_transition', 'a transition must be an object');
      unknownKeys(t, ['table', 'column', 'from', 'to', 'who', 'set'], p);
      const col = typeof t.table === 'string' ? colOf(t.table, t.column) : undefined;
      if (!col || col.type !== 'enum') return err(p, 'bad_transition', 'table and column must name an enum column of this spec');
      if (col.default === undefined) err(p, 'bad_transition', 'the column needs a default: it is the state every new row starts in (clients cannot insert another one)');
      if (col.serverSet) err(p, 'bad_transition', 'a column that the server sets cannot also be governed by transitions');
      if (!(t.from === '*' || col.values.includes(t.from))) err(`${p}.from`, 'bad_transition', 'from must be "*" or a value of the column');
      if (!col.values.includes(t.to)) err(`${p}.to`, 'bad_transition', 'to must be a value of the column');
      if (t.from === t.to) err(p, 'bad_transition', 'from and to are the same');
      whoList(t.who, `${p}.who`);
      if (t.set !== undefined && !isObj(t.set)) err(`${p}.set`, 'bad_transition', 'set must be an object');
      const key = `${t.table}|${t.column}|${t.from}|${t.to}`;
      if (seenT.has(key)) err(p, 'duplicate', 'the same transition twice'); seenT.add(key);
    });
  }

  // ---- limits (A-5): how many rows a person may create per period -------------------------------------------------------------------
  if (Array.isArray(spec.limits)) {
    const perTable = new Map();
    spec.limits.forEach((l, i) => {
      const p = `$.limits[${i}]`;
      if (!isObj(l)) return err(p, 'bad_limit', 'a limit must be an object');
      unknownKeys(l, ['table', 'op', 'who', 'max', 'per', 'scope'], p);
      const t = typeof l.table === 'string' ? tables.get(l.table) : undefined;
      if (!t) return err(`${p}.table`, 'unknown_table', 'the limit names a table that is not in this spec');
      if (!t.owner) err(`${p}.table`, 'bad_limit', 'a per-person limit needs the table to have an owner column');
      if (l.op !== 'create') err(`${p}.op`, 'bad_limit', 'op must be "create"');
      whoList([l.who], `${p}.who`);
      if (!Number.isInteger(l.max) || l.max < 1 || l.max > 100000) err(`${p}.max`, 'bad_limit', 'max must be an integer from 1 to 100000');
      if (!['hour', 'day', 'week', 'month', 'ever'].includes(l.per)) err(`${p}.per`, 'bad_limit', 'per must be hour, day, week, month or ever');
      if (l.scope !== undefined && typeof l.scope !== 'string') err(`${p}.scope`, 'bad_limit', 'scope must be a string');
      perTable.set(l.table, (perTable.get(l.table) || 0) + 1);
      if (perTable.get(l.table) > 1) err(p, 'bad_limit', 'at most one limit per table in this milestone');
    });
  }

  // ---- derived values (A-5) ---------------------------------------------------------------------------------------------------------------
  if (Array.isArray(spec.derived)) {
    const names = new Set([...tables.keys()]);
    const NUM = ['int', 'money', 'numeric'];
    const EVERY = /^([1-9][0-9]{0,5}) (second|minute|hour|day)s?$/;
    spec.derived.forEach((d, i) => {
      const p = `$.derived[${i}]`;
      if (!isObj(d)) return err(p, 'bad_derived', 'a derived value must be an object');
      if (ident(d.name, `${p}.name`, 'derived name')) {
        if (names.has(d.name)) err(`${p}.name`, 'duplicate', `"${d.name}" is already a table or derived value`);
        names.add(d.name);
      }
      if (['count', 'sum', 'avg', 'min', 'max'].includes(d.kind)) {
        unknownKeys(d, ['name', 'kind', 'of', 'groupBy', 'where', 'visibleTo'], p);
        const m = typeof d.of === 'string' ? /^([a-z0-9_]+)\.([a-z0-9_]+)$/.exec(d.of) : null;
        const t = m ? tables.get(m[1]) : undefined;
        const c = m ? (m[2] === 'id' ? { type: 'id' } : colOf(m[1], m[2])) : undefined;
        if (!t || !c) return err(`${p}.of`, 'bad_derived', 'of must be "table.column" of this spec');
        const okType = d.kind === 'count' ? c.type !== 'geo' : d.kind === 'sum' || d.kind === 'avg' ? NUM.includes(c.type) : [...NUM, 'date', 'timestamp'].includes(c.type);
        if (!okType) err(`${p}.of`, 'bad_derived', `${d.kind} does not fit a ${c.type} column`);
        const g = typeof d.groupBy === 'string' ? /^(?:day\(([a-z0-9_]+)\)|([a-z0-9_]+))$/.exec(d.groupBy) : null;
        const gc = g ? (g[1] || g[2]) : null;
        const gcol = gc === 'created_at' ? { type: 'timestamp' } : gc ? colOf(m[1], gc) : null;
        if (!g || !gcol || ['geo', 'file'].includes(gcol.type) || (g[1] && !['timestamp', 'date'].includes(gcol.type))) err(`${p}.groupBy`, 'bad_derived', 'groupBy must be a column of the table, or day(<timestamp or date column, or created_at>)');
        if (d.where !== undefined) checkWhich(d.where, m[1], `${p}.where`, 0);
        whoList(d.visibleTo, `${p}.visibleTo`);
      } else if (d.kind === 'time_refill') {
        unknownKeys(d, ['name', 'kind', 'table', 'stored', 'at', 'every', 'max', 'visibleTo'], p);
        const t = typeof d.table === 'string' ? tables.get(d.table) : undefined;
        if (!t) return err(`${p}.table`, 'unknown_table', 'table is not in this spec');
        if (!t.owner) err(`${p}.table`, 'bad_derived', 'time_refill needs the table to have an owner column');
        const sc = colOf(d.table, d.stored);
        const ac = colOf(d.table, d.at);
        if (!sc || sc.type !== 'int') err(`${p}.stored`, 'bad_derived', 'stored must be an int column');
        if (!ac || ac.type !== 'timestamp') err(`${p}.at`, 'bad_derived', 'at must be a timestamp column');
        if (typeof d.every !== 'string' || !EVERY.test(d.every)) err(`${p}.every`, 'bad_derived', 'every looks like "30 minutes" (seconds, minutes, hours or days)');
        if (!Number.isInteger(d.max) || d.max < 1 || d.max > 1000000) err(`${p}.max`, 'bad_derived', 'max must be an integer from 1 to 1000000');
        if (d.visibleTo !== undefined) whoList(d.visibleTo, `${p}.visibleTo`);
      } else err(`${p}.kind`, 'bad_derived', 'kind must be count, sum, avg, min, max or time_refill');
    });
  }

  // ---- actions (A-6) ----------------------------------------------------------------------------------------------------------------------
  if (Array.isArray(spec.actions)) {
    const tableNames = [...tables.keys()];
    const seen = new Set();
    spec.actions.forEach((a, i) => {
      const p = `$.actions[${i}]`;
      if (!isObj(a)) return err(p, 'bad_action', 'an action must be an object');
      unknownKeys(a, ['name', 'args', 'who', 'elevated', 'body', 'returns', 'text', 'serialize'], p);
      if (ident(a.name, `${p}.name`, 'action name')) {
        if (seen.has(a.name)) err(`${p}.name`, 'duplicate', 'duplicate action');
        if (tables.has(a.name)) err(`${p}.name`, 'duplicate', 'an action cannot have the name of a table');
        seen.add(a.name);
      }
      if (typeof a.elevated !== 'boolean') err(`${p}.elevated`, 'bad_flag', 'elevated must be true or false');
      if (a.serialize !== undefined && a.serialize !== 'actor' && a.serialize !== 'app') err(`${p}.serialize`, 'bad_serialize', "serialize must be 'actor' (default: one person's calls run one after another) or 'app' (every call of the app does)");
      whoList(a.who, `${p}.who`);
      if (typeof a.text !== 'string' || a.text.length < 1) err(`${p}.text`, 'bad_text', 'text is required');
      // an argument that shares a column's name would be shadowed inside the body: arguments are p_<name>
      if (Array.isArray(a.args) && a.args.some((x) => isObj(x) && typeof x.name === 'string' && !/^p_[a-z0-9_]+$/.test(x.name))) err(`${p}.args`, 'bad_args', 'argument names start with p_ (so a column of the same name can never shadow them)');
      const r = validateActionBody({ app: spec.app, tables: tableNames, args: a.args, body: a.body, returns: a.returns, refColumns: [...new Set((spec.tables || []).flatMap((t) => (isObj(t) && Array.isArray(t.columns) ? t.columns : []).filter((c) => isObj(c) && c.type === 'ref').map((c) => c.name)))] });
      if (!r.ok) r.errors.forEach((e) => err(`${p}.body`, e.code, e.message));
    });
  }
  return { ok: errors.length === 0, errors };
}

module.exports = { validateSpec, IDENT, MAX };
