// Allow-list validator for the only SQL a model may write: the BEGIN ATOMIC
// body of a server action (docs/research/data-spec-design.md A-6). It parses
// with libpg_query (the real PostgreSQL 17 parser, npm "libpg-query") and
// checks the PARSE TREE against allow-lists: node types, functions, relations,
// operators, types. It never looks at text beyond the "begin atomic ... end"
// frame, and anything it does not recognise is rejected (closed world).
//
// Validated here, not created here: compiling actions into the database is
// milestone M3. The post-creation re-check against pg_proc.prosqlbody
// (design A-6) also belongs there (pg_depend rows of the created function are
// the practical second allow-list).
const { loadModule, parseSync } = require('libpg-query');

let ready = false;
const init = async () => { if (!ready) { await loadModule(); ready = true; } };

const { IDENT } = require('./names');
const MAX_STATEMENTS = 20;
const MAX_DEPTH = 60;

// Argument and return types -> the SQL type written into the wrapper.
const ARG_TYPES = { text: 'pg_catalog.text', int: 'pg_catalog.int4', money: 'pg_catalog.int8', numeric: 'pg_catalog.numeric', bool: 'pg_catalog.bool',
  date: 'pg_catalog.date', timestamp: 'pg_catalog.timestamptz', enum: 'pg_catalog.text', user: 'pg_catalog.uuid', ref: 'pg_catalog.uuid' };
const RETURN_TYPES = { void: 'void', ...ARG_TYPES };

// Node types that may appear anywhere in a body. Everything else is rejected.
const ALLOWED_NODES = new Set(['SelectStmt', 'InsertStmt', 'UpdateStmt', 'DeleteStmt', 'ReturnStmt', 'List', 'RangeVar', 'JoinExpr', 'RangeSubselect',
  'ResTarget', 'ColumnRef', 'A_Const', 'A_Expr', 'BoolExpr', 'NullTest', 'BooleanTest', 'CaseExpr', 'CaseWhen', 'CoalesceExpr', 'MinMaxExpr', 'SubLink',
  'FuncCall', 'TypeCast', 'ParamRef', 'SortBy', 'CommonTableExpr', 'WithClause', 'OnConflictClause', 'InferClause', 'IndexElem', 'A_Star', 'String',
  'Integer', 'Float', 'Boolean', 'SetToDefault']);

const OPERATORS = new Set(['+', '-', '*', '/', '%', '=', '<>', '!=', '<', '<=', '>', '>=']);
const EXPR_KINDS = new Set(['AEXPR_OP', 'AEXPR_IN', 'AEXPR_BETWEEN', 'AEXPR_NOT_BETWEEN', 'AEXPR_BETWEEN_SYM', 'AEXPR_NOT_BETWEEN_SYM', 'AEXPR_NULLIF']);
const BUILTIN_FUNCS = new Set(['count', 'sum', 'avg', 'min', 'max', 'now', 'date_trunc', 'extract', 'make_interval', 'abs', 'round', 'floor', 'ceil', 'ceiling',
  'length', 'lower', 'upper', 'trim', 'btrim', 'ltrim', 'rtrim', 'substr', 'substring', 'gen_random_uuid']);
const PLATFORM_FUNCS = new Set(['uid', 'has_role', 'in_app', 'app_writable', 'require', 'is_serializable', 'distance_km', 'contains_text']);
const APP_SCOPED = new Set(['has_role', 'in_app', 'app_writable']);
const CAST_TYPES = new Set(['int4', 'int8', 'numeric', 'text', 'bool', 'date', 'timestamptz', 'uuid', 'float8']);
const SUBLINKS = new Set(['EXISTS_SUBLINK', 'EXPR_SUBLINK']);

const strs = (list) => (Array.isArray(list) ? list.map((n) => (n && n.String ? n.String.sval : null)) : []);

function validateActionBody({ app, tables, args = [], body, returns, deparsed = false, refColumns = [] }) {
  if (!ready) throw new Error('action validator not initialised: await require("./index").init() first');
  const errors = [];
  const bad = (code, message) => errors.push({ code, message });
  if (typeof app !== 'string' || !IDENT.test(app)) return { ok: false, errors: [{ code: 'bad_app', message: 'bad app name' }] };
  if (typeof body !== 'string' || body.length === 0 || body.length > 20000) return { ok: false, errors: [{ code: 'bad_body', message: 'body must be a string of at most 20000 characters' }] };
  if (!/^\s*begin\s+atomic\b/i.test(body) || !/\bend\s*;?\s*$/i.test(body)) {
    return { ok: false, errors: [{ code: 'not_begin_atomic', message: 'the body must be BEGIN ATOMIC ... END (string bodies, plpgsql and AS are not accepted)' }] };
  }
  if (!Array.isArray(args) || args.length > 10) return { ok: false, errors: [{ code: 'bad_args', message: 'at most 10 arguments' }] };
  const argSql = [];
  for (const a of args) {
    if (!a || typeof a.name !== 'string' || !IDENT.test(a.name) || a.name.length > 31 || !ARG_TYPES[a.type]) return { ok: false, errors: [{ code: 'bad_args', message: 'each argument needs a plain name and a supported type' }] };
    argSql.push(`${a.name} ${ARG_TYPES[a.type]}`);
  }
  const ret = returns === undefined ? 'void' : returns;
  if (!RETURN_TYPES[ret]) return { ok: false, errors: [{ code: 'bad_returns', message: `returns must be one of ${Object.keys(RETURN_TYPES).join(', ')}` }] };

  let parsed;
  try {
    parsed = parseSync(`create function pg_catalog.__action(${argSql.join(', ')}) returns ${RETURN_TYPES[ret]} language sql ${body}`);
  } catch (e) {
    return { ok: false, errors: [{ code: 'syntax_error', message: String(e.message).slice(0, 200) }] };
  }
  if (!parsed.stmts || parsed.stmts.length !== 1 || !parsed.stmts[0].stmt.CreateFunctionStmt) {
    return { ok: false, errors: [{ code: 'multiple_statements', message: 'the body must be one BEGIN ATOMIC ... END block and nothing after it' }] };
  }
  const cf = parsed.stmts[0].stmt.CreateFunctionStmt;
  if (!Array.isArray(cf.options) || cf.options.length !== 1 || !cf.options[0].DefElem || cf.options[0].DefElem.defname !== 'language' || !cf.sql_body) {
    return { ok: false, errors: [{ code: 'bad_wrapper', message: 'the body may not add function options or an AS clause' }] };
  }
  const outer = cf.sql_body.List && cf.sql_body.List.items;
  if (!Array.isArray(outer) || outer.length !== 1 || !outer[0].List) return { ok: false, errors: [{ code: 'bad_wrapper', message: 'expected one BEGIN ATOMIC block' }] };
  const stmts = outer[0].List.items;
  if (stmts.length > MAX_STATEMENTS) bad('too_many_statements', `at most ${MAX_STATEMENTS} statements`);
  if (stmts.length === 0) bad('empty_body', 'the body has no statement');

  const own = new Set(tables.map((t) => `${app}__${t}`));
  // The stored form of `x IN (a, b)` is `x = ANY (ARRAY[a, b])`; only the second pass (what the database stored) has to accept it.
  const allowedNodes = deparsed ? new Set([...ALLOWED_NODES, 'A_ArrayExpr']) : ALLOWED_NODES;

  // S5: a bare relation name is legal only when a WITH clause that encloses
  // it defines that name (scope = the set of names visible at this point). A
  // name defined in one statement, or in a sibling sub-query, is NOT visible
  // elsewhere: it would resolve through the search path to pg_catalog. A
  // DML target is never a WITH name (PostgreSQL refuses it too) and must be
  // public.<app>__<table>.
  const checkRelation = (r, scope, { target = false } = {}) => {
    if (r.catalogname) return bad('relation_not_allowed', 'a catalog-qualified relation is not allowed');
    if (r.relpersistence && r.relpersistence !== 'p') return bad('relation_not_allowed', 'temporary or unlogged relations are not allowed');
    if (!r.inh) return bad('relation_not_allowed', 'ONLY is not allowed');
    if (r.schemaname === undefined) {
      if (target || !scope.has(r.relname)) bad('relation_not_allowed', `relation "${r.relname}" must be written public.${app}__<table> (or be a WITH name that is in scope)`);
    } else if (r.schemaname !== 'public' || !own.has(r.relname)) {
      bad('relation_not_allowed', `relation ${r.schemaname}.${r.relname} is not one of this app's tables`);
    }
  };
  // A WITH name is a plain identifier of its own: no catalogue-looking name,
  // no name that could be read as one of the platform's.
  const checkCteName = (name) => {
    if (typeof name !== 'string' || !IDENT.test(name) || name.length > 31 || /^pg_/.test(name) || /^information_schema$/.test(name) || name.includes('__')) {
      bad('cte_name_not_allowed', `WITH name "${name}" is not allowed (plain lower-case name, no pg_ prefix, no double underscore)`);
    }
  };
  const STMT_WITH = new Set(['SelectStmt', 'InsertStmt', 'UpdateStmt', 'DeleteStmt']);

  // N1: the cost of one call is bounded by the SHAPE of the statement, not by a timeout alone.
  //  - no recursion (above), no set-returning functions (not on the function list, RangeFunction is not an allowed node),
  //    no LATERAL, no VALUES list longer than 100 rows;
  //  - at most 4 range items per FROM / USING list, and 8 relations in the whole body;
  //  - every join between two or more range items needs a KEY predicate: an equality between two column references, in
  //    ON / WHERE. A cross join (comma list without it, JOIN without ON, NATURAL) multiplies row counts and is refused.
  // M3: a KEY is an equality between columns of two DIFFERENT range items (alias.column = other.column) where at least one side is `id` or a
  // reference column of the app: `a.id = a.id`, or a join on a low-cardinality column such as a level, is not a key and does not bound the join.
  // N-C: every range item of a statement must be CONNECTED to the others by key equalities (a spanning graph), and a key is `id = id` or `id = <ref column>`
  // between two different range items. `ref = ref` is many-to-many (a self-join on a chat or a book multiplies rows per group) and is not a key.
  const refSet = new Set(refColumns);
  const colParts = (cr) => strs(cr.ColumnRef.fields);
  const keyEdge = (e) => {
    if (!(e && e.A_Expr && e.A_Expr.kind === 'AEXPR_OP' && strs(e.A_Expr.name)[0] === '=' && e.A_Expr.lexpr && e.A_Expr.rexpr && e.A_Expr.lexpr.ColumnRef && e.A_Expr.rexpr.ColumnRef)) return null;
    const l = colParts(e.A_Expr.lexpr); const r = colParts(e.A_Expr.rexpr);
    if (l.length < 2 || l.length > 3 || r.length < 2 || r.length > 3 || l.includes(null) || r.includes(null)) return null;
    const ql = l[l.length - 2]; const qr = r[r.length - 2]; const cl = l[l.length - 1]; const cr = r[r.length - 1];
    if (ql === qr) return null;
    const key = (l_, r_) => l_ === 'id' && (r_ === 'id' || refSet.has(r_));
    return key(cl, cr) || key(cr, cl) ? [ql, qr] : null;
  };
  const conjuncts = (e, acc = []) => {
    if (e && e.BoolExpr && e.BoolExpr.boolop === 'AND_EXPR') (e.BoolExpr.args || []).forEach((x) => conjuncts(x, acc)); else if (e) acc.push(e);
    return acc;
  };
  const aliasOf = (item) => (item.RangeVar ? ((item.RangeVar.alias && item.RangeVar.alias.aliasname) || item.RangeVar.relname)
    : item.RangeSubselect ? (item.RangeSubselect.alias && item.RangeSubselect.alias.aliasname) : null);
  let relCount = 0;
  const fromItems = (item, acc) => {
    if (!item) return acc;
    if (item.JoinExpr) {
      const j = item.JoinExpr;
      if (j.isNatural) bad('cross_join_not_allowed', 'NATURAL JOIN is not allowed');
      if (j.usingClause && j.usingClause.length) bad('cross_join_not_allowed', 'JOIN ... USING is not allowed: write ON a.id = b.<reference column>');
      if (!j.quals) bad('cross_join_not_allowed', 'a JOIN needs an ON condition (no cross joins)');
      else conjuncts(j.quals, acc.conj);
      fromItems(j.larg, acc); fromItems(j.rarg, acc);
    } else {
      if (item.RangeSubselect && item.RangeSubselect.lateral) bad('lateral_not_allowed', 'LATERAL is not allowed');
      acc.n++;
      acc.aliases.push(aliasOf(item));
    }
    return acc;
  };
  const checkCost = (type, v) => {
    const lists = type === 'SelectStmt' ? [v.fromClause] : type === 'UpdateStmt' ? [v.fromClause] : type === 'DeleteStmt' ? [v.usingClause] : [];
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      const acc = { n: 0, aliases: [], conj: [] };
      list.forEach((it) => fromItems(it, acc));
      const extra = type === 'SelectStmt' ? acc.n : acc.n + 1;      // UPDATE ... FROM / DELETE ... USING add the target
      if (acc.n > 4 || extra > 5) bad('too_many_relations', 'at most 4 range items per FROM / USING list');
      const names = [...acc.aliases];
      if (type !== 'SelectStmt') { const r = v.relation || {}; names.push((r.alias && r.alias.aliasname) || r.relname); }
      if (names.length < 2) continue;
      if (names.includes(null) || names.includes(undefined) || new Set(names).size !== names.length) { bad('cross_join_not_allowed', 'every range item needs its own distinct name'); continue; }
      const parent = new Map(names.map((n) => [n, n]));
      const find = (x) => { while (parent.get(x) !== x) x = parent.get(x); return x; };
      for (const e of [...acc.conj, ...conjuncts(v.whereClause)]) {
        const ed = keyEdge(e);
        if (ed && parent.has(ed[0]) && parent.has(ed[1])) parent.set(find(ed[0]), find(ed[1]));
      }
      if (new Set(names.map(find)).size !== 1) bad('cross_join_not_allowed', 'every range item must be joined to the others by a key equality (id = id, or id = a reference column), so that no range item is left unconnected (no cross joins, no many-to-many self-joins on a reference column)');
    }
    if (type === 'SelectStmt' && Array.isArray(v.valuesLists) && v.valuesLists.length > 100) bad('too_many_rows', 'a VALUES list may hold at most 100 rows');
  };
  const checkType = (t) => {
    const names = strs(t.names);
    if (t.setof || (t.arrayBounds && t.arrayBounds.length) || names.length < 1 || names.length > 2 || names.includes(null)
        || (names.length === 2 && names[0] !== 'pg_catalog') || !CAST_TYPES.has(names[names.length - 1])) {
      bad('type_not_allowed', `type ${names.join('.') || '?'} is not allowed`);
    }
  };
  const checkFunc = (f) => {
    const names = strs(f.funcname);
    if (names.includes(null) || names.length < 1 || names.length > 2) return bad('function_not_allowed', 'unsupported function name');
    const last = names[names.length - 1];
    let okName = false;
    // R10-1: the compiled prologue (and only that, and only in the stored-definition pass): set_config('app_builder.action', '<name>', true)
    const constArg = (x) => { let y = x; while (y && y.TypeCast) y = y.TypeCast.arg; return y && y.A_Const; };
    const isMarker = deparsed && last === 'set_config' && (names.length === 1 || names[0] === 'pg_catalog') && Array.isArray(f.args) && f.args.length === 3
      && constArg(f.args[0]) && constArg(f.args[0]).sval && constArg(f.args[0]).sval.sval === 'app_builder.action'
      && constArg(f.args[1]) && constArg(f.args[1]).sval && constArg(f.args[2]) && constArg(f.args[2]).boolval && constArg(f.args[2]).boolval.boolval === true;
    if (isMarker) return;
    if (names.length === 1) okName = BUILTIN_FUNCS.has(last);
    else if (names[0] === 'pg_catalog') okName = BUILTIN_FUNCS.has(last);
    else if (names[0] === 'app_builder') {
      okName = PLATFORM_FUNCS.has(last);
      // has_role('<app>', role), in_app('<app>'), app_writable('<app>'): the first argument must be this app's own prefix, as a literal
      // (the stored definition prints it as 'app'::text, so one cast is looked through)
      if (okName && APP_SCOPED.has(last)) {
        let arg0 = f.args && f.args[0];
        if (arg0 && arg0.TypeCast) arg0 = arg0.TypeCast.arg;
        const a0 = arg0 && arg0.A_Const && arg0.A_Const.sval && arg0.A_Const.sval.sval;
        if (a0 !== app) bad('function_not_allowed', `app_builder.${last} must be called with this app's own prefix as a literal`);
      }
    }
    else if (names[0] === app) okName = /^is_member_[a-z0-9_]+$/.test(last);
    if (!okName) bad('function_not_allowed', `function ${names.join('.')} is not allowed`);
    for (const flag of ['agg_filter', 'over', 'agg_order', 'agg_within_group', 'func_variadic']) {
      if (f[flag]) bad('function_not_allowed', `${names.join('.')}: ${flag} is not allowed`);
    }
  };
  const checkSelect = (s) => {
    if (s.op !== 'SETOP_NONE') bad('select_not_allowed', 'UNION / INTERSECT / EXCEPT are not allowed');
    if (s.intoClause) bad('select_not_allowed', 'SELECT INTO is not allowed');
    if (s.lockingClause && s.lockingClause.length) bad('select_not_allowed', 'FOR UPDATE / FOR SHARE locking is not allowed');
    if (s.windowClause && s.windowClause.length) bad('select_not_allowed', 'window definitions are not allowed');
    if (s.larg || s.rarg) bad('select_not_allowed', 'set operations are not allowed');
  };
  const checkNode = (type, v, scope) => {
    switch (type) {
      case 'RangeVar': checkRelation(v, scope); if (++relCount > 8) bad('too_many_relations', 'at most 8 relations in one body'); break;
      case 'FuncCall': checkFunc(v); break;
      case 'TypeCast': checkType(v.typeName || {}); break;
      case 'SelectStmt': checkSelect(v); break;
      case 'InsertStmt': if (v.override && v.override !== 'OVERRIDING_NOT_SET') bad('statement_not_allowed', 'OVERRIDING is not allowed'); break;
      case 'WithClause': if (v.recursive) bad('select_not_allowed', 'WITH RECURSIVE is not allowed'); break;
      case 'SubLink': if (!SUBLINKS.has(v.subLinkType)) bad('sublink_not_allowed', `${v.subLinkType} is not allowed (only scalar sub-queries and EXISTS)`); break;
      case 'A_Expr': {
        if (deparsed && v.kind === 'AEXPR_OP_ANY') {
          const nm = strs(v.name);
          if (nm.length !== 1 || nm[0] !== '=' || !(v.rexpr && v.rexpr.A_ArrayExpr)) bad('operator_not_allowed', 'ANY is only allowed as = ANY (ARRAY[...])');
          break;
        }
        if (!EXPR_KINDS.has(v.kind)) { bad('operator_not_allowed', `expression form ${v.kind} is not allowed`); break; }
        const names = strs(v.name);
        if (v.kind === 'AEXPR_OP' && (names.length !== 1 || !OPERATORS.has(names[0]))) bad('operator_not_allowed', `operator ${names.join('.') || '?'} is not allowed`);
        if (v.kind === 'AEXPR_IN' && (names.length !== 1 || !['=', '<>'].includes(names[0]))) bad('operator_not_allowed', 'IN with this operator is not allowed');
        break;
      }
      case 'ColumnRef': {
        const f = (v.fields || []).map((x) => (x.String ? x.String.sval : '*'));
        if (f.length > 3) bad('relation_not_allowed', 'a column reference with a catalog is not allowed');
        if (f.length === 3 && (f[0] !== 'public' || !own.has(f[1]))) bad('relation_not_allowed', `column reference ${f.join('.')} is not one of this app's tables`);
        break;
      }
      default: break;
    }
  };
  const walk = (node, depth, scope) => {
    if (depth > MAX_DEPTH) { bad('too_deep', 'the body nests too deeply'); return; }
    if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1, scope)); return; }
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      if (/^[A-Z]/.test(k)) {
        if (!allowedNodes.has(k)) { bad('node_not_allowed', `${k} is not allowed`); continue; }
        checkNode(k, v, scope);
        // A statement that carries a WITH clause: each CTE body is validated
        // with the names defined BEFORE it (no recursion), then the rest of
        // the statement sees all of them. Nothing leaks out of the statement.
        if (STMT_WITH.has(k)) checkCost(k, v);
        if (STMT_WITH.has(k) && v && v.withClause && Array.isArray(v.withClause.ctes)) {
          // N1: libpg-query marks recursion on the WITH clause (cterecursive is never set)
          if (v.withClause.recursive) bad('recursive_cte_not_allowed', 'WITH RECURSIVE is not allowed (one call could loop until the timeout)');
          const inner = new Set(scope);
          for (const c of v.withClause.ctes) {
            const cte = c && c.CommonTableExpr;
            if (!cte) { bad('node_not_allowed', 'unexpected WITH item'); continue; }
            checkCteName(cte.ctename);
            if (cte.cterecursive || (cte.aliascolnames && cte.aliascolnames.length > 20)) bad('recursive_cte_not_allowed', 'recursive WITH is not allowed');
            walk(cte.ctequery, depth + 1, new Set(inner));
            inner.add(cte.ctename);
          }
          const { withClause, ...rest } = v;
          walk(rest, depth + 1, inner);
          continue;
        }
      } else if (k === 'relation' && v && typeof v === 'object') checkRelation(v, scope, { target: true });     // INSERT/UPDATE/DELETE target is an unwrapped RangeVar
      else if (k === 'typeName' && v && typeof v === 'object' && !('arg' in node)) checkType(v);
      walk(v, depth + 1, scope);
    }
  };
  stmts.forEach((s, i) => {
    const type = Object.keys(s)[0];
    if (!['SelectStmt', 'InsertStmt', 'UpdateStmt', 'DeleteStmt', 'ReturnStmt'].includes(type)) { bad('statement_not_allowed', `${type} is not allowed as a statement`); return; }
    if (type === 'ReturnStmt' && i !== stmts.length - 1) bad('statement_not_allowed', 'RETURN must be the last statement');
    walk(s, 0, new Set());
  });
  // De-duplicate identical messages.
  const seen = new Set();
  const unique = errors.filter((e) => { const k = `${e.code}:${e.message}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return { ok: unique.length === 0, errors: unique };
}

// The second pass (design A-6, review S5): the definition the DATABASE
// stores, as pg_get_functiondef() prints it, goes through the same
// allow-list. What the planner bound is what is judged, not what was typed.
// Used by the action compiler (M3) right after CREATE FUNCTION; a function
// that fails here is dropped. The definition must be read with search_path
// = pg_catalog, pg_temp, so that PostgreSQL prints public.<table> qualified. app_builder.function_deps covers the objects
// that PostgreSQL records dependencies on; this covers the pinned ones.
function validateDeparsedFunction({ app, tables, definition, refColumns = [] }) {
  const i = typeof definition === 'string' ? definition.search(/\bBEGIN ATOMIC\b/i) : -1;
  if (i < 0) return { ok: false, errors: [{ code: 'not_begin_atomic', message: 'the stored definition has no BEGIN ATOMIC body' }] };
  return validateActionBody({ app, tables, args: [], body: definition.slice(i).trim(), deparsed: true, refColumns });
}

// R6 (default-deny): every column an action writes (INSERT, UPDATE, ON CONFLICT DO UPDATE) must get a value that is provably PLAIN. Anything
// else is a CALCULATED value (computed from other rows or from something this check cannot read), and the validator then requires a declared
// invariant on exactly that table.column (validate.js). Returns [{ table, column }] of the columns whose value is not provably plain (column '*'
// when the statement has no column list).
// A value is plain when it is built only from:
//   - a literal, DEFAULT, an action argument (p_*), app_builder.uid(), now(), gen_random_uuid();
//   - a column of the very row being updated (UPDATE: the target's own columns; ON CONFLICT: the target's own columns and excluded.*);
//   - a BARE column (no arithmetic around it) of ONE row of a plain table in the same SELECT / UPDATE ... FROM (a snapshot copy such as o.customer, a.book), when the SELECT
//     has no GROUP BY, HAVING, DISTINCT, window or set operation; the copy is what the platform's own `copy` columns do;
//   - a bare column of a data-modifying WITH query's RETURNING list (the id of the row just inserted) and of a sub-select / WITH query whose own
//     select item is plain by these same rules;
//   - arithmetic, comparison, boolean logic, CASE, COALESCE, LEAST / GREATEST, casts and a short list of scalar functions over plain values.
// Not plain: any sub-select as a value, any aggregate, a column of a sub-select or WITH query that aggregates / groups / sub-selects, anything
// from a function the list does not name. The list is small on purpose: an expression this function cannot classify counts as calculated.
const PLAIN_FUNCS = new Set(['now', 'gen_random_uuid', 'date_trunc', 'extract', 'date_part', 'make_interval', 'abs', 'round', 'floor', 'ceil', 'ceiling',
  'length', 'lower', 'upper', 'trim', 'btrim', 'ltrim', 'rtrim', 'substr', 'substring']);
function analyseWrites({ app, tables, body, args = [] }) {
  if (!ready) throw new Error('action validator not initialised');
  let parsed;
  try { parsed = parseSync(`create function pg_catalog.__action() returns void language sql ${body}`); } catch (e) { return { computed: [{ table: '*', column: '*' }], flows: [] }; }
  const byRel = new Map(tables.map((t) => [`${app}__${t.name}`, t]));
  const argNames = new Set(args.map((a) => a.name));
  const out = [];
  const add = (table, column) => { if (!out.some((x) => x.table === table && x.column === column)) out.push({ table, column }); };
  const colsOf = (t) => new Set(['id', 'created_at', ...(t.columns || []).flatMap((c) => (c.type === 'geo' ? [`${c.name}_lat`, `${c.name}_lng`] : [c.name]))]);
  const kindOf = (n) => (n && typeof n === 'object' ? Object.keys(n)[0] : undefined);
  const ctesOf = (stmt) => (stmt && stmt.withClause && stmt.withClause.ctes ? stmt.withClause.ctes.map((c) => c.CommonTableExpr).filter(Boolean) : []);
  const withEnv = (stmt, env) => {
    const ctes = ctesOf(stmt);
    if (!ctes.length) return env;
    const next = new Map(env);
    for (const c of ctes) next.set(c.ctename, { q: c.ctequery, names: c.aliascolnames ? c.aliascolnames.map((x) => x.String && x.String.sval) : null });
    return next;
  };
  // FROM items -> Map(alias -> source); a source is { kind: 'table', table } | { kind: 'sub', q, names } | { kind: 'other' }
  const fromMap = (fromClause, env, acc = new Map()) => {
    for (const it of fromClause || []) {
      const k = kindOf(it);
      const v = it[k];
      if (k === 'JoinExpr') { fromMap([v.larg], env, acc); fromMap([v.rarg], env, acc); }
      else if (k === 'RangeVar') {
        const alias = (v.alias && v.alias.aliasname) || v.relname;
        if (!v.schemaname && env.has(v.relname)) acc.set(alias, { kind: 'sub', ...env.get(v.relname), aliasNames: v.alias && v.alias.colnames ? v.alias.colnames.map((x) => x.String && x.String.sval) : null });
        else if (v.schemaname === 'public' && byRel.has(v.relname)) acc.set(alias, { kind: 'table', table: byRel.get(v.relname) });
        else acc.set(alias, { kind: 'other' });
      } else if (k === 'RangeSubselect') acc.set((v.alias && v.alias.aliasname) || '?', { kind: 'sub', q: v.subquery, names: null, aliasNames: v.alias && v.alias.colnames ? v.alias.colnames.map((x) => x.String && x.String.sval) : null });
      else acc.set(`?${acc.size}`, { kind: 'other' });
    }
    return acc;
  };
  // the select items of a query as [{ name, val }]; null when the query is not a plain single SELECT / data-modifying query with RETURNING
  const itemsOf = (q, env) => {
    const k = kindOf(q);
    const v = q && q[k];
    if (k === 'SelectStmt') {
      if (v.larg || v.rarg || v.valuesLists || v.groupClause || v.havingClause || v.distinctClause || v.windowClause || v.limitCount) return null;
      return { env: withEnv(v, env), from: v.fromClause, rows: (v.targetList || []).map((r) => r.ResTarget).filter(Boolean).map((r) => ({ name: r.name || lastField(r.val), val: r.val })) };
    }
    if (k === 'InsertStmt' || k === 'UpdateStmt' || k === 'DeleteStmt') {
      const rr = v.relation && (!v.relation.schemaname || v.relation.schemaname === 'public') ? byRel.get(v.relation.relname) : undefined;
      return { env: withEnv(v, env), returning: true, retTable: rr, rows: (v.returningList || []).map((r) => r.ResTarget).filter(Boolean).map((r) => ({ name: r.name || lastField(r.val), val: r.val })) };
    }
    return null;
  };
  const lastField = (val) => { const f = val && val.ColumnRef ? strs(val.ColumnRef.fields) : []; return f.length && f[f.length - 1] !== null ? f[f.length - 1] : undefined; };
  // is column `name` of a source plain? (depth bounds the recursion through nested queries)
  const plainCol = (src, name, depth) => {
    if (depth > 6) return false;
    if (src.kind === 'table') return true;                         // a snapshot copy of one row (the SELECT-level restrictions are checked by the caller)
    if (src.kind !== 'sub') return false;
    const it = itemsOf(src.q, src.envAtUse || new Map());
    if (!it) return false;
    let rows = it.rows;
    const names = src.aliasNames || src.names;
    if (names) rows = rows.map((r, i) => ({ ...r, name: names[i] || r.name }));
    const hits = rows.filter((r) => r.name === name);
    if (hits.length !== 1) return false;
    const sc = { env: it.env, own: null, from: it.returning ? new Map() : fromMap(it.from, it.env), anyOwn: !!it.returning, grouped: false };
    return plain(hits[0].val, sc, depth + 1, true);
  };
  const plain = (e, sc, depth = 0, bare = false) => {
    if (!e || depth > 40) return false;
    const k = kindOf(e);
    const v = e[k];
    switch (k) {
      case 'A_Const': case 'SetToDefault': return true;
      case 'TypeCast': return plain(v.arg, sc, depth + 1, bare);
      case 'A_Expr': return (v.lexpr === undefined || plain(v.lexpr, sc, depth + 1)) && plain(v.rexpr, sc, depth + 1);
      case 'List': return (v.items || []).every((x) => plain(x, sc, depth + 1));
      case 'BoolExpr': return (v.args || []).every((x) => plain(x, sc, depth + 1));
      case 'NullTest': case 'BooleanTest': return plain(v.arg, sc, depth + 1);
      case 'CoalesceExpr': case 'MinMaxExpr': return (v.args || []).every((x) => plain(x, sc, depth + 1));
      case 'CaseExpr': return (!v.arg || plain(v.arg, sc, depth + 1)) && (v.args || []).every((w) => w.CaseWhen && plain(w.CaseWhen.expr, sc, depth + 1) && plain(w.CaseWhen.result, sc, depth + 1)) && (!v.defresult || plain(v.defresult, sc, depth + 1));
      case 'FuncCall': {
        if (v.over || v.agg_filter || v.agg_star || v.agg_distinct || v.agg_within_group || v.agg_order) return false;
        const name = strs(v.funcname).join('.');
        const last = strs(v.funcname).slice(-1)[0];
        const ok = name === 'app_builder.uid' ? !(v.args || []).length : (PLAIN_FUNCS.has(last) && (strs(v.funcname).length === 1 || strs(v.funcname)[0] === 'pg_catalog'));
        return ok && (v.args || []).every((x) => plain(x, sc, depth + 1));
      }
      case 'ColumnRef': {
        const f = strs(v.fields);
        if (f.includes(null)) return false;
        if (sc.anyOwn) return true;
        const n = f[f.length - 1];
        if (f.length === 1) {
          if (argNames.has(n)) return true;
          const cands = [];
          if (sc.own && sc.own.names.has(n)) cands.push({ own: true });
          for (const src of sc.from.values()) {
            if (src.kind === 'table') { if (colsOf(src.table).has(n)) cands.push({ src }); }
            else if (src.kind === 'sub') { const it = itemsOf(src.q, src.envAtUse || sc.env); const names = src.aliasNames || src.names; const rows = it ? it.rows.map((r, i) => (names && names[i] ? names[i] : r.name)) : []; if (!it || rows.includes(n)) cands.push({ src }); }
            else cands.push({ src });
          }
          return cands.length > 0 && cands.every((c) => (c.own ? true : (!bare || sc.grouped ? false : plainCol({ ...c.src, envAtUse: sc.env }, n, depth + 1))));
        }
        const q = f[f.length - 2];
        if (q === 'excluded' && sc.excluded) return true;
        if (sc.own && (q === sc.own.alias || q === sc.own.rel)) return sc.own.names.has(n);
        if (sc.from.has(q) && bare && !sc.grouped) return plainCol({ ...sc.from.get(q), envAtUse: sc.env }, n, depth + 1);
        return false;
      }
      default: return false;                                         // SubLink, aggregates behind other nodes, anything unlisted
    }
  };
  // R7: the stored columns a value is built from, as [{ table, column, calc }] ({ unknown: true } when a source cannot be traced). calc is true when
  // the value reaches the written column through anything but a bare copy (arithmetic, CASE, COALESCE, a function, a sub-select item that calculates).
  const refs = (e, sc, depth, calc) => {
    if (!e || depth > 12) return [{ unknown: true }];
    let x = e;
    let k = kindOf(x);
    while (k === 'TypeCast') { x = x.TypeCast.arg; k = kindOf(x); }
    if (k === 'ColumnRef') return resolveRef(x.ColumnRef, sc, depth, calc);
    const found = [];
    const visit = (n) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(visit); return; }
      if (n.SubLink) { found.push({ unknown: true }); return; }
      if (n.ColumnRef) { found.push(...resolveRef(n.ColumnRef, sc, depth, true)); return; }
      Object.values(n).forEach(visit);
    };
    visit(x);
    return found;
  };
  const resolveRef = (cr, sc, depth, calc) => {
    const f = strs(cr.fields);
    if (f.includes(null)) return [{ unknown: true }];
    const n = f[f.length - 1];
    if (f.length === 1 && argNames.has(n)) return [];
    if (sc.anyOwn) return sc.retTable ? [{ table: sc.retTable.name, column: n, calc }] : [{ unknown: true }];
    const ownRef = () => [{ table: sc.own.table, column: n, calc }];
    const fromRef = (src) => {
      if (src.kind === 'table') return [{ table: src.table.name, column: n, calc }];
      if (src.kind !== 'sub' || depth > 6) return [{ unknown: true }];
      const it = itemsOf(src.q, sc.env);
      if (!it) return [{ unknown: true }];
      const names = src.aliasNames || src.names;
      const rows = names ? it.rows.map((r, i) => ({ ...r, name: names[i] || r.name })) : it.rows;
      const hits = rows.filter((r) => r.name === n);
      if (!hits.length) return [{ unknown: true }];
      const sc2 = { env: it.env, own: null, from: it.returning ? new Map() : fromMap(it.from, it.env), anyOwn: !!it.returning, retTable: it.retTable };
      return hits.flatMap((h) => refs(h.val, sc2, depth + 1, calc));
    };
    if (f.length === 1) {
      const out = [];
      if (sc.own && sc.own.names.has(n)) out.push(...ownRef());
      for (const src of sc.from.values()) {
        if (src.kind === 'table') { if (colsOf(src.table).has(n)) out.push(...fromRef(src)); }
        else out.push(...fromRef(src));
      }
      return out.length ? out : [{ unknown: true }];
    }
    const q = f[f.length - 2];
    if (q === 'excluded' && sc.excluded && sc.own) return ownRef();
    if (sc.own && (q === sc.own.alias || q === sc.own.rel)) return ownRef();
    if (sc.from.has(q)) return fromRef(sc.from.get(q));
    return [{ unknown: true }];
  };
  const flows = [];
  // lit: the string literal assigned (a constant state); uidCall: the value is exactly app_builder.uid(); op: update | insert | conflict
  const flow = (table, column, val, sc, op) => {
    if (!column || column === '*') return;
    let x = val; let k = kindOf(x);
    while (k === 'TypeCast') { x = x.TypeCast.arg; k = kindOf(x); }
    const lit = k === 'A_Const' && x.A_Const.sval ? String(x.A_Const.sval.sval) : undefined;
    const uidCall = k === 'FuncCall' && strs(x.FuncCall.funcname).join('.') === 'app_builder.uid' && !(x.FuncCall.args || []).length;
    flows.push({ dst: { table, column }, srcs: refs(val, sc, 0, false), lit, uidCall, op });
  };
  const walk = (node, env) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((n) => walk(n, env)); return; }
    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && (k === 'SelectStmt' || k === 'InsertStmt' || k === 'UpdateStmt' || k === 'DeleteStmt')) {
        const e2 = withEnv(v, env);
        if ((k === 'UpdateStmt' || k === 'InsertStmt') && v.relation && v.relation.schemaname === 'public' && byRel.has(v.relation.relname)) checkWrite(k, v, e2);
        for (const [kk, vv] of Object.entries(v)) walk(vv, e2);
      } else walk(v, env);
    }
  };
  const checkWrite = (k, v, env) => {
    const t = byRel.get(v.relation.relname);
    const own = { names: colsOf(t), alias: (v.relation.alias && v.relation.alias.aliasname) || v.relation.relname, rel: v.relation.alias ? null : v.relation.relname, table: t.name };   // B3: an aliased target is no longer visible under its table name
    const assigns = (list) => (list || []).map((r) => r.ResTarget).filter(Boolean);
    if (k === 'UpdateStmt') {
      const sc = { env, own, from: fromMap(v.fromClause, env), anyOwn: false, grouped: false };
      for (const r of assigns(v.targetList)) { flow(t.name, r.name, r.val, sc, 'update'); if (!plain(r.val, sc, 0, true)) add(t.name, r.name || '*'); }
      return;
    }
    const oc = v.onConflictClause;
    if (oc) {
      const sc = { env, own, from: new Map(), anyOwn: false, grouped: false, excluded: true };
      for (const r of assigns(oc.targetList)) { flow(t.name, r.name, r.val, sc, 'conflict'); if (!plain(r.val, sc, 0, true)) add(t.name, r.name || '*'); }
    }
    const sel = v.selectStmt && v.selectStmt.SelectStmt;
    const names = assigns(v.cols).map((r) => r.name);
    const colName = (i) => (names[i] === undefined ? '*' : names[i]);
    if (!sel) { add(t.name, '*'); return; }
    const envS = withEnv(sel, env);
    if (sel.valuesLists) {
      const sc = { env: envS, own: null, from: new Map(), anyOwn: false, grouped: false };
      for (const row of sel.valuesLists) ((row.List || {}).items || []).forEach((val, i) => { flow(t.name, names[i], val, sc, 'insert'); if (!plain(val, sc, 0, true)) add(t.name, colName(i)); });
      return;
    }
    const grouped = !!(sel.groupClause || sel.havingClause || sel.distinctClause || sel.windowClause || sel.larg || sel.rarg);
    const sc = { env: envS, own: null, from: fromMap(sel.fromClause, envS), anyOwn: false, grouped };
    assigns(sel.targetList).forEach((r, i) => { flow(t.name, names[i], r.val, sc, 'insert'); if (grouped || !plain(r.val, sc, 0, true)) add(t.name, colName(i)); });
  };
  walk(parsed.stmts[0].stmt.CreateFunctionStmt.sql_body, new Map());
  return { computed: out, flows };
}
function computedColumns(opts) { return analyseWrites(opts).computed; }

// N-E: "a derived value frozen before its inputs are frozen". An UPDATE that stores a value computed from the rows of a CHILD table (a table with a
// reference column to the updated table) is only correct if no client can add or change child rows afterwards. The cheap, checkable form: every
// access line that lets anybody create in the child table must contain a parent rule on the updated table that tests a column equal to a value,
// and the UPDATE must set that column to a different value in the same statement (so the child rule closes at the moment the total is stored).
// Returns one message per violation (empty list: nothing found).
function unfrozenDerived({ app, tables, access, body, covered = new Set() }) {
  if (!ready) throw new Error('action validator not initialised');
  let parsed;
  try { parsed = parseSync(`create function pg_catalog.__action() returns void language sql ${body}`); } catch (e) { return []; }
  const byRel = new Map(tables.map((t) => [`${app}__${t.name}`, t.name]));
  const problems = [];
  const constOf = (v) => {
    const c = v && v.A_Const;
    if (!c) return undefined;
    if (c.sval) return String(c.sval.sval);
    if (c.ival !== undefined) return String(c.ival.ival === undefined ? 0 : c.ival.ival);
    if (c.boolval) return String(!!c.boolval.boolval);
    return undefined;
  };
  const rangeTables = (node, acc = new Set()) => {
    if (!node || typeof node !== 'object') return acc;
    if (Array.isArray(node)) { node.forEach((n) => rangeTables(n, acc)); return acc; }
    for (const [k, v] of Object.entries(node)) {
      if (k === 'RangeVar' && byRel.has(v.relname)) acc.add(byRel.get(v.relname));
      else rangeTables(v, acc);
    }
    return acc;
  };
  const hasSublink = (node) => !!node && typeof node === 'object' && (Array.isArray(node) ? node.some(hasSublink) : ('SubLink' in node) || Object.values(node).some(hasSublink));
  // the (parent table, column) pairs a create line pins to a value: only inside AND chains, through one parent rule
  const pins = (which, tableName, acc = []) => {
    if (!which || typeof which !== 'object') return acc;
    if (Array.isArray(which.and)) which.and.forEach((w) => pins(w, tableName, acc));
    if (which.parent === tableName && which.which) {
      const inner = [];
      const collect = (w) => { if (!w) return; if (Array.isArray(w.and)) w.and.forEach(collect); if (w.field !== undefined && w.equals !== undefined) inner.push([w.field, String(w.equals)]); };
      collect(which.which);
      acc.push(...inner);
    }
    return acc;
  };
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    for (const [k, v] of Object.entries(node)) {
      if (k === 'UpdateStmt' && v.relation && byRel.has(v.relation.relname)) {
        const tname = byRel.get(v.relation.relname);
        const sets = new Map((v.targetList || []).map((r) => [r.ResTarget && r.ResTarget.name, r.ResTarget && r.ResTarget.val]));
        const computed = [...sets.entries()].filter(([col, val]) => hasSublink(val) && !covered.has(`${tname}.${col}`)).map(([, val]) => val);   // a column with a declared invariant needs no freezing: the invariant is checked at commit
        const reads = rangeTables(computed);
        for (const child of reads) {
          const ct = tables.find((x) => x.name === child);
          if (!ct || child === tname || !(ct.columns || []).some((c) => c.type === 'ref' && c.ref && c.ref.table === tname)) continue;
          const creators = (access || []).filter((a) => a.what === child && a.who !== 'nobody' && (a.can || []).includes('create'));
          for (const line of creators) {
            const closed = pins(line.which, tname).some(([col, val]) => sets.has(col) && constOf(sets.get(col)) !== undefined && constOf(sets.get(col)) !== val);
            if (!closed) problems.push(`the UPDATE of ${tname} stores a value computed from ${child}, but the line "${line.text || `${line.who} creates ${child}`}" still lets rows be added to ${child} afterwards: make that line require the parent ${tname} to be in a state (a field equal to a value) and set that field to another value in this same UPDATE`);
          }
        }
      }
      visit(v);
    }
  };
  visit(parsed.stmts[0].stmt.CreateFunctionStmt.sql_body);
  return problems;
}

module.exports = { init, validateActionBody, validateDeparsedFunction, computedColumns, analyseWrites, unfrozenDerived, ARG_TYPES };
