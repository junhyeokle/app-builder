// The subset rules the generator puts on model-written data specs (lib/shared-data/spec-writer.js checkSubset), on crafted specs:
//   - a member create line on a child table must go through its own parent row (an item cannot be added to another person's order)
//   - a member update line must list its fields and never a ref column (an item cannot be moved under another person's order; review F3)
//   node scripts/shared-data-spec-rules-check.js
const { checkSubset, checkSpec, parentStateGaps } = require('../lib/shared-data/spec-writer');

const ok = (label, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); if (!cond) process.exitCode = 1; };
const line = (who, can, what, which, extra = {}) => ({ who, can, what, which, text: '규칙', source: 'ai', ...extra });

function spec({ itemsCreate, itemsUpdate }) {
  return {
    specVersion: 1, app: 'rules', roles: [{ name: 'owner', label: '사장님', grantedBy: { firstMember: true }, max: 1 }], join: { method: 'anyone' },
    tables: [
      { name: 'orders', label: '주문', owner: 'customer', columns: [
        { name: 'customer', label: '손님', type: 'user', required: true, serverSet: { kind: 'uid' } },
        { name: 'note', label: '메모', type: 'text' }] },
      { name: 'items', label: '품목', owner: 'customer', checks: [{ kind: 'range', column: 'qty', min: 1, max: 9 }], columns: [
        { name: 'customer', label: '손님', type: 'user', required: true, serverSet: { kind: 'uid' } },
        { name: 'order_id', label: '주문', type: 'ref', required: true, ref: { table: 'orders', onDelete: 'cascade' } },
        { name: 'qty', label: '수량', type: 'int', required: true }] },
    ],
    access: [
      line('member', ['create', 'read'], 'orders', { own: true }),
      line('member', ['create'], 'items', itemsCreate),
      line('member', ['read'], 'items', { own: true }),
      ...(itemsUpdate ? [itemsUpdate] : []),
      line({ role: 'owner' }, ['read'], 'orders', { all: true }),
      line({ role: 'owner' }, ['read'], 'items', { all: true }),
    ],
  };
}
const scoped = { and: [{ own: true }, { parent: 'orders', via: 'order_id', which: { own: true } }] };

(async () => {
  await require('../lib/data-spec/action-validator').init();
  const good = spec({ itemsCreate: scoped, itemsUpdate: line('member', ['update'], 'items', { own: true }, { fields: ['qty'] }) });
  ok('a scoped spec passes all checks and compiles for app_builder_member', checkSpec(good, { prefix: 'rules', projectId: 'p' }).ok);
  const c = checkSpec(good, { prefix: 'rules', projectId: 'p' }).compiled.sql;
  ok('the compiled grants name app_builder_member, never authenticated', /to app_builder_member;/.test(c) && !/ to authenticated;/.test(c) && !/to anon, authenticated/.test(c));
  const e1 = checkSubset(spec({ itemsCreate: { own: true } }));
  ok('create of a child row with only {own:true} is refused (could add to another person\'s order)', e1.some((e) => e.path === '$.access[1].which'), e1.map((e) => e.path).join(','));
  const e2 = checkSubset(spec({ itemsCreate: scoped, itemsUpdate: line('member', ['update'], 'items', { own: true }) }));
  ok('a member update line without fields is refused (F3)', e2.some((e) => e.path === '$.access[3].fields'), e2.map((e) => e.message).join(' | ').slice(0, 160));
  const e3 = checkSubset(spec({ itemsCreate: scoped, itemsUpdate: line('member', ['update'], 'items', { own: true }, { fields: ['qty', 'order_id'] }) }));
  ok('a member update line that lists a ref column is refused (F3: re-parenting)', e3.some((e) => /order_id/.test(e.message)), e3.map((e) => e.message).join(' | ').slice(0, 160));

  // parent-state soft check: an order whose status moves; items may be added only while it is 접수
  const moving = (itemsCreate, itemsUpdate) => {
    const s = spec({ itemsCreate, itemsUpdate });
    s.tables[0].columns.push({ name: 'status', label: '상태', type: 'enum', values: ['접수', '준비 중', '완료'], default: '접수', required: true });
    s.access.push(line({ role: 'owner' }, ['update'], 'orders', { all: true }, { fields: ['status'] }));
    s.transitions = [{ table: 'orders', column: 'status', from: '접수', to: '준비 중', who: [{ role: 'owner' }] }];
    return s;
  };
  const whileNew = { and: [{ own: true }, { parent: 'orders', via: 'order_id', which: { and: [{ own: true }, { field: 'status', equals: '접수' }] } }] };
  const g1 = parentStateGaps(moving(scoped));
  ok('child create line that ignores the parent\'s moving status is flagged', g1.length === 1 && g1[0].path === '$.access[1].which' && g1[0].code === 'parent_state_unchecked', g1.map((g) => g.path).join(','));
  const g2s = moving(whileNew, line('member', ['update', 'delete'], 'items', whileNew, { fields: ['qty'] }));
  const g2 = parentStateGaps(g2s);
  ok('child lines with the parent state inside the parent condition are not flagged (read line without state is fine)', g2.length === 0, g2.map((g) => g.path).join(','));
  ok('that spec passes all hard checks and compiles', checkSpec(g2s, { prefix: 'rules', projectId: 'p' }).ok, JSON.stringify(checkSpec(g2s, { prefix: 'rules', projectId: 'p' }).errors || []).slice(0, 200));
  const g3 = parentStateGaps(moving(whileNew, line('member', ['update'], 'items', scoped, { fields: ['qty'] })));
  ok('a child update line without the parent state is flagged too', g3.length === 1 && g3[0].path === '$.access[3].which', g3.map((g) => g.path).join(','));
  const g4 = parentStateGaps(moving({ or: [whileNew, scoped] }));
  ok('an "or" where one branch skips the state is flagged', g4.length === 1, g4.map((g) => g.path).join(','));
  ok('a parent without transitions is never flagged', parentStateGaps(spec({ itemsCreate: scoped })).length === 0);
  const cafeFile = require('path').join(__dirname, '..', '..', '..', 'app-builder-generated-projects', 'proj-yzxi2ztjnpra', 'supabase', 'data-spec.json');
  if (require('fs').existsSync(cafeFile)) {
    const g5 = parentStateGaps(JSON.parse(require('fs').readFileSync(cafeFile, 'utf8')));
    ok('the measured cafe spec (proj-yzxi2ztjnpra) is flagged on its order_items create line', g5.some((g) => /order_items/.test(g.message)), g5.map((g) => g.path).join(','));
  }

  // login method (the platform sets it from the design sheet): rides into the registry row through configure_app
  const { validateSpec } = require('../lib/data-spec/validate');
  for (const m of ['none', 'simple', 'email', 'id']) {
    const r = checkSpec({ ...good, login: m }, { prefix: 'rules', projectId: 'p' });
    ok(`login "${m}": accepted and compiled into configure_app's join config`, r.ok && r.compiled.sql.includes(`'{"method":"anyone","login":"${m}"}'::pg_catalog.jsonb`));
  }
  ok('no login: configure_app gets the join config as before', checkSpec(good, { prefix: 'rules', projectId: 'p' }).compiled.sql.includes(`'{"method":"anyone"}'::pg_catalog.jsonb`));
  ok('login "phone" (or anything else) is refused', ['phone', 'EMAIL', true, ''].every((m) => !validateSpec({ ...good, login: m }).ok));
  const domainSpec = { ...good, join: { method: 'email_domain', domains: ['example.com'] } };
  ok('join by e-mail domain needs login "email" (an unconfirmed address proves nothing)', validateSpec({ ...domainSpec, login: 'email' }).ok && ['simple', 'none', 'id'].every((m) => validateSpec({ ...domainSpec, login: m }).errors.some((e) => e.path === '$.login')));
})();
