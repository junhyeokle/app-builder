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
const PLATFORM_FUNCS = new Set(['uid', 'has_role', 'in_app', 'app_writable', 'require', 'lock_actor', 'distance_km', 'contains_text']);
const APP_SCOPED = new Set(['has_role', 'in_app', 'app_writable', 'lock_actor']);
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
  const refSet = new Set(refColumns);
  const colParts = (cr) => strs(cr.ColumnRef.fields);
  const isKeyCol = (parts) => parts[parts.length - 1] === 'id' || refSet.has(parts[parts.length - 1]);
  const isEq = (e) => {
    if (!(e && e.A_Expr && e.A_Expr.kind === 'AEXPR_OP' && strs(e.A_Expr.name)[0] === '=' && e.A_Expr.lexpr && e.A_Expr.rexpr && e.A_Expr.lexpr.ColumnRef && e.A_Expr.rexpr.ColumnRef)) return false;
    const l = colParts(e.A_Expr.lexpr); const r = colParts(e.A_Expr.rexpr);
    if (l.length < 2 || l.length > 3 || r.length < 2 || r.length > 3 || l.includes(null) || r.includes(null) || l[l.length - 2] === r[r.length - 2]) return false;
    return isKeyCol(l) || isKeyCol(r);
  };
  const hasKey = (e) => {
    if (!e) return false;
    if (isEq(e)) return true;
    if (e.BoolExpr && e.BoolExpr.boolop === 'AND_EXPR') return (e.BoolExpr.args || []).some(hasKey);
    return false;
  };
  let relCount = 0;
  const fromItems = (item, acc) => {
    if (!item) return acc;
    if (item.JoinExpr) {
      const j = item.JoinExpr;
      if (j.isNatural) bad('cross_join_not_allowed', 'NATURAL JOIN is not allowed');
      if (!j.quals && !(j.usingClause && j.usingClause.length)) bad('cross_join_not_allowed', 'a JOIN needs an ON condition (no cross joins)');
      else if (j.quals && !hasKey(j.quals)) bad('cross_join_not_allowed', 'a JOIN needs a key equality between two columns in ON');
      fromItems(j.larg, acc); fromItems(j.rarg, acc);
    } else {
      if (item.RangeSubselect && item.RangeSubselect.lateral) bad('lateral_not_allowed', 'LATERAL is not allowed');
      acc.n++;
    }
    return acc;
  };
  const checkCost = (type, v) => {
    const lists = type === 'SelectStmt' ? [v.fromClause] : type === 'UpdateStmt' ? [v.fromClause] : type === 'DeleteStmt' ? [v.usingClause] : [];
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      const acc = { n: 0 };
      list.forEach((it) => fromItems(it, acc));
      const extra = type === 'SelectStmt' ? acc.n : acc.n + 1;      // UPDATE ... FROM / DELETE ... USING add the target
      if (acc.n > 4 || extra > 5) bad('too_many_relations', 'at most 4 range items per FROM / USING list');
      if (list.length > 1 && !hasKey(v.whereClause)) bad('cross_join_not_allowed', 'several FROM items need a key equality between two columns in WHERE (no cross joins)');
      if (type !== 'SelectStmt' && list.length >= 1 && !hasKey(v.whereClause)) bad('cross_join_not_allowed', 'UPDATE ... FROM / DELETE ... USING needs a key equality in WHERE');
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

module.exports = { init, validateActionBody, validateDeparsedFunction, ARG_TYPES };
