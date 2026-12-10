// Guard for the schema SQL the model writes.
//
// Both generation pipelines take `schemaSql` straight from the model and run
// it with APPS_DATABASE_URL, which is a privileged connection that bypasses
// RLS - and node-postgres' query() happily runs multiple statements. So a
// model that hallucinates (or is steered by a crafted app description) into
// emitting "drop table platform_projects;" had that executed verbatim. That
// is the largest data-loss path in the system.
//
// This is an ALLOW-list of statement shapes, not a deny-list of scary words,
// because legitimate generated SQL is full of scary words: every table has
// "on delete cascade" and every RLS policy set includes "for delete". A
// substring deny-list would reject all of it. Instead each statement must
// match one of the shapes the generators actually produce, and must target a
// table belonging to this project.

const ALLOWED = [
  // create table [if not exists] [public.]<project table> ( ... )
  { name: 'create table', re: /^create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\s*\.\s*)?("?)([a-z0-9_]+)\1\s*\(/i, tableGroup: 2 },
  // alter table [public.]<project table> enable row level security
  { name: 'alter table ... enable rls', re: /^alter\s+table\s+(?:public\s*\.\s*)?("?)([a-z0-9_]+)\1\s+enable\s+row\s+level\s+security\s*$/i, tableGroup: 2 },
  // alter table [public.]<project table> add column ...
  { name: 'alter table ... add column', re: /^alter\s+table\s+(?:public\s*\.\s*)?("?)([a-z0-9_]+)\1\s+add\s+column\s+/i, tableGroup: 2 },
  // create policy "..." on [public.]<project table> for ...
  { name: 'create policy', re: /^create\s+policy\s+(?:"[^"]*"|'[^']*'|[a-z0-9_]+)\s+on\s+(?:public\s*\.\s*)?("?)([a-z0-9_]+)\1\s+for\s+/i, tableGroup: 2 },
  // create [unique] index [if not exists] [name] on [public.]<project table> ( ... )
  { name: 'create index', re: /^create\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?(?:(?:"[^"]*"|[a-z0-9_]+)\s+)?on\s+(?:public\s*\.\s*)?("?)([a-z0-9_]+)\1\s*(?:using\s+[a-z0-9_]+\s*)?\(/i, tableGroup: 2 },
];

// The only shape of "add column" accepted: one new column on one of the
// project's own tables, which cannot lose or rewrite existing data. A literal
// default only (a function call there runs on every existing row), NOT NULL
// only together with a default (otherwise it fails on a non-empty table), and
// a foreign key only to another table of this project. Anything after the
// column definition - a second ", drop column ...", say - fails the match.
const ADD_COLUMN_TYPE = String.raw`[a-z][a-z0-9_]*(?: precision| varying| with(?:out)? time zone)?(?: ?\( ?\d+(?: ?, ?\d+)? ?\))?(?:\[\])?`;
const ADD_COLUMN_LITERAL = String.raw`(?:'(?:[^']|'')*'(?:::[a-z][a-z0-9_]*)?|-?\d+(?:\.\d+)?|true|false|null|now\(\))`;
const ADD_COLUMN_RE = new RegExp(
  String.raw`^alter table (?:public ?\. ?)?("?)[a-z0-9_]+\1 add column (?:if not exists )?("?)[a-z_][a-z0-9_]*\2 ${ADD_COLUMN_TYPE}` +
    String.raw`((?: (?:not null|null|default ${ADD_COLUMN_LITERAL}|references (?:public ?\. ?)?("?)([a-z0-9_]+)\4(?: ?\( ?"?[a-z_][a-z0-9_]*"? ?\))?(?: on delete (?:cascade|set null))?))*)$`,
  'i'
);

function addColumnViolation(flat, required) {
  const m = flat.match(ADD_COLUMN_RE);
  if (!m) {
    return 'only "alter table <table> add column <name> <type> [default <literal>] [null | not null with a default] [references <own table>]" is allowed';
  }
  const options = m[3] || '';
  if (/\bnot null\b/i.test(options) && !/\bdefault\b/i.test(options)) {
    return 'a NOT NULL column added to an existing table needs a default';
  }
  if (m[5] && m[4] === '"' && m[5] !== m[5].toLowerCase()) {
    return `quoted table name "${m[5]}" must be all lowercase`;
  }
  if (m[5] && !m[5].toLowerCase().startsWith(required)) {
    return `a new column may only reference this project's own tables, not "${m[5]}"`;
  }
  return null;
}

// Policies. The platform rule (lib/db-rules.js) is that a row is reachable
// only by its owner. This is a POSITIVE check, because a deny-list of
// "always true" shapes had endless bypasses ("or(true)", "1 < 2",
// "auth.uid() is not null", ...). Every USING / WITH CHECK expression must:
//   - have no OR or BETWEEN at its top level (AND binds tighter than OR, so
//     "owner and x or true" is "(owner and x) or true"); inside parentheses
//     of an extra AND term they are fine - "owner and (a or b)" and
//     "owner and not archived" cannot widen the owner term they sit next to
//     (wideningViolation) - and the owner term itself has none of OR, NOT
//     or BETWEEN anywhere, and
//   - have, as one of its top-level AND terms, either
//       auth.uid() = <column>   (either order; "(select auth.uid())" too)
//     or
//       exists (select ... from <this project's table> [alias] where ...)
//     whose WHERE in turn has such a term (the child-table shape).
// AND with anything else cannot widen that, so the row is the caller's.
// Policies granted to anon or public are rejected as well.

// Lexical forms where this file and Postgres could disagree about where a
// quoted literal ends, or what it means. E'\'' is one complete string to
// Postgres (backslash escapes) but an unterminated one here, which let
// "...default E'\''); drop table ...; --')" pass as ONE statement that
// Postgres then ran as two. So: no string prefix (E'', U&'', B'', X'', N'',
// U&"") - a quote may not directly follow an identifier character or "&" -
// and no backslash inside a string literal at all (it is an escape under
// E'' and under standard_conforming_strings = off). Returns a reason or null.
// Every non-ASCII character counts as a name character here: Postgres reads
// any byte >= 0x80 as part of an identifier, so "한$$" or "한'" is not the
// start of a string to it.
function quotedLiteralViolation(before, quote, body) {
  if (/[A-Za-z0-9_&$\u0080-\uffff]$/.test(before)) {
    return `a quote directly after "${before.slice(-1)}" (E'', U&'', B'', X'', N'' forms) is not allowed`;
  }
  if (quote === "'" && body.includes('\\')) return 'a backslash inside a string literal is not allowed';
  return null;
}

// Outside literals, quoted names and comments only printable ASCII and
// \t \n \r are accepted (checked in splitStatements). Postgres reads every
// byte >= 0x80 as an identifier character, while JavaScript's \s also matches
// U+00A0, U+3000, U+FEFF, U+2028 ...: "create table p__a<U+00A0>(" was a
// different table to Postgres than the one checked here. With those gone,
// this explicit class is exactly what both sides treat as whitespace there.
// (\f and \v are Postgres whitespace too, but are simply rejected.)
const SQL_SPACE = /[ \t\n\r]/;
const SQL_SPACES = /[ \t\n\r]+/g;
// Hangul letters (syllables and jamo) are accepted as identifier characters
// too (a Korean column name): Postgres reads them as part of an identifier,
// and so does tokenize() below (IDENT_RE) - they are letters, never
// whitespace or punctuation, so both sides split the text at the same places.
const HANGUL = '\\u1100-\\u11ff\\u3130-\\u318f\\uac00-\\ud7a3';
const PLAIN_SQL_CHAR = new RegExp(`[\\x20-\\x7e\\t\\n\\r${HANGUL}]`);
const IDENT_RE = new RegExp(`^[a-z_${HANGUL}][a-z0-9_${HANGUL}]*`, 'i');
// Inside a quoted name: anything printable (a Korean policy name is
// ordinary). Table-name positions require [a-z0-9_]+ in their shape regexes.
const CONTROL_CHAR = /[\x00-\x1f\x7f-\x9f]/;

// Postgres nests block comments and ends a "--" comment at \n OR \r.
function blockCommentEnd(text, start) {
  const end = text.indexOf('*/', start + 2);
  if (end === -1) throw new Error('unterminated /* comment');
  if (text.slice(start + 2, end).includes('/*')) throw new Error('nested /* comments are not allowed');
  return end + 2;
}

// Tokens: { t: 'ident' | 'qident' | 'str' | 'num' | 'op', v }. Unquoted
// identifiers are lowercased (as Postgres folds them); quoted ones keep their
// case. Throws on anything it cannot tokenise.
function tokenize(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (SQL_SPACE.test(ch)) { i++; continue; }
    if (ch === '-' && text[i + 1] === '-') { while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++; continue; }
    if (ch === '/' && text[i + 1] === '*') { i = blockCommentEnd(text, i); continue; }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      let v = '';
      for (;;) {
        if (j >= text.length) throw new Error('unterminated quoted text');
        if (text[j] === ch && text[j + 1] === ch) { v += ch; j += 2; continue; }
        if (text[j] === ch) break;
        v += text[j++];
      }
      const bad = quotedLiteralViolation(text.slice(0, i), ch, v);
      if (bad) throw new Error(bad);
      tokens.push({ t: ch === "'" ? 'str' : 'qident', v });
      i = j + 1;
      continue;
    }
    if (ch === '$') throw new Error('dollar-quoting');
    const word = text.slice(i).match(IDENT_RE);
    if (word) { tokens.push({ t: 'ident', v: word[0].toLowerCase() }); i += word[0].length; continue; }
    const num = text.slice(i).match(/^\d+(?:\.\d+)?/);
    if (num) { tokens.push({ t: 'num', v: num[0] }); i += num[0].length; continue; }
    const op = text.slice(i).match(/^(?:::|<=|>=|<>|!=)/);
    const v = op ? op[0] : ch;
    tokens.push({ t: 'op', v });
    i += v.length;
  }
  return tokens;
}

const isOp = (tok, v) => tok && tok.t === 'op' && tok.v === v;
const isWord = (tok, v) => tok && tok.t === 'ident' && tok.v === v;

// Index of the ')' matching the '(' at `open`, or -1.
function closingParen(tokens, open) {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (isOp(tokens[i], '(')) depth++;
    else if (isOp(tokens[i], ')') && --depth === 0) return i;
  }
  return -1;
}

function stripParens(tokens) {
  let t = tokens;
  while (t.length >= 2 && isOp(t[0], '(') && closingParen(t, 0) === t.length - 1) t = t.slice(1, -1);
  return t;
}

// Split at depth-0 tokens matching `pred`.
function splitTop(tokens, pred) {
  const parts = [[]];
  let depth = 0;
  for (const tok of tokens) {
    if (isOp(tok, '(')) depth++;
    if (isOp(tok, ')')) depth--;
    if (depth === 0 && pred(tok)) { parts.push([]); continue; }
    parts[parts.length - 1].push(tok);
  }
  return parts;
}

// Split a boolean expression at its depth-0 ANDs - except the AND that
// belongs to a "x [not] between [symmetric] a AND b" at that depth, which is
// part of its term. Splitting there would leave "... between 1" and
// "auth.uid() = user_id" as two terms although Postgres reads
// "x between 1 and auth.uid()" first (BETWEEN binds tighter than "=").
function splitAnd(tokens) {
  const parts = [[]];
  let depth = 0;
  let between = false;
  for (const tok of tokens) {
    if (isOp(tok, '(')) depth++;
    if (isOp(tok, ')')) depth--;
    if (depth === 0 && isWord(tok, 'between')) between = true;
    if (depth === 0 && isWord(tok, 'and')) {
      if (!between) { parts.push([]); continue; }
      between = false;
    }
    parts[parts.length - 1].push(tok);
  }
  return parts;
}

const KEYWORDS = new Set(['true', 'false', 'null', 'select', 'exists', 'and', 'case', 'when', 'then', 'else', 'end', 'is', 'in', 'like', 'any', 'all']);

function isAuthUid(tokens) {
  let t = stripParens(tokens);
  if (isWord(t[0], 'select')) t = t.slice(1);
  return t.length === 5 && isWord(t[0], 'auth') && isOp(t[1], '.') && isWord(t[2], 'uid') && isOp(t[3], '(') && isOp(t[4], ')');
}

// A plain (optionally qualified) column reference.
function isColumnRef(tokens) {
  const t = stripParens(tokens);
  if (t.length === 0 || t.length > 5 || t.length % 2 === 0) return false;
  return t.every((tok, i) =>
    i % 2 === 1
      ? isOp(tok, '.')
      : (tok.t === 'ident' && !KEYWORDS.has(tok.v)) || (tok.t === 'qident' && tok.v === tok.v.toLowerCase())
  );
}

function isOwnerEquality(tokens) {
  const sides = splitTop(stripParens(tokens), (tok) => isOp(tok, '='));
  if (sides.length !== 2) return false;
  const [l, r] = sides;
  return (isAuthUid(l) && isColumnRef(r)) || (isAuthUid(r) && isColumnRef(l));
}

// The child-table shape, and only that:
//   exists (select ... from [public.]<own table> <alias>
//           where <alias>.<col> = auth.uid()
//             and <alias>.<col> = <policy table>.<col> [and ...])
// The alias is required, and both correlated columns must be qualified - the
// subquery's by its alias, the child's by the policy table's own name -
// because an unqualified column could resolve to either table. Without the
// correlation term, a user of ANY app (all apps share one login pool) could
// insert their own parent row and then read every child row.
function qualifiedBy(tokens, qualifier) {
  const t = stripParens(tokens);
  return isColumnRef(t) && t.length >= 3 && t[t.length - 3].v === qualifier;
}

function isOwnedExists(tokens, required, policyTable) {
  const t = stripParens(tokens);
  if (!isWord(t[0], 'exists') || !isOp(t[1], '(') || closingParen(t, 1) !== t.length - 1) return false;
  const sub = t.slice(2, -1);
  if (!isWord(sub[0], 'select')) return false;
  const top = splitTop(sub, (tok) => isWord(tok, 'from') || isWord(tok, 'where'));
  // [select list, from clause, where clause] - exactly one of each.
  if (top.length !== 3) return false;
  let from = top[1];
  if (isWord(from[0], 'public') && isOp(from[1], '.')) from = from.slice(2);
  // Only the table and its alias: no joins, no second table.
  if (from.length !== 2) return false;
  const [table, alias] = from;
  const tableOk =
    (table.t === 'ident' || (table.t === 'qident' && table.v === table.v.toLowerCase())) && table.v.startsWith(required);
  if (!tableOk || alias.t !== 'ident' || KEYWORDS.has(alias.v) || alias.v === policyTable) return false;

  const terms = splitAnd(stripParens(top[2]));
  const owner = terms.some((term) => {
    const sides = splitTop(stripParens(term), (tok) => isOp(tok, '='));
    return sides.length === 2 && sides.some((s, i) => isAuthUid(s) && qualifiedBy(sides[1 - i], alias.v));
  });
  const correlated = terms.some((term) => {
    const sides = splitTop(stripParens(term), (tok) => isOp(tok, '='));
    return (
      sides.length === 2 &&
      sides.some((s, i) => qualifiedBy(s, alias.v) && qualifiedBy(sides[1 - i], policyTable))
    );
  });
  return owner && correlated;
}

function isOwnerScoped(tokens, required, policyTable) {
  return splitAnd(stripParens(tokens)).some(
    (term) => isOwnerEquality(term) || isOwnedExists(term, required, policyTable)
  );
}

// OR / NOT / BETWEEN in a policy expression. Allowed only in an extra AND
// term next to the owner term, never in a term that looks like an owner
// check (an owner equality or a parent lookup - an OR inside the lookup's
// WHERE would open it to every row), and OR / BETWEEN only inside that
// term's parentheses: at the term's top level an OR would split the whole
// expression ("owner and a or b" is "(owner and a) or b"). NOT binds tighter
// than AND and so stays inside its term. Returns a reason or null.
function wideningViolation(expr, required, policyTable) {
  for (const term of splitAnd(stripParens(expr))) {
    const ownerLike = isOwnerEquality(term) || isOwnedExists(term, required, policyTable);
    let depth = 0;
    for (const tok of term) {
      if (isOp(tok, '(')) depth++;
      if (isOp(tok, ')')) depth--;
      const word = isWord(tok, 'or') || isWord(tok, 'not') || isWord(tok, 'between') ? tok.v.toUpperCase() : null;
      if (!word) continue;
      if (ownerLike) return `policy expression uses ${word} inside the owner check - the owner term must be exactly "auth.uid() = <owner column>" (or the parent lookup)`;
      if (word === 'OR' && depth === 0) {
        return 'policy expression uses OR outside parentheses - it would widen the whole policy; write "auth.uid() = user_id and (a or b)"';
      }
      // A depth-0 BETWEEN keeps its own AND in this term (splitAnd).
    }
  }
  return null;
}

// Function calls in a policy expression. The owner check needs only ONE
// owner-scoped AND term, so the others could call anything - "and
// pg_sleep(5) is null" ran on every row read. Same allow-list as table
// bodies (ALLOWED_FUNCTIONS, type modifiers), plus the SQL keywords a policy
// legitimately puts before "(". Returns a reason or null.
const POLICY_PAREN_KEYWORDS = new Set([
  'exists', 'select', 'from', 'where', 'and', 'in', 'any', 'all', 'on', 'join', 'as', 'when', 'then', 'else',
  'is', 'distinct', 'array', 'values',
]);

function policyCallViolation(tokens) {
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!isOp(tokens[i + 1], '(')) continue;
    if (tok.t === 'qident') return `quoted name "${tok.v}" cannot be called in a policy`;
    if (tok.t !== 'ident') continue;
    if (i >= 2 && isOp(tokens[i - 1], '.') && tokens[i - 2].t === 'ident') {
      const qualified = `${tokens[i - 2].v}.${tok.v}`;
      if (!ALLOWED_FUNCTIONS.includes(qualified)) return `function "${qualified}()" is not allowed in a policy`;
      continue;
    }
    if (ALLOWED_FUNCTIONS.includes(tok.v) || TYPE_MODIFIERS.has(tok.v) || POLICY_PAREN_KEYWORDS.has(tok.v)) continue;
    return `function "${tok.v}()" is not allowed in a policy (allowed: ${ALLOWED_FUNCTIONS.join(', ')})`;
  }
  return null;
}

// A policy may read another table ONLY through the parent-lookup shape
// (isOwnedExists: one own-prefix table with an alias, owner + correlation
// terms). Any other subquery - "x in (select ... from auth.users)", a second
// SELECT nested inside the parent lookup, "exists (table x)" - could read
// auth.users or another app's tables, and its FROM clause would have to be
// parsed to know. So: every top-level AND term that is not a parent lookup
// contains no SELECT and no TABLE at all, and a parent lookup contains
// exactly its own one SELECT. Returns a reason or null.
function policySubqueryViolation(expr, required, policyTable) {
  // "(select auth.uid())" is the recommended way to write auth.uid() and
  // reads no table: its SELECT does not count.
  const count = (tokens, word) =>
    tokens.filter(
      (tok, i) =>
        isWord(tok, word) &&
        !(word === 'select' && isAuthUid(tokens.slice(i + 1, i + 6)) && isOp(tokens[i + 6], ')'))
    ).length;
  for (const term of splitAnd(stripParens(expr))) {
    const lookup = isOwnedExists(term, required, policyTable);
    if (count(term, 'table') > 0 || count(term, 'select') > (lookup ? 1 : 0)) {
      return (
        'a policy may read another table only as "exists (select 1 from <PREFIX>__parent p where ' +
        'p.user_id = auth.uid() and p.id = <PREFIX>__child.parent_id)" - no other subquery, and never ' +
        'auth.users or another app\'s tables'
      );
    }
  }
  return null;
}

function policyViolation(flat, required, policyTable) {
  // Clauses after "for <command>", with the policy name (which can contain
  // anything, e.g. "... to public") already consumed by the shape regex.
  const head = flat.match(/^create\s+policy\s+(?:"[^"]*"|'[^']*'|[a-z0-9_]+)\s+on\s+\S+\s+for\s+/i)[0];
  let tokens;
  try {
    tokens = tokenize(flat.slice(head.length));
  } catch (err) {
    return `could not read the policy (${err.message})`;
  }

  const exprs = [];
  let roles = null;
  for (let i = 0; i < tokens.length; i++) {
    if (isWord(tokens[i], 'to') && roles === null) {
      roles = [];
      for (let j = i + 1; j < tokens.length && !isWord(tokens[j], 'using') && !isWord(tokens[j], 'with'); j++) {
        if (tokens[j].t === 'ident' || tokens[j].t === 'qident') roles.push(tokens[j].v.toLowerCase());
      }
    }
    const open = isWord(tokens[i], 'using') ? i + 1 : isWord(tokens[i], 'with') && isWord(tokens[i + 1], 'check') ? i + 2 : -1;
    if (open === -1) continue;
    if (!isOp(tokens[open], '(')) return 'USING / WITH CHECK without a parenthesised expression';
    const close = closingParen(tokens, open);
    if (close === -1) return 'unbalanced parentheses in the policy expression';
    exprs.push(tokens.slice(open + 1, close));
    i = close;
  }

  const openRole = (roles ?? []).find((r) => r === 'anon' || r === 'public');
  if (openRole) return `granted to "${openRole}" - policies must apply to signed-in owners only`;
  if (exprs.length === 0) return 'no USING or WITH CHECK expression';
  for (const expr of exprs) {
    const widening = wideningViolation(expr, required, policyTable);
    if (widening) return widening;
    const call = policyCallViolation(expr);
    if (call) return call;
    const subquery = policySubqueryViolation(expr, required, policyTable);
    if (subquery) return subquery;
    if (!isOwnerScoped(expr, required, policyTable)) {
      return 'policy expression is not owner-scoped - it must include "auth.uid() = <owner column>" as a top-level AND term';
    }
  }
  return null;
}

// Tables of this project a policy's expressions read. Not a FROM-clause
// parser: Postgres has too many ways to name a table there ("exists (table
// x)", "from only x", "from (select 1) s, x", "from c y(i), x",
// "postgres.public.x", ...), and every one a parser missed was a cycle the
// guard let through. Instead EVERY identifier in the expression that starts
// with the project's table prefix counts as a read, unless it is directly
// followed by "." - then it qualifies a column ("<table>.<col>",
// "public.<table>.<col>"), which reads nothing: a correlation to the policy's
// own table must not count as a self-reference. A column that happens to
// carry the table prefix can only add a spurious edge (a stricter verdict),
// never hide one.
function policyReads(flat, required) {
  const head = flat.match(/^create\s+policy\s+(?:"[^"]*"|'[^']*'|[a-z0-9_]+)\s+on\s+\S+\s+for\s+/i);
  if (!head) return [];
  let tokens;
  try {
    tokens = tokenize(flat.slice(head[0].length));
  } catch {
    // Only reachable for EXISTING policies (a new one that cannot be
    // tokenised is rejected by policyViolation first): an older schema.sql,
    // or Postgres' own deparsed text, which may contain E'' strings. A plain
    // name scan instead - a name inside a string literal only adds an edge.
    const scan = new RegExp(`(?<![a-z0-9_])"?(${required.replace(/[^a-z0-9_]/g, '')}[a-z0-9_]*)(?![a-z0-9_])"?(?![ \\t\\n\\r]*"?[ \\t\\n\\r]*\\.)`, 'gi');
    return [...flat.slice(head[0].length).matchAll(scan)].map((m) => m[1].toLowerCase());
  }
  const reads = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.t !== 'ident' && tok.t !== 'qident') continue;
    const name = tok.v.toLowerCase();
    if (!name.startsWith(required) || isOp(tokens[i + 1], '.')) continue;
    reads.push(name);
  }
  return reads;
}

// Edges "a policy on <table> reads <other table>" of every create policy in
// `statements` (already split). Statements that are not a create policy on
// a plain name are skipped, so this also reads a project's older schema.sql.
const POLICY_TARGET_RE = /^create\s+policy\s+("[^"]*"|'[^']*'|[a-z0-9_]+)\s+on\s+(?:public\s*\.\s*)?("?)([a-z0-9_]+)\2\s+for\s+/i;

function policyEdges(statements, required) {
  const edges = [];
  for (const stmt of statements) {
    const flat = stmt.replace(SQL_SPACES, ' ').trim();
    const m = flat.match(POLICY_TARGET_RE);
    if (!m) continue;
    const from = m[3].toLowerCase();
    for (const to of policyReads(flat, required)) edges.push({ from, to, policy: m[1] });
  }
  return edges;
}

// ISS-0018: when a policy on A reads B and a policy on B reads A (or A reads
// itself), Postgres expands one policy inside the other and every query on
// those tables fails with "infinite recursion detected in policy" - the
// schema applies cleanly and the app is dead. This rejects every cycle in
// the graph "policy on A reads B" that contains at least one edge from the
// new SQL (a cycle made only of a project's existing policies is not this
// change's doing). Deliberately table-level and command-blind: stricter
// than Postgres (which recurses only through SELECT policies with subqueries),
// but owner-only policies never need a cycle - a lookup goes one way, child
// to parent. Returns a reason or null.
function policyCycleViolation(newEdges, existingEdges) {
  const next = new Map();
  for (const e of [...existingEdges, ...newEdges]) {
    if (!next.has(e.from)) next.set(e.from, []);
    next.get(e.from).push(e);
  }
  for (const start of newEdges) {
    // Breadth-first from the edge's target back to its source: shortest cycle.
    const prev = new Map([[start.to, null]]);
    const queue = [start.to];
    while (queue.length > 0 && !prev.has(start.from)) {
      const node = queue.shift();
      for (const e of next.get(node) || []) {
        if (prev.has(e.to)) continue;
        prev.set(e.to, e);
        queue.push(e.to);
      }
    }
    if (start.from !== start.to && !prev.has(start.from)) continue;
    const path = [start];
    for (let e = start.from === start.to ? null : prev.get(start.from); e; e = prev.get(e.from)) path.splice(1, 0, e);
    const route = [start.from, ...path.map((e) => e.to)].join(' -> ');
    const detail = path.map((e) => `policy ${e.policy} on ${e.from} reads ${e.to}`).join('; ');
    return (
      `row level security policies form a cycle (${route}): ${detail}. ` +
      `Postgres fails every query on these tables with "infinite recursion detected in policy". ` +
      (start.from === start.to
        ? `A policy must not look up its own table in a subquery - use "auth.uid() = user_id" on the row itself. `
        : `A policy may look up another table in one direction only (child -> parent, ` +
          `exists (select 1 from <parent> p where p.id = <child>.parent_id and p.user_id = auth.uid())); ` +
          `the parent's own policies must be plain "auth.uid() = user_id" and must not read the child. `) +
      `Rewrite the policies so no table's policy leads back to itself`
    );
  }
  return null;
}

// Bodies of "create table" and "create index". The shape regexes above only
// check how a statement starts, which let anything through after the opening
// parenthesis: "create table p__x (a, b) as select ... from auth.users" (a
// copy of every app's users into a readable table), a foreign key into
// another app's table, "default pg_sleep(...)". So the body is checked too,
// as an allow-list of what legitimate schemas contain:
//   - nothing after the column list closes ("as ...", "inherits",
//     "partition by", "with (...)", "tablespace" - all refused);
//   - no SELECT anywhere outside string literals;
//   - "references" only to this project's own tables or auth.users;
//   - an identifier followed by "(" only if it is one of ALLOWED_FUNCTIONS,
//     a type with a modifier (numeric(10,2)) or a keyword that takes
//     parentheses (check, unique, primary/foreign key, in, default, ...).
// ALLOWED_FUNCTIONS is what the real generated schemas and lib/db-rules.js
// use, plus pure text/number helpers for check constraints. lib/db-rules.js
// tells the model exactly this list.
const ALLOWED_FUNCTIONS = [
  'gen_random_uuid', 'uuid_generate_v4', 'now', 'auth.uid', 'timezone',
  'char_length', 'length', 'lower', 'upper', 'trim', 'btrim', 'coalesce', 'abs',
  'round', 'greatest', 'least', 'nullif',
];
const TYPE_MODIFIERS = new Set([
  'numeric', 'decimal', 'varchar', 'char', 'character', 'varying', 'time', 'timestamp',
  'timestamptz', 'interval', 'bit', 'float',
]);
const PAREN_KEYWORDS = new Set(['check', 'unique', 'key', 'in', 'and', 'or', 'not', 'default', 'as']);

// Checks the tokens of a table body / index definition. Returns a reason or null.
function bodyViolation(tokens, required) {
  const allowedFunctions = new Set(ALLOWED_FUNCTIONS);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (isWord(tok, 'select')) return 'SELECT is not allowed in a table or index definition';
    if (isWord(tok, 'references')) {
      let j = i + 1;
      let schema = null;
      if (tokens[j + 1] && isOp(tokens[j + 1], '.')) {
        schema = tokens[j];
        j += 2;
      }
      const target = tokens[j];
      if (!target || (target.t !== 'ident' && target.t !== 'qident')) return '"references" without a table name';
      for (const part of [schema, target]) {
        if (part && part.t === 'qident' && part.v !== part.v.toLowerCase()) {
          return `quoted name "${part.v}" must be all lowercase`;
        }
      }
      const schemaName = schema ? schema.v.toLowerCase() : 'public';
      const name = target.v.toLowerCase();
      const ok = (schemaName === 'auth' && name === 'users') || (schemaName === 'public' && name.startsWith(required));
      if (!ok) return `foreign keys may only reference this project's own tables or auth.users, not "${schemaName}.${name}"`;
      // Skip "(col)" after the referenced table: a column list, not a call.
      if (isOp(tokens[j + 1], '(')) {
        const close = closingParen(tokens, j + 1);
        if (close === -1) return 'unbalanced parentheses';
        i = close;
      } else {
        i = j;
      }
      continue;
    }
    if (!isOp(tokens[i + 1], '(')) continue;
    if (tok.t === 'qident') return `quoted name "${tok.v}" cannot be called`;
    if (tok.t !== 'ident') continue;
    const qualified = i >= 2 && isOp(tokens[i - 1], '.') && tokens[i - 2].t === 'ident' ? `${tokens[i - 2].v}.${tok.v}` : null;
    if (qualified) {
      if (!allowedFunctions.has(qualified)) return `function "${qualified}()" is not allowed`;
      continue;
    }
    if (allowedFunctions.has(tok.v) || TYPE_MODIFIERS.has(tok.v) || PAREN_KEYWORDS.has(tok.v)) continue;
    return `function "${tok.v}()" is not allowed (allowed: ${ALLOWED_FUNCTIONS.join(', ')})`;
  }
  return null;
}

// "create table <name> (" matched; `rest` starts at that "(".
function createTableViolation(rest, required) {
  let tokens;
  try {
    tokens = tokenize(rest);
  } catch (err) {
    return `could not read the table definition (${err.message})`;
  }
  const close = closingParen(tokens, 0);
  if (close === -1) return 'unbalanced parentheses in the table definition';
  if (close !== tokens.length - 1) {
    return 'nothing may follow the column list (no "as ...", "inherits", "partition by", "with (...)", "tablespace")';
  }
  const body = tokens.slice(1, -1);
  // "(like other_table ...)" copies another table's definition.
  if (splitTop(body, (tok) => isOp(tok, ',')).some((el) => isWord(el[0], 'like'))) {
    return '"like <table>" is not allowed in a table definition';
  }
  return bodyViolation(body, required);
}

// "create index ... on <table> [using m] (" matched; `rest` starts at "(".
// Allowed after the column list: only "where <condition>".
function createIndexViolation(rest, required) {
  let tokens;
  try {
    tokens = tokenize(rest);
  } catch (err) {
    return `could not read the index definition (${err.message})`;
  }
  const close = closingParen(tokens, 0);
  if (close === -1) return 'unbalanced parentheses in the index definition';
  const tail = tokens.slice(close + 1);
  if (tail.length > 0 && !(isWord(tail[0], 'where') && tail.length > 1)) {
    return 'only "where <condition>" may follow the index column list';
  }
  return bodyViolation([...tokens.slice(1, close), ...tail.slice(1)], required);
}

// Names the model chooses, checked across every statement:
//   - M2: Postgres silently cuts an identifier to 63 BYTES (NAMEDATALEN-1);
//     two long names can become one, and a cut policy name no longer matches
//     what the generator looks it up by. A Korean character is 3 bytes.
//   - M1: an index name and a named constraint live in the same namespace as
//     tables, so "create index proj_b__todos ..." in app A would squat app
//     B's future table name. Both must carry this project's prefix.
//   - L10: no identifier may name ANOTHER app: anything containing "__" must
//     start with this project's prefix (a column type, a reference, a table
//     inside a policy).
//   - L8: policy names starting with "app_builder_" are reserved for the
//     generator's own scratch policy (assertSamePolicy).
//   - The whole "app_builder" name space belongs to the platform: the device
//     link tables and functions (public.app_builder_*), the shared-data schema
//     (app_builder.*) and its template policies (app_builder_tpl_*). No name
//     in model SQL may start with it, in any case or quoting - not a table, a
//     type (a table's row type used as a column type), a function called in a
//     default / check / policy, a schema, a reference, an index, a constraint,
//     a column or a policy name - and no string naming it may be cast
//     ('app_builder_x'::regclass) or typed (regclass 'app_builder_x'), which
//     names an object without an identifier. Platform objects are never
//     visible to, or reachable from, an app's own schema.
const MAX_IDENTIFIER_BYTES = 63;
const RESERVED_POLICY_PREFIX = 'app_builder_';
const RESERVED_NAME_PREFIX = 'app_builder';

function reservedNameViolation(tokens) {
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if ((tok.t === 'ident' || tok.t === 'qident') && tok.v.toLowerCase().startsWith(RESERVED_NAME_PREFIX)) {
      return `name "${tok.v}" is reserved: names starting with "${RESERVED_NAME_PREFIX}" belong to the platform and may not be used or referenced`;
    }
    if (tok.t !== 'str' || !tok.v.toLowerCase().includes(RESERVED_NAME_PREFIX)) continue;
    const prev = tokens[i - 1];
    if (isOp(tokens[i + 1], '::') || (prev && prev.t === 'ident' && prev.v.startsWith('reg'))) {
      return `a string naming "${RESERVED_NAME_PREFIX}..." may not be cast to a type - platform objects may not be referenced`;
    }
  }
  return null;
}

function identifierViolation(flat, kind, required) {
  let tokens;
  try {
    tokens = tokenize(flat);
  } catch {
    // The statement's own check reports what cannot be read; the reserved
    // name space is still refused here, read as plain text.
    return new RegExp(RESERVED_NAME_PREFIX, 'i').test(flat)
      ? `"${RESERVED_NAME_PREFIX}" names belong to the platform and may not appear in model SQL`
      : null;
  }
  // The policy name (tokens[2]) is free text but checked like any name here.
  const reserved = reservedNameViolation(kind === 'create policy' && tokens[2] && tokens[2].t === 'str'
    ? [...tokens.slice(0, 2), { t: 'qident', v: tokens[2].v }, ...tokens.slice(3)]
    : tokens);
  if (reserved) return reserved;
  // A policy's name is free text ("Users can view their own <table>"); it
  // gets the length check, not the "__" one.
  const policyName = kind === 'create policy' ? tokens[2] : null;
  const names = tokens.filter((tok) => tok.t === 'ident' || tok.t === 'qident' || tok === policyName);
  for (const tok of names) {
    const bytes = Buffer.byteLength(tok.v, 'utf8');
    if (bytes > MAX_IDENTIFIER_BYTES) {
      return (
        `name "${tok.v}" is ${bytes} bytes; Postgres cuts names at ${MAX_IDENTIFIER_BYTES} bytes ` +
        `(a Korean character is 3 bytes) - use a shorter name, or an English one`
      );
    }
    if (tok !== policyName && tok.v.toLowerCase().includes('__') && !tok.v.toLowerCase().startsWith(required)) {
      return `name "${tok.v}" contains "__" but not this app's prefix "${required}" - names may not refer to another app, and other names may not contain "__"`;
    }
  }
  if (policyName && policyName.v.toLowerCase().startsWith(RESERVED_POLICY_PREFIX)) {
    return `policy names starting with "${RESERVED_POLICY_PREFIX}" are reserved`;
  }
  if (kind === 'create index') {
    // create [unique] index [if not exists] [name] on ...
    let i = 2 + (isWord(tokens[1], 'unique') ? 1 : 0);
    if (isWord(tokens[i], 'if')) i += 3;
    const name = tokens[i];
    if (name && !isWord(name, 'on') && !name.v.startsWith(required)) {
      return `index name "${name.v}" must start with "${required}" (index names share one namespace with tables)`;
    }
  }
  for (let i = 0; i < tokens.length; i++) {
    if (!isWord(tokens[i], 'constraint')) continue;
    const name = tokens[i + 1];
    if (!name || (name.t !== 'ident' && name.t !== 'qident') || !name.v.startsWith(required)) {
      return `constraint name "${name ? name.v : ''}" must start with "${required}" (constraint names share one namespace with tables)`;
    }
  }
  return null;
}

// Split on semicolons that are NOT inside a string/identifier literal or a
// comment. Naive splitting breaks on a policy name or default value that
// happens to contain a semicolon, and getting that wrong is how a guard ends
// up validating a different statement than the one that runs.
//
// The returned statements are what gets executed, so comments are replaced
// by a space here (as Postgres treats them) and never reach the database.
function splitStatements(sql) {
  const statements = [];
  let current = '';
  let i = 0;
  const reject = (reason) => new Error(`Generated SQL rejected: ${reason}.`);
  // The wire protocol ends the query text at a NUL, so Postgres would see less.
  if (sql.includes('\0')) throw reject('NUL character in the SQL');
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n' && sql[i] !== '\r') i++;
      current += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      try {
        i = blockCommentEnd(sql, i);
      } catch (err) {
        throw reject(err.message);
      }
      current += ' ';
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      let body = '';
      for (;;) {
        if (j >= sql.length) throw reject('unterminated quoted text');
        if (sql[j] === quote && sql[j + 1] === quote) { body += quote + quote; j += 2; continue; }
        if (sql[j] === quote) break;
        body += sql[j++];
      }
      const bad = quotedLiteralViolation(current, quote, body);
      if (bad) throw reject(bad);
      if (quote === '"' && CONTROL_CHAR.test(body)) throw reject('control character inside a quoted name');
      current += quote + body + quote;
      i = j + 1;
      continue;
    }
    if (ch === '$') {
      // Dollar-quoting ($$ ... $$ / $tag$ ... $tag$) is how a function body or
      // DO block smuggles arbitrary code past a statement splitter - but no
      // allowed statement shape has a body (no create function, no DO), so
      // here it can only be a string constant ("default $$none$$"). It is
      // rewritten into the plain '...' form, which is what is then checked
      // AND executed, so the guard and Postgres read the same text: every
      // check below sees an ordinary string literal. The same rules as for
      // '...' apply (no backslash, not directly after a name character -
      // "a$$" is part of an identifier to Postgres); a lone "$" ($1, ...)
      // is refused as before.
      const tag = sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (!tag) throw reject('a "$" outside a string is not allowed');
      const end = sql.indexOf(tag[0], i + tag[0].length);
      if (end === -1) throw reject('unterminated dollar-quoted text');
      const body = sql.slice(i + tag[0].length, end);
      const bad = quotedLiteralViolation(current, "'", body);
      if (bad) throw reject(bad);
      current += `'${body.replace(/'/g, "''")}'`;
      i = end + tag[0].length;
      continue;
    }
    if (ch === ';') { statements.push(current); current = ''; i++; continue; }
    if (!PLAIN_SQL_CHAR.test(ch)) {
      const code = `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
      throw reject(`character ${code} outside a string, quoted name or comment is not allowed`);
    }
    current += ch;
    i++;
  }
  statements.push(current);
  return statements.map((s) => s.trim()).filter((s) => s.length > 0);
}

// Statements of the project's EXISTING schema (an older schema.sql, plus
// policies read back from the database), for the cycle graph only - never
// validated or executed. One unreadable spot (a "$", an E'' string) must not
// drop every existing policy from the check, which the strict splitter did:
// if it refuses, the text is cut at every ";" and comments are blanked, and
// each piece is read on its own (policyEdges skips what is not a policy).
//
// existingSql may be a string or an array of strings (schema.sql and the
// database's policies separately): each part is split on its own, so an odd
// spot in one never changes how the other is read.
function existingPolicyStatements(existingSql) {
  const parts = (Array.isArray(existingSql) ? existingSql : [existingSql]).filter(
    (part) => typeof part === 'string' && part.length > 0
  );
  return parts.flatMap((part) => {
    try {
      return splitStatements(part);
    } catch {
      return lenientSplit(part);
    }
  });
}

// Statement splitting that never refuses: semicolons inside '...', E'...'
// (backslash escapes), "...", $tag$...$tag$ and comments do not split, and
// comments become a space. Only for reading EXISTING policies - what runs
// goes through splitStatements. An unterminated quote ends the text.
function lenientSplit(sql) {
  const out = [];
  let cur = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n' && sql[i] !== '\r') i++;
      cur += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      let depth = 0;
      while (i < sql.length) {
        if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i += 2; continue; }
        if (sql[i] === '*' && sql[i + 1] === '/') { i += 2; if (--depth === 0) break; continue; }
        i++;
      }
      cur += ' ';
      continue;
    }
    if (ch === '$') {
      const tag = sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        const stop = end === -1 ? sql.length : end + tag[0].length;
        cur += sql.slice(i, stop);
        i = stop;
        continue;
      }
    }
    if (ch === "'" || ch === '"') {
      const escapes = ch === "'" && /(?:^|[^A-Za-z0-9_])[Ee]$/.test(cur);
      let j = i + 1;
      while (j < sql.length) {
        if (escapes && sql[j] === '\\') { j += 2; continue; }
        if (sql[j] === ch && sql[j + 1] === ch) { j += 2; continue; }
        if (sql[j] === ch) break;
        j++;
      }
      cur += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === ';') { out.push(cur); cur = ''; i++; continue; }
    cur += ch;
    i++;
  }
  out.push(cur);
  return out.map((part) => part.trim()).filter(Boolean);
}

// The policies the database actually has on this project's tables, as
// "create policy" text for existingSql. schema.sql is not a reliable record:
// a regeneration keeps existing tables and skips a policy whose name already
// exists (42710), so old policies stay in the database without being in the
// new file. Read-only (pg_policies). Postgres' deparsed USING / WITH CHECK
// text is what the cycle graph scans for table names.
async function existingPolicySql(client, tablePrefix) {
  const required = `${tablePrefix}__`;
  const { rows } = await client.query({
    text:
      "select tablename, policyname, qual, with_check from pg_policies " +
      "where schemaname = 'public' and left(tablename, length($1)) = $1",
    values: [required],
  });
  return rows
    .filter((r) => /^[a-z0-9_]+$/.test(r.tablename))
    .map(
      (r) =>
        `create policy "${String(r.policyname).replace(/"/g, '')}" on public.${r.tablename} for all` +
        (r.qual ? ` using (${r.qual})` : '') +
        (r.with_check ? ` with check (${r.with_check})` : '')
    )
    .join(';\n');
}

// The guard run against everything this project already has: its policies
// in the database (pg_policies, read on `client`) and, if given, its
// schema.sql - passed as SEPARATE parts, so an odd spot in the file cannot
// change how the database's policies are read. Fails closed: if the policies
// cannot be read, nothing is checked against them, so nothing may be applied
// - the error (code EXISTING_POLICIES_UNREADABLE) says so, and it is not a
// guard rejection. Used by every pipeline that applies model SQL.
async function assertSafeWithExistingPolicies(client, sql, tablePrefix, { fileSql = null } = {}) {
  let dbSql;
  try {
    dbSql = await existingPolicySql(client, tablePrefix);
  } catch (err) {
    const wrapped = new Error(
      `Could not read this project's existing policies (${err.message}); the new SQL could not be ` +
        `checked against them, so nothing was applied.`
    );
    wrapped.code = 'EXISTING_POLICIES_UNREADABLE';
    throw wrapped;
  }
  return assertSafeGeneratedSql(sql, tablePrefix, { existingSql: [fileSql, dbSql] });
}

// Throws on anything not recognised. tablePrefix is the project's prefix
// WITHOUT the trailing "__" (e.g. "proj_abc123").
//
// Returns the number of statements, which may legitimately be ZERO: an empty
// schema is the correct answer for an app that needs no database at all -
// a single-player game, or a notepad that stores everything on the device.
// Rejecting empty here (which it did at first) contradicted the whole point
// of letting freeform decide an app needs no backend, and failed generation
// for exactly the simple apps it was supposed to make easy.
//
// options.existingSql: the project's existing policies - its supabase/schema.sql
// and/or existingPolicySql() from the database - so a new policy that closes
// a cycle with an existing one is caught. Only read for its policies
// (existingPolicyStatements), never validated or executed here.
function assertSafeGeneratedSql(sql, tablePrefix, { existingSql = null } = {}) {
  if (sql === null || sql === undefined) return 0;
  if (typeof sql !== 'string') {
    throw new Error(`Generated SQL rejected: expected a string, got ${typeof sql}.`);
  }
  const required = `${tablePrefix}__`;
  const statements = splitStatements(sql);

  // Tracked so a table cannot be created without being secured. Enforced in
  // code and not left to the prompt, because the prompt got this wrong once
  // already and the result was a world-readable table.
  const created = new Set();
  const rlsEnabled = new Set();
  const policied = new Set();

  for (const stmt of statements) {
    const flat = stmt.replace(SQL_SPACES, ' ').trim();
    const match = ALLOWED.map((a) => ({ a, m: flat.match(a.re) })).find((x) => x.m);
    if (!match) {
      throw new Error(
        `Generated SQL rejected: statement is not an allowed shape ` +
          `(only create table / alter table ... enable row level security / ` +
          `alter table ... add column / create policy / create index): ` +
          `"${flat.slice(0, 120)}"`
      );
    }
    const rawTable = match.m[match.a.tableGroup];
    // A quoted name keeps its case in Postgres, so "PROJ_X__A" and proj_x__a
    // are two different tables - lowercasing it here would check one and
    // create the other. Quoted names must already be lowercase.
    if (match.m[match.a.tableGroup - 1] === '"' && rawTable !== rawTable.toLowerCase()) {
      throw new Error(`Generated SQL rejected: quoted table name "${rawTable}" must be all lowercase.`);
    }
    const table = rawTable.toLowerCase();
    if (!table.startsWith(required)) {
      throw new Error(
        `Generated SQL rejected: "${match.a.name}" targets "${table}", which is not ` +
          `prefixed with "${required}" - a generated app may only touch its own tables.`
      );
    }
    const violation =
      identifierViolation(flat, match.a.name, required) ||
      (match.a.name === 'alter table ... add column'
        ? addColumnViolation(flat, required)
        : match.a.name === 'create policy'
          ? policyViolation(flat, required, table)
          : match.a.name === 'create table'
            ? createTableViolation(flat.slice(match.m[0].length - 1), required)
            : match.a.name === 'create index'
              ? createIndexViolation(flat.slice(match.m[0].length - 1), required)
              : null);
    if (violation) {
      throw new Error(`Generated SQL rejected: "${match.a.name}" on "${table}": ${violation}: "${flat.slice(0, 160)}"`);
    }
    if (match.a.name === 'create table') created.add(table);
    if (match.a.name === 'alter table ... enable rls') rlsEnabled.add(table);
    if (match.a.name === 'create policy') policied.add(table);
  }

  // Every generated app shares one database AND one public anon key, so a
  // table without RLS is readable and writable by every other generated app
  // and by anyone who pulls that key out of an app bundle. The prefix only
  // avoids name collisions - RLS is the only access boundary there is. See
  // lib/db-rules.js.
  for (const table of created) {
    if (!rlsEnabled.has(table)) {
      throw new Error(
        `Generated SQL rejected: table "${table}" is created without ` +
          `"alter table ... enable row level security". Every generated app shares ` +
          `one database and one public anon key, so a table without RLS is readable ` +
          `and writable by every other app.`
      );
    }
    if (!policied.has(table)) {
      throw new Error(
        `Generated SQL rejected: table "${table}" has row level security enabled but ` +
          `no policies, which denies all access through the anon key and makes the ` +
          `table useless. Add policies (scoped to auth.uid() = user_id for per-user data).`
      );
    }
  }

  const cycle = policyCycleViolation(
    policyEdges(statements, required),
    policyEdges(existingPolicyStatements(existingSql), required)
  );
  if (cycle) throw new Error(`Generated SQL rejected: ${cycle}.`);

  return statements.length;
}

// Postgres has no "create policy if not exists", so re-running a generated
// schema against a project whose tables already exist fails on the first
// policy with 42710 (duplicate_object) - which made regenerating an existing
// project impossible, and regeneration is exactly what retry-after-failure
// needs to do. "create table if not exists" was already idempotent; this
// makes the rest of it so, by applying statements one at a time and treating
// "it already exists" as success.
//
// Only these two codes are tolerated, and only because both mean the desired
// end state is already in place:
//   42710 duplicate_object    - policy/index of that name exists
//   42P07 duplicate_table     - relation exists
// Anything else still throws.
const IDEMPOTENT_ERROR_CODES = new Set(['42710', '42P07']);

// Model-written SQL goes over the extended protocol (Parse/Bind/Execute):
// Postgres then refuses a statement that contains more than one command
// ("cannot insert multiple commands into a prepared statement"), whatever
// the guard believed. pg only prepares when queryMode is 'extended' (or there
// are values) - an empty values array alone stays on the simple protocol.
//
// The timeouts stop a DDL statement from queueing forever behind another
// transaction's lock on the shared apps database (an "add column", or a
// foreign key to auth.users, needs one), which otherwise ran into the
// platform's SIGKILL mid-statement. Inside the atomic helper's transaction
// it is SET LOCAL (gone at commit/rollback). Elsewhere it is a session SET
// that stays on the connection until it closes - which is why
// APPS_DATABASE_URL must be a session-mode connection (Supabase pooler port
// 5432, or direct), never the transaction pooler (6543), where a SET would
// land on a server connection shared with other clients.
const MODEL_SQL_TIMEOUTS = { lock_timeout: '5s', statement_timeout: '15s' };
const TIMEOUT_ERROR_CODES = new Set(['55P03', '57014']); // lock_not_available, query_canceled

async function limitModelSqlTime(client, { local = false } = {}) {
  for (const [name, value] of Object.entries(MODEL_SQL_TIMEOUTS)) {
    await client.query(`set ${local ? 'local ' : ''}${name} = '${value}'`);
  }
}

async function runModelStatement(client, text) {
  try {
    return await client.query({ text, queryMode: 'extended' });
  } catch (err) {
    if (!TIMEOUT_ERROR_CODES.has(err.code)) throw err;
    const wrapped = new Error(
      `Database busy: the schema change waited too long and was cancelled (${err.message}). ` +
        `Nothing from this statement was applied.`
    );
    wrapped.code = err.code;
    throw wrapped;
  }
}

// 42710 on a "create policy" means a policy of that name already exists on
// that table - and it stays exactly as it is, whatever the new statement
// says. Skipping that silently (as for a table or index) left a changed
// policy unapplied while the generator believed it was in place. So the new
// statement is applied once more under a scratch name, Postgres' own stored
// form of both is read back from pg_policies, the scratch policy is undone,
// and a difference is an error. `open` / `undo` are a savepoint inside the
// atomic transaction, or begin / rollback otherwise. Only the policy table
// and name come from the statement; the definition is compared as Postgres
// deparses it, so formatting differences do not count.
const POLICY_NAME_RE = /^(create\s+policy\s+)("(?:[^"]|"")*"|[a-z_][a-z0-9_$]*)(\s+on\s+(?:public\s*\.\s*)?("?)([a-z0-9_]+)\4\s)/i;
const POLICY_DEF_QUERY =
  'select cmd, permissive, roles::text[] as roles, qual, with_check from pg_policies ' +
  "where schemaname = 'public' and tablename = $1 and policyname = $2";

async function assertSamePolicy(client, stmt, { open, undo }) {
  const m = stmt.match(POLICY_NAME_RE);
  if (!m) return;
  const name = m[2].startsWith('"') ? m[2].slice(1, -1).replace(/""/g, '"') : m[2].toLowerCase();
  const table = m[5].toLowerCase();
  const scratch = `${RESERVED_POLICY_PREFIX}compare_${process.pid}_${require('crypto').randomBytes(4).toString('hex')}`;
  const renamed = m[1] + `"${scratch}"` + stmt.slice(m[1].length + m[2].length);
  const read = async (policyName) =>
    (await client.query({ text: POLICY_DEF_QUERY, values: [table, policyName] })).rows[0] || null;
  let existing;
  let proposed;
  await client.query(open);
  try {
    await runModelStatement(client, renamed);
    existing = await read(name);
    proposed = await read(scratch);
  } finally {
    await client.query(undo);
  }
  const same =
    existing &&
    proposed &&
    ['cmd', 'permissive', 'qual', 'with_check'].every((k) => (existing[k] ?? null) === (proposed[k] ?? null)) &&
    JSON.stringify(existing.roles ?? []) === JSON.stringify(proposed.roles ?? []);
  if (!same) {
    const err = new Error(
      `Generated SQL rejected: policy "${name}" on "${table}" already exists with a different definition, ` +
        `and Postgres would keep the old one. Give a changed policy a new name, or leave an existing policy as it is.`
    );
    err.code = 'POLICY_DIFFERS';
    throw err;
  }
}

async function applyStatementsIdempotently(client, sql) {
  const statements = splitStatements(sql);
  let applied = 0;
  let skipped = 0;
  await limitModelSqlTime(client);
  for (const stmt of statements) {
    try {
      await runModelStatement(client, stmt);
      applied++;
    } catch (err) {
      if (IDEMPOTENT_ERROR_CODES.has(err.code)) {
        if (err.code === '42710') await assertSamePolicy(client, stmt, { open: 'begin', undo: 'rollback' });
        skipped++;
        continue;
      }
      throw err;
    }
  }
  return { applied, skipped };
}

// Same tolerance as applyStatementsIdempotently, but all-or-nothing: one
// transaction, with a savepoint per statement so an "already exists" error
// can be skipped without aborting the transaction. Any other error rolls the
// whole thing back, so a table can never be left created without its RLS or
// policies. Postgres DDL is transactional, which is what makes this possible.
async function applyStatementsAtomically(client, sql) {
  const statements = splitStatements(sql);
  let applied = 0;
  let skipped = 0;
  await client.query('begin');
  try {
    await limitModelSqlTime(client, { local: true });
    for (const stmt of statements) {
      await client.query('savepoint stmt');
      try {
        await runModelStatement(client, stmt);
        await client.query('release savepoint stmt');
        applied++;
      } catch (err) {
        if (!IDEMPOTENT_ERROR_CODES.has(err.code)) throw err;
        await client.query('rollback to savepoint stmt');
        if (err.code === '42710') {
          await assertSamePolicy(client, stmt, { open: 'savepoint compare', undo: 'rollback to savepoint compare' });
        }
        skipped++;
      }
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  }
  return { applied, skipped };
}

// Names (lowercased) of the tables a schema's "create table" statements
// create, in statement order.
function createdTableNames(sql) {
  if (typeof sql !== 'string') return [];
  const createTable = ALLOWED.find((a) => a.name === 'create table');
  const names = [];
  for (const stmt of splitStatements(sql)) {
    const m = stmt.replace(SQL_SPACES, ' ').trim().match(createTable.re);
    if (m) names.push(m[createTable.tableGroup].toLowerCase());
  }
  return [...new Set(names)];
}

module.exports = {
  assertSafeGeneratedSql,
  splitStatements,
  applyStatementsIdempotently,
  applyStatementsAtomically,
  limitModelSqlTime,
  runModelStatement,
  createdTableNames,
  existingPolicySql,
  assertSafeWithExistingPolicies,
  ALLOWED_FUNCTIONS,
};
