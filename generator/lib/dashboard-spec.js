// The per-app dashboard spec: what THIS app's creator sees and can do on the
// platform dashboard, as an ordered list of sections made from a fixed set of
// widget types the platform renders. Produced at build time (or on first open
// for an older app) by one model call (scripts/dashboard-propose.js) or, when
// that fails, by fallbackSpec() from the schema alone; always passed through
// validateSpec() against the app's real tables and columns before it is
// stored or used. Numbers come from buildWidgetQuery(): a fixed set of
// aggregates and periods, identifiers only from the app's own catalog
// (lib/app-data.js quoteIdent), values bound as parameters, rows capped.
//
// Spec (version 1):
//   { version: 1, source: 'ai' | 'fallback', sections: Widget[] }
//   Widget = { id, type, title, table?, ... } where type is one of
//     stat      { table, agg: count|sum|avg, column?, period: today|7d|30d|all, filter?, unit }
//     trend     { table, agg: count|sum, column?, days: 7|14|30, filter?, unit }
//     list      { table, columns: [1..4], sort?: { column, dir: asc|desc }, filter?, limit: 5..20 }
//     breakdown { table, column, filter?, top: 3..8 }
//     people    { }                       activity per anonymous user
//     action    { table, column, columns: [0..3], filter?, limit: 5..20 }
//               a plain column update the owner may make: values only from the
//               column's fixed list (CHECK / enum) or yes/no
//   filter = { column, equals: string | number | boolean }
// Titles are plain Korean from the proposal (or built from the app's own
// nouns); every name must exist in the app and must not be a personal,
// secret or user-id column. `fields` ({ table: { column: Korean } }) names
// the columns; a title that still names a raw table/column is rewritten with
// those names or rebuilt (koreanTitle), and each section carries
// `columnLabels` for the columns it shows.
const { quoteIdent } = require('./app-data');

const SPEC_VERSION = 1;
const MAX_SECTIONS = 16;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
const TYPES = new Set(['stat', 'trend', 'list', 'breakdown', 'people', 'action']);
const AGGS = new Set(['count', 'sum', 'avg']);
const PERIODS = new Set(['today', '7d', '30d', 'all']);
const DAYS = new Set([7, 14, 30]);
const NUMERIC = new Set(['integer', 'number']);
const SHOWABLE = new Set(['text', 'integer', 'number', 'boolean', 'time', 'enum']);
const SEOUL = "'Asia/Seoul'";

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** A column usable in a widget: exists, not secret / personal / a user id. */
function plainColumn(table, name) {
  const col = table.columns.find((c) => c.name === name);
  if (!col || col.secret || col.masked || col.owner) return null;
  return col;
}

function checkFilter(table, raw, problems, where) {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw)) return problems.push(`${where}: filter is not an object`), undefined;
  const col = plainColumn(table, raw.column);
  if (!col || !['text', 'integer', 'number', 'boolean', 'enum'].includes(col.type)) return problems.push(`${where}: filter column`), undefined;
  const v = raw.equals;
  const ok =
    (col.type === 'boolean' && typeof v === 'boolean') ||
    (NUMERIC.has(col.type) && typeof v === 'number' && Number.isFinite(v)) ||
    ((col.type === 'text' || col.type === 'enum') && typeof v === 'string' && v.length <= 80 && (!col.allowed || col.allowed.includes(v)));
  if (!ok) return problems.push(`${where}: filter value`), undefined;
  return { column: col.name, equals: v };
}

/**
 * The spec, checked against the app's schema ({ tables: [{ key, pk, timeCol,
 * ruleChecked, columns }] } from app-data-admin `schema`). Anything that does
 * not fit is dropped with a reason in `problems`; the rest is kept in order.
 */
function validateSpec(raw, schema) {
  const problems = [];
  const sections = [];
  if (!isObj(raw) || !Array.isArray(raw.sections)) return { spec: null, problems: ['not a spec'] };
  const labels = cleanLabels(raw.labels, schema);
  const fields = cleanFields(raw.fields, schema);
  const ids = new Set();
  for (const [i, w] of raw.sections.slice(0, MAX_SECTIONS * 2).entries()) {
    const where = `section ${i + 1}`;
    if (!isObj(w) || !TYPES.has(w.type)) {
      problems.push(`${where}: unknown type`);
      continue;
    }
    const id = typeof w.id === 'string' && ID_RE.test(w.id) && !ids.has(w.id) ? w.id : `${w.type}-${i + 1}`;
    const title = cleanText(w.title, 40);
    if (!title) {
      problems.push(`${where}: no title`);
      continue;
    }
    // People are always on the dashboard (its fixed users card); a section would repeat it.
    if (w.type === 'people') {
      problems.push(`${where}: people is in the fixed frame`);
      continue;
    }
    const table = schema.tables.find((t) => t.key === w.table);
    if (!table) {
      problems.push(`${where}: unknown table`);
      continue;
    }
    const filter = checkFilter(table, w.filter, problems, where);
    if (filter === undefined) continue;
    const base = { id, type: w.type, title, table: table.key, ...(filter ? { filter } : {}) };
    let out = null;
    if (w.type === 'stat' || w.type === 'trend') {
      const agg = AGGS.has(w.agg) ? w.agg : null;
      if (!agg || (w.type === 'trend' && agg === 'avg')) {
        problems.push(`${where}: aggregate`);
        continue;
      }
      let column;
      if (agg !== 'count') {
        const col = plainColumn(table, w.column);
        if (!col || !NUMERIC.has(col.type)) {
          problems.push(`${where}: numeric column`);
          continue;
        }
        column = col.name;
      }
      const unit = cleanText(w.unit, 6);
      if (w.type === 'stat') {
        const period = PERIODS.has(w.period) ? w.period : 'all';
        if (period !== 'all' && !table.timeCol) {
          problems.push(`${where}: period without a time column`);
          continue;
        }
        out = { ...base, agg, ...(column ? { column } : {}), period, unit };
      } else {
        if (!table.timeCol) {
          problems.push(`${where}: trend without a time column`);
          continue;
        }
        out = { ...base, agg, ...(column ? { column } : {}), days: DAYS.has(w.days) ? w.days : 14, unit };
      }
    } else if (w.type === 'list' || w.type === 'action') {
      const columns = (Array.isArray(w.columns) ? w.columns : [])
        .map((n) => plainColumn(table, n))
        .filter((c) => c && SHOWABLE.has(c.type))
        .map((c) => c.name)
        .filter((n, j, a) => a.indexOf(n) === j)
        .slice(0, w.type === 'list' ? 4 : 3);
      const limit = Number.isInteger(w.limit) ? Math.min(20, Math.max(5, w.limit)) : 10;
      if (w.type === 'list') {
        if (columns.length === 0) {
          problems.push(`${where}: no columns`);
          continue;
        }
        let sort;
        if (isObj(w.sort)) {
          const col = plainColumn(table, w.sort.column);
          if (col && SHOWABLE.has(col.type)) sort = { column: col.name, dir: w.sort.dir === 'asc' ? 'asc' : 'desc' };
        }
        out = { ...base, columns, ...(sort ? { sort } : {}), limit };
      } else {
        const col = plainColumn(table, w.column);
        const choosable = col && col.editable && (col.type === 'boolean' || (Array.isArray(col.allowed) && col.allowed.length > 0));
        if (!choosable || !table.pk) {
          problems.push(`${where}: action column`);
          continue;
        }
        out = { ...base, column: col.name, columns: columns.filter((n) => n !== col.name), limit };
      }
    } else if (w.type === 'breakdown') {
      const col = plainColumn(table, w.column);
      if (!col || !['text', 'boolean', 'enum', 'integer'].includes(col.type)) {
        problems.push(`${where}: breakdown column`);
        continue;
      }
      out = { ...base, column: col.name, top: Number.isInteger(w.top) ? Math.min(8, Math.max(3, w.top)) : 6 };
    }
    // The creator reads Korean: a title naming a raw table/column ("item name별") is rewritten with the Korean names, or rebuilt.
    out.title = koreanTitle(out, table, schema, labels, fields);
    const used = [out.column, ...(out.columns || []), out.filter && out.filter.column, out.sort && out.sort.column].filter(Boolean);
    const columnLabels = {};
    for (const n of used) if (fieldLabel(table.key, n, fields)) columnLabels[n] = fieldLabel(table.key, n, fields);
    if (Object.keys(columnLabels).length) out.columnLabels = columnLabels;
    ids.add(id);
    sections.push(out);
    if (sections.length >= MAX_SECTIONS) break;
  }
  if (sections.length === 0) return { spec: null, problems: [...problems, 'no usable section'] };
  return { spec: { version: SPEC_VERSION, source: raw.source === 'ai' ? 'ai' : 'fallback', labels, fields, sections }, problems };
}

const HANGUL = /[가-힣]/;
const RAW_NAME = /[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]*/;

/** Plain Korean names for the app's kinds of data ({ tableKey: '주문' }), only for tables that exist. */
function cleanLabels(raw, schema) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const t of schema.tables) {
    const v = cleanText(raw[t.key], 20);
    if (v) out[t.key] = v;
  }
  return out;
}

/** Plain Korean names for the app's columns ({ tableKey: { column: '메뉴 이름' } }): existing, usable columns, Korean text only. */
function cleanFields(raw, schema) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const t of schema.tables) {
    if (!isObj(raw[t.key])) continue;
    for (const [name, label] of Object.entries(raw[t.key])) {
      const v = cleanText(label, 20);
      if (v && HANGUL.test(v) && !RAW_NAME.test(v) && plainColumn(t, name)) (out[t.key] ||= {})[name] = v;
    }
  }
  return out;
}

const fieldLabel = (tableKey, name, fields) => (fields[tableKey] && fields[tableKey][name]) || FIELDS[name] || null;
const nounLabel = (key, labels) => labels[key] || KINDS[key] || null;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The widget's title with every raw table/column name of the app ("item_name", "item name", "orders") replaced by its Korean
 * name; when one has no Korean name, or a snake_case word is left, a plain Korean title is built from the widget instead.
 */
function koreanTitle(w, table, schema, labels, fields) {
  const names = [
    ...table.columns.map((c) => ({ name: c.name, ko: fieldLabel(table.key, c.name, fields) })),
    ...schema.tables.map((t) => ({ name: t.key, ko: nounLabel(t.key, labels) })),
  ].sort((a, b) => b.name.length - a.name.length);
  let title = w.title;
  let unresolved = false;
  for (const n of names) {
    for (const form of new Set([n.name, n.name.replace(/_/g, ' ')])) {
      if (form.length < 2 || !/[A-Za-z]/.test(form)) continue;
      const re = new RegExp(`(^|[^A-Za-z0-9_])${escapeRe(form)}(?=$|[^A-Za-z0-9_])`, 'gi');
      if (!re.test(title)) continue;
      if (!n.ko) unresolved = true;
      else title = title.replace(re, (_m, pre) => `${pre}${n.ko}`);
    }
  }
  title = cleanText(title, 40);
  return unresolved || RAW_NAME.test(title) || !title ? neutralTitle(w, table, labels, fields) : title;
}

/** A plain Korean title from the widget's shape alone. */
function neutralTitle(w, table, labels, fields) {
  const noun = nounLabel(table.key, labels) || '항목';
  const col = w.column ? fieldLabel(table.key, w.column, fields) : null;
  const when = { today: '오늘', '7d': '최근 7일', '30d': '최근 30일', all: '전체' }[w.period] || '전체';
  switch (w.type) {
    case 'stat':
      return w.agg === 'count' ? `${when} ${noun} 수` : `${when} ${noun} ${col || '값'} ${w.agg === 'avg' ? '평균' : '합계'}`;
    case 'trend':
      return w.agg === 'count' ? `날마다 새 ${noun}` : `날마다 ${noun} ${col || '값'} 합계`;
    case 'breakdown':
      return col ? `${noun} ${col}별` : `${noun} 나눠 보기`;
    case 'action':
      return col ? `${noun} ${col} 바꾸기` : `${noun} 바꾸기`;
    default:
      return `${noun} 목록`;
  }
}

// ---------------------------------------------------------------- fallback

const KINDS = {
  orders: '주문', order_items: '주문 항목', menu: '메뉴', menus: '메뉴', menu_items: '메뉴', products: '상품', items: '항목', posts: '글',
  comments: '댓글', notices: '공지', messages: '메시지', reviews: '리뷰', profiles: '프로필', members: '회원', todos: '할 일', tasks: '할 일',
  notes: '메모', diaries: '일기', entries: '기록', logs: '기록', records: '기록', events: '일정', reservations: '예약', bookings: '예약',
  categories: '분류', carts: '장바구니', payments: '결제', stamps: '도장', points: '포인트', scores: '점수', games: '게임', habits: '습관',
  habit_logs: '습관 기록', workouts: '운동', meals: '식사', expenses: '지출', transactions: '거래', budgets: '예산', goals: '목표',
  photos: '사진', questions: '질문', answers: '답변', votes: '투표', rooms: '방', groups: '모임',
};
const FIELDS = {
  status: '상태', state: '상태', stage: '단계', step: '단계', phase: '단계', category: '분류', type: '종류', kind: '종류', price: '가격',
  amount: '금액', total: '합계', cost: '비용', fee: '요금', quantity: '수량', qty: '수량', score: '점수', points: '포인트', calories: '칼로리',
  minutes: '시간(분)', duration: '시간', distance: '거리', name: '이름', title: '제목', content: '내용', body: '내용', sold_out: '품절',
  is_available: '판매 중', available: '판매 중', hidden: '가림', is_public: '공개', done: '완료', completed: '완료', is_done: '완료', pinned: '고정',
};
let LABELS = {};
const kindWord = (key) => LABELS[key] ?? KINDS[key] ?? key.replace(/_/g, ' ');
const fieldWord = (name) => FIELDS[name] ?? name.replace(/_/g, ' ');
const STATUS_NAMES = /^(status|state|stage|step|phase|category|type|kind)$/;
const FLAG_NAMES = /^(sold_out|is_sold_out|available|is_available|hidden|is_hidden|is_public|published|is_published|done|is_done|completed|is_completed|pinned|is_pinned|active|is_active)$/;
const AMOUNT_NAMES = /^(price|amount|total|total_price|cost|fee|sales|revenue|quantity|qty|score|points|calories|distance|minutes|duration)$/;
const WON_NAMES = /^(price|amount|total|total_price|cost|fee|sales|revenue)$/;

function tableTraits(t) {
  const usable = t.columns.filter((c) => !c.secret && !c.masked && !c.owner);
  const status =
    usable.find((c) => STATUS_NAMES.test(c.name) && (['text', 'enum'].includes(c.type) || (c.allowed && c.allowed.length > 1))) ||
    usable.find((c) => c.allowed && c.allowed.length > 1);
  const amount = usable.find((c) => NUMERIC.has(c.type) && AMOUNT_NAMES.test(c.name));
  const flag = usable.find((c) => c.editable && c.type === 'boolean' && FLAG_NAMES.test(c.name));
  const action =
    t.pk && !t.ruleChecked ? (status && status.editable && status.allowed && status.allowed.length > 1 ? status : flag) || null : null;
  const shown = usable
    .filter((c) => ['text', 'integer', 'number', 'boolean', 'enum'].includes(c.type) && c.name !== t.pk && !c.rowRef)
    .slice(0, 3)
    .map((c) => c.name);
  const score = (status ? 3 : 0) + (amount ? 2 : 0) + (action ? 2 : 0) + (t.timeCol ? 1 : 0) + (KINDS[t.key] ? 1 : 0);
  return { t, noun: kindWord(t.key), status, amount, action, shown, score };
}

/**
 * A dashboard from the schema alone, most telling things first: headline
 * counts of the app's main kinds, amount sums, status breakdowns with the
 * items in the first status, owner actions, a trend, recent items, people.
 */
function fallbackSpec(schema, knownLabels = {}, knownFields = {}) {
  // Names: the ones a proposal gave before, else the built-in dictionary.
  const labels = {};
  for (const t of schema.tables) {
    const v = (isObj(knownLabels) && knownLabels[t.key]) || KINDS[t.key];
    if (v) labels[t.key] = v;
  }
  LABELS = labels;
  const ranked = schema.tables.map(tableTraits).sort((a, b) => b.score - a.score || a.t.key.localeCompare(b.t.key));
  const sections = [];
  const add = (w) => sections.length < MAX_SECTIONS && sections.push({ id: `${w.type}-${sections.length + 1}`, ...w });
  for (const r of ranked.slice(0, 4)) {
    add(
      r.t.timeCol
        ? { type: 'stat', title: `오늘 새 ${r.noun}`, table: r.t.key, agg: 'count', period: 'today', unit: '개' }
        : { type: 'stat', title: `전체 ${r.noun}`, table: r.t.key, agg: 'count', period: 'all', unit: '개' }
    );
  }
  for (const r of ranked.filter((x) => x.amount && x.t.timeCol).slice(0, 2)) {
    add({
      type: 'stat', title: fieldWord(r.amount.name) === '합계' ? `최근 7일 ${r.noun} 합계` : `최근 7일 ${r.noun} ${fieldWord(r.amount.name)} 합계`, table: r.t.key, agg: 'sum', column: r.amount.name, period: '7d',
      unit: WON_NAMES.test(r.amount.name) ? '원' : '',
    });
  }
  for (const r of ranked.filter((x) => x.status).slice(0, 2)) {
    add({ type: 'breakdown', title: `${r.noun} ${fieldWord(r.status.name)}별`, table: r.t.key, column: r.status.name, top: 6 });
    if (r.status.allowed && r.status.allowed.length > 1) {
      add({
        type: 'list', title: `‘${r.status.allowed[0]}’ ${fieldWord(r.status.name)}인 ${r.noun}`, table: r.t.key,
        columns: r.shown.length ? r.shown : [r.status.name], filter: { column: r.status.name, equals: r.status.allowed[0] }, limit: 10,
        ...(r.t.timeCol ? { sort: { column: r.t.timeCol, dir: 'asc' } } : {}),
      });
    }
  }
  for (const r of ranked.filter((x) => x.action).slice(0, 2)) {
    add({
      type: 'action', title: `${r.noun} ${fieldWord(r.action.name)} 바꾸기`, table: r.t.key, column: r.action.name,
      columns: r.shown.filter((n) => n !== r.action.name).slice(0, 2), limit: 10,
    });
  }
  const timed = ranked.find((x) => x.t.timeCol);
  if (timed) add({ type: 'trend', title: `날마다 새 ${timed.noun}`, table: timed.t.key, agg: 'count', days: 14, unit: '개' });
  const listed = new Set(sections.filter((w) => w.type === 'list').map((w) => w.table));
  for (const r of ranked.filter((x) => x.shown.length > 0 && !listed.has(x.t.key)).slice(0, 2)) {
    add({ type: 'list', title: `최근 ${r.noun}`, table: r.t.key, columns: r.shown, limit: 10, ...(r.t.timeCol ? { sort: { column: r.t.timeCol, dir: 'desc' } } : {}) });
  }
  // People are in the dashboard's fixed frame already (users card); not repeated here.
  // titles that still name a raw column (one without a Korean name) are rebuilt in validateSpec
  return validateSpec({ version: SPEC_VERSION, source: 'fallback', labels, fields: knownFields, sections }, schema).spec;
}

// ---------------------------------------------------------------- queries

/** WHERE fragment for a period on the table's time column (fixed SQL; the column name is quoted). */
function periodSql(period, timeCol) {
  const t = quoteIdent(timeCol);
  switch (period) {
    case 'today':
      return `${t} >= date_trunc('day', now() at time zone ${SEOUL}) at time zone ${SEOUL}`;
    case '7d':
      return `${t} >= now() - interval '7 days'`;
    case '30d':
      return `${t} >= now() - interval '30 days'`;
    default:
      return null;
  }
}

/**
 * The query for one validated widget on its validated table ({ name, key, pk,
 * timeCol }): SQL text built only from quoted catalog names and fixed
 * fragments, plus the bound parameters. `ownerCol` is used by none of them
 * (people is computed from the user overview).
 */
function buildWidgetQuery(w, table) {
  const from = `public.${quoteIdent(table.name)}`;
  const params = [];
  const where = [];
  if (w.filter) {
    params.push(w.filter.equals);
    where.push(`${quoteIdent(w.filter.column)} = $${params.length}`);
  }
  const whereSql = (extra = []) => {
    const all = [...where, ...extra].filter(Boolean);
    return all.length ? ` where ${all.join(' and ')}` : '';
  };
  const aggOf = () => {
    if (!AGGS.has(w.agg)) throw new Error('unknown aggregate');
    return w.agg === 'count' ? 'count(*)' : `${w.agg}(${quoteIdent(w.column)})`;
  };
  switch (w.type) {
    case 'stat':
      return { sql: `select ${aggOf()}::text as v from ${from}${whereSql([w.period !== 'all' ? periodSql(w.period, table.timeCol) : null])}`, params };
    case 'trend': {
      const t = quoteIdent(table.timeCol);
      const since = `${t} >= (date_trunc('day', now() at time zone ${SEOUL}) - interval '${w.days - 1} days') at time zone ${SEOUL}`;
      return {
        sql: `select to_char((${t} at time zone ${SEOUL})::date, 'YYYY-MM-DD') as d, ${aggOf()}::text as v from ${from}${whereSql([since])} group by 1 order by 1`,
        params,
      };
    }
    case 'breakdown':
      return {
        sql: `select ${quoteIdent(w.column)} as k, count(*)::int8 as n from ${from}${whereSql()} group by 1 order by 2 desc, 1 limit ${Number(w.top) + 1}`,
        params,
      };
    case 'list':
    case 'action': {
      const cols = w.type === 'action' ? [...w.columns, w.column] : w.columns;
      const select = [...new Set([...(table.pk ? [table.pk] : []), ...cols])].map(quoteIdent).join(', ');
      const order = w.sort
        ? `${quoteIdent(w.sort.column)} ${w.sort.dir === 'asc' ? 'asc' : 'desc'} nulls last`
        : table.timeCol
          ? `${quoteIdent(table.timeCol)} desc nulls last`
          : table.pk
            ? `${quoteIdent(table.pk)} desc`
            : null;
      return {
        sql: `select ${select} from ${from}${whereSql()}${order ? ` order by ${order}` : ''} limit ${Math.min(20, Number(w.limit) || 10)}`,
        params,
        countSql: `select count(*)::int8 as n from ${from}${whereSql()}`,
      };
    }
    default:
      return null;
  }
}

/** The model's instructions: propose a dashboard from the real schema. */
function proposalPrompt(schema, context) {
  const tables = schema.tables.map((t) => ({
    table: t.key,
    timeColumn: t.timeCol,
    columns: t.columns
      .filter((c) => !c.secret && !c.masked && !c.owner)
      .map((c) => ({ name: c.name, type: c.type, ...(c.allowed ? { values: c.allowed } : {}), ...(c.editable ? { editable: true } : {}) })),
    canChangeFromDashboard: !t.ruleChecked,
  }));
  return {
    system:
      'You design the management dashboard a non-developer app creator sees for ONE app they built. ' +
      'Answer with JSON only: {"labels":{...},"fields":{...},"sections":[...]}. labels: for EVERY table, a short plain Korean noun for one item of that kind as the app calls it (e.g. "orders" -> "주문", "workflows" -> "워크플로우"). ' +
      'fields: for every table, a short plain Korean name for each column you use in a section, as {"<table>":{"<column>":"<Korean>"}} (e.g. "order_items":{"item_name":"메뉴 이름","qty":"수량"}). ' +
      'sections: 4 to 12, most useful first, chosen for what THIS app is for ' +
      '(a cafe owner wants waiting orders and today\'s sales; a study app wants recent sessions; a game wants top scores). ' +
      'Section types (use only these fields): ' +
      'stat {id,type:"stat",title,table,agg:"count"|"sum"|"avg",column?(numeric, for sum/avg),period:"today"|"7d"|"30d"|"all",filter?,unit}; ' +
      'trend {id,type:"trend",title,table,agg:"count"|"sum",column?,days:7|14|30,filter?,unit}; ' +
      'list {id,type:"list",title,table,columns:[1-4 names],sort?:{column,dir:"asc"|"desc"},filter?,limit:5-20}; ' +
      'breakdown {id,type:"breakdown",title,table,column,filter?,top:3-8}; ' +
      'action {id,type:"action",title,table,column,columns:[0-3 names to identify the item],filter?,limit:5-20} - only for a column marked editable that has "values" or is boolean, and only when canChangeFromDashboard is true (e.g. move an order to the next status, mark a menu item sold out). ' +
      'filter is {column,equals} with equals one of the column\'s values. ' +
      'Use only tables and columns listed. Titles: short plain Korean (해요체 not needed, noun phrases), using the app\'s own words, e.g. "접수 대기 주문", "오늘 매출". ' +
      'A title never contains a table or column name as written in the schema (no English identifiers, no underscores): write "메뉴 이름별 주문 항목", never "item_name별" or "item name별". ' +
      'People and their activity are already shown elsewhere; do not add sections about users. ' +
      'If "previous" sections are given, keep the same id for any section you keep (the creator arranged them). ' +
      'unit: a short Korean counter like 건, 개, 원, 명, 점. ids: lowercase letters, digits and hyphens. No other text.',
    prompt: JSON.stringify({ app: context, tables }),
  };
}

module.exports = { SPEC_VERSION, MAX_SECTIONS, validateSpec, fallbackSpec, buildWidgetQuery, periodSql, proposalPrompt };
