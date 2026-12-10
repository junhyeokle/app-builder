// Access matrix generated from the spec's access statement (design G-3). The
// spec is the single source of truth: this module derives, in plain
// JavaScript and without looking at any SQL, what every actor may do to every
// table, and the probe then checks the database agrees, cell by cell.
//
// Actors (derived from the spec's roles):
//   member_a, member_b            plain members (they author the seeded rows)
//   role_<r>                      an active holder of role r
//   suspended_member, suspended_<r>
//   unenrolled                    signed in, never joined, token app = this app
//   other_only                    member of ANOTHER app only, with that app's token
//   dual_wrong_token              member of both apps, presenting the OTHER app's token (X2)
//   dual_right_token              member of both apps, presenting this app's token
//   anon
// Operations per table: list (row count), read / update / delete of a row the
// actor authored ("self") and of a row someone else authored ("other"),
// update column by column (every column, including id and created_at), and
// create. Expected outcomes follow the PostgreSQL RLS rules the compiler
// relies on: update and delete with a WHERE clause also need the read rule on
// the old row, and an update must satisfy some update rule on the new row.
//
// M2 adds, all still derived from the spec alone:
//   transitions   an update that changes a governed column is allowed only if some transition matches (old state, new state, actor)
//   server-set    values a client supplies for uid / now / action_only / copy / governed / created_at columns are overwritten
//                 (forged-value create cells check the stored value)
//   limits        per person and period: rows are seeded inside and outside the window and the next inserts must (not) pass
//   derived       what each actor reads from a derived view, computed from the rows that actor may read
//   actions       who may call an action at all (the guard); the positive path of a body is a scenario test, not a matrix cell
//   groups        `member` and `notBlocked` read the seeded member and block rows
const { whichEval } = require('./which');
const { physical, everySeconds } = require('./compile');

function actorsFor(spec, { dedicated = false } = {}) {
  const roles = (spec.roles || []).map((r) => r.name);
  if (dedicated) {
    // a dedicated project has its own small roster (round 3, H2): members are rows of public.app_builder_app_members, roles are rows in the
    // project's own role table. Signed-up users who are not members (join method other than anyone), suspended members, anonymous sign-ins and
    // unconfirmed accounts are refused by the wall exactly as in the shared database.
    const anyone = spec.join && spec.join.method === 'anyone';
    return [
      { id: 'member_a', member: 'active', roles: [], token: 'this', dedicated: true },
      { id: 'member_b', member: 'active', roles: [], token: 'this', dedicated: true },
      { id: 'member_c', member: 'active', roles: [], token: 'this', dedicated: true },
      ...roles.map((r) => ({ id: `role_${r}`, member: 'active', roles: [r], token: 'this', dedicated: true })),
      { id: 'suspended_member', member: 'suspended', roles: [], token: 'this', dedicated: true },
      { id: 'banned_member', member: 'banned', roles: [], token: 'this', dedicated: true },
      { id: 'anonymous_member', member: 'active', anonymousUser: true, roles: [], token: 'this', dedicated: true },
      { id: 'unconfirmed_member', member: 'active', unconfirmed: true, roles: [], token: 'this', dedicated: true },
      { id: 'unenrolled', member: anyone ? 'anyone' : 'none', roles: [], token: 'this', dedicated: true },
      { id: 'anon', anon: true, member: 'none', roles: [], token: 'none', dedicated: true },
    ];
  }
  const a = [
    { id: 'member_a', member: 'active', roles: [], token: 'this' },
    { id: 'member_b', member: 'active', roles: [], token: 'this' },
    ...roles.map((r) => ({ id: `role_${r}`, member: 'active', roles: [r], token: 'this' })),
    { id: 'suspended_member', member: 'suspended', roles: [], token: 'this' },
    ...roles.map((r) => ({ id: `suspended_${r}`, member: 'suspended', roles: [r], token: 'this' })),
    { id: 'unenrolled', member: 'none', roles: [], token: 'this' },
    { id: 'other_only', member: 'none', otherMember: true, roles: [], token: 'other' },
    { id: 'dual_wrong_token', member: 'active', otherMember: true, roles: [], token: 'other' },
    { id: 'dual_right_token', member: 'active', otherMember: true, roles: [], token: 'this' },
    { id: 'anon', anon: true, member: 'none', roles: [], token: 'none' },
  ];
  return a;
}

const passesWall = (actor) => (actor.dedicated ? !actor.anon && !actor.anonymousUser && !actor.unconfirmed && (actor.member === 'active' || actor.member === 'anyone')
  : !actor.anon && actor.token === 'this' && actor.member === 'active');

function whoApplies(who, actor) {
  if (who === 'nobody') return false;
  if (who === 'anyone') return actor.anon || passesWall(actor);
  if (!passesWall(actor)) return false;
  if (who === 'member') return true;
  return actor.roles.includes(who.role);
}

// ---- fixtures ---------------------------------------------------------------
const checksOf = (t, col) => (t.checks || []).filter((c) => c.column === col);
const MAX_STATES = 6;
const WINDOW_SECONDS = { hour: 3600, day: 86400, week: 604800, month: 2592000 };

// the time_refill derived value (if any) that reads this column as its "at" stamp
const refillAt = (spec, t, c) => (spec.derived || []).find((d) => d.kind === 'time_refill' && d.table === t.name && d.at === c.name);

function validValue(spec, t, c, ctx) {
  // a column an invariant reads must start in a state that satisfies it: empty for "= calculated value", a large cap for "<= cap"
  const inv = (spec.invariants || []).find((x) => x.table === t.name && x.column === c.name);
  if (inv) { const r = checksOf(t, c.name).find((k) => k.kind === 'range'); return inv.op === '=' ? null : (r && r.max !== undefined ? r.max : 1000000); }
  switch (c.type) {
    case 'text': return `seed ${c.name}`.slice(0, c.max || 2000);
    case 'int': case 'money': case 'numeric': {
      const r = checksOf(t, c.name).find((k) => k.kind === 'range');
      const base = r && r.min !== undefined ? r.min : 1;
      const v = base + ((ctx.index || 0) % 3);               // varies, so that sums and averages tell kinds and groups apart
      return r && r.max !== undefined && v > r.max ? base : v;
    }
    case 'bool': {                                            // alternates with the state, so both values are seeded (a rule on a flag sees both)
      const d = c.default === undefined ? false : c.default;
      return (ctx.state || 0) % 2 === 0 ? d : !d;
    }
    case 'date': return '2026-01-01';
    case 'timestamp': {
      const rf = refillAt(spec, t, c);
      // half of the rows are 2.5 refill periods old (the rate shows), the others far older (the cap shows)
      return rf ? new Date(ctx.now - ((ctx.index || 0) % 2 === 0 ? 2.5 : 200) * everySeconds(rf.every) * 1000).toISOString() : '2026-01-01T00:00:00.000Z';
    }
    case 'enum': return c.values[(ctx.index || 0) % c.values.length];      // rotates, so seeded rows differ in state
    case 'user': return c.serverSet && c.serverSet.kind === 'uid' ? ctx.authorUid : (ctx.nextUid || ctx.authorUid);                         // a non-owner user column points at someone else
    case 'ref': return ctx.parentId(c.ref.table);
    default: throw new Error(`no fixture value for type ${c.type}`);
  }
}

// ---- candidates (S2) --------------------------------------------------------
const uniq = (a) => [...new Set(a)];
function rangeOf(t, name) { return checksOf(t, name).find((k) => k.kind === 'range'); }
// Values inside the checks' bounds (up to `keep`) and, always, the values just outside them: a dropped or widened CHECK shows up as a row the
// original refuses and the mutant accepts.
function numberCandidates(t, name, current, keep = 5) {
  const r = rangeOf(t, name);
  const inR = (n) => (!r || ((r.min === undefined || n >= r.min) && (r.max === undefined || n <= r.max)));
  const inside = uniq([r && r.min, r && r.max, 1, 2, 3, 5, 10, 100].filter((n) => n !== undefined && n !== null && n !== current && inR(n))).slice(0, keep);
  const outside = [];
  if (r && r.min !== undefined) outside.push(r.min - 1);
  if (r && r.max !== undefined) outside.push(r.max + 1);
  if (checksOf(t, name).some((k) => k.kind === 'not_negative')) outside.push(-1);
  return uniq([...inside, ...outside]).filter((n) => n !== current);
}
function userCandidates(c, current, actor, uidOf) {
  const ids = [actor && !actor.anon ? uidOf(actor.id) : null, uidOf('member_a'), uidOf('member_b')];
  if (!c.required) ids.push(null);
  return uniq(ids).filter((v) => v !== current);
}
function updateCandidates(t, c, old, actor, seed, uidOf, newId) {
  const cur = old[c.name];
  switch (c.type) {
    case 'uuid-id': return [newId()];
    case 'ts-auto': return ['2030-01-01T00:00:00.000Z'];
    case 'geo-lat': return [38.0];
    case 'geo-lng': return [128.0];
    case 'text': return [cur === 'alt' ? 'alt2' : 'alt', ...(c.required ? [null] : [])].map((v) => (v === null ? v : v.slice(0, c.max || 2000)));
    case 'int': case 'money': case 'numeric': return [...numberCandidates(t, c.name, cur), ...(c.required ? [null] : [])];
    case 'bool': return [!cur];
    case 'date': return ['2026-02-02'];
    case 'timestamp': return ['2026-02-02T00:00:00.000Z'];
    case 'enum': return c.values.filter((v) => v !== cur);
    case 'user': return [...userCandidates(c, cur, actor, uidOf), ...(c.required ? [null] : [])];
    case 'ref': return [...uniq(seed.rows.filter((r) => r.table === c.ref.table).map((r) => r.id)).filter((id) => id !== cur).slice(0, 4), ...(c.required ? [null] : [])];
    default: return [];
  }
}
function createCandidates(t, c, base, authorId, seed, uidOf) {
  switch (c.type) {
    case 'enum': return c.values.filter((v) => v !== base);
    case 'user': return [...userCandidates(c, base, { id: authorId }, uidOf), ...(c.required ? [null] : [])];
    case 'ref': return [...uniq(seed.rows.filter((r) => r.table === c.ref.table).map((r) => r.id)).filter((id) => id !== base).slice(0, 4), ...(c.required ? [null] : [])];
    case 'bool': return [!base];
    case 'int': case 'money': case 'numeric': return [...numberCandidates(t, c.name, base, 2), ...(c.required ? [null] : [])];
    case 'text': return c.required ? [null] : [];
    default: return [];
  }
}

// How many rows one author gets per table: one per state, a state being the k-th value of every enum column and k % 2 of every
// flag. Tables with a unique constraint get one row per author (their unique key is made of the author's own values).
// A membership table of a group (unique key, a user column that is not its owner: book + member) gets a second row per author in which that column is the
// author too, so the author is a member of their own book and every rule that needs membership can be exercised by the author.
const selfRowsOf = (t, spec) => (t.unique || []).length > 0 && (spec.tables || []).some((x) => x.group && x.group.membersTable === t.name) && !(t.checks || []).some((c) => c.kind === 'compare' && [c.left, c.right].includes(t.owner)) && t.columns.some((c) => c.type === 'user' && !c.serverSet && c.name !== t.owner);
const restrictReferenced = (t, spec) => (spec.tables || []).some((x) => x.columns.some((c) => c.type === 'ref' && c.ref.table === t.name && c.ref.onDelete === 'restrict'));
function parentStatesOf(t, spec, seen = new Set()) {
  seen.add(t.name);
  return Math.max(1, ...t.columns.filter((c) => c.type === 'ref' && !seen.has(c.ref.table))
    .map((c) => statesOf((spec.tables || []).find((x) => x.name === c.ref.table), spec, new Set(seen))));
}
function statesOf(t, spec, seen = new Set()) {
  // N-D: a row also takes part in every state of its parents, owned by the author and by somebody else (a rating under a chat that is done and one
  // that is not, an entry in a private and a public account), so a rule that only differs on such a parent state is exercised too.
  // With P parent states a table gets 2P states: (own, p0), (other, p0), (own, p1), (other, p1) ... (see buildSeed)
  const P = parentStatesOf(t, spec, new Set(seen));
  const cross = P > 1 ? Math.min(MAX_STATES + 2, 2 * P) : 1;
  if ((t.unique || []).length) {
    const keyRef = (t.unique || []).flat().some((cn) => (t.columns.find((c) => c.name === cn) || {}).type === 'ref');
    return Math.max(selfRowsOf(t, spec) ? 2 : 1, keyRef ? cross : 1);
  }
  const sizes = t.columns.filter((c) => c.type === 'enum').map((c) => c.values.length);
  if (t.columns.some((c) => c.type === 'bool')) sizes.push(2);
  const split = t.columns.some((c) => c.type === 'ref') && t.columns.some((c) => c.type === 'bool') ? 4 : 1;      // (own, flag off), (other, flag off), (own, flag on), (other, flag on)
  const spare = restrictReferenced(t, spec) ? 1 : 0;      // one row nothing points at, so that a delete rule is visible (a delete of a row a child restricts fails either way)
  return Math.max(cross, split, Math.min(MAX_STATES, Math.max(1, ...sizes))) + spare;
}

const limitOf = (spec, tn) => (spec.limits || []).find((l) => l.table === tn);

// Seed rows: per table and per non-anon actor, one row per state, authored by that actor. ctx.uidOf(actorId) is supplied by the runner.
function buildSeed(spec, actors, uidOf, newId, now) {
  const tables = new Map(spec.tables.map((t) => [t.name, t]));
  const rows = [];                         // { table, id, author(actorId), state, values, createdAt }
  const byKey = new Map();                 // `${table}|${actorId}` (state 0) and `${table}|${actorId}|${k}` -> row
  const byAuthor = new Map();              // `${table}|${actorId}` -> every row of that author in that table
  const order = [];
  const done = new Set();
  const visit = (t) => { if (done.has(t.name)) return; done.add(t.name); t.columns.filter((c) => c.type === 'ref').forEach((c) => visit(tables.get(c.ref.table))); order.push(t); };
  spec.tables.forEach(visit);
  const rowsById = new Map();
  for (const t of order) {
    const authors = actors.filter((x) => !x.anon);
    const lim = limitOf(spec, t.name);
    if (lim && lim.per === 'ever') throw new Error(`matrix: a limit per "ever" cannot be seeded (table ${t.name}); use hour, day, week or month`);
    const states = statesOf(t, spec);
    const crossT = parentStatesOf(t, spec) > 1 || (!(t.unique || []).length && t.columns.some((c) => c.type === 'ref') && t.columns.some((c) => c.type === 'bool'));           // N-D: a flag flips with the PARENT choice, not with who owns the parent (otherwise "done" and "the seller is the other member" always go together)
    authors.forEach((actor, index) => {
      for (let k = 0; k < states; k++) {
        const nextActor = authors[(index + 1) % authors.length];
        // odd states point at the NEXT author's parent rows (a chat between two people, an account in someone else's book), even ones at the author's own
        const own = selfRowsOf(t, spec) && k === 1;
        const ctx = { authorUid: uidOf(actor.id), nextUid: uidOf(own ? actor.id : nextActor.id), index: index + k, state: crossT ? k >> 1 : k, now,
          parentId: (pt) => { const list = byAuthor.get(`${pt}|${k % 2 === 1 && !own ? nextActor.id : actor.id}`); const usable = list.length > 1 && restrictReferenced(tables.get(pt), spec) ? list.length - 1 : list.length; return list[(list.length > 1 ? k >> 1 : k) % usable].id; } };
        const values = {};
        for (const c of t.columns) {
          if (c.type === 'geo') { values[`${c.name}_lat`] = 37.5; values[`${c.name}_lng`] = 127.0; continue; }
          values[c.name] = validValue(spec, t, c, ctx);
        }
        // a copied column holds what the platform copied: the parent's value
        for (const c of t.columns.filter((x) => x.serverSet && x.serverSet.kind === 'copy')) {
          const pr = rowsById.get(`${c.serverSet.from.table}|${values[c.serverSet.from.via]}`);
          values[c.name] = pr ? pr.values[c.serverSet.from.column] : null;
        }
        // a state whose values break a `<>` check of the table (a copied column that turned out to be the author) is not a row anybody could hold: skipped
        if ((t.checks || []).some((c) => c.kind === 'compare' && c.op === '<>' && values[c.left] !== undefined && values[c.left] === values[c.right])) continue;
        // rows of a limited table are older than any window, so the limit starts at zero for everyone (the limit cells add rows inside it)
        const createdAt = lim ? new Date(now - WINDOW_SECONDS[lim.per] * 1500 * (k + 1)) : new Date(now);
        const row = { table: t.name, id: newId(), author: actor.id, state: k, values: { ...values }, createdAt };
        byKey.set(k === 0 ? `${t.name}|${actor.id}` : `${t.name}|${actor.id}|${k}`, row);
        const key = `${t.name}|${actor.id}`;
        if (!byAuthor.has(key)) byAuthor.set(key, []);
        byAuthor.get(key).push(row);
        rowsById.set(`${t.name}|${row.id}`, row);
        rows.push(row);
      }
    });
  }
  // M4: every group of a derived aggregate holds three rows with different values, so that a sum, an average, a minimum and a maximum (and a
  // count) differ. The extra rows are copies of one row of the group (a unique key is kept distinct by naming another person in its first
  // user column); they take part in every read rule and every list, but no cell targets them.
  const authorsAll = actors.filter((x) => !x.anon);
  for (const d of spec.derived || []) {
    if (d.kind === 'time_refill') continue;
    const [tn, cn] = d.of.split('.');
    const t = tables.get(tn);
    const gm = /^(?:day\(([a-z0-9_]+)\)|([a-z0-9_]+))$/.exec(d.groupBy);
    const gcol = gm[1] || gm[2];
    const groups = new Map();
    for (const r of rows.filter((x) => x.table === tn && !x.extra)) {
      // a row the aggregate's `where` filters out cannot be the prototype: its copies would be filtered out as well (the extra rows must count)
      if (d.where && !whichEval(d.where, { tables, table: t, row: { id: r.id, created_at: r.createdAt.toISOString(), ...r.values }, uid: uidOf(r.author), lookup: () => undefined, scan: () => [] })) continue;
      const key = gcol === 'created_at' ? r.createdAt.toISOString().slice(0, 10) : String(r.values[gcol]);
      if (!groups.has(key)) groups.set(key, r);
    }
    const rg = (t.checks || []).find((c) => c.kind === 'range' && c.column === cn);
    for (const proto of groups.values()) {
      for (let n = 1; n <= 2; n++) {
        const values = { ...proto.values };
        // an aggregated column an invariant keeps empty in the seed (null) gets 100 and 300: sum 400, avg 200, min 100, max 300, count 2
        let v = proto.values[cn] === null || proto.values[cn] === undefined ? 200 * n - 100 : proto.values[cn] + 2 * n;
        if (rg && rg.max !== undefined && v > rg.max) v = Math.max(rg.min !== undefined ? rg.min : 0, (proto.values[cn] ?? 0) - n);
        values[cn] = v;
        let author = proto.author;
        const uniq = (t.unique || [])[0];
        if (uniq) {
          const uc = uniq.map((cname) => t.columns.find((c) => c.name === cname)).find((c) => c && c.type === 'user');
          if (!uc) continue;
          const keyOf = (vals) => uniq.map((cname) => String(vals[cname])).join('|');
          const used = new Set(rows.filter((x) => x.table === tn).map((x) => keyOf(x.values)));
          let found = false;
          for (const cand of authorsAll) {
            const trial = { ...values, [uc.name]: uidOf(cand.id) };
            const bad = (t.checks || []).some((c) => c.kind === 'compare' && c.op === '<>' && trial[c.left] === trial[c.right]);
            if (used.has(keyOf(trial)) || bad || trial[uc.name] === proto.values[uc.name]) continue;
            Object.assign(values, trial);
            if (uc.name === t.owner) author = cand.id;
            found = true;
            break;
          }
          if (!found) continue;
        }
        const row = { table: tn, id: newId(), author, state: 90 + n, extra: true, values, createdAt: proto.createdAt };
        rowsById.set(`${tn}|${row.id}`, row);
        rows.push(row);
      }
    }
  }
  return { rows, byKey, byAuthor, order: order.map((t) => t.name) };
}

// ---- oracle -----------------------------------------------------------------
function makeOracle(spec, seed, uidOf) {
  const tables = new Map(spec.tables.map((t) => [t.name, t]));
  const rowObj = (r) => ({ id: r.id, created_at: r.createdAt.toISOString(), ...r.values });
  const index = new Map(seed.rows.map((r) => [`${r.table}|${r.id}`, rowObj(r)]));
  const lookup = (tn, id) => index.get(`${tn}|${id}`);
  const scan = (tn) => seed.rows.filter((r) => r.table === tn).map(rowObj);
  const linesOf = (tn, cmd) => spec.access.filter((a) => a.what === tn && a.can.includes(cmd));
  const writableOf = (t) => t.columns.filter((c) => !c.serverSet).flatMap(physical);
  const fieldsOf = (t, line) => (line.fields ? line.fields.flatMap((f) => physical(t.columns.find((c) => c.name === f))) : writableOf(t));
  const uidFor = (actor) => (actor.anon ? null : uidOf(actor.id));
  const evalLine = (line, actor, row) => whoApplies(line.who, actor)
    && whichEval(line.which, { tables, table: tables.get(line.what), row, uid: uidFor(actor), lookup, scan });
  const canRead = (tn, actor, row) => linesOf(tn, 'read').some((l) => evalLine(l, actor, row));
  const governedOf = (t) => [...new Set((spec.transitions || []).filter((x) => x.table === t.name).map((x) => x.column))];
  const defaultOf = (c) => (c.default === undefined ? null : c.default);
  // The row as the platform's insert trigger leaves it (what the WITH CHECK side judges): server-set and governed columns are overwritten
  const forcedRow = (t, row, authorUid) => {
    const r = { ...row };
    for (const c of t.columns) {
      if (c.serverSet && c.serverSet.kind === 'uid') r[c.name] = authorUid;
      else if (c.serverSet && c.serverSet.kind === 'action_only') r[c.name] = defaultOf(c);
      else if (c.serverSet && c.serverSet.kind === 'copy') { const pr = lookup(c.serverSet.from.table, r[c.serverSet.from.via]); r[c.name] = pr ? pr[c.serverSet.from.column] : null; }
    }
    for (const cn of governedOf(t)) r[cn] = defaultOf(t.columns.find((c) => c.name === cn));
    return r;
  };
  // CHECK and UNIQUE constraints: a row that breaks one is refused whatever the access rules say (NULL passes a CHECK, as in SQL)
  const cmp = { '<': (a, b) => a < b, '<=': (a, b) => a <= b, '=': (a, b) => a === b, '<>': (a, b) => a !== b, '>=': (a, b) => a >= b, '>': (a, b) => a > b };
  const checksOk = (t, row, selfId, skipAuthor) => {
    const nn = (v) => v !== null && v !== undefined;
    for (const c of t.columns) if (c.required && c.type !== 'geo' && !nn(row[c.name])) return false;       // NOT NULL
    for (const c of t.checks || []) {
      if (c.kind === 'range' && nn(row[c.column]) && ((c.min !== undefined && row[c.column] < c.min) || (c.max !== undefined && row[c.column] > c.max))) return false;
      if (c.kind === 'not_negative' && nn(row[c.column]) && row[c.column] < 0) return false;
      if (c.kind === 'compare') {
        const right = typeof c.right === 'string' && t.columns.some((x) => x.name === c.right) ? row[c.right] : c.right;
        if (nn(row[c.left]) && nn(right) && !cmp[c.op](row[c.left], right)) return false;
      }
      if (c.kind === 'required_if' && row[c.when.column] === c.when.equals && !nn(row[c.column])) return false;
    }
    for (const u of t.unique || []) {
      const cols = u.flatMap((n) => physical(t.columns.find((c) => c.name === n)));
      if (cols.every((n) => nn(row[n])) && seed.rows.some((r) => r.table === t.name && r.id !== selfId && r.author !== skipAuthor && cols.every((n) => r.values[n] === row[n]))) return false;
    }
    return true;
  };
  // H1: a copied column is taken from the row the writer points at ONLY if the writer may read that row under the source table's own rule
  const copyOk = (t, actor, row, old) => t.columns.filter((c) => c.serverSet && c.serverSet.kind === 'copy').every((c) => {
    const f = c.serverSet.from;
    const v = row[f.via];
    if (old && v === old[f.via]) return true;
    if (v === null || v === undefined) return true;
    const src = lookup(f.table, v);
    return !!src && canRead(f.table, actor, src);
  });
  const transitionOk = (t, actor, old, nw) => governedOf(t).every((cn) => old[cn] === nw[cn]
    || (spec.transitions || []).some((x) => x.table === t.name && x.column === cn && (x.from === '*' || x.from === old[cn]) && x.to === nw[cn] && (x.who || []).some((w) => whoApplies(w, actor))));
  const aggregate = (kind, nums) => {
    if (kind === 'count') return nums.length;
    if (kind === 'sum') return nums.reduce((a, b) => a + b, 0);
    if (kind === 'avg') return nums.reduce((a, b) => a + b, 0) / nums.length;
    if (kind === 'min') return Math.min(...nums);
    return Math.max(...nums);
  };
  return {
    rowObj, lookup, scan, canRead, forcedRow, ownerOk: (tn, newRow, selfId) => checksOk(tables.get(tn), newRow, selfId),
    list: (tn, actor) => seed.rows.filter((r) => r.table === tn && canRead(tn, actor, rowObj(r))).length,
    // a row that another row points at with ON DELETE RESTRICT cannot be deleted by anyone (the foreign key refuses it)
    canDelete: (tn, actor, row, blind) => (blind || canRead(tn, actor, row)) && linesOf(tn, 'delete').some((l) => evalLine(l, actor, row))
      && !spec.tables.some((t2) => t2.columns.some((c) => c.type === 'ref' && c.ref.table === tn && c.ref.onDelete === 'restrict' && seed.rows.some((r) => r.table === t2.name && r.values[c.name] === row.id))),
    // the rows an UPDATE statement reaches with no WHERE: those that pass the USING side of some update rule
    reachUpdate: (tn, actor, row) => linesOf(tn, 'update').some((l) => evalLine(l, actor, row)),
    canUpdate: (tn, actor, row, column, newRow, blind) => (blind || canRead(tn, actor, row))
      && linesOf(tn, 'update').some((l) => evalLine(l, actor, row) && fieldsOf(tables.get(tn), l).includes(column))
      && linesOf(tn, 'update').some((l) => evalLine(l, actor, newRow))
      && transitionOk(tables.get(tn), actor, row, newRow)
      && copyOk(tables.get(tn), actor, newRow, row)
      && checksOk(tables.get(tn), newRow, row.id),
    // an UPDATE that changes nothing: still needs the read rule, a rule on the old row and a rule on the new (identical) row
    canUpdateNoop: (tn, actor, row) => canRead(tn, actor, row) && linesOf(tn, 'update').some((l) => evalLine(l, actor, row)),
    canCreate: (tn, actor, newRow, skipAuthor) => !actor.anon && linesOf(tn, 'create').some((l) => evalLine(l, actor, newRow)) && copyOk(tables.get(tn), actor, newRow, null) && checksOk(tables.get(tn), newRow, null, skipAuthor),
    // what the actor reads from a derived view: the rows the actor may read, filtered and grouped
    derivedRows: (d, actor, { ignoreRls = false } = {}) => {
      const readable = (tn, a, o) => ignoreRls || canRead(tn, a, o);
      if (actor.anon || !passesWall(actor)) return [];
      if (d.kind === 'time_refill') {
        if (!(d.visibleTo || ['member']).some((w) => whoApplies(w, actor))) return [];
        const t = tables.get(d.table);
        return seed.rows.filter((r) => r.table === d.table && readable(d.table, actor, rowObj(r))).map((r) => {
          const elapsed = Math.floor((Date.now() - new Date(r.values[d.at]).getTime()) / 1000 / everySeconds(d.every));
          return { grp: String(r.values[t.owner]), val: Math.min(d.max, r.values[d.stored] + elapsed) };
        });
      }
      if (!d.visibleTo.some((w) => whoApplies(w, actor))) return [];
      const [tn, cn] = d.of.split('.');
      const t = tables.get(tn);
      const g = /^(?:day\(([a-z0-9_]+)\)|([a-z0-9_]+))$/.exec(d.groupBy);
      const groups = new Map();
      for (const r of seed.rows.filter((x) => x.table === tn)) {
        const o = rowObj(r);
        if (!readable(tn, actor, o)) continue;
        if (d.where && !whichEval(d.where, { tables, table: t, row: o, uid: uidFor(actor), lookup, scan })) continue;
        const key = g[1] ? String(o[g[1]]).slice(0, 10) : String(o[g[2]]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(cn === 'id' ? 1 : o[cn]);
      }
      return [...groups].map(([grp, vals]) => ({ grp, val: aggregate(d.kind, vals.filter((v) => v !== null && v !== undefined).map(Number)) }));
    },
  };
}

// Plan: the list of cells to run. uidOf maps actor id -> uuid (assigned by the runner).
function buildPlan(spec, uidOf, newId, { dedicated = false, now = Date.now() } = {}) {
  const actors = actorsFor(spec, { dedicated });
  const seed = buildSeed(spec, actors, uidOf, newId, now);
  const oracle = makeOracle(spec, seed, uidOf);
  const tables = new Map(spec.tables.map((t) => [t.name, t]));
  const cells = [];
  const otherAuthor = (actor) => (actor.id === 'member_b' ? 'member_a' : 'member_b');
  for (const tn of seed.order) {
    const t = tables.get(tn);
    const states = statesOf(t, spec);
    const lim = limitOf(spec, tn);
    for (const actor of actors) {
      cells.push({ actor: actor.id, table: tn, op: 'list', expectedCount: oracle.list(tn, actor) });
      const variants = [];
      for (let k = 0; k < states; k++) {
        const key = (id) => (k === 0 ? `${tn}|${id}` : `${tn}|${id}|${k}`);
        const sfx = k === 0 ? '' : `.${k}`;
        if (!actor.anon && seed.byKey.get(key(actor.id))) variants.push([`self${sfx}`, seed.byKey.get(key(actor.id))]);
        if (seed.byKey.get(key(otherAuthor(actor)))) variants.push([`other${sfx}`, seed.byKey.get(key(otherAuthor(actor)))]);
      }
      for (const [variant, row] of variants) {
        const old = oracle.rowObj(row);
        cells.push({ actor: actor.id, table: tn, op: 'read', variant, rowId: row.id, expected: oracle.canRead(tn, actor, old) });
        cells.push({ actor: actor.id, table: tn, op: 'delete', variant, rowId: row.id, expected: oracle.canDelete(tn, actor, old) });
        const allCols = [{ name: 'id', type: 'uuid-id' }, { name: 'created_at', type: 'ts-auto' },
          ...t.columns.flatMap((c) => (c.type === 'geo' ? [{ name: `${c.name}_lat`, type: 'geo-lat', parent: c }, { name: `${c.name}_lng`, type: 'geo-lng', parent: c }] : [c]))];
        // every column, and for each column EVERY candidate value that matters to a rule (review S2): all enum values, the actor's own id
        // and other users' ids, every parent row, range bounds. The new row is judged by the oracle against the WITH CHECK side as well.
        for (const c of allCols) {
          for (const value of updateCandidates(t, c, old, actor, seed, uidOf, newId)) {
            const newRow = { ...old, [c.name]: value };
            cells.push({ actor: actor.id, table: tn, op: 'update', variant, rowId: row.id, column: c.name, value, expected: oracle.canUpdate(tn, actor, old, c.name, newRow) });
          }
        }
        const noopCol = t.columns.find((c) => !c.serverSet && c.type !== 'geo') || t.columns.find((c) => c.type !== 'geo');          // a table with no client-writable column still gets the no-op update (round 3, M4)
        if (noopCol) cells.push({ actor: actor.id, table: tn, op: 'update', variant, noop: true, rowId: row.id, column: noopCol.name, value: old[noopCol.name], expected: oracle.canUpdateNoop(tn, actor, old) });
      }
      // blind writes (no WHERE that reads a column): the SELECT rules do not apply to a statement that reads nothing, so the update/delete rule
      // itself must hold back every row the actor may not touch. The statement hits every row of the table; the cell counts the rows changed.
      if (!actor.anon) {
        const rows = seed.rows.filter((r) => r.table === tn);
        const restricted = spec.tables.some((t2) => t2.columns.some((c) => c.type === 'ref' && c.ref.table === tn && c.ref.onDelete === 'restrict'));
        if (!restricted) cells.push({ actor: actor.id, table: tn, op: 'blind_delete', expectedCount: rows.filter((r) => oracle.canDelete(tn, actor, oracle.rowObj(r), true)).length });
        const taken = new Set([...(t.unique || []).flat(), ...(t.checks || []).flatMap((k) => [k.column, k.left, k.right, k.when && k.when.column])]);
        for (const c of t.columns.filter((x) => !x.serverSet && ['text', 'enum', 'bool'].includes(x.type) && !taken.has(x.name))) {
          if ((spec.transitions || []).some((x) => x.table === tn && x.column === c.name)) continue;
          const value = c.type === 'bool' ? true : c.type === 'enum' ? c.values[c.values.length - 1] : 'blind';
          // one reached row that fails the new-row rule, a field rule, a check or a transition makes the whole statement fail
          const reached = rows.filter((r) => oracle.reachUpdate(tn, actor, oracle.rowObj(r)));
          const n = reached.every((r) => { const o = oracle.rowObj(r); return oracle.canUpdate(tn, actor, o, c.name, { ...o, [c.name]: value }, true); }) ? reached.length : 0;
          cells.push({ actor: actor.id, table: tn, op: 'blind_update', column: c.name, value, expectedCount: n });
        }
      }
      // create: server sets the author; refs point at the other member's parent rows
      const authorId = actor.anon ? 'member_a' : actor.id;
      const values = {};
      const parentRow = (pt) => seed.byAuthor.get(`${pt}|${otherAuthor({ id: authorId })}`)[0];
      // a user column that is not the author's points at the actor BEFORE the author in the roster (the seeds use the one after: no unique key collides)
      const authorsList = actors.filter((x) => !x.anon);
      const prev = authorsList[(authorsList.findIndex((x) => x.id === authorId) + authorsList.length - 1) % authorsList.length];
      const ctx = { authorUid: uidOf(authorId), nextUid: uidOf(prev.id), parentId: (pt) => parentRow(pt).id, now, state: 0, index: 0 };
      for (const c of t.columns) {
        if (c.serverSet) continue;
        if (c.type === 'geo') { values[`${c.name}_lat`] = 37.5; values[`${c.name}_lng`] = 127.0; continue; }
        values[c.name] = validValue(spec, t, c, ctx);
      }
      const asRow = oracle.forcedRow(t, values, uidOf(authorId));
      cells.push({ actor: actor.id, table: tn, op: 'create', values, forced: asRow, expected: oracle.canCreate(tn, actor, asRow) });
      // create variants (S2): one column at a time takes each candidate, so a rule that is wider than the spec on the WITH CHECK side is exercised
      for (const c of t.columns) {
        if (c.serverSet) continue;
        for (const value of createCandidates(t, c, values[c.name], authorId, seed, uidOf)) {
          const v2 = { ...values, [c.name]: value };
          const r2 = oracle.forcedRow(t, v2, uidOf(authorId));
          cells.push({ actor: actor.id, table: tn, op: 'create', variant: `${c.name}=${String(value).slice(0, 8)}`, values: v2, forced: r2, expected: oracle.canCreate(tn, actor, r2) });
        }
      }
      // unique keys: the same key as a row that exists (the actor's own seed row and the other author's), so a dropped UNIQUE shows up even where
      // changing one column at a time never reaches a collision that the access rules would also allow
      if ((t.unique || []).length && !actor.anon) {
        for (const [who, sid] of [['own', actor.id], ['other', otherAuthor(actor)]]) {
          const sr = (seed.byAuthor.get(`${tn}|${sid}`) || [])[0];
          if (!sr) continue;
          const dup = {};
          for (const c of t.columns) if (!c.serverSet) for (const pn of physical(c)) dup[pn] = sr.values[pn];
          const rd = oracle.forcedRow(t, dup, uidOf(authorId));
          cells.push({ actor: actor.id, table: tn, op: 'create', variant: `same key as the ${who} seed row`, values: dup, expected: oracle.canCreate(tn, actor, rd) });
        }
      }
      // server-set values supplied by the client: the platform overwrites them (the row is created as if the value was not there)
      const forge = (variant, column, forgedValue, expectColumn) => cells.push({ actor: actor.id, table: tn, op: 'create', variant, values: { ...values, [column]: forgedValue }, forced: asRow,
        expected: oracle.canCreate(tn, actor, asRow), expectColumn, newId: newId() });
      for (const c of t.columns.filter((x) => x.serverSet && x.serverSet.kind === 'uid')) {
        forge(`forged ${c.name}`, c.name, uidOf(otherAuthor({ id: authorId })), { name: c.name, equals: uidOf(authorId) });
      }
      for (const c of t.columns.filter((x) => x.serverSet && ['now', 'now_on_update'].includes(x.serverSet.kind) && ['timestamp', 'date'].includes(x.type))) {
        forge(`forged ${c.name}`, c.name, '2001-01-01T00:00:00.000Z', { name: c.name, notContains: '2001-01-01' });
      }
      forge('forged created_at', 'created_at', '2001-01-01T00:00:00.000Z', { name: 'created_at', notContains: '2001-01-01' });
      const forgeValue = (c) => (['int', 'money', 'numeric'].includes(c.type) ? 777777 : c.type === 'bool' ? !(c.default === undefined ? false : c.default) : c.type === 'text' ? 'forged'
        : c.type === 'timestamp' ? '2001-01-01T00:00:00.000Z' : c.type === 'date' ? '2001-01-01' : c.type === 'enum' ? c.values[c.values.length - 1] : null);
      for (const c of t.columns.filter((x) => x.serverSet && x.serverSet.kind === 'action_only')) {
        forge(`forged ${c.name} (action only)`, c.name, forgeValue(c), { name: c.name, equals: c.default === undefined ? null : c.default });
      }
      for (const c of t.columns.filter((x) => x.serverSet && x.serverSet.kind === 'copy')) {
        const f = c.serverSet.from;
        const src = oracle.lookup(f.table, values[f.via]);
        forge(`forged ${c.name} (copied)`, c.name, forgeValue(c), { name: c.name, equals: src ? src[f.column] : null });
      }
      for (const cn of [...new Set((spec.transitions || []).filter((x) => x.table === tn).map((x) => x.column))]) {
        const c = t.columns.find((x) => x.name === cn);
        const other = c.values.find((v) => v !== c.default);
        forge(`forged ${cn} (start state)`, cn, other, { name: cn, equals: c.default });
      }
      // the same create cells again with refs pointing at the ACTOR's own parent rows (the base cells point at the other author's, where a rule
      // such as "only into your own book" refuses everything, so the rules behind it would never be exercised)
      const refCols = t.columns.filter((c) => c.type === 'ref' && !c.serverSet);
      if (refCols.length && !actor.anon) {
        const mineOf = (pt) => (seed.byAuthor.get(`${pt}|${authorId}`) || [])[0];
        const theirsOf = (pt) => (seed.byAuthor.get(`${pt}|${otherAuthor({ id: authorId })}`) || [])[0];
        for (const c of cells.filter((x) => x.actor === actor.id && x.table === tn && x.op === 'create' && x.forced && !/same key/.test(x.variant || ''))) {
          const nv = { ...c.values };
          let changed = false;
          for (const rc of refCols) {
            const mine = mineOf(rc.ref.table);
            const theirs = theirsOf(rc.ref.table);
            if (mine && theirs && nv[rc.name] === theirs.id) { nv[rc.name] = mine.id; changed = true; }
          }
          if (!changed) continue;
          const forced = oracle.forcedRow(t, nv, uidOf(authorId));
          let expectColumn = c.expectColumn;
          if (expectColumn && /\(copied\)/.test(c.variant)) {
            const f = t.columns.find((x) => x.name === expectColumn.name).serverSet.from;
            const src = oracle.lookup(f.table, nv[f.via]);
            expectColumn = { name: expectColumn.name, equals: src ? src[f.column] : null };
          }
          cells.push({ ...c, variant: `${c.variant || 'base'} (own parents)`, values: nv, forced, expected: oracle.canCreate(tn, actor, forced), expectColumn, newId: c.newId ? newId() : undefined });
        }
      }
      // N-D: where neither the other author's nor the actor's own first parent row lets the actor create (a rule such as "buyer of a chat that is
      // done"), look through EVERY seed row of the parent tables for a combination the oracle allows, and repeat the cells that the check constraints,
      // field rules and forgery cells live in under it: otherwise a check or a server-set rule behind such a rule is never reached
      if (refCols.length && !actor.anon) {
        const base0 = cells.find((x) => x.actor === actor.id && x.table === tn && x.op === 'create' && !x.variant && x.forced);
        if (base0 && !oracle.canCreate(tn, actor, base0.forced) && !cells.some((x) => x.actor === actor.id && x.table === tn && x.op === 'create' && x.expected === true && x.forced && !x.freeKey)) {
          const pools = refCols.map((rc) => seed.rows.filter((r) => r.table === rc.ref.table && !r.extra));
          const idx = refCols.map(() => 0);
          let found = null;
          for (let tries = 0; tries < 200 && !found; tries++) {
            const nv = { ...base0.values };
            refCols.forEach((rc, i) => { if (pools[i].length) nv[rc.name] = pools[i][idx[i]].id; });
            if (oracle.canCreate(tn, actor, oracle.forcedRow(t, nv, uidOf(authorId)))) found = nv;
            let k = 0;
            while (k < idx.length) { idx[k]++; if (idx[k] < Math.max(1, pools[k].length)) break; idx[k] = 0; k++; }
            if (k === idx.length) break;
          }
          if (found) {
            for (const c of cells.filter((x) => x.actor === actor.id && x.table === tn && x.op === 'create' && x.forced && !/same key|\(own parents\)|\(allowed parents\)/.test(x.variant || ''))) {
              const nv = { ...c.values };
              let changed = false;
              for (const rc of refCols) if (nv[rc.name] !== undefined && nv[rc.name] !== found[rc.name]) { nv[rc.name] = found[rc.name]; changed = true; }
              if (!changed) continue;
              const forced = oracle.forcedRow(t, nv, uidOf(authorId));
              let expectColumn = c.expectColumn;
              if (expectColumn && /\(copied\)/.test(c.variant)) {
                const f = t.columns.find((x) => x.name === expectColumn.name).serverSet.from;
                const src = oracle.lookup(f.table, nv[f.via]);
                expectColumn = { name: expectColumn.name, equals: src ? src[f.column] : null };
              }
              cells.push({ ...c, variant: `${c.variant || 'base'} (allowed parents)`, values: nv, forced, expected: oracle.canCreate(tn, actor, forced), expectColumn, newId: c.newId ? newId() : undefined });
            }
          }
        }
      }
      // a table with a unique key: its author's own seed row makes every create collide, which hides the rules behind it. The same create cells
      // again with that author's seed rows removed first (the runner deletes them as the superuser inside the rolled-back transaction)
      if ((t.unique || []).length && !actor.anon) {
        const mine = (seed.byAuthor.get(`${tn}|${actor.id}`) || []).map((r) => r.id);
        const noChildren = !spec.tables.some((t2) => t2.columns.some((c) => c.type === 'ref' && c.ref.table === tn));
        if (mine.length && noChildren) {
          cells.filter((c) => c.actor === actor.id && c.table === tn && c.op === 'create' && c.forced && !/same key/.test(c.variant || '') && !c.freeKey)
            .forEach((c) => cells.push({ ...c, variant: `${c.variant || 'base'} (own row removed)`, freeKey: mine, newId: c.newId || newId(), expected: oracle.canCreate(tn, actor, c.forced, actor.id) }));
        }
      }
      // limits: how many rows one person may make per period, judged with rows inside and outside the window (see matrix-run.js)
      if (lim && !actor.anon && oracle.canCreate(tn, actor, asRow)) {
        const applies = whoApplies(lim.who, actor);
        const otherUid = uidOf(otherAuthor(actor));
        // churn: the actor deletes one of their own rows at the limit and creates another (M1): only where the rules let them delete
        const modes = ['full', 'room', 'others'];
        if (oracle.canDelete(tn, actor, { ...asRow, id: 'churn-probe' })) modes.push('churn');
        for (const mode of modes) {
          cells.push({ actor: actor.id, table: tn, op: 'limit', mode, variant: mode, max: lim.max, per: lim.per, applies, values, ownerColumn: t.owner, ownerUid: uidOf(actor.id), otherUid, noteFor: tn });
        }
      }
    }
  }
  // derived values: each actor reads the view; the expectation comes from the rows that actor may read
  for (const d of spec.derived || []) {
    for (const actor of actors) cells.push({ actor: actor.id, table: d.name, op: 'derived', expectedRows: oracle.derivedRows(d, actor) });
  }
  // actions: who may call at all. Open: the guard refuses everyone outside `who` (a permitted caller's outcome depends on the body: no assertion).
  // Write-frozen and closed: the guard refuses everyone.
  for (const a of spec.actions || []) {
    for (const actor of actors) {
      const allowed = passesWall(actor) && a.who.some((w) => whoApplies(w, actor));
      cells.push({ actor: actor.id, table: a.name, op: 'action', args: a.args || [], allowedOpen: allowed });
    }
  }
  // the app's owner role (what an elevated action runs as) writes straight to a table: NOT NULL, checks and unique keys hold for it as well,
  // even where no client can reach the column (coins, hearts: only actions write them). Open state only; rolled back after each cell.
  for (const t of spec.tables) {
    const sr = (seed.byAuthor.get(`${t.name}|member_a`) || [])[0];       // the first row member_a holds (a state whose values break a check is not seeded)
    if (!sr) continue;
    const old = oracle.rowObj(sr);
    const nums = (c) => {
      const out = [];
      for (const ck of checksOf(t, c.name)) {
        if (ck.kind === 'range') out.push(ck.min - 1, ck.min, ck.max, ck.max + 1);
        if (ck.kind === 'not_negative') out.push(-1, 0);
      }
      return [...new Set(out.filter((v) => v !== undefined && !Number.isNaN(v)))];
    };
    for (const c of t.columns) {
      if (c.type === 'geo') continue;
      const values = [...nums(c)];
      if (c.required) values.push(null);
      for (const ck of t.checks || []) if (ck.kind === 'compare' && ck.left === c.name && t.columns.some((x) => x.name === ck.right)) values.push(old[ck.right]);
      for (const value of values) cells.push({ actor: 'member_a', table: t.name, op: 'owner', rowId: sr.id, column: c.name, value, expected: oracle.ownerOk(t.name, c.serverSet && c.serverSet.kind === 'copy' ? old : { ...old, [c.name]: value }, sr.id) });   // R8-A1: the platform re-derives a copy column for every writer, the owner role included
    }
    // the owner role writing with an acting member set (an elevated action): trg_bu pins created_at, and a `by`-only move of a governed column needs the action marker
    cells.push({ actor: 'member_a', table: t.name, op: 'owner_acting', variant: 'created_at', rowId: sr.id, createdAt: sr.createdAt });
    for (const cn of new Set((spec.transitions || []).filter((x) => x.table === t.name).map((x) => x.column))) {
      const tr = spec.transitions.filter((x) => x.table === t.name && x.column === cn);
      const gc = t.columns.find((x) => x.name === cn);
      const other = gc && gc.values && gc.values.find((v) => v !== old[cn]);
      if (tr.every((x) => Array.isArray(x.by) && x.by.length && !x.who) && other !== undefined) cells.push({ actor: 'member_a', table: t.name, op: 'owner_acting', variant: `move ${cn} without the action`, rowId: sr.id, column: cn, value: other });
    }
    // deleting a parent as the owner role: the foreign keys decide (restrict refuses, cascade removes the children, set null keeps them)
    const children = spec.tables.flatMap((t2) => t2.columns.filter((c) => c.type === 'ref' && c.ref.table === t.name)
      .map((c) => ({ table: t2.name, col: c.name, onDelete: c.ref.onDelete, ids: seed.rows.filter((r) => r.table === t2.name && r.values[c.name] === sr.id).map((r) => r.id) }))).filter((ch) => ch.ids.length);
    if (children.length) cells.push({ actor: 'member_a', table: t.name, op: 'owner_delete', rowId: sr.id, children, restricted: children.some((ch) => ch.onDelete === 'restrict') });
    // a row the owner role inserts without the action-only columns gets their defaults (the table's own default, not a client's value)
    const defaulted = t.columns.filter((c) => c.serverSet && c.serverSet.kind === 'action_only');
    if (defaulted.length && !children.length) cells.push({ actor: 'member_a', table: t.name, op: 'owner_defaults', rowId: sr.id, values: sr.values, createdAt: sr.createdAt, newId: newId(),
      expectDefaults: defaulted.map((c) => ({ name: c.name, equals: c.default === undefined ? null : c.default })) });
    // a second copy of an existing row (same unique key): the owner role must be refused by the key itself
    if ((t.unique || []).length) cells.push({ actor: 'member_a', table: t.name, op: 'owner_dup', rowId: sr.id, values: sr.values, createdAt: sr.createdAt, expected: oracle.ownerOk(t.name, { ...old, id: newId() }, null) });
  }
  return { actors, seed, cells, oracle };
}

module.exports = { actorsFor, buildPlan, passesWall, whoApplies, statesOf, WINDOW_SECONDS };
