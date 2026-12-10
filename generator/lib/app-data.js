// What an app's owner may see and change of the app's own data, for the
// platform dashboard (generator/scripts/app-data-admin.js runs it).
//
// The apps database connection is privileged (it bypasses RLS), so every rule
// that keeps one app's owner inside that app's data lives here, in plain
// functions the probe (scripts/app-data-admin-probe.js) tests:
//   - an app's tables are public.<slug with "_" for "-">__<name>. The list is
//     read from the catalog with the prefix as a bound parameter, then every
//     name is checked again here (exact prefix, plain identifier). A table
//     named by the caller is only ever looked up in that list - never used
//     as SQL by itself.
//   - identifiers are quoted by quoteIdent, which refuses anything that is
//     not a plain lower-case identifier (so a quote can never appear).
//   - values are always bound parameters.
//   - personal data: user ids leave as "사용자 N" labels; values of contact
//     columns (phone, e-mail, address) and e-mail / phone-number shapes in any
//     text are masked; nothing is read from auth.users.
const { assertValidSlug } = require('./slug');

const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;
const MAX_TABLES = 60;
const MAX_PAGE_SIZE = 50;
const MAX_TEXT_OUT = 300;
const MAX_TEXT_IN = 2000;

class AppDataError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function tablePrefix(slug) {
  assertValidSlug(slug);
  return `${slug.replace(/-/g, '_')}__`;
}

function quoteIdent(name) {
  if (typeof name !== 'string' || !IDENT.test(name)) throw new AppDataError('bad_identifier', 'not a plain identifier');
  return `"${name}"`;
}

/**
 * The catalog names that really belong to this app: exact prefix, a plain
 * identifier, a non-empty rest. Anything else is dropped (and never reaches SQL).
 */
function appTablesOf(slug, catalogNames) {
  const prefix = tablePrefix(slug);
  const out = [];
  for (const name of catalogNames) {
    if (typeof name !== 'string' || !IDENT.test(name) || !name.startsWith(prefix)) continue;
    const key = name.slice(prefix.length);
    if (!key || !/^[a-z0-9_]+$/.test(key)) continue;
    out.push({ name, key });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key)).slice(0, MAX_TABLES);
}

/** The table a caller asked for, by its key, only from the app's own list. */
function resolveTable(tables, key) {
  if (typeof key !== 'string' || !/^[a-z0-9_]{1,62}$/.test(key)) throw new AppDataError('no_table', 'unknown table');
  const hit = tables.find((t) => t.key === key);
  if (!hit) throw new AppDataError('no_table', 'unknown table');
  return hit;
}

// ---------------------------------------------------------------- masking

// Column names are split on "_" for short words (so "cell" does not match
// "cancelled", "pin" not "shipping"); long words match anywhere.
const PERSONAL_PARTS = new Set(['tel', 'cell', 'zip', 'addr', 'lat', 'lng', 'lon', 'geo', 'gps', 'sns', 'ssn', 'dob', 'nickname', 'nick', 'username']);
const PERSONAL_WORDS = /(phone|mobile|email|e_mail|contact|address|postal|postcode|birth|resident|passport|card_number|account_number|location|latitude|longitude|coord|kakao|instagram|facebook|twitter|tiktok|line_id|wechat|telegram|whatsapp|real_name|full_name|first_name|last_name|display_name|nickname|user_name|customer_name|member_name|author_name|sender_name|receiver_name|recipient_name)/;
// A plain "name" is a person's name in tables about people (a menu's "name" is not).
const PEOPLE_TABLES = /(^|_)(profiles?|users?|members?|customers?|contacts?|friends?|students?|players?|employees?|staff|guests?|patients?|clients?|attendees?|participants?|people|persons?|accounts?)$/;
// Never shown at all, not even masked.
const SECRET_PARTS = new Set(['token', 'tokens', 'secret', 'password', 'passwd', 'pwd', 'salt', 'otp', 'pin', 'hash', 'cookie', 'session', 'fcm', 'apns', 'credential', 'credentials']);
const SECRET_WORDS = /(api_?key|access_?key|private_?key|secret|password|auth_?code|verification_?code|refresh)/;

function nameParts(name) {
  return String(name).toLowerCase().split('_').filter(Boolean);
}

function isSecretColumn(name) {
  return nameParts(name).some((p) => SECRET_PARTS.has(p)) || SECRET_WORDS.test(String(name).toLowerCase());
}

function isContactColumn(name, tableKey = '') {
  const n = String(name).toLowerCase();
  if (nameParts(n).some((p) => PERSONAL_PARTS.has(p)) || PERSONAL_WORDS.test(n)) return true;
  return n === 'name' && PEOPLE_TABLES.test(String(tableKey).toLowerCase());
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// International (+CC ...) and Korean (0x(x)-xxx(x)-xxxx, with or without separators) numbers.
const PHONE = /\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,3}|(?<!\d)0\d{1,2}[\s.-]?\d{3,4}[\s.-]?\d{4}(?!\d)/g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function maskWhole(text) {
  const s = String(text);
  if (s.length <= 2) return '••';
  return `${s[0]}${'•'.repeat(Math.min(6, s.length - 2))}${s.slice(-1)}`;
}

// A phone number keeps its first 3 and last 2 digits: 010-1234-5678 -> 010-••••-••78.
function maskPhone(m) {
  const total = (m.match(/\d/g) || []).length;
  let seen = 0;
  return m.replace(/\d/g, (d) => {
    seen++;
    return seen <= 3 || seen > total - 2 ? d : '•';
  });
}

/** Unicode-normalised first (full-width ＠ and digits become plain), then e-mails and phone numbers masked. */
function maskInline(text) {
  return String(text).normalize('NFKC').replace(EMAIL, (m) => `${m[0]}•••@•••`).replace(PHONE, maskPhone);
}

/**
 * How ids are shown: a user id of this app becomes its "사용자 N" label; any
 * other uuid a short neutral token, keyed per app with a server-side secret,
 * so it cannot be turned back into the id or matched across apps.
 */
function idScrubber({ labels, slug, secret }) {
  const crypto = require('crypto');
  const token = (u) => `#${crypto.createHmac('sha256', String(secret)).update(`${slug}:${u.toLowerCase()}`).digest('hex').slice(0, 6)}`;
  const label = (u) => labels.get(u.toLowerCase()) ?? null;
  return {
    label,
    owner: (u) => label(u) ?? '다른 사용자',
    token,
    scrub: (text) => text.replace(UUID, (u) => label(u) ?? token(u)),
  };
}

// ---------------------------------------------------------------- columns

const TEXT_TYPES = new Set(['text', 'character varying', 'character', 'citext']);
const INT_TYPES = new Set(['integer', 'smallint', 'bigint']);
const NUM_TYPES = new Set(['numeric', 'real', 'double precision']);
const TIME_TYPES = /^(timestamp|date|time)/;

function baseType(type) {
  return String(type).replace(/\(.*\)$/, '').trim();
}

function columnKind(type) {
  const t = baseType(type);
  if (TEXT_TYPES.has(t)) return 'text';
  if (INT_TYPES.has(t)) return 'integer';
  if (NUM_TYPES.has(t)) return 'number';
  if (t === 'boolean') return 'boolean';
  if (TIME_TYPES.test(t)) return 'time';
  if (t === 'uuid') return 'uuid';
  if (t === 'json' || t === 'jsonb') return 'json';
  if (t === 'bytea') return 'binary';
  if (t.endsWith('[]')) return 'list';
  return 'other';
}

const LOCKED_NAMES = new Set(['id', 'user_id', 'created_at', 'updated_at', 'inserted_at', 'deleted_at']);

/**
 * Column descriptions for the dashboard: what it is, whether it is masked,
 * and whether the owner may edit it (plain text / number / yes-no only; never
 * the key, owner columns, times, or masked columns).
 */
function describeColumns(cols, { pk, ownerColumns, refColumns = new Set(), tableKey = '', allowed = new Map() }) {
  return cols.map((c) => {
    // A column with a fixed list of values (an enum type, or a CHECK ... IN (...)): only those values.
    const values = allowed.get(c.name) ?? null;
    const kind = values && columnKind(c.type) === 'other' ? 'enum' : columnKind(c.type);
    const secret = isSecretColumn(c.name);
    const masked = !secret && isContactColumn(c.name, tableKey);
    const owner = ownerColumns.has(c.name);
    // The row's own key or a reference to another row of this app: shown as is (unless it is a user id).
    const rowRef = !owner && kind === 'uuid' && (c.name === pk || refColumns.has(c.name));
    const editable =
      ['text', 'integer', 'number', 'boolean', 'enum'].includes(kind) && !secret && !masked && !owner && c.name !== pk && !LOCKED_NAMES.has(c.name);
    return { name: c.name, type: kind, masked, secret, owner, rowRef, editable, nullable: !!c.nullable, ...(values ? { allowed: values } : {}) };
  });
}

/** One value as the browser may see it (`ids` from idScrubber). */
function outValue(value, col, ids) {
  if (value === null || value === undefined) return null;
  if (col.secret) return '(보이지 않아요)';
  if (col.owner) return ids.owner(String(value));
  if (col.type === 'binary') return '(파일 데이터)';
  let text = value instanceof Date ? value.toISOString() : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (col.masked) return maskWhole(ids.scrub(text));
  if (value instanceof Date) return text;
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (col.rowRef) return ids.label(text) ?? text;
  text = ids.scrub(text);
  text = maskInline(text);
  return text.length > MAX_TEXT_OUT ? { text: text.slice(0, MAX_TEXT_OUT), truncated: true } : text;
}

/**
 * Whether the owner may change this column of this row: an editable column
 * whose value is shown exactly as stored (not shortened, masked or with ids
 * replaced). Decided from the stored value alone, never from a guess.
 */
function editableAsShown(col, raw, ids) {
  if (!col || !col.editable) return false;
  if (raw === null || raw === undefined || col.type !== 'text') return true;
  return outValue(raw, col, ids) === raw;
}

// ---------------------------------------------------------------- edits

/**
 * Check an edit of one row: the column must exist and be editable, and the
 * value must fit it. Returns the value to bind (numbers as text, so the
 * database does the exact conversion and range check).
 */
function checkEditValue(col, value) {
  if (!col || !col.editable) throw new AppDataError('not_editable', 'column cannot be edited');
  // A fixed list of values: one of them, never free text.
  if (Array.isArray(col.allowed) && !col.allowed.includes(value)) throw new AppDataError('bad_value', 'not an allowed value');
  switch (col.type) {
    case 'enum':
      return value;
    case 'text':
      if (typeof value !== 'string' || value.length > MAX_TEXT_IN || value.includes('\u0000')) throw new AppDataError('bad_value', 'text');
      return value;
    case 'integer':
      if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
      if (typeof value === 'string' && /^-?\d{1,18}$/.test(value)) return value;
      throw new AppDataError('bad_value', 'integer');
    case 'number':
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
      if (typeof value === 'string' && /^-?\d{1,15}(\.\d{1,10})?$/.test(value)) return value;
      throw new AppDataError('bad_value', 'number');
    case 'boolean':
      if (typeof value !== 'boolean') throw new AppDataError('bad_value', 'boolean');
      return value;
    default:
      throw new AppDataError('not_editable', 'column cannot be edited');
  }
}

/**
 * The values a CHECK constraint allows for one column, when it is the plain
 * "column IN ('a', 'b')" shape Postgres prints as "= ANY (ARRAY['a'::text, ...])".
 * Anything else (ranges, expressions) gives null: no fixed list.
 */
function allowedFromCheck(def, column) {
  if (typeof def !== 'string' || def.length > 2000) return null;
  const m = /^CHECK \(\(?\(?([a-z_][a-z0-9_]*)\)?(?:::text)? = ANY \(\(?ARRAY\[((?:[^\]']|'(?:[^']|'')*')*)\]\)?(?:::text\[\])?\)\)\)?$/s.exec(def.trim());
  if (!m || m[1] !== column) return null;
  const values = [];
  const re = /'((?:[^']|'')*)'::[a-z ]+(?:,\s*|$)/g;
  let last = 0;
  let hit;
  while ((hit = re.exec(m[2])) !== null) {
    if (hit.index !== last) return null;
    values.push(hit[1].replace(/''/g, "'"));
    last = re.lastIndex;
  }
  if (last !== m[2].length || values.length === 0 || values.length > 20 || values.some((v) => v.length > 40)) return null;
  return values;
}

/** A row key from the caller, checked against the key column's kind. */
function checkRowId(pkCol, id) {
  if (!pkCol) throw new AppDataError('no_key', 'table has no single-column key');
  const s = typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : id;
  if (typeof s !== 'string' || !s || s.length > 200 || s.includes('\u0000')) throw new AppDataError('bad_id', 'bad row id');
  if (pkCol.type === 'uuid' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) throw new AppDataError('bad_id', 'bad row id');
  if (pkCol.type === 'integer' && !/^-?\d{1,18}$/.test(s)) throw new AppDataError('bad_id', 'bad row id');
  return s;
}

/**
 * UPDATE for one row: only the given (already checked) columns, each guarded
 * by its expected old value, so a row changed in between is not overwritten.
 */
function buildUpdate(table, pk, changes) {
  const params = [];
  const sets = [];
  const guards = [];
  for (const { column, value, expect } of changes) {
    params.push(value);
    sets.push(`${quoteIdent(column)} = $${params.length}`);
    params.push(expect);
    guards.push(`${quoteIdent(column)} is not distinct from $${params.length}`);
  }
  params.push(null); // row id, filled by the caller
  const idParam = params.length;
  const sql =
    `update public.${quoteIdent(table)} set ${sets.join(', ')} ` +
    `where ${quoteIdent(pk)} = $${idParam}${guards.length ? ` and ${guards.join(' and ')}` : ''} returning ${quoteIdent(pk)}`;
  return { sql, params, idIndex: idParam - 1 };
}

function buildDelete(table, pk) {
  return `delete from public.${quoteIdent(table)} where ${quoteIdent(pk)} = $1 returning ${quoteIdent(pk)}`;
}

module.exports = {
  AppDataError,
  MAX_PAGE_SIZE,
  tablePrefix,
  quoteIdent,
  appTablesOf,
  resolveTable,
  isContactColumn,
  isSecretColumn,
  idScrubber,
  editableAsShown,
  maskWhole,
  maskInline,
  columnKind,
  describeColumns,
  allowedFromCheck,
  outValue,
  checkEditValue,
  checkRowId,
  buildUpdate,
  buildDelete,
};
