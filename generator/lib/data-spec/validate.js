// Spec validator (docs/research/data-spec-design.md section A). Closed
// grammar: anything not described there is an error, including unknown keys.
// validateSpec never throws on bad input; it returns every error it finds
// with a path, so the model (later) or a reviewer can fix them in one pass.
//
// What it accepts is the full grammar of section A. What the compiler can
// emit today is narrower (see compile.js `assertCompilable`); the rest is
// rejected THERE with `not_compiled_yet`, never silently dropped.
const { API_RESERVED, AUTO_COLUMNS, RESERVED_APPS, RESERVED_ROLE_WORDS } = require('./reserved');
const { validateActionBody, unfrozenDerived, analyseWrites } = require('./action-validator');

const { IDENT } = require('./names');
const MAX = { tables: 40, columns: 40, access: 200, roles: 20, enumValues: 50, which: 3 };
const COLUMN_TYPES = ['text', 'int', 'money', 'numeric', 'bool', 'date', 'timestamp', 'enum', 'user', 'ref', 'geo', 'file'];
const TOP_KEYS = ['specVersion', 'app', 'roles', 'join', 'login', 'tables', 'access', 'transitions', 'limits', 'derived', 'invariants', 'actions', 'automations', 'schedules', 'realtime', 'files'];
const COMMANDS = ['read', 'create', 'update', 'delete'];
// How people get into a shared-data app (set by the platform from the design sheet, never by the model): none = one account per
// phone made by the relay, simple = sign-up without a confirmation mail, email = sign-up with one, id = an id only, no password
// (test apps). Absent = email.
const LOGIN_METHODS = ['none', 'simple', 'email', 'id'];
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
    // SQL keywords (user, end, group, ...) are fine: every identifier is quoted. Only the data API's own query words are not
    if (API_RESERVED.has(v)) { err(path, 'reserved_name', `"${v}" is a word the data API uses for itself (filtering on it would not work): use e.g. "${v}_no" or "sort_${v}"`); return false; }
    if (/^(app_builder|pg_)/.test(v)) { err(path, 'reserved_name', `"${v}" is reserved`); return false; }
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
  if (spec.login !== undefined && !LOGIN_METHODS.includes(spec.login)) err('$.login', 'bad_login', `login must be one of ${LOGIN_METHODS.join(', ')}`);
  // an e-mail domain proves something only when the address was confirmed
  else if (spec.login !== undefined && spec.login !== 'email' && isObj(spec.join) && spec.join.method === 'email_domain') err('$.login', 'bad_login', 'join by e-mail domain needs login "email" (a confirmed address)');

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
          else if (s.kind === 'uid') { unknownKeys(s, ['kind', 'forOthers'], `${cp}.serverSet`); if (c.type !== 'user') err(`${cp}.serverSet`, 'bad_server_set', 'uid only fits a user column'); if (s.forOthers !== undefined && typeof s.forOthers !== 'boolean') err(`${cp}.serverSet.forOthers`, 'bad_server_set', 'forOthers must be true or false'); }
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
            // R12-1, revised: a check may cover an optional column. It then means "when a value is given, it must pass"; the compiler
            // writes that explicitly (`col is null or ...`), so an empty value is the declared choice, never a gap the rule falls through.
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
    // ref cycles (creation order must exist). A table that points at ITSELF (a reply under a comment, a category under a category) is a
    // tree, not a cycle: the table is created with the reference in place. Its root rows have no parent, so that column must be optional.
    tables.forEach((t, n) => (Array.isArray(t.columns) ? t.columns : []).forEach((c, ci) => {
      if (isObj(c) && c.type === 'ref' && isObj(c.ref) && c.ref.table === n && c.required) {
        err(`$.tables[${tableList.indexOf(t)}].columns[${ci}].required`, 'bad_ref', `${n}.${c.name} points at its own table (a tree): it must be optional, the first rows have no parent`);
      }
    }));
    // tables that point at each other (a -> b -> a) still have no creation order: refused
    const edges = new Map([...tables].map(([n, t]) => [n, (Array.isArray(t.columns) ? t.columns : []).filter((c) => isObj(c) && c.type === 'ref' && isObj(c.ref) && tables.has(c.ref.table) && c.ref.table !== n).map((c) => c.ref.table)]));
    const state = new Map();
    const visit = (n) => {
      if (state.get(n) === 2) return;
      if (state.get(n) === 1) { err('$.tables', 'ref_cycle', `tables reference each other in a cycle through "${n}" (a table pointing at itself is fine; two tables pointing at each other are not: drop one of the two links)`); return; }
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
  for (const k of ['transitions', 'limits', 'derived', 'invariants', 'actions', 'automations', 'schedules', 'realtime', 'files']) {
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
      unknownKeys(t, ['table', 'column', 'from', 'to', 'who', 'set', 'by'], p);
      const col = typeof t.table === 'string' ? colOf(t.table, t.column) : undefined;
      if (!col || col.type !== 'enum') return err(p, 'bad_transition', 'table and column must name an enum column of this spec');
      if (col.default === undefined) err(p, 'bad_transition', 'the column needs a default: it is the state every new row starts in (clients cannot insert another one)');
      if (col.serverSet) err(p, 'bad_transition', 'a column that the server sets cannot also be governed by transitions');
      if (!col.required) err(p, 'bad_transition', 'a column governed by transitions must be required: an empty state would match no transition and could be moved anywhere');
      if (!(t.from === '*' || col.values.includes(t.from))) err(`${p}.from`, 'bad_transition', 'from must be "*" or a value of the column');
      if (!col.values.includes(t.to)) err(`${p}.to`, 'bad_transition', 'to must be a value of the column');
      if (t.from === t.to) err(p, 'bad_transition', 'from and to are the same');
      if (t.who === undefined && t.by !== undefined) { /* an action-only move: no member may make it through the table API */ } else whoList(t.who, `${p}.who`);
      if (t.by !== undefined && (!Array.isArray(t.by) || t.by.length < 1 || t.by.some((n) => typeof n !== 'string' || !Array.isArray(spec.actions) || !spec.actions.some((a) => isObj(a) && a.name === n)))) err(`${p}.by`, 'bad_transition', 'by lists the names of actions of this spec that may make this move');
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
      // several limits on one table are fine (e.g. 3 a day and 20 a month); the same who and period twice is a mistake
      const key = `${l.table}|${JSON.stringify(l.who)}|${l.per}`;
      if (perTable.has(key)) err(p, 'duplicate', `a limit for ${l.table} with the same who and per is already declared`);
      perTable.set(key, true);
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

  // ---- invariants (R5): a condition that must hold after every transaction, checked by the database at commit ----------------------------------
  // "for every row P of <table>: <count | sum of the rows of <of.table> whose <via> is P> <op> <P.column | value>" (no rows: 0), where P.column null
  // means no condition. With a column the op is = (the column must then be optional: null is "not calculated yet") or <= (a cap). Deliberately this narrow: one parent table, one child table linked by a ref column, an aggregate of one column (or of the product of
  // two), an optional single field-equals filter. The compiler turns each into a DEFERRED constraint trigger on both tables.
  const coveredColumns = new Set();
  const equalityInvariants = new Set();                 // table.column of an invariant `aggregate = column`: the only form that pins what an action stored there
  if (Array.isArray(spec.invariants)) {
    const NUMC = ['int', 'money', 'numeric'];
    const names = new Set();
    spec.invariants.forEach((inv, i) => {
      const p = `$.invariants[${i}]`;
      if (!isObj(inv)) return err(p, 'bad_invariant', 'an invariant must be an object');
      unknownKeys(inv, ['name', 'table', 'column', 'value', 'op', 'of'], p);
      if (ident(inv.name, `${p}.name`, 'invariant name', { max: 24 })) {
        if (names.has(inv.name)) err(`${p}.name`, 'duplicate', 'duplicate invariant name');
        names.add(inv.name);
      }
      const t = typeof inv.table === 'string' ? tables.get(inv.table) : undefined;
      if (!t) return err(`${p}.table`, 'unknown_table', 'the invariant names a table that is not in this spec');
      if ((inv.column === undefined) === (inv.value === undefined)) err(p, 'bad_invariant', 'give exactly one of column (a number column of the table) and value (a number)');
      if (inv.column !== undefined) {
        const c = colOf(inv.table, inv.column);
        if (!c || !NUMC.includes(c.type)) err(`${p}.column`, 'bad_invariant', 'column must be an int, money or numeric column of the table');
        else { coveredColumns.add(`${inv.table}.${inv.column}`); if (inv.op === '=') equalityInvariants.add(`${inv.table}.${inv.column}`); }
      } else if (typeof inv.value !== 'number' || !Number.isFinite(inv.value) || Math.abs(inv.value) > 1e12) err(`${p}.value`, 'bad_invariant', 'value must be a number');
      if (!['<', '<=', '=', '>=', '>'].includes(inv.op) || (inv.column !== undefined && !['=', '<='].includes(inv.op))) err(`${p}.op`, 'bad_invariant', 'op must be <, <=, =, >= or >; against a column only = or <=');
      if (inv.column !== undefined && inv.op === '=' && colOf(inv.table, inv.column) && colOf(inv.table, inv.column).required) err(`${p}.column`, 'bad_invariant', 'a column that must always equal a calculated value has to be optional (empty until it is calculated)');
      const o = inv.of;
      if (!isObj(o)) return err(`${p}.of`, 'bad_invariant', 'of must be an object');
      unknownKeys(o, ['table', 'via', 'count', 'sum', 'where'], `${p}.of`);
      const ct = typeof o.table === 'string' ? tables.get(o.table) : undefined;
      if (!ct) return err(`${p}.of.table`, 'unknown_table', 'of.table is not a table of this spec');
      const via = colOf(o.table, o.via);
      if (!via || via.type !== 'ref' || via.ref.table !== inv.table) err(`${p}.of.via`, 'bad_invariant', `via must be a ref column of ${o.table} that points at ${inv.table}`);
      if ((o.count === undefined) === (o.sum === undefined)) err(`${p}.of`, 'bad_invariant', 'give exactly one of count (true) and sum');
      if (o.count !== undefined && o.count !== true) err(`${p}.of.count`, 'bad_invariant', 'count must be true');
      if (o.sum !== undefined) {
        const s1 = typeof o.sum === 'string' ? o.sum : isObj(o.sum) ? o.sum.column : undefined;
        if (isObj(o.sum)) unknownKeys(o.sum, ['column', 'times'], `${p}.of.sum`);
        const cols = [s1, ...(isObj(o.sum) && o.sum.times !== undefined ? [o.sum.times] : [])];
        if (cols.some((cn) => { const c = typeof cn === 'string' ? colOf(o.table, cn) : undefined; return !c || !NUMC.includes(c.type); })) err(`${p}.of.sum`, 'bad_invariant', 'sum is a number column of of.table, or {column, times} of two such columns');
      }
      // R12-1/R12-2: every column an invariant reads must always hold a value (sum skips NULL rows, a NULL cap is no cap)
      const needReq = (tn, cn, what) => { const cc = typeof cn === 'string' ? colOf(tn, cn) : undefined; if (cc && !cc.required) err(`${p}.of`, 'invariant_input_optional', `${tn}.${cn} must be required: ${what}, and an empty value would drop the row out of the rule`); };
      if (typeof o.via === 'string') needReq(o.table, o.via, 'it links the rows to their parent');
      if (o.sum !== undefined) { needReq(o.table, typeof o.sum === 'string' ? o.sum : isObj(o.sum) ? o.sum.column : undefined, 'it is summed'); if (isObj(o.sum) && o.sum.times !== undefined) needReq(o.table, o.sum.times, 'it is multiplied in'); }
      if (isObj(o.where)) needReq(o.table, o.where.field, 'it filters the rows');
      if (inv.column !== undefined && inv.op === '<=') needReq(inv.table, inv.column, 'it is the cap (an empty cap would mean no cap)');
      if (o.where !== undefined) {
        const w = o.where;
        const wc = isObj(w) ? colOf(o.table, w.field) : undefined;
        if (!isObj(w) || Object.keys(w).some((k) => !['field', 'equals'].includes(k)) || !wc || ['geo', 'file'].includes(wc.type) || !isLiteral(w.equals) || w.equals === null || w.equals === '$me') err(`${p}.of.where`, 'bad_invariant', 'where is {field, equals}: one column of of.table equal to one fixed value');
      }
    });
  }

  // ---- actions (A-6) ----------------------------------------------------------------------------------------------------------------------
  if (Array.isArray(spec.actions)) {
    const tableNames = [...tables.keys()];
    const seen = new Set();
    // R7 (column-level taint over ALL actions of the spec). foreignFed: a column some action writes from another table's column (a bare copy
    // counts) or from another foreignFed column. cwFed: a column some action fills from a column the members write directly through the table API
    // (or from another cwFed column). Arguments and literals do not taint (the client chooses an argument anyway: see the design doc, what this check cannot see).
    const analysed = spec.actions.map((a) => {
      if (!isObj(a) || typeof a.body !== 'string') return { computed: [], flows: [] };
      try { return analyseWrites({ app: spec.app, tables: (spec.tables || []).filter(isObj), body: a.body, args: Array.isArray(a.args) ? a.args.filter(isObj) : [] }); } catch (e) { return { computed: [{ table: '*', column: '*' }], flows: [] }; }
    });
    const key = (x) => `${x.table}.${x.column}`;
    const cwDirect = (tn, cn) => {
      const c = colOf(tn, cn);
      if (!c || c.serverSet) return false;
      return (Array.isArray(spec.access) ? spec.access : []).some((l) => isObj(l) && l.what === tn && l.who !== 'nobody' && Array.isArray(l.can) && (l.can.includes('create') || (l.can.includes('update') && (!Array.isArray(l.fields) || l.fields.includes(cn)))));
    };
    const foreignFed = new Set();
    const cwFed = new Set();
    for (let changed = true; changed;) {
      changed = false;
      for (const { flows } of analysed) {
        for (const f of flows) {
          const dk = key(f.dst);
          if (!foreignFed.has(dk) && f.srcs.some((x) => x.unknown || x.table !== f.dst.table || foreignFed.has(key(x)))) { foreignFed.add(dk); changed = true; }
          if (!cwFed.has(dk) && f.srcs.some((x) => !x.unknown && (cwDirect(x.table, x.column) || cwFed.has(key(x))))) { cwFed.add(dk); changed = true; }
        }
      }
    }
    // a column only an action should set: action_only, copy, or an invariant column that is a cap. A column pinned by an "= aggregate" invariant is exempt: the database refuses a wrong value at commit
    const serverOnly = (tn, cn) => { const c = colOf(tn, cn); return !!c && !equalityInvariants.has(`${tn}.${cn}`) && ((isObj(c.serverSet) && ['action_only', 'copy'].includes(c.serverSet.kind)) || coveredColumns.has(`${tn}.${cn}`)); };
    spec.actions.forEach((a, i) => {
      const p = `$.actions[${i}]`;
      if (!isObj(a)) return err(p, 'bad_action', 'an action must be an object');
      unknownKeys(a, ['name', 'args', 'who', 'elevated', 'body', 'returns', 'text'], p);
      if (ident(a.name, `${p}.name`, 'action name')) {
        if (seen.has(a.name)) err(`${p}.name`, 'duplicate', 'duplicate action');
        if (tables.has(a.name)) err(`${p}.name`, 'duplicate', 'an action cannot have the name of a table');
        seen.add(a.name);
      }
      if (typeof a.elevated !== 'boolean') err(`${p}.elevated`, 'bad_flag', 'elevated must be true or false');
      whoList(a.who, `${p}.who`);
      if (typeof a.text !== 'string' || a.text.length < 1) err(`${p}.text`, 'bad_text', 'text is required');
      // an argument that shares a column's name would be shadowed inside the body: arguments are p_<name>
      if (Array.isArray(a.args) && a.args.some((x) => isObj(x) && typeof x.name === 'string' && !/^p_[a-z0-9_]+$/.test(x.name))) err(`${p}.args`, 'bad_args', 'argument names start with p_ (so a column of the same name can never shadow them)');
      const r = validateActionBody({ app: spec.app, tables: tableNames, args: a.args, body: a.body, returns: a.returns, refColumns: [...new Set((spec.tables || []).flatMap((t) => (isObj(t) && Array.isArray(t.columns) ? t.columns : []).filter((c) => isObj(c) && c.type === 'ref').map((c) => c.name)))] });
      if (!r.ok) r.errors.forEach((e) => err(`${p}.body`, e.code, e.message));
      else if (isObj(a) && typeof a.body === 'string') {
        unfrozenDerived({ app: spec.app, tables: (spec.tables || []).filter(isObj), access: spec.access, body: a.body, covered: equalityInvariants }).forEach((m) => err(`${p}.body`, 'derived_value_not_frozen', m));
        // R6 (default-deny): a column whose value is not provably plain must be covered by an invariant "column = aggregate" on that very table.column
        const an = analysed[i];
        // R9-1: a uid column (the row's owner) is the caller; only a column declared forOthers may be another member's, and then only copied from a row the statement reads
        an.flows.forEach((f) => {
          const c = colOf(f.dst.table, f.dst.column);
          if (!c || !isObj(c.serverSet) || c.serverSet.kind !== 'uid') return;
          const bare = f.srcs.length === 1 && !f.srcs[0].calc && !f.srcs[0].unknown;
          const same = bare && f.srcs[0].table === f.dst.table && f.srcs[0].column === f.dst.column;
          if (f.uidCall || same) return;
          if (c.serverSet.forOthers === true && bare) return;
          err(`${p}.body`, 'uid_column_not_caller', `the action sets ${key(f.dst)} (the row's owner) from ${c.serverSet.forOthers === true ? 'something other than a column of a row it reads' : 'something other than app_builder.uid()'}: ${c.serverSet.forOthers === true ? 'a forOthers column may only be copied from a row the statement reads' : 'rows are created in the caller\'s name (declare serverSet.forOthers on the column if an action really acts for another member)'}`);
        });
        // R9-2: an action may assign a state column only a literal that some declared transition leads to, and that transition must name this action (by) or be allowed for real members (checked for the caller at run time)
        an.flows.forEach((f) => {
          if (f.op === 'insert') return;
          const trs = (spec.transitions || []).filter((x) => isObj(x) && x.table === f.dst.table && x.column === f.dst.column);
          if (!trs.length) return;
          // R10-1: the run-time check is the guarantee (the action's name marker, or the caller's who and row scope); this is the early, friendly version
          const covers = (trWho) => Array.isArray(trWho) && (Array.isArray(a.who) ? a.who : []).every((w) => trWho.some((x) => x === 'member' || x === 'anyone' || (isObj(x) && isObj(w) && x.role === w.role)));
          const ok = f.lit !== undefined && trs.some((x) => x.to === f.lit && ((Array.isArray(x.by) && x.by.includes(a.name)) || covers(x.who)));
          if (!ok) err(`${p}.body`, 'state_change_not_declared', `the action sets ${key(f.dst)} (a governed state) ${f.lit === undefined ? 'from something other than a fixed value' : `to "${f.lit}", which no declared transition lets this action or its callers do`}: declare the transition (with by: ["${a.name}"] for an action-only move) in spec.transitions`);
        });
        // R8-A1: a copy column belongs to the row: the platform refreshes it from its source, an action may not assign it
        an.flows.forEach((f) => { const c = colOf(f.dst.table, f.dst.column); if (c && isObj(c.serverSet) && c.serverSet.kind === 'copy') err(`${p}.body`, 'copy_column_written', `the action assigns ${key(f.dst)}, a copy column: the platform keeps it equal to its source (change ${c.serverSet.from.via} instead)`); });
        // R7-2: a server-only column must not be filled from a column the members write directly (the action text says what it does, but the number is the client's)
        an.flows.forEach((f) => {
          if (!serverOnly(f.dst.table, f.dst.column)) return;
          const bad = f.srcs.find((x) => !x.unknown && (cwDirect(x.table, x.column) || cwFed.has(key(x))));
          if (bad) err(`${p}.body`, 'server_value_from_client_column', `the action fills ${key(f.dst)} (a column only the server should set) from ${key(bad)}, ${cwDirect(bad.table, bad.column) ? 'which members write directly through an access line' : 'which is itself filled from a column members write directly'}: the stored value would be whatever the client typed there; read it from a column no member can write, or let the platform compute it`);
        });
        // R7-1: arithmetic, CASE, COALESCE or a function over a column that another table feeds is a calculated value, even when the column is the row's own
        const calculated = [...an.computed];
        an.flows.forEach((f) => {
          const via = f.srcs.find((x) => !x.unknown && x.calc && foreignFed.has(key(x)));
          if (via && !calculated.some((x) => x.table === f.dst.table && x.column === f.dst.column)) calculated.push({ ...f.dst, via: key(via) });
        });
        calculated
          .filter((x) => !(x.column !== '*' && equalityInvariants.has(`${x.table}.${x.column}`)))
          .forEach((x) => {
            const what = (x.table === '*' ? 'a value this check cannot read' : `${x.table}.${x.column === '*' ? '(no column list)' : x.column}`) + (x.via ? ` (calculated from ${x.via}, a column that another table fills)` : '');
            const canDescribe = x.column !== '*' && (spec.tables || []).some((ct) => isObj(ct) && Array.isArray(ct.columns) && ct.columns.some((c) => isObj(c) && c.type === 'ref' && c.ref && c.ref.table === x.table));
            if (canDescribe) err(`${p}.body`, 'computed_value_needs_invariant', `the action writes ${what} with a value that is calculated (not an argument, a literal, the caller, now() or a plain copy of one row): declare an invariant on that column (spec.invariants, {table: "${x.table}", column: "${x.column}", op: "=", of: ...}) that says what it must always equal, so the database checks it at commit`);
            else err(`${p}.body`, 'computed_value_unguarded', `the action writes ${what} with a value that is calculated (not an argument, a literal, the caller, now() or a plain copy of one row) and no invariant can describe it (an invariant needs a child table that points at ${x.table === '*' ? 'the written table' : x.table}): this app cannot be built yet; compute the value from plain parts or keep it out of the stored data`);
          });
      }
    });
  }
  // R13-2 (warning only): a unique key over a column other members cannot read tells any member whether a value exists (the duplicate-key error is the answer)
  const warnings = [];
  if (tableList && Array.isArray(spec.access)) {
    tableList.forEach((t, i) => {
      if (!isObj(t) || !Array.isArray(t.unique) || !Array.isArray(t.columns)) return;
      const seen = new Set();
      t.unique.forEach((u) => (Array.isArray(u) ? u : []).forEach((n) => {
        const c = t.columns.find((x) => isObj(x) && x.name === n);
        if (!c || c.type === 'user' || seen.has(n)) return;
        const everyone = spec.access.some((a) => isObj(a) && a.what === t.name && (a.who === 'anyone' || a.who === 'member') && Array.isArray(a.can) && a.can.includes('read')
          && isObj(a.which) && a.which.all === true && (!Array.isArray(a.fields) || a.fields.includes(n)));
        if (!everyone) { seen.add(n); warnings.push({ path: `$.tables[${i}].unique`, code: 'unique_existence_oracle', message: `${t.name}.${n} is unique but other members cannot read it: any member can test whether a value is already registered (the duplicate-key refusal answers). Scope the key per owner, or accept that the value's existence is public.` }); }
      }));
    });
  }
  return { ok: errors.length === 0, errors, warnings };
}

module.exports = { validateSpec, IDENT, MAX };
