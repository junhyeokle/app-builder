// The `which` grammar (design A-4) in two independent forms:
//   whichSql   -> a SQL boolean expression for policies and trigger templates
//   whichEval  -> the same condition evaluated in JavaScript on plain row
//                 objects; the access-matrix oracle (matrix.js) uses it, so the
//                 expected outcome of every matrix cell comes from the spec and
//                 not from the SQL under test.
// member / notBlocked need group and block tables, which belong to a later
// milestone: both functions throw not_compiled_yet for them.
const { quoteIdent, quoteLiteral } = require('./sqlq');

class NotCompiledYet extends Error {
  constructor(what) { super(`not_compiled_yet: ${what}`); this.code = 'not_compiled_yet'; this.what = what; }
}

const col = (row, name) => (row ? `${row}.${quoteIdent(name)}` : quoteIdent(name));

// ctx: { tables: Map(name->table), table, row: ''|alias, uid: sql expr, parentFn(parentTable, which) -> sql function name }
function whichSql(w, ctx) {
  const t = ctx.table;
  if (w.all) return 'true';
  if (w.own) return `${col(ctx.row, t.owner)} = ${ctx.uid}`;
  if (w.field !== undefined) {
    return `${col(ctx.row, w.field)} = ${w.equals === '$me' ? ctx.uid : quoteLiteral(w.equals)}`;
  }
  if (w.fieldIn !== undefined) return `${col(ctx.row, w.fieldIn)} in (${w.values.map(quoteLiteral).join(', ')})`;
  if (w.participant) return `(${col(ctx.row, w.participant[0])} = ${ctx.uid} or ${col(ctx.row, w.participant[1])} = ${ctx.uid})`;
  if (w.parent !== undefined) return `${ctx.parentFn(w.parent, w.which)}(${col(ctx.row, w.via)})`;
  if (w.and) return `(${w.and.map((x) => whichSql(x, ctx)).join(' and ')})`;
  if (w.or) return `(${w.or.map((x) => whichSql(x, ctx)).join(' or ')})`;
  if (w.member) throw new NotCompiledYet('which "member" (group tables)');
  if (w.notBlocked) throw new NotCompiledYet('which "notBlocked"');
  throw new Error(`unknown which: ${JSON.stringify(w)}`);
}

// ctx: { tables: Map, table, row: object, uid: string|null, lookup(tableName, id) -> row|undefined }
function whichEval(w, ctx) {
  const t = ctx.table;
  const r = ctx.row;
  if (w.all) return true;
  if (w.own) return ctx.uid !== null && r[t.owner] === ctx.uid;
  if (w.field !== undefined) {
    const want = w.equals === '$me' ? ctx.uid : w.equals;
    return want !== null && r[w.field] === want;
  }
  if (w.fieldIn !== undefined) return r[w.fieldIn] !== undefined && r[w.fieldIn] !== null && w.values.includes(r[w.fieldIn]);
  if (w.participant) return ctx.uid !== null && w.participant.some((c) => r[c] === ctx.uid);
  if (w.parent !== undefined) {
    const parentRow = ctx.lookup(w.parent, r[w.via]);
    if (!parentRow) return false;
    return whichEval(w.which, { ...ctx, table: ctx.tables.get(w.parent), row: parentRow });
  }
  if (w.and) return w.and.every((x) => whichEval(x, ctx));
  if (w.or) return w.or.some((x) => whichEval(x, ctx));
  if (w.member) throw new NotCompiledYet('which "member" (group tables)');
  if (w.notBlocked) throw new NotCompiledYet('which "notBlocked"');
  throw new Error(`unknown which: ${JSON.stringify(w)}`);
}

module.exports = { whichSql, whichEval, NotCompiledYet };
