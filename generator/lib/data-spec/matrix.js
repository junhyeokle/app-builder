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
const { whichEval } = require('./which');
const { physical } = require('./compile');

function actorsFor(spec) {
  const roles = (spec.roles || []).map((r) => r.name);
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

const passesWall = (actor) => !actor.anon && actor.token === 'this' && actor.member === 'active';

function whoApplies(who, actor) {
  if (who === 'nobody') return false;
  if (who === 'anyone') return actor.anon || passesWall(actor);
  if (!passesWall(actor)) return false;
  if (who === 'member') return true;
  return actor.roles.includes(who.role);
}

// ---- fixtures ---------------------------------------------------------------
const checksOf = (t, col) => (t.checks || []).filter((c) => c.column === col);
function validValue(t, c, ctx) {
  switch (c.type) {
    case 'text': return `seed ${c.name}`.slice(0, c.max || 2000);
    case 'int': case 'money': case 'numeric': {
      const r = checksOf(t, c.name).find((k) => k.kind === 'range');
      return r && r.min !== undefined ? r.min : 1;
    }
    case 'bool': return c.default === undefined ? false : c.default;
    case 'date': return '2026-01-01';
    case 'timestamp': return '2026-01-01T00:00:00.000Z';
    case 'enum': return c.values[(ctx.index || 0) % c.values.length];      // rotates, so seeded rows differ in state
    case 'user': return c.serverSet && c.serverSet.kind === 'uid' ? ctx.authorUid : (ctx.nextUid || ctx.authorUid);                         // a non-owner user column points at someone else
    case 'ref': return ctx.parentId(c.ref.table);
    default: throw new Error(`no fixture value for type ${c.type}`);
  }
}


// ---- candidates (S2) --------------------------------------------------------
const uniq = (a) => [...new Set(a)];
function rangeOf(t, name) { return checksOf(t, name).find((k) => k.kind === 'range'); }
function numberCandidates(t, name, current) {
  const r = rangeOf(t, name);
  const inR = (n) => (!r || ((r.min === undefined || n >= r.min) && (r.max === undefined || n <= r.max)));
  return uniq([r && r.min, r && r.max, 1, 2, 3, 5, 10, 100].filter((n) => n !== undefined && n !== null && n !== current && inR(n))).slice(0, 5);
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
    case 'text': return [cur === 'alt' ? 'alt2' : 'alt'].map((v) => v.slice(0, c.max || 2000));
    case 'int': case 'money': case 'numeric': return numberCandidates(t, c.name, cur);
    case 'bool': return [!cur];
    case 'date': return ['2026-02-02'];
    case 'timestamp': return ['2026-02-02T00:00:00.000Z'];
    case 'enum': return c.values.filter((v) => v !== cur);
    case 'user': return userCandidates(c, cur, actor, uidOf);
    case 'ref': return uniq(seed.rows.filter((r) => r.table === c.ref.table).map((r) => r.id)).filter((id) => id !== cur).slice(0, 4);
    default: return [];
  }
}
function createCandidates(t, c, base, authorId, seed, uidOf) {
  switch (c.type) {
    case 'enum': return c.values.filter((v) => v !== base);
    case 'user': return userCandidates(c, base, { id: authorId }, uidOf);
    case 'ref': return uniq(seed.rows.filter((r) => r.table === c.ref.table).map((r) => r.id)).filter((id) => id !== base).slice(0, 4);
    case 'int': case 'money': case 'numeric': return numberCandidates(t, c.name, base).slice(0, 2);
    default: return [];
  }
}

const STATES = 4;
// Seed rows: one row per table per non-anon actor, authored by that actor.
// ctx.uidOf(actorId) is supplied by the runner (real uuids).
function buildSeed(spec, actors, uidOf, newId) {
  const tables = new Map(spec.tables.map((t) => [t.name, t]));
  const rows = [];                         // { table, id, author(actorId), values }
  const byKey = new Map();                 // `${table}|${actorId}` -> row
  const order = [];
  const done = new Set();
  const visit = (t) => { if (done.has(t.name)) return; done.add(t.name); t.columns.filter((c) => c.type === 'ref').forEach((c) => visit(tables.get(c.ref.table))); order.push(t); };
  spec.tables.forEach(visit);
  for (const t of order) {
    const authors = actors.filter((x) => !x.anon);
    // one row per author per STATE: state k takes the k-th value of every enum column, so every enum value (and the rules that read
    // it: status transitions, "done" rows, ...) is exercised by every actor on rows they author (S2). At most STATES rows per author.
    const states = Math.min(STATES, Math.max(1, ...t.columns.filter((c) => c.type === 'enum').map((c) => c.values.length)));
    authors.forEach((actor, index) => {
      for (let k = 0; k < states; k++) {
        const ctx = { authorUid: uidOf(actor.id), nextUid: uidOf(authors[(index + 1) % authors.length].id), index: index + k, parentId: (pt) => byKey.get(`${pt}|${actor.id}`).id };
        const values = {};
        for (const c of t.columns) {
          if (c.type === 'geo') { values[`${c.name}_lat`] = 37.5; values[`${c.name}_lng`] = 127.0; continue; }
          values[c.name] = validValue(t, c, ctx);
        }
        const row = { table: t.name, id: newId(), author: actor.id, state: k, values: { ...values } };
        byKey.set(k === 0 ? `${t.name}|${actor.id}` : `${t.name}|${actor.id}|${k}`, row);
        rows.push(row);
      }
    });
  }
  return { rows, byKey, order: order.map((t) => t.name) };
}

// ---- oracle -----------------------------------------------------------------
function makeOracle(spec, seed, uidOf) {
  const tables = new Map(spec.tables.map((t) => [t.name, t]));
  const rowObj = (r) => ({ id: r.id, ...r.values });
  const index = new Map(seed.rows.map((r) => [`${r.table}|${r.id}`, rowObj(r)]));
  const lookup = (tn, id) => index.get(`${tn}|${id}`);
  const linesOf = (tn, cmd) => spec.access.filter((a) => a.what === tn && a.can.includes(cmd));
  const writableOf = (t) => t.columns.filter((c) => !c.serverSet).flatMap(physical);
  const fieldsOf = (t, line) => (line.fields ? line.fields.flatMap((f) => physical(t.columns.find((c) => c.name === f))) : writableOf(t));
  const evalLine = (line, actor, row) => whoApplies(line.who, actor)
    && whichEval(line.which, { tables, table: tables.get(line.what), row, uid: actor.anon ? null : uidOf(actor.id), lookup });
  const canRead = (tn, actor, row) => linesOf(tn, 'read').some((l) => evalLine(l, actor, row));
  return {
    rowObj,
    lookup,
    canRead,
    list: (tn, actor) => seed.rows.filter((r) => r.table === tn && canRead(tn, actor, rowObj(r))).length,
    canDelete: (tn, actor, row) => canRead(tn, actor, row) && linesOf(tn, 'delete').some((l) => evalLine(l, actor, row)),
    canUpdate: (tn, actor, row, column, newRow) => canRead(tn, actor, row)
      && linesOf(tn, 'update').some((l) => evalLine(l, actor, row) && fieldsOf(tables.get(tn), l).includes(column))
      && linesOf(tn, 'update').some((l) => evalLine(l, actor, newRow)),
    // an UPDATE that changes nothing: still needs the read rule, a rule on the old row and a rule on the new (identical) row
    canUpdateNoop: (tn, actor, row) => canRead(tn, actor, row) && linesOf(tn, 'update').some((l) => evalLine(l, actor, row)),
    canCreate: (tn, actor, newRow) => !actor.anon && linesOf(tn, 'create').some((l) => evalLine(l, actor, newRow)),
  };
}

// Plan: the list of cells to run. uidOf maps actor id -> uuid (assigned by the runner).
function buildPlan(spec, uidOf, newId) {
  const actors = actorsFor(spec);
  const seed = buildSeed(spec, actors, uidOf, newId);
  const oracle = makeOracle(spec, seed, uidOf);
  const tables = new Map(spec.tables.map((t) => [t.name, t]));
  const cells = [];
  const otherAuthor = (actor) => (actor.id === 'member_b' ? 'member_a' : 'member_b');
  for (const tn of seed.order) {
    const t = tables.get(tn);
    for (const actor of actors) {
      cells.push({ actor: actor.id, table: tn, op: 'list', expectedCount: oracle.list(tn, actor) });
      const variants = [];
      for (let k = 0; k < STATES; k++) {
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
        const noopCol = t.columns.find((c) => !c.serverSet && c.type !== 'geo');
        if (noopCol) cells.push({ actor: actor.id, table: tn, op: 'update', variant, noop: true, rowId: row.id, column: noopCol.name, value: old[noopCol.name], expected: oracle.canUpdateNoop(tn, actor, old) });
      }
      // create: server sets the author; refs point at the other member's parent rows
      const authorId = actor.anon ? 'member_a' : actor.id;
      const values = {};
      const ctx = { authorUid: uidOf(authorId), parentId: (pt) => seed.byKey.get(`${pt}|${otherAuthor({ id: authorId })}`).id };
      for (const c of t.columns) {
        if (c.serverSet) continue;
        if (c.type === 'geo') { values[`${c.name}_lat`] = 37.5; values[`${c.name}_lng`] = 127.0; continue; }
        values[c.name] = validValue(t, c, ctx);
      }
      const asRow = { ...values };
      t.columns.filter((c) => c.serverSet && c.serverSet.kind === 'uid').forEach((c) => { asRow[c.name] = uidOf(authorId); });
      cells.push({ actor: actor.id, table: tn, op: 'create', values, expected: oracle.canCreate(tn, actor, asRow) });
      // create variants (S2): one column at a time takes each candidate, so a rule that is wider than the spec on the WITH CHECK side is exercised
      for (const c of t.columns) {
        if (c.serverSet) continue;
        for (const value of createCandidates(t, c, values[c.name], authorId, seed, uidOf)) {
          const v2 = { ...values, [c.name]: value };
          const r2 = { ...asRow, [c.name]: value };
          cells.push({ actor: actor.id, table: tn, op: 'create', variant: `${c.name}=${String(value).slice(0, 8)}`, values: v2, expected: oracle.canCreate(tn, actor, r2) });
        }
      }
      // server-set columns supplied by the client: the platform overwrites them (the row is created as if the value was not there)
      for (const c of t.columns.filter((x) => x.serverSet && x.serverSet.kind === 'uid')) {
        const forged = { ...values, [c.name]: uidOf(otherAuthor({ id: authorId })) };
        cells.push({ actor: actor.id, table: tn, op: 'create', variant: `forged ${c.name}`, values: forged, expected: oracle.canCreate(tn, actor, asRow), expectColumn: { name: c.name, equals: uidOf(authorId) }, newId: newId() });
      }
      for (const c of t.columns.filter((x) => x.serverSet && ['now', 'now_on_update'].includes(x.serverSet.kind) && ['timestamp', 'date'].includes(x.type))) {
        const forged = { ...values, [c.name]: '2001-01-01T00:00:00.000Z' };
        cells.push({ actor: actor.id, table: tn, op: 'create', variant: `forged ${c.name}`, values: forged, expected: oracle.canCreate(tn, actor, asRow), expectColumn: { name: c.name, notContains: '2001-01-01' }, newId: newId() });
      }
    }
  }
  return { actors, seed, cells, oracle };
}

module.exports = { actorsFor, buildPlan, passesWall, whoApplies };
