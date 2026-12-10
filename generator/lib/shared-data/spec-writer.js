// Shared-data apps (several people see or act on the same data): a separate,
// small model call writes the app's DATA SPEC (docs/research/data-spec-design.md
// section A), and platform code checks it - validateSpec, the subset the
// generator accepts tonight (checkSubset), compile(target 'shared') - feeding
// every error back to the model, up to 2 retries. Nothing the model writes
// here reaches the database except through the compiler.
const { generateText, resolveModel, LlmConfigError } = require('../llm');
const { getModel } = require('../llm/catalog');
const { validateSpec } = require('../data-spec/validate');
const { compile, SpecError } = require('../data-spec/compile');
const { init: initActionValidator } = require('../data-spec/action-validator');

const MAX_RETRIES = 2;
const ALLOWED_TOP = ['specVersion', 'app', 'roles', 'join', 'login', 'tables', 'access', 'transitions', 'limits', 'derived', 'invariants'];
const OWNER_ROLE = 'owner';

// What model-written specs may use. Open: several roles (the owner seat, and roles the owner - or another role - hands out in the
// app, e.g. staff / admin / seller / moderator, optionally able to suspend members), join by "anyone" or by an invite code, groups
// (rows only the members of a group see), every which form, geo columns, server-set uid / copy / now / now_on_update, transitions
// made by people, per-person limits on creating rows, derived values (count / sum / avg / min / max, a refilling counter) and
// invariants (a count or sum of child rows that must stay within a column of the parent, checked by the database at commit).
// Closed, because a part of the path is not built (each would be refused later anyway, or would leave the app unable to use it):
//   join "approval"     the approver has no way to SEE who is waiting (the apps database has no "pending requests" RPC: needs a migration)
//   join "email_domain" proves something only with confirmed e-mail login, which is the platform's choice (design sheet), never the spec's
//   role grantedBy code  no RPC turns a code into a role (needs a migration); firstMember is the owner seat only (claimed with the owner code)
//   actions / action_only columns / transition "by"   built in the database, but the app's typed client has no call for them yet and
//                        the model would write SQL bodies: a separate, reviewed step
//   file columns, softDelete, automations, schedules, realtime, files, transition "set", limit "scope": not compiled at all
function checkSubset(spec) {
  const errors = [];
  const err = (path, message) => errors.push({ path, code: 'not_supported_yet', message });
  if (!spec || typeof spec !== 'object') return [{ path: '$', code: 'not_object', message: 'the spec must be a JSON object' }];
  for (const k of Object.keys(spec)) if (!ALLOWED_TOP.includes(k)) err(`$.${k}`, `"${k}" is not available: use only ${ALLOWED_TOP.join(', ')}`);
  if (!spec.join || !['anyone', 'invite_code'].includes(spec.join.method)) err('$.join', 'join must be {"method": "anyone"} or {"method": "invite_code"}');
  const roles = Array.isArray(spec.roles) ? spec.roles : [];
  roles.forEach((r, i) => {
    if (!r || typeof r !== 'object') return;
    const g = r.grantedBy && typeof r.grantedBy === 'object' ? r.grantedBy : {};
    if (r.name === OWNER_ROLE) {
      if (g.firstMember !== true || r.max !== 1) err(`$.roles[${i}]`, `the owner role must be {"name": "owner", "label": "...", "grantedBy": {"firstMember": true}, "max": 1} (the app's creator takes it with the owner code)`);
    } else if (g.firstMember !== undefined) err(`$.roles[${i}].grantedBy`, `only the "owner" role is the creator's seat ({"firstMember": true}); "${r.name}" must be {"role": "owner"} (or another role) - a person with that role hands it out in the app`);
    else if (g.code !== undefined) err(`$.roles[${i}].grantedBy`, `a role cannot be taken with a code yet: use {"role": "owner"} - the owner hands "${r.name}" out in the app`);
  });
  if (roles.length && !roles.some((r) => r && r.name === OWNER_ROLE)) err('$.roles', 'every other role is handed out by the owner (directly or through another role), so roles must include the owner');
  (Array.isArray(spec.tables) ? spec.tables : []).forEach((t, i) => {
    if (!t || typeof t !== 'object') return;
    if (t.softDelete !== undefined) err(`$.tables[${i}].softDelete`, 'softDelete is not available');
    (Array.isArray(t.columns) ? t.columns : []).forEach((c, ci) => {
      if (!c || typeof c !== 'object') return;
      if (c.type === 'file') err(`$.tables[${i}].columns[${ci}].type`, 'file columns are not available (store a link as text instead)');
      if (c.serverSet && !['uid', 'copy', 'now', 'now_on_update'].includes(c.serverSet.kind)) err(`$.tables[${i}].columns[${ci}].serverSet`, 'serverSet kind must be "uid", "copy", "now" or "now_on_update"');
    });
  });
  (Array.isArray(spec.limits) ? spec.limits : []).forEach((l, i) => {
    if (l && l.scope !== undefined) err(`$.limits[${i}].scope`, '"scope" is not available: a limit counts the rows one person created');
  });
  (Array.isArray(spec.transitions) ? spec.transitions : []).forEach((t, i) => {
    if (t && t.by !== undefined) err(`$.transitions[${i}].by`, 'transitions are made by people ("who"), not by actions');
    if (t && t.set !== undefined) err(`$.transitions[${i}].set`, '"set" is not available');
  });
  // A row that hangs under somebody's row (an item of an order) must be created only under a parent row the creator may use: otherwise any
  // member could add rows to another person's order (measured: a model-written cafe spec allowed it with which {"own": true} on the items).
  const tablesByName = new Map((Array.isArray(spec.tables) ? spec.tables : []).filter((t) => t && t.name).map((t) => [t.name, t]));
  const hasParent = (w, via) => !!w && typeof w === 'object' && ((w.parent !== undefined && w.via === via) || ['and'].some((k) => Array.isArray(w[k]) && w[k].some((x) => hasParent(x, via))));
  (Array.isArray(spec.access) ? spec.access : []).forEach((a, i) => {
    if (!a || a.who !== 'member' || !Array.isArray(a.can) || !a.can.includes('create')) return;
    const t = tablesByName.get(a.what);
    (t && Array.isArray(t.columns) ? t.columns : []).forEach((c) => {
      const parent = c && c.type === 'ref' && c.ref ? tablesByName.get(c.ref.table) : null;
      // a reply under another person's comment (a table pointing at itself) is a tree, not somebody else's container
      if (!parent || !parent.owner || parent === t || hasParent(a.which, c.name)) return;
      err(`$.access[${i}].which`, `members create ${a.what} rows that point at a ${parent.name} row (${c.name}): the line must say under WHICH ${parent.name} rows, e.g. {"and": [{"own": true}, {"parent": "${parent.name}", "via": "${c.name}", "which": {"own": true}}]} (only under their own ${parent.name}) - otherwise anyone could add rows to another person's ${parent.name}`);
    });
  });
  // Security review F3: an update line without "fields" lets members change every writable column, ref columns included - an item could be
  // moved under another person's order. Member update lines must list their fields, and never a ref column.
  (Array.isArray(spec.access) ? spec.access : []).forEach((a, i) => {
    if (!a || a.who !== 'member' || !Array.isArray(a.can) || !a.can.includes('update')) return;
    const t = tablesByName.get(a.what);
    const refs = (t && Array.isArray(t.columns) ? t.columns : []).filter((c) => c && c.type === 'ref').map((c) => c.name);
    if (!Array.isArray(a.fields)) err(`$.access[${i}].fields`, `a member update line must list the "fields" members may change${refs.length ? ` (never the link columns ${refs.join(', ')})` : ''}`);
    else a.fields.filter((f) => refs.includes(f)).forEach((f) => err(`$.access[${i}].fields`, `members may not change the link column "${f}" (it would move the row under another ${t.columns.find((c) => c.name === f).ref.table} row)`));
  });
  return errors;
}

// Soft check (never fails generation): a member line that creates/updates/deletes rows under a parent whose status moves (an enum with
// transitions) should say in WHICH parent states it applies - measured: a cafe spec let a customer add items to an order already 준비 중/완료.
// -> [{ path, code: 'parent_state_unchecked', message }]
function parentStateGaps(spec) {
  const out = [];
  if (!spec || !Array.isArray(spec.tables) || !Array.isArray(spec.access)) return out;
  const tablesByName = new Map(spec.tables.filter((t) => t && t.name).map((t) => [t.name, t]));
  const moving = new Map();   // parent table -> its transition-governed columns
  (Array.isArray(spec.transitions) ? spec.transitions : []).forEach((x) => {
    if (x && x.table && x.column) moving.set(x.table, [...new Set([...(moving.get(x.table) || []), x.column])]);
  });
  // does the which reach parent P via V with a condition on one of P's moving columns?
  const mentions = (w, col) => !!w && typeof w === 'object' && (w.field === col || w.fieldIn === col
    || ['and', 'or'].some((k) => Array.isArray(w[k]) && w[k].some((x) => mentions(x, col))));
  const checksState = (w, p, via, cols) => !!w && typeof w === 'object' && ((w.parent === p && w.via === via && cols.some((c) => mentions(w.which, c)))
    || ['and', 'or'].some((k) => Array.isArray(w[k]) && w[k].length > 0 && (k === 'and' ? w[k].some((x) => checksState(x, p, via, cols)) : w[k].every((x) => checksState(x, p, via, cols)))));
  spec.access.forEach((a, i) => {
    if (!a || a.who !== 'member' || !Array.isArray(a.can)) return;
    const writes = a.can.filter((c) => ['create', 'update', 'delete'].includes(c));
    const t = tablesByName.get(a.what);
    if (!writes.length || !t || !Array.isArray(t.columns)) return;
    t.columns.forEach((c) => {
      const p = c && c.type === 'ref' && c.ref ? c.ref.table : null;
      const cols = p && p !== t.name ? moving.get(p) : null;
      if (!cols || checksState(a.which, p, c.name, cols)) return;
      const pt = tablesByName.get(p);
      const sc = (pt.columns || []).find((x) => x && x.name === cols[0]) || {};
      const start = sc.default !== undefined ? sc.default : (sc.values || [])[0];
      out.push({ path: `$.access[${i}].which`, code: 'parent_state_unchecked',
        message: `members may ${writes.join('/')} ${a.what} rows of a ${p} row whatever its ${cols.join('/')} is (even after it moved on, e.g. to "${(sc.values || []).slice(-1)[0]}"). Put the state on the parent condition, e.g. {"parent": "${p}", "via": "${c.name}", "which": {"and": [{"own": true}, {"field": "${cols[0]}", "equals": ${JSON.stringify(start)}}]}} (use "fieldIn" for several states), keeping a separate read line without the state. If these rows really may be ${writes.join('/')}d in every state, name every value with "fieldIn".` });
    });
  });
  return out;
}

const SYSTEM = `You write the DATA SPEC of a mobile app whose users share data with each other (several accounts see or act on the same rows; the app's creator is its "owner"). The platform compiles your spec into database tables and access rules; the app's screens are written later, against the tables you define. Answer with ONE JSON object and nothing else (no markdown fence, no commentary).

GRAMMAR (anything not listed here is rejected; unknown keys are errors):
{
  "specVersion": 1,
  "app": "<given to you>",
  "roles": [                              // omit when nobody is special. Everyone who uses the app is a "member"; a role is extra power on top
    {"name": "owner", "label": "<Korean label, e.g. 사장님>", "grantedBy": {"firstMember": true}, "max": 1},   // the app's creator (takes it with a code from the platform). Required as soon as any role exists
    {"name": "<e.g. staff, admin, seller, moderator, teacher>", "label": "<Korean, e.g. 직원>", "grantedBy": {"role": "owner"}, "max": <optional cap>, "canSuspend": <optional true: may suspend ordinary members>}
  ],                                       // a role with grantedBy {"role": X} is handed out IN THE APP by a person holding X (e.g. the owner picks a member and makes them 직원)
  "join": {"method": "anyone"} | {"method": "invite_code"},   // invite_code: only people with a code the owner creates in the app may join (a class, a club, a team). Otherwise "anyone".
  "tables": [ {
     "name": "<snake_case, a-z0-9_, starts with a letter, max 31>",
     "label": "<Korean>",
     "public": "read",                   // optional: ONLY when signed-out visitors may read it (then add an access line who "anyone" can ["read"]); otherwise omit
     "owner": "<a user column with serverSet uid>",   // optional: the person a row belongs to (enables which {"own": true})
     "group": {"column": "<a ref column of this table to the group table, or \"id\" on the group table itself>", "membersTable": "<table listing who is in which group>", "memberColumn": "<its user column>", "groupColumn": "<its ref column to the group table>"},   // optional: enables which {"member": true} = rows of groups the caller belongs to
     "unique": [["col", ...]],            // optional
     "checks": [{"kind": "range", "column": "qty", "min": 1, "max": 20} | {"kind": "not_negative", "column": "price"} | {"kind": "compare", "left": "a", "op": "<=", "right": "b"} | {"kind": "required_if", "column": "c", "when": {"column": "status", "equals": "거절"}}],   // on an optional column a check means "if filled in, it must pass"
     "columns": [ {"name": "...", "label": "<Korean>", "type": "text|int|money|numeric|bool|date|timestamp|enum|user|ref|geo", "required": true|false,
                   "max": <text only, max length>, "values": [<enum only: the allowed Korean words>], "default": <a constant of the type>,
                   "ref": {"table": "<a table of this spec - may be the same table for a tree, e.g. a reply's parent comment; then not required>", "onDelete": "cascade|set_null|restrict"},   // ref only
                   "serverSet": {"kind": "uid"} | {"kind": "now"} | {"kind": "now_on_update"} | {"kind": "copy", "from": {"table": "<ref'd table>", "via": "<the ref column of THIS table>", "column": "<column there, same type>"}} } ]
                   // geo = a place (stored as <name>_lat and <name>_lng numbers). now = the server's time when the row is made; now_on_update = the time of the last change (both timestamp columns)
  } ],
  "access": [ {"who": "anyone" | "member" | {"role": "<a role>"}, "can": ["read"|"create"|"update"|"delete", ...], "what": "<table>",
               "which": {"all": true} | {"own": true} | {"member": true} | {"field": "<col>", "equals": <literal or "$me" for a user column>} | {"fieldIn": "<col>", "values": [...]} | {"participant": ["<user col>", "<user col>"]} | {"parent": "<table>", "via": "<ref column>", "which": <which of the parent>} | {"and": [<which>, ...]} | {"or": [<which>, ...]},
               "fields": ["<columns an update may change>"],   // optional, update lines only; columns with serverSet cannot be listed
               "text": "<the rule as one plain Korean sentence>", "source": "ai"} ],
               // participant: rows where the caller is one of the two people (a deal between buyer and seller, a 1:1 chat)
  "transitions": [ {"table": "<t>", "column": "<enum column>", "from": "<value>" | "*", "to": "<value>", "who": ["member" | {"role": "<a role>"}, ...]} ],
  "limits": [ {"table": "<a table with an owner column>", "op": "create", "who": "member" | {"role": "<a role>"}, "max": <n>, "per": "hour|day|week|month|ever"} ],   // how many rows ONE person may create per period (several per table allowed, e.g. 3 a day and 20 a month)
  "derived": [ {"name": "<snake_case, not a table name>", "kind": "count|sum|avg|min|max", "of": "<table>.<column or id>", "groupBy": "<column of that table, or day(<timestamp/date column or created_at>)>", "where": <optional which>, "visibleTo": ["member" | {"role": "<a role>"}, ...]} ],
               // a number the app shows without counting rows itself: likes per post (count of likes.id grouped by post_id), sales per day (sum of orders.total grouped by day(created_at)). Each person counts only the rows they may read.
  "invariants": [ {"name": "<snake_case, max 24>", "table": "<parent table>", "column": "<an int column of the parent: the cap>", "op": "<=", "of": {"table": "<child table>", "via": "<its ref column to the parent>", "count": true}} ]
               // a rule the database checks at commit: e.g. bookings of a class <= the class's seats. Also {"value": <number>} instead of "column", and "sum": "<number column>" instead of "count". Every column it reads must be required.
}

RULES
- Every table has "id" (uuid) and "created_at" automatically: never declare them.
- Nothing is readable or writable unless an access line says so. "anyone" may only read and needs the table to say "public": "read".
- "member" means every signed-in user of the app; {"own": true} needs the table's "owner" column.
- A row's owner column: type "user", "required": true, "serverSet": {"kind": "uid"} - the server fills it with the caller, the client never sends it.
- A price the customer must not choose: copy it from the source row with serverSet copy (e.g. unit_price copied from the menu row via menu_id).
- A status that moves (접수 -> 준비 중 -> 완료): an "enum" column, "required": true, with a "default" (every new row starts there), and one transition per allowed move with who may make it. A transition-governed column must NOT have serverSet. Whoever makes a move also needs an update access line on that row that may change the column (fields).
- A row that belongs under another person's row (an order's items) is created only under the member's OWN parent: which {"parent": "orders", "via": "order_id", "which": {"own": true}}. Otherwise anyone could add items to someone else's order.
- When that parent has a status that moves, a member's create/update/delete lines on the child rows must also say in WHICH parent states they apply - put the state INSIDE the parent condition: {"parent": "orders", "via": "order_id", "which": {"and": [{"own": true}, {"field": "status", "equals": "접수"}]}} (items can be added, changed or removed only while the order is still 접수; use {"fieldIn": "status", "values": [...]} for several states). Keep the member's READ line on the child rows separate and without the state, so finished orders still show their items. Otherwise a customer could add items to an order that is already being made or done.
- A member "update" line always lists "fields" (what they may change), and never a ref column.
- The creator/owner must be able to read what they manage: give {"role": "owner"} explicit lines.
- Staff-like roles (직원, 관리자, 판매자, 운영진, 선생님): define them with grantedBy {"role": "owner"} and give them their own access lines and transitions. Never make every member a seller/staff when the request says only some people are.
- Two people on one row (a buyer and a seller of a deal, the two sides of a chat): two user columns (the buyer with serverSet uid, the seller copied from the listing with serverSet copy or chosen by the buyer) and access lines with {"participant": ["buyer", "seller"]} so BOTH see it.
- A count or total the screens show (좋아요 수, 댓글 수, 오늘 매출): a derived value, never a number column the client keeps up to date.
- A capacity that must never be exceeded (정원, 재고): an invariant with op "<=" against the parent's number column; a per-person quota (하루 3번): a limit.
- A closed community (반, 동아리, 팀) where only invited people may join: join {"method": "invite_code"} (the owner makes the code in the app).
- Keep it as small as the request allows: only the tables the app really needs.
- The "text" of each access line and the labels are shown to the creator: plain Korean, no jargon.

EXAMPLE (a different app - a class booking app - to show the shapes; do not copy its tables):
{"specVersion":1,"app":"yoga","roles":[{"name":"owner","label":"원장님","grantedBy":{"firstMember":true},"max":1}],"join":{"method":"anyone"},
 "tables":[
  {"name":"classes","label":"수업","public":"read","checks":[{"kind":"not_negative","column":"seats"}],"columns":[
    {"name":"title","label":"수업 이름","type":"text","required":true,"max":80},
    {"name":"starts_at","label":"시작 시간","type":"timestamp","required":true},
    {"name":"seats","label":"정원","type":"int","required":true},
    {"name":"open","label":"신청 가능","type":"bool","default":true}]},
  {"name":"bookings","label":"예약","owner":"student","columns":[
    {"name":"student","label":"수강생","type":"user","required":true,"serverSet":{"kind":"uid"}},
    {"name":"class_id","label":"수업","type":"ref","required":true,"ref":{"table":"classes","onDelete":"cascade"}},
    {"name":"class_title","label":"수업 이름","type":"text","serverSet":{"kind":"copy","from":{"table":"classes","via":"class_id","column":"title"}}},
    {"name":"memo","label":"요청 사항","type":"text","max":200},
    {"name":"status","label":"상태","type":"enum","values":["신청","확정","거절","취소"],"default":"신청","required":true}]}],
 "access":[
  {"who":"anyone","can":["read"],"what":"classes","which":{"all":true},"text":"수업 목록은 누구나 본다","source":"ai"},
  {"who":{"role":"owner"},"can":["create","update","delete"],"what":"classes","which":{"all":true},"text":"수업은 원장님만 만들고 고친다","source":"ai"},
  {"who":"member","can":["create","read"],"what":"bookings","which":{"own":true},"text":"수강생은 예약을 넣고 자기 예약만 본다","source":"ai"},
  {"who":"member","can":["update"],"what":"bookings","which":{"own":true},"fields":["status"],"text":"수강생은 자기 예약을 취소할 수 있다","source":"ai"},
  {"who":{"role":"owner"},"can":["read","update"],"what":"bookings","which":{"all":true},"fields":["status"],"text":"원장님은 모든 예약을 보고 상태를 바꾼다","source":"ai"}],
 "transitions":[
  {"table":"bookings","column":"status","from":"신청","to":"확정","who":[{"role":"owner"}]},
  {"table":"bookings","column":"status","from":"신청","to":"거절","who":[{"role":"owner"}]},
  {"table":"bookings","column":"status","from":"신청","to":"취소","who":["member"]}]}
Note in the example: a member may update only "status" of their own booking, and the transitions allow a member only 신청 -> 취소; the owner's moves are listed separately.`;

function requestText({ description, userRequest }) {
  const turns = userRequest && Array.isArray(userRequest.turns) ? userRequest.turns : [];
  return `${turns.length ? `The creator's own words:\n${turns.map((t) => `- ${t}`).join('\n')}\n\n` : ''}What was decided for the build:\n${description}`;
}

function parseJson(text) {
  const t = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch {
    // the first complete object (the model sometimes adds a note, or a second object, after it): balanced braces outside strings
    const a = t.indexOf('{');
    if (a === -1) throw new Error('the answer is not JSON');
    let depth = 0;
    let inStr = false;
    for (let i = a; i < t.length; i++) {
      const ch = t[i];
      if (inStr) { if (ch === '\\') i++; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) return JSON.parse(t.slice(a, i + 1));
    }
    throw new Error('the answer is not JSON (an unfinished object)');
  }
}

const formatErrors = (errors) => errors.slice(0, 40).map((e) => `- ${e.path} [${e.code}] ${e.message || ''}`).join('\n');

/** All checks: subset, grammar, compile (shared target). -> { ok, errors, compiled } */
function checkSpec(spec, { prefix, projectId }) {
  const sub = checkSubset(spec);
  if (sub.length) return { ok: false, errors: sub };
  const v = validateSpec(spec);
  if (!v.ok) return { ok: false, errors: v.errors };
  try {
    return { ok: true, errors: [], compiled: compile(spec, { target: 'shared', prefix, projectId, apiRole: 'app_builder_member' }) };
  } catch (e) {
    if (e instanceof SpecError) return { ok: false, errors: e.errors };
    return { ok: false, errors: [{ path: '$', code: e.code || 'compile_failed', message: e.message }] };
  }
}

// The spec writer's model: APP_BUILDER_SPEC_MODEL when set, else the generation model the creator picked
// (APP_BUILDER_GENERATION_MODEL, validated by resolveModel). No silent default: neither set -> LlmConfigError naming them.
function specModel() {
  const id = process.env.APP_BUILDER_SPEC_MODEL && process.env.APP_BUILDER_SPEC_MODEL.trim();
  if (!id) {
    if (!(process.env.APP_BUILDER_GENERATION_MODEL || '').trim()) {
      throw new LlmConfigError('APP_BUILDER_GENERATION_MODEL is not set (and APP_BUILDER_SPEC_MODEL is not set): name the model that writes the data spec');
    }
    return resolveModel('generation');
  }
  const m = getModel(id);
  if (!m) throw new LlmConfigError(`APP_BUILDER_SPEC_MODEL "${id}" is not in the model catalogue`);
  return m;
}

/**
 * Writes and checks the spec. -> { spec, compiled, attempts } or throws with
 * the last errors (err.specErrors).
 */
async function writeSpec({ prefix, projectId, description, userRequest, log = () => {}, signal }) {
  await initActionValidator();
  const model = specModel();
  const base = `${requestText({ description, userRequest })}\n\nThe app id is "${prefix}" (use it as "app"). Write the data spec now.`;
  let prompt = base;
  let last = null;
  let accepted = null;   // the valid spec with the fewest parent-state warnings so far
  let softAsked = false;
  const done = (best) => {
    log(`  data spec accepted (attempt ${best.attempts}): ${best.spec.tables.length} table(s), ${best.spec.access.length} access line(s), ${(best.spec.transitions || []).length} transition(s)${best.gaps.length ? `; warning: ${best.gaps.length} child line(s) ignore the parent's state: ${best.gaps.map((g) => g.path).join(', ')}` : ''}`);
    return { spec: best.spec, compiled: best.compiled, attempts: best.attempts, warnings: best.gaps };
  };
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const { text } = await generateText({ model, role: 'generation', system: SYSTEM, prompt, effort: 'medium', maxOutputTokens: 16000, timeoutMs: 240_000, signal });
    let spec;
    try {
      spec = parseJson(text);
      spec.app = prefix;
    } catch (e) {
      last = { spec: null, errors: [{ path: '$', code: 'not_json', message: e.message }] };
      prompt = `${base}\n\nYour previous answer was not one JSON object. Answer with the JSON object only.`;
      if (accepted) return done(accepted);
      continue;
    }
    const r = checkSpec(spec, { prefix, projectId });
    if (r.ok) {
      const gaps = parentStateGaps(spec);
      // soft: ask once more when child rows ignore the parent's state; keep this spec if the answer is not better
      if (gaps.length && (!accepted || gaps.length < accepted.gaps.length)) accepted = { spec, compiled: r.compiled, attempts: attempt + 1, gaps };
      if (!gaps.length || attempt === MAX_RETRIES || softAsked) return done(gaps.length ? accepted : { spec, compiled: r.compiled, attempts: attempt + 1, gaps });
      softAsked = true;
      log(`  data spec attempt ${attempt + 1} accepted with ${gaps.length} warning(s); asking once more: ${gaps.map((g) => `${g.path} ${g.code}`).join('; ')}`);
      last = { spec, errors: gaps };
      prompt = `${base}\n\nYour previous spec:\n${JSON.stringify(spec)}\n\nIt is valid, but fix these points and answer with the whole corrected JSON object only:\n${formatErrors(gaps)}`;
      continue;
    }
    if (accepted) {
      // the re-ask for the soft warnings broke the spec: keep the valid one
      log(`  data spec attempt ${attempt + 1} rejected (${r.errors.length} error(s)); keeping attempt ${accepted.attempts}`);
      return done(accepted);
    }
    log(`  data spec attempt ${attempt + 1} rejected: ${r.errors.length} error(s): ${r.errors.slice(0, 3).map((e) => `${e.path} ${e.code}`).join('; ')}`);
    last = { spec, errors: r.errors };
    prompt = `${base}\n\nYour previous spec:\n${JSON.stringify(spec)}\n\nThe platform rejected it with these errors - fix every one and answer with the whole corrected JSON object only:\n${formatErrors(r.errors)}`;
  }
  // the failure detail the platform shows: the rule violations of the last attempt, in plain words (path, then the message)
  const errs = last ? last.errors : [];
  const plain = errs.slice(0, 6).map((x) => `${x.path}: ${x.message || x.code}`).join(' | ');
  const e = new Error(`the data spec was rejected ${MAX_RETRIES + 1} times${errs.length ? ` - ${errs.length} rule(s) still broken: ${plain}${errs.length > 6 ? ` (+${errs.length - 6} more)` : ''}` : ''}`);
  e.specErrors = last ? last.errors : [];
  e.lastSpec = last ? last.spec : null;
  throw e;
}

/** The plain "who can do what" lines for the screen-writing prompt and the creator. */
function ruleLines(spec) {
  const who = (w) => (w === 'anyone' ? '누구나(로그인 없이)' : w === 'member' ? '앱 사용자' : (spec.roles || []).find((r) => r.name === w.role)?.label || w.role);
  return [
    ...spec.access.map((a) => `- ${a.text} [${who(a.who)}: ${a.can.join('/')} ${a.what}${a.fields ? ` (fields: ${a.fields.join(', ')})` : ''}]`),
    ...(spec.transitions || []).map((t) => `- ${t.table}.${t.column}: ${t.from} -> ${t.to} (${t.who.map(who).join(', ')})`),
    ...(spec.limits || []).map((l) => `- limit: ${who(l.who)} may create at most ${l.max} ${l.table} row(s) per ${l.per} (more -> error 'limit_reached')`),
    ...(spec.invariants || []).map((v) => `- rule: for each ${v.table}, ${v.of.count ? 'the number' : `the sum of ${typeof v.of.sum === 'string' ? v.of.sum : v.of.sum.column}`} of its ${v.of.table} rows ${v.op} ${v.column !== undefined ? `its ${v.column}` : v.value} (a write that breaks it -> error 'invariant_violated')`),
    ...(spec.derived || []).map((d) => `- derived value derived.${d.name}.list() -> ${d.kind === 'time_refill' ? `[{ id, grp, val }] (${d.table}.${d.stored} refilled 1 every ${d.every} up to ${d.max})` : `[{ grp, val }] (${d.kind} of ${d.of} per ${d.groupBy}${d.where ? ', filtered' : ''})`}, visible to ${(d.visibleTo || ['member']).map(who).join(', ')}`),
  ];
}

module.exports = { writeSpec, checkSpec, checkSubset, parentStateGaps, ruleLines, OWNER_ROLE, resolveModel };
