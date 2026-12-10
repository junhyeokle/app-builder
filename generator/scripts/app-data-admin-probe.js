// Probe for lib/app-data.js and scripts/app-data-admin.js (the dashboard's
// access to an app's data). Unit checks always run. With
// APP_DATA_PROBE_DB_URL set to a THROWAWAY Postgres (never the real apps
// database: this creates and drops tables), it also runs the CLI end to end
// against two fake apps and checks that one cannot reach the other.
//   node scripts/app-data-admin-probe.js
//   APP_DATA_PROBE_DB_URL=postgres://postgres:pw@127.0.0.1:PORT/postgres node scripts/app-data-admin-probe.js
const assert = require('assert');
const path = require('path');
const { execFileSync } = require('child_process');
const A = require('../lib/app-data');
const D = require('../lib/dashboard-spec');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof A.AppDataError && e.code === code);

// ---------------------------------------------------------------- unit

check('prefix comes from a valid slug only', () => {
  assert.strictEqual(A.tablePrefix('proj-ab12'), 'proj_ab12__');
  for (const bad of ['proj_ab', 'proj--a', '-proj', 'proj-', 'a"b', "a'b", 'a;drop table x', '../x', 'PROJ', 'a b', 'proj-x\n', 'x'.repeat(41)]) {
    assert.throws(() => A.tablePrefix(bad), /Invalid project slug/, bad);
  }
});

check('quoteIdent refuses anything but a plain identifier', () => {
  assert.strictEqual(A.quoteIdent('proj_a__orders'), '"proj_a__orders"');
  for (const bad of ['a"b', 'a"; drop table x; --', 'A', 'a b', '', '1abc', 'a-b', 'x'.repeat(64), 'tbl\u0000', null, 5]) {
    throwsCode(() => A.quoteIdent(bad), 'bad_identifier');
  }
});

check("appTablesOf keeps only this app's tables", () => {
  const names = [
    'proj_a__orders',
    'proj_a__menu_items',
    'proj_ab__orders', // proj-ab: another app
    'proj_a_b__x', // proj-a-b: another app
    'proj_a__', // empty rest
    'proj_a__Bad', // not lower case
    'proj_a__x"y', // quote
    'proj_a__x; drop',
    'other__orders',
    'app_builder_devices',
  ];
  assert.deepStrictEqual(
    A.appTablesOf('proj-a', names).map((t) => t.key),
    ['menu_items', 'orders']
  );
  assert.deepStrictEqual(A.appTablesOf('proj-a-b', names).map((t) => t.key), ['x']);
});

check('resolveTable only finds keys in the list', () => {
  const tables = A.appTablesOf('proj-a', ['proj_a__orders']);
  assert.strictEqual(A.resolveTable(tables, 'orders').name, 'proj_a__orders');
  for (const bad of ['menu', 'proj_a__orders', '../orders', 'orders"', 'orders; drop table x', 'ORDERS', '', null, '__orders', 'orders\n']) {
    throwsCode(() => A.resolveTable(tables, bad), 'no_table');
  }
});

check('masking: contact columns and inline e-mail / phone', () => {
  assert.ok(A.isContactColumn('phone') && A.isContactColumn('customer_email') && A.isContactColumn('address') && A.isContactColumn('mobile_no'));
  assert.ok(!A.isContactColumn('name', 'menu') && !A.isContactColumn('title') && !A.isContactColumn('price'));
  assert.ok(!A.isContactColumn('cancelled') && !A.isContactColumn('hotel_name') && !A.isContactColumn('shipping_fee'));
  const masked = A.maskWhole('010-1234-5678');
  assert.ok(!masked.includes('1234') && !masked.includes('5678'), masked);
  assert.strictEqual(A.maskInline('연락 010-1234-5678 주세요'), '연락 010-••••-••78 주세요');
  assert.strictEqual(A.maskInline('메일 kim.minji@example.com 로'), '메일 k•••@••• 로');
  assert.strictEqual(A.maskInline('아메리카노 2잔 4500원'), '아메리카노 2잔 4500원');
  const col = { name: 'note', type: 'text', masked: false, owner: false };
  const noIds = A.idScrubber({ labels: new Map(), slug: 'proj-a', secret: 's' });
  assert.strictEqual(A.outValue('call 01012345678', col, noIds), 'call 010••••••78');
  assert.strictEqual(A.outValue('x', { ...col, name: 'email', masked: true }, noIds), '••');
  assert.strictEqual(A.outValue(1012345678, { ...col, name: 'phone', type: 'integer', masked: true }, noIds), '1••••••8');
  const long = A.outValue('가'.repeat(500), col, noIds);
  assert.ok(long.truncated && long.text.length === 300);
});

check('F2: international phones, full-width e-mail, more personal and secret column names', () => {
  for (const [input, leaked] of [
    ['+82 10-1234-5678', '1234-56'],
    ['+82-10-1234-5678', '1234-56'],
    ['+1 (555) 123-4567', '123-45'],
    ['+44 20 7946 0958', '7946 09'],
    ['one＠example.com', 'example'],
    ['ＯＮＥ@ＥＸＡＭＰＬＥ.ＣＯＭ', 'EXAMPLE'],
    ['０１０-１２３４-５６７８', '1234'],
    ['01012345678', '123456'],
  ]) {
    const out = A.maskInline(input);
    assert.ok(!out.includes(leaked), `${input} -> ${out}`);
  }
  for (const name of ['nickname', 'location', 'lat', 'lng', 'latitude', 'longitude', 'home_address', 'kakao_id', 'instagram', 'birth_date', 'birthday', 'full_name', 'zip', 'tel', 'user_name']) {
    assert.ok(A.isContactColumn(name), name);
  }
  assert.ok(A.isContactColumn('name', 'profiles') && A.isContactColumn('name', 'customers') && !A.isContactColumn('name', 'menu_items'));
  for (const name of ['device_token', 'push_token', 'fcm_token', 'password', 'password_hash', 'api_key', 'secret', 'refresh_token', 'pin', 'session_id', 'otp_code']) {
    assert.ok(A.isSecretColumn(name), name);
  }
  for (const name of ['pinned', 'shipping', 'title', 'session_count_x'].slice(0, 3)) assert.ok(!A.isSecretColumn(name), name);
  const cols = A.describeColumns([{ name: 'push_token', type: 'text' }, { name: 'nickname', type: 'text' }], { pk: null, ownerColumns: new Set() });
  assert.deepStrictEqual(cols.map((c) => [c.secret, c.masked, c.editable]), [[true, false, false], [false, true, false]]);
  assert.strictEqual(A.outValue('ExponentPushToken[abc]', cols[0], A.idScrubber({ labels: new Map(), slug: 'proj-a', secret: 's' })), '(보이지 않아요)');
});

check('F1: user ids never leave raw - labels for known users, neutral tokens otherwise', () => {
  const U1 = '11111111-1111-1111-1111-111111111111';
  const STRANGER = '99999999-9999-9999-9999-999999999999';
  const ids = A.idScrubber({ labels: new Map([[U1, '사용자 1']]), slug: 'proj-a', secret: 'k' });
  const other = A.idScrubber({ labels: new Map(), slug: 'proj-b', secret: 'k' });
  const text = { name: 'receiver_id', type: 'uuid', masked: false, owner: false, rowRef: false };
  assert.strictEqual(A.outValue(U1, text, ids), '사용자 1');
  const tok = A.outValue(STRANGER, text, ids);
  assert.match(tok, /^#[0-9a-f]{6}$/);
  assert.notStrictEqual(tok, A.outValue(STRANGER, text, other), 'tokens differ across apps');
  const list = A.outValue([U1, STRANGER], { ...text, name: 'friend_ids', type: 'list' }, ids);
  assert.ok(list.includes('사용자 1') && !list.includes('1111-1111') && !list.includes('9999-9999'), list);
  const json = A.outValue({ to: U1, cc: [STRANGER.toUpperCase()] }, { ...text, name: 'meta', type: 'json' }, ids);
  assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}/i.test(json) && json.includes('사용자 1'), json);
  // The row's own key / a same-app reference stays as is, unless it is a user id.
  const ref = { ...text, name: 'post_id', rowRef: true };
  assert.strictEqual(A.outValue(STRANGER, ref, ids), STRANGER);
  assert.strictEqual(A.outValue(U1, ref, ids), '사용자 1');
  const cols = A.describeColumns(
    [{ name: 'id', type: 'uuid' }, { name: 'post_id', type: 'uuid' }, { name: 'receiver_id', type: 'uuid' }],
    { pk: 'id', ownerColumns: new Set(), refColumns: new Set(['post_id']) }
  );
  assert.deepStrictEqual(cols.map((c) => c.rowRef), [true, true, false]);
});

check('F3: editableAsShown is decided from the stored value only', () => {
  const ids = A.idScrubber({ labels: new Map(), slug: 'proj-a', secret: 'k' });
  const note = { name: 'note', type: 'text', editable: true, masked: false, owner: false };
  assert.ok(A.editableAsShown(note, 'plain text', ids));
  assert.ok(!A.editableAsShown(note, 'call 010-1234-5678', ids));
  assert.ok(!A.editableAsShown(note, 'x'.repeat(301), ids));
  assert.ok(!A.editableAsShown(note, 'to 99999999-9999-9999-9999-999999999999', ids));
  assert.ok(!A.editableAsShown({ ...note, editable: false, masked: true }, 'plain', ids));
});

check('editable columns: text / number / yes-no only, never key, owner, time, masked', () => {
  const cols = A.describeColumns(
    [
      { name: 'id', type: 'uuid' },
      { name: 'user_id', type: 'uuid' },
      { name: 'author_id', type: 'uuid' },
      { name: 'title', type: 'text' },
      { name: 'price', type: 'integer' },
      { name: 'rating', type: 'numeric(3,1)' },
      { name: 'done', type: 'boolean' },
      { name: 'phone', type: 'text' },
      { name: 'created_at', type: 'timestamp with time zone' },
      { name: 'meta', type: 'jsonb' },
      { name: 'code', type: 'text' },
    ],
    { pk: 'code', ownerColumns: new Set(['user_id', 'author_id']) }
  );
  const editable = cols.filter((c) => c.editable).map((c) => c.name);
  assert.deepStrictEqual(editable, ['title', 'price', 'rating', 'done']);
});

check('checkEditValue type rules', () => {
  const t = { editable: true, type: 'text' };
  assert.strictEqual(A.checkEditValue(t, "it's \"fine\"; drop table x"), "it's \"fine\"; drop table x");
  throwsCode(() => A.checkEditValue(t, 5), 'bad_value');
  throwsCode(() => A.checkEditValue(t, 'a\u0000b'), 'bad_value');
  throwsCode(() => A.checkEditValue(t, 'x'.repeat(2001)), 'bad_value');
  const i = { editable: true, type: 'integer' };
  assert.strictEqual(A.checkEditValue(i, 42), '42');
  throwsCode(() => A.checkEditValue(i, 1.5), 'bad_value');
  throwsCode(() => A.checkEditValue(i, '1 or 1=1'), 'bad_value');
  const n = { editable: true, type: 'number' };
  assert.strictEqual(A.checkEditValue(n, '4.5'), '4.5');
  throwsCode(() => A.checkEditValue(n, Infinity), 'bad_value');
  const b = { editable: true, type: 'boolean' };
  assert.strictEqual(A.checkEditValue(b, false), false);
  throwsCode(() => A.checkEditValue(b, 'true'), 'bad_value');
  throwsCode(() => A.checkEditValue({ editable: false, type: 'text' }, 'x'), 'not_editable');
  throwsCode(() => A.checkEditValue(undefined, 'x'), 'not_editable');
});

check('row ids are checked against the key kind', () => {
  assert.strictEqual(A.checkRowId({ type: 'integer' }, 7), '7');
  throwsCode(() => A.checkRowId({ type: 'integer' }, '7 or 1=1'), 'bad_id');
  throwsCode(() => A.checkRowId({ type: 'uuid' }, "x' or '1'='1"), 'bad_id');
  throwsCode(() => A.checkRowId(null, '1'), 'no_key');
  assert.strictEqual(A.checkRowId({ type: 'text' }, "a'b"), "a'b"); // bound as a parameter, never in SQL
});

check('UPDATE / DELETE text: quoted names, values only as parameters', () => {
  const { sql, params, idIndex } = A.buildUpdate('proj_a__menu', 'id', [{ column: 'name', value: "x'; drop table y; --", expect: 'old' }]);
  assert.strictEqual(sql, 'update public."proj_a__menu" set "name" = $1 where "id" = $3 and "name" is not distinct from $2 returning "id"');
  assert.deepStrictEqual(params.slice(0, 2), ["x'; drop table y; --", 'old']);
  assert.strictEqual(idIndex, 2);
  assert.strictEqual(A.buildDelete('proj_a__menu', 'id'), 'delete from public."proj_a__menu" where "id" = $1 returning "id"');
  throwsCode(() => A.buildUpdate('proj_a__menu', 'id', [{ column: 'x"y', value: 1, expect: 1 }]), 'bad_identifier');
});


// ---------------------------------------------------------------- dashboard spec

const SCHEMA = {
  tables: [
    {
      key: 'orders', name: 'proj_a__orders', pk: 'id', timeCol: 'created_at', ruleChecked: false,
      columns: A.describeColumns(
        [
          { name: 'id', type: 'uuid' }, { name: 'user_id', type: 'uuid' }, { name: 'status', type: 'text' }, { name: 'total', type: 'integer' },
          { name: 'phone', type: 'text' }, { name: 'push_token', type: 'text' }, { name: 'note', type: 'text' }, { name: 'created_at', type: 'timestamp with time zone' },
        ],
        { pk: 'id', ownerColumns: new Set(['user_id']), tableKey: 'orders', allowed: new Map([['status', ['received', 'making', 'done']]]) }
      ),
    },
    {
      key: 'posts', name: 'proj_a__posts', pk: 'id', timeCol: null, ruleChecked: true,
      columns: A.describeColumns([{ name: 'id', type: 'integer' }, { name: 'hidden', type: 'boolean' }, { name: 'title', type: 'text' }], { pk: 'id', ownerColumns: new Set() }),
    },
  ],
};

check('spec validation keeps real, allowed things and drops the rest', () => {
  const { spec, problems } = D.validateSpec(
    {
      sections: [
        { id: 'a', type: 'stat', title: '오늘 매출', table: 'orders', agg: 'sum', column: 'total', period: 'today', unit: '원', filter: { column: 'status', equals: 'done' } },
        { id: 'b', type: 'stat', title: 'x', table: 'secret', agg: 'count' }, // unknown table
        { id: 'c', type: 'stat', title: 'x', table: 'orders', agg: 'sum', column: 'phone' }, // personal column
        { id: 'd', type: 'list', title: '접수 대기', table: 'orders', columns: ['note', 'push_token', 'user_id', 'nope'], filter: { column: 'status', equals: 'received' } },
        { id: 'e', type: 'stat', title: 'x', table: 'orders', agg: 'count', filter: { column: 'status', equals: "x' or 1=1 --" } }, // not an allowed value
        { id: 'f', type: 'stat', title: 'x', table: 'orders', agg: 'max', column: 'total' }, // unknown aggregate
        { id: 'g', type: 'trend', title: 'x', table: 'posts', agg: 'count' }, // no time column
        { id: 'h', type: 'action', title: '상태 바꾸기', table: 'orders', column: 'status', columns: ['note'] },
        { id: 'i', type: 'action', title: 'x', table: 'orders', column: 'note' }, // free text: not an action
        { id: 'j', type: 'action', title: '글 가리기', table: 'posts', column: 'hidden', columns: ['title'] },
        { id: 'k', type: 'drop table', title: 'x' },
        { id: 'l', type: 'list', title: '<script>x</script> 목록', table: 'orders', columns: ['status'], sort: { column: 'created_at; drop', dir: 'sideways' } },
      ],
    },
    SCHEMA
  );
  assert.deepStrictEqual(spec.sections.map((x) => x.id), ['a', 'd', 'h', 'j', 'l']);
  assert.deepStrictEqual(spec.sections[1].columns, ['note']);
  assert.strictEqual(spec.sections[4].title.includes('<'), false);
  assert.strictEqual(spec.sections[4].sort, undefined);
  assert.strictEqual(problems.length, 7);
  assert.strictEqual(D.validateSpec({ sections: [] }, SCHEMA).spec, null);
  // Names for the app's kinds: only existing tables, plain text.
  const named = D.validateSpec({ labels: { orders: '주문', ghost: '유령', posts: '<b>글</b>' }, sections: [{ type: 'stat', title: 't', table: 'orders', agg: 'count' }] }, SCHEMA).spec;
  assert.deepStrictEqual(named.labels, { orders: '주문', posts: 'b 글 /b' });
  assert.strictEqual(D.validateSpec({ sections: [{ type: 'people', title: '사람' }, { type: 'stat', title: 't', table: 'orders', agg: 'count' }] }, SCHEMA).spec.sections.length, 1);
  assert.strictEqual(D.validateSpec('nope', SCHEMA).spec, null);
});

check('aggregate builder: quoted catalog names, fixed fragments, bound values', () => {
  const t = SCHEMA.tables[0];
  const { spec } = D.validateSpec({ sections: [{ id: 'a', type: 'stat', title: 't', table: 'orders', agg: 'sum', column: 'total', period: '7d', filter: { column: 'status', equals: 'done' } }] }, SCHEMA);
  const q1 = D.buildWidgetQuery(spec.sections[0], t);
  assert.strictEqual(q1.sql, `select sum("total")::text as v from public."proj_a__orders" where "status" = $1 and "created_at" >= now() - interval '7 days'`);
  assert.deepStrictEqual(q1.params, ['done']);
  // Fields that reach SQL are only the validated ones; a hostile one is refused by quoteIdent even if it slipped through.
  for (const bad of [{ column: 'total"; drop table x; --' }, { filter: { column: 'status" or 1=1 --', equals: 1 } }, { sort: { column: 'x"', dir: 'asc' } }]) {
    const w = { id: 'z', type: bad.sort ? 'list' : 'stat', title: 't', table: 'orders', agg: 'sum', column: 'total', columns: ['note'], period: 'all', limit: 5, ...bad };
    assert.throws(() => D.buildWidgetQuery(w, t), (e) => e.code === 'bad_identifier');
  }
  assert.throws(() => D.periodSql('today', 'created_at) or (1=1'), (e) => e.code === 'bad_identifier');
  const trend = D.buildWidgetQuery({ id: 't', type: 'trend', table: 'orders', agg: 'count', days: 14 }, t);
  assert.ok(/interval '13 days'/.test(trend.sql) && trend.params.length === 0);
  const list = D.buildWidgetQuery({ id: 'l', type: 'list', table: 'orders', columns: ['note'], limit: 999 }, t);
  assert.ok(/limit 20$/.test(list.sql), list.sql);
});

check('fallback spec from the schema alone', () => {
  const spec = D.fallbackSpec(SCHEMA);
  const types = spec.sections.map((x) => x.type);
  assert.ok(types.includes('stat') && types.includes('breakdown') && types.includes('trend') && types.includes('action'), types.join());
  // No action on a rule-checked table; no personal column anywhere.
  assert.ok(!spec.sections.some((x) => x.type === 'action' && x.table === 'posts'));
  assert.ok(!JSON.stringify(spec).includes('phone') && !JSON.stringify(spec).includes('push_token'));
  assert.strictEqual(D.fallbackSpec({ tables: [] }), null);
  assert.ok(!spec.sections.some((x) => x.type === 'people'));
  // Names a proposal gave before are used by the fallback's titles.
  const renamed = D.fallbackSpec(SCHEMA, { orders: '워크플로우' });
  assert.strictEqual(renamed.labels.orders, '워크플로우');
  assert.ok(renamed.sections.some((x) => x.title.includes('워크플로우')));
});

check('titles and column names are Korean: raw table/column names in titles are rewritten or rebuilt', () => {
  const S = {
    tables: [
      {
        key: 'order_items', name: 'proj_a__order_items', pk: 'id', timeCol: 'created_at', ruleChecked: false,
        columns: A.describeColumns(
          [{ name: 'id', type: 'uuid' }, { name: 'item_name', type: 'text' }, { name: 'qty', type: 'integer' }, { name: 'created_at', type: 'timestamp with time zone' }],
          { pk: 'id', ownerColumns: new Set(), tableKey: 'order_items' }
        ),
      },
    ],
  };
  const bd = (title) => ({ type: 'breakdown', title, table: 'order_items', column: 'item_name' });
  // with the proposal's Korean column names: replaced in place, and carried to the page as columnLabels
  const withNames = D.validateSpec({ labels: { order_items: '주문 항목' }, fields: { order_items: { item_name: '메뉴 이름', qty: 'quantity', ghost: '유령' } }, sections: [bd('item name별'), bd('item_name별 주문'), { type: 'list', title: '최근 order_items', table: 'order_items', columns: ['item_name', 'qty'] }] }, S).spec;
  assert.deepStrictEqual(withNames.sections.map((x) => x.title), ['메뉴 이름별', '메뉴 이름별 주문', '최근 주문 항목']);
  assert.deepStrictEqual(withNames.fields, { order_items: { item_name: '메뉴 이름' } }); // English and unknown columns dropped
  assert.deepStrictEqual(withNames.sections[2].columnLabels, { item_name: '메뉴 이름', qty: '수량' });
  // without a Korean name for the column: a neutral Korean title from the widget
  const bare = D.validateSpec({ sections: [bd('item name별'), { type: 'stat', title: 'some_total', table: 'order_items', agg: 'count', period: 'today' }, bd('많이 팔린 메뉴')] }, S).spec;
  assert.deepStrictEqual(bare.sections.map((x) => x.title), ['주문 항목 나눠 보기', '오늘 주문 항목 수', '많이 팔린 메뉴']);
  // the fallback never shows a raw column name either
  const fb = D.fallbackSpec({ tables: [{ ...S.tables[0], columns: S.tables[0].columns.map((c) => (c.name === 'item_name' ? { ...c, allowed: ['a', 'b'] } : c)) }] });
  assert.ok(fb.sections.every((x) => !/item|_/.test(x.title)), fb.sections.map((x) => x.title).join(' | '));
  const fbNamed = D.fallbackSpec({ tables: [{ ...S.tables[0], columns: S.tables[0].columns.map((c) => (c.name === 'item_name' ? { ...c, allowed: ['a', 'b'] } : c)) }] }, {}, { order_items: { item_name: '메뉴 이름' } });
  assert.ok(fbNamed.sections.some((x) => x.type === 'breakdown' && x.title === '주문 항목 메뉴 이름별'), fbNamed.sections.map((x) => x.title).join(' | '));
});

check('allowed values from CHECK constraints; edits limited to them', () => {
  assert.deepStrictEqual(A.allowedFromCheck("CHECK ((status = ANY (ARRAY['a'::text, 'b'::text])))", 'status'), ['a', 'b']);
  assert.deepStrictEqual(
    A.allowedFromCheck("CHECK (((status)::text = ANY ((ARRAY['a'::character varying, 'b'::character varying])::text[])))", 'status'),
    ['a', 'b']
  );
  assert.strictEqual(A.allowedFromCheck("CHECK ((status = ANY (ARRAY['a'::text, upper('b')])))", 'status'), null);
  assert.strictEqual(A.allowedFromCheck('CHECK ((total >= 0))', 'total'), null);
  const status = SCHEMA.tables[0].columns.find((c) => c.name === 'status');
  assert.strictEqual(A.checkEditValue(status, 'making'), 'making');
  throwsCode(() => A.checkEditValue(status, 'anything else'), 'bad_value');
});

// ---------------------------------------------------------------- CLI usage (no database)

const SCRIPT = path.join(__dirname, 'app-data-admin.js');
function cli(args, env = {}) {
  let stdout;
  try {
    stdout = execFileSync('node', [SCRIPT, ...args], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    stdout = String(err.stdout);
  }
  const line = stdout.split('\n').reverse().find((l) => l.startsWith('RESULT_JSON:'));
  return JSON.parse(line.slice('RESULT_JSON:'.length));
}

check('CLI refuses bad slugs and unknown commands before any connection', () => {
  for (const slug of ['proj_a', "a';drop", '../x', 'proj-a--b']) assert.strictEqual(cli(['overview', slug]).error, 'usage', slug);
  assert.strictEqual(cli(['drop', 'proj-a']).error, 'usage');
  assert.strictEqual(cli(['rows', 'proj-a', 'orders', '--size=1;drop']).error, 'usage');
  assert.strictEqual(cli(['rows', 'proj-a']).error, 'usage');
  // Missing configuration is reported, not crashed on (dotenv may supply it; then skip).
  if (!require('fs').existsSync(path.join(__dirname, '..', '.env'))) assert.strictEqual(cli(['overview', 'proj-a']).error, 'config');
});

// ---------------------------------------------------------------- database (optional)

async function dbChecks(url) {
  const { Client } = require('pg');
  const c = new Client({ connectionString: url });
  await c.connect();
  // Minimal stand-in for Supabase: auth.users and two apps' tables.
  await c.query(`
    create schema if not exists auth;
    create table if not exists auth.users (id uuid primary key, email text);
    drop table if exists public.proj_a__orders, public.proj_a__ruled, public.proj_a__gifts, public.proj_a__comments, public.proj_a__posts, public.proj_a__menu, public.proj_ab__secret, public.proj_a__nokey;
    delete from auth.users;
    insert into auth.users values ('11111111-1111-1111-1111-111111111111', 'one@example.com'), ('22222222-2222-2222-2222-222222222222', 'two@example.com');
    create table public.proj_a__posts (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id), title text not null,
      phone text, note text, likes integer not null default 0, pinned boolean not null default false, created_at timestamptz not null default now());
    create table public.proj_a__comments (id bigint generated always as identity primary key, post_id uuid references public.proj_a__posts(id) on delete cascade,
      user_id uuid references auth.users(id), body text, created_at timestamptz not null default now());
    create table public.proj_a__menu (id serial primary key, name text not null, price numeric(10,0) not null);
    drop type if exists proj_a_level cascade;
    create type proj_a_level as enum ('low', 'high');
    create table public.proj_a__orders (id serial primary key, user_id uuid references auth.users(id), status text not null default 'received'
      check (status in ('received', 'making', 'done')), level proj_a_level, total integer not null default 0, created_at timestamptz not null default now());
    create table public.proj_a__ruled (id serial primary key, state text check (state in ('a', 'b')));
    create or replace function public.proj_a_ruled_guard() returns trigger language plpgsql as $$ begin return new; end $$;
    create trigger trg_bu before update on public.proj_a__ruled for each row execute function public.proj_a_ruled_guard();
    create table public.proj_a__gifts (id serial primary key, user_id uuid references auth.users(id), receiver_id uuid, friend_ids uuid[],
      meta jsonb, post_id uuid references public.proj_a__posts(id) on delete set null, note text, push_token text, nickname text);
    create table public.proj_a__nokey (v text);
    create table public.proj_ab__secret (id serial primary key, s text);
    insert into public.proj_ab__secret (s) values ('other app');
    insert into public.proj_a__posts (id, user_id, title, phone, note, created_at) values
      ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '첫 글', '010-1111-2222', '메일은 one@example.com', now() - interval '3 days'),
      ('aaaaaaaa-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', '둘째 글', null, null, now());
    insert into public.proj_a__comments (post_id, user_id, body) values ('aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', '좋아요'),
      ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '고마워요');
    insert into public.proj_a__menu (name, price) values ('아메리카노', 4500);
    insert into public.proj_a__orders (user_id, status, level, total) values ('11111111-1111-1111-1111-111111111111', 'received', 'low', 4500),
      ('22222222-2222-2222-2222-222222222222', 'done', 'high', 9000), (null, 'done', 'low', 1000);
    insert into public.proj_a__ruled (state) values ('a');
    insert into public.proj_a__gifts (user_id, receiver_id, friend_ids, meta, post_id, note, push_token, nickname) values
      ('11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333',
       array['22222222-2222-2222-2222-222222222222', '33333333-3333-3333-3333-333333333333']::uuid[],
       '{"to": "22222222-2222-2222-2222-222222222222"}', 'aaaaaaaa-0000-0000-0000-000000000002', '연락 +82 10-1234-5678', 'ExponentPushToken[secret]', '민지');
  `);
  const env = { APPS_DATABASE_URL: url };

  const ov = cli(['overview', 'proj-a'], env);
  assert.ok(ov.ok, JSON.stringify(ov));
  assert.deepStrictEqual(ov.tables.map((t) => [t.key, t.rows]), [['comments', 2], ['gifts', 1], ['menu', 1], ['nokey', 0], ['orders', 3], ['posts', 2], ['ruled', 1]]);
  assert.strictEqual(ov.users.count, 2);
  assert.deepStrictEqual(ov.users.list.map((u) => [u.label, u.rows]), [['사용자 1', 4], ['사용자 2', 3]]);
  assert.ok(!JSON.stringify(ov).includes('example.com') && !JSON.stringify(ov).includes('1111-1111'), 'no e-mail or user id leaves');
  assert.strictEqual(ov.days.length, 14);
  assert.strictEqual(ov.days.reduce((s, d) => s + d.count, 0), 7);

  const rows = cli(['rows', 'proj-a', 'posts'], env);
  assert.ok(rows.ok, JSON.stringify(rows));
  const text = JSON.stringify(rows);
  assert.ok(!text.includes('1111-2222') && !text.includes('one@example.com') && !text.includes('11111111-1111'), text);
  assert.strictEqual(rows.rows[1].values.user_id, '사용자 1');
  assert.deepStrictEqual(rows.rows[1].locked, ['note']);

  // The other app's table, by every spelling, is never reachable.
  for (const key of ['secret', 'proj_ab__secret', '../proj_ab__secret', 'secret"', 'posts" union select * from proj_ab__secret --']) {
    assert.strictEqual(cli(['rows', 'proj-a', key], env).error, 'no_table', key);
  }
  assert.strictEqual(cli(['rows', 'proj-ab', 'secret'], env).rows.length, 1);
  assert.strictEqual(cli(['rows', 'proj-a', 'nokey'], env).rows.length, 0);

  // F1 / F2 end to end: no raw auth id, phone, token or nickname leaves.
  const gifts = cli(['rows', 'proj-a', 'gifts'], env);
  assert.ok(gifts.ok, JSON.stringify(gifts));
  const gtext = JSON.stringify(gifts);
  for (const leak of ['1111-1111', '2222-2222', '3333-3333', '1234-56', 'ExponentPushToken', '민지']) assert.ok(!gtext.includes(leak), `${leak} in ${gtext}`);
  const g = gifts.rows[0].values;
  assert.strictEqual(g.user_id, '사용자 1');
  assert.match(g.receiver_id, /^#[0-9a-f]{6}$/);
  assert.ok(g.friend_ids.includes('사용자 2') && g.meta.includes('사용자 2'));
  assert.strictEqual(g.post_id, 'aaaaaaaa-0000-0000-0000-000000000002');
  assert.strictEqual(g.push_token, '(보이지 않아요)');
  assert.deepStrictEqual(gifts.rows[0].locked, ['note']);
  // F3: the server refuses columns not shown as stored, the same way whatever is guessed.
  const gup = (column, value, expect) => cli(['update-row', 'proj-a', 'gifts', gifts.rows[0].id, JSON.stringify([{ column, value, expect }])], env).error;
  assert.strictEqual(gup('note', 'x', '연락 +82 10-1234-5678'), 'not_editable');
  assert.strictEqual(gup('note', 'x', 'wrong guess'), 'not_editable');
  assert.strictEqual(gup('nickname', '민지', '민지'), 'not_editable');
  assert.strictEqual(gup('nickname', 'x', 'wrong'), 'not_editable');
  assert.strictEqual(gup('push_token', 'x', 'ExponentPushToken[secret]'), 'not_editable');

  // Dashboard: schema (allowed values, rule-checked tables), fallback, widgets, actions.
  const sch = cli(['schema', 'proj-a'], env);
  assert.ok(sch.ok, JSON.stringify(sch).slice(0, 300));
  const ordersT = sch.schema.tables.find((t) => t.key === 'orders');
  assert.deepStrictEqual(ordersT.columns.find((c) => c.name === 'status').allowed, ['received', 'making', 'done']);
  assert.deepStrictEqual(ordersT.columns.find((c) => c.name === 'level').allowed, ['low', 'high']);
  assert.strictEqual(sch.schema.tables.find((t) => t.key === 'ruled').ruleChecked, true);
  assert.ok(sch.fallback && sch.fallback.sections.length > 0);
  const wspec = {
    sections: [
      { id: 'done-sum', type: 'stat', title: '오늘 매출', table: 'orders', agg: 'sum', column: 'total', period: 'today', unit: '원', filter: { column: 'status', equals: 'done' } },
      { id: 'cnt', type: 'stat', title: '전체 주문', table: 'orders', agg: 'count', period: 'all', unit: '건' },
      { id: 'tr', type: 'trend', title: '날마다 주문', table: 'orders', agg: 'count', days: 7, unit: '건' },
      { id: 'by', type: 'breakdown', title: '상태별', table: 'orders', column: 'status' },
      { id: 'wait', type: 'action', title: '접수 대기', table: 'orders', column: 'status', columns: ['total'], filter: { column: 'status', equals: 'received' } },
      { id: 'ruled', type: 'action', title: '규칙', table: 'ruled', column: 'state', columns: [] },
      { id: 'evil', type: 'stat', title: 'x', table: 'secret', agg: 'count' },
      { id: 'who', type: 'people', title: '사람' },
    ],
  };
  const wd = cli(['widgets', 'proj-a', JSON.stringify(wspec)], env);
  assert.ok(wd.ok, JSON.stringify(wd).slice(0, 300));
  const W = Object.fromEntries(wd.sections.map((x) => [x.id, x]));
  assert.strictEqual(W['done-sum'].value, 10000);
  assert.strictEqual(W.cnt.value, 3);
  assert.strictEqual(W.tr.days.length, 7);
  assert.strictEqual(W.tr.days[6].value, 3);
  assert.deepStrictEqual(W.by.items.map((x) => [x.label, x.count]), [['done', 2], ['received', 1]]);
  assert.strictEqual(W.wait.total, 1);
  assert.deepStrictEqual(W.wait.choices, ['received', 'making', 'done']);
  assert.strictEqual(W.ruled.readOnly, true);
  assert.ok(!W.evil, 'a section on another table is dropped');
  assert.ok(!W.who, 'people sections are dropped (the fixed users card shows them)');
  assert.ok(!JSON.stringify(wd).includes('1111-1111'));
  // The action itself goes through update-row: allowed values only; rule-checked tables refuse.
  const oid = W.wait.rows[0].id;
  const oup = (value, expect) => cli(['update-row', 'proj-a', 'orders', oid, JSON.stringify([{ column: 'status', value, expect }])], env);
  assert.strictEqual(oup('anything', 'received').error, 'bad_value');
  assert.strictEqual(oup('making', 'received').updated, 1);
  assert.strictEqual(oup('done', 'received').error, 'changed');
  assert.strictEqual(cli(['update-row', 'proj-a', 'orders', oid, JSON.stringify([{ column: 'level', value: 'mid', expect: 'low' }])], env).error, 'bad_value');
  assert.strictEqual(cli(['update-row', 'proj-a', 'ruled', '1', JSON.stringify([{ column: 'state', value: 'b', expect: 'a' }])], env).error, 'rule_checked');
  assert.strictEqual(cli(['delete-row', 'proj-a', 'ruled', '1'], env).error, 'rule_checked');
  assert.strictEqual(cli(['widgets', 'proj-a', '{"sections":[{"type":"stat","title":"x","table":"orders","agg":"count","filter":{"column":"status","equals":"x\' or 1=1 --"}}]}'], env).sections.length, 0);

  // Multi-user apps: without the shared-data registry -> not shared; with it, counts only.
  assert.deepStrictEqual(cli(['members', 'proj-a'], env), { ok: true, shared: false });
  await c.query(`
    create schema if not exists app_builder;
    create table public.app_builder_apps (app_prefix text primary key, app_slug text unique not null, closed_at timestamptz);
    create table public.app_builder_app_users (app_prefix text, user_id uuid, status text, seat text, primary key (app_prefix, user_id));
    create table public.app_builder_app_roles (app_prefix text, user_id uuid, role text, primary key (app_prefix, user_id, role));
    create table app_builder.role_defs (app_prefix text, role text, max_count int, primary key (app_prefix, role));
    insert into public.app_builder_apps values ('proj_a', 'proj-a', null);
    insert into app_builder.role_defs values ('proj_a', 'owner', 1);
    insert into public.app_builder_app_users values ('proj_a', '11111111-1111-1111-1111-111111111111', 'active', 'member'),
      ('proj_a', '22222222-2222-2222-2222-222222222222', 'suspended', 'member');
  `);
  const m1 = cli(['members', 'proj-a'], env);
  assert.deepStrictEqual(m1, { ok: true, shared: true, closed: false, roles: [{ role: 'owner', max: 1, count: 0 }], members: { active: 1, suspended: 1, creatorSeat: false }, hasOwnerRole: true, ownerClaimed: false });
  await c.query("insert into public.app_builder_app_roles values ('proj_a', '11111111-1111-1111-1111-111111111111', 'owner')");
  const m2 = cli(['members', 'proj-a'], env);
  assert.strictEqual(m2.ownerClaimed, true);
  assert.ok(!JSON.stringify(m2).includes('1111-1111'));
  assert.deepStrictEqual(cli(['members', 'proj-ab'], env), { ok: true, shared: false }, 'an app the registry does not list');
  await c.query('drop table public.app_builder_apps, public.app_builder_app_users, public.app_builder_app_roles, app_builder.role_defs');

  const imp = cli(['impact', 'proj-a', 'posts', 'aaaaaaaa-0000-0000-0000-000000000001'], env);
  assert.deepStrictEqual(imp.cascades, [{ key: 'comments', count: 2 }]);

  // Edits: allowed column, guarded by the old value; refused columns.
  const up = (changes) => cli(['update-row', 'proj-a', 'posts', 'aaaaaaaa-0000-0000-0000-000000000002', JSON.stringify(changes)], env);
  assert.strictEqual(up([{ column: 'title', value: "새 제목'; drop table x; --", expect: '둘째 글' }]).updated, 1);
  assert.strictEqual(up([{ column: 'title', value: 'x', expect: '둘째 글' }]).error, 'changed');
  for (const column of ['user_id', 'id', 'created_at', 'phone', 'nope', 'title"']) {
    assert.strictEqual(up([{ column, value: 'x', expect: null }]).error, 'not_editable', column);
  }
  assert.strictEqual(up([{ column: 'likes', value: 'ten', expect: 0 }]).error, 'bad_value');
  assert.strictEqual(up([{ column: 'likes', value: 3, expect: 0 }, { column: 'pinned', value: true, expect: false }]).updated, 1);
  assert.strictEqual(cli(['update-row', 'proj-a', 'menu', '1', JSON.stringify([{ column: 'price', value: 5000, expect: '4500' }])], env).updated, 1);
  assert.strictEqual(cli(['update-row', 'proj-a', 'nokey', '1', '[]'], env).error, 'bad_value');

  // Delete: one row, cascade as previewed; the other app untouched.
  assert.strictEqual(cli(['delete-row', 'proj-a', 'posts', 'aaaaaaaa-0000-0000-0000-000000000001'], env).deleted, 1);
  assert.strictEqual(cli(['delete-row', 'proj-a', 'posts', 'aaaaaaaa-0000-0000-0000-000000000001'], env).error, 'not_found');
  assert.strictEqual(cli(['delete-row', 'proj-a', 'nokey', 'x'], env).error, 'no_key');
  const { rows: left } = await c.query('select (select count(*) from public.proj_a__comments)::int as c, (select count(*) from public.proj_ab__secret)::int as s');
  assert.deepStrictEqual(left[0], { c: 0, s: 1 });
  const { rows: edited } = await c.query("select title, likes, pinned from public.proj_a__posts where id = 'aaaaaaaa-0000-0000-0000-000000000002'");
  assert.deepStrictEqual(edited[0], { title: "새 제목'; drop table x; --", likes: 3, pinned: true });

  // Unreachable database: a plain error code, quickly.
  assert.strictEqual(cli(['overview', 'proj-a'], { APPS_DATABASE_URL: 'postgres://x:y@127.0.0.1:1/none' }).error, 'unreachable');

  await c.query('drop table public.proj_a__orders, public.proj_a__ruled, public.proj_a__gifts, public.proj_a__comments, public.proj_a__posts, public.proj_a__menu, public.proj_ab__secret, public.proj_a__nokey');
  await c.end();
  passed++;
  console.log('ok - end to end against the throwaway database');
}

// A throwaway Postgres of our own when none is given: a fresh local container
// (docker + the postgres:17-alpine image), removed afterwards.
function startThrowawayDb() {
  const name = `zz-dataprobe-${process.pid}`;
  try {
    execFileSync('docker', ['run', '-d', '--rm', '--name', name, '-e', 'POSTGRES_PASSWORD=probe', '-p', '127.0.0.1::5432', 'postgres:17-alpine'], { stdio: 'pipe' });
  } catch {
    return null;
  }
  const port = execFileSync('docker', ['port', name, '5432/tcp'], { encoding: 'utf8' }).trim().split(':').pop();
  for (let i = 0; i < 60; i++) {
    try {
      execFileSync('docker', ['exec', name, 'pg_isready', '-U', 'postgres', '-h', '127.0.0.1'], { stdio: 'pipe' });
      break;
    } catch {
      execFileSync('sleep', ['0.5']);
    }
  }
  return { url: `postgres://postgres:probe@127.0.0.1:${port}/postgres`, stop: () => execFileSync('docker', ['rm', '-f', name], { stdio: 'pipe' }) };
}

(async () => {
  const given = process.env.APP_DATA_PROBE_DB_URL;
  const own = given ? null : startThrowawayDb();
  try {
    if (given || own) await dbChecks(given || own.url);
    else console.log('skip - database checks (no docker; set APP_DATA_PROBE_DB_URL to a throwaway Postgres)');
  } finally {
    if (own) own.stop();
  }
  console.log(`\n${passed} passed`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
