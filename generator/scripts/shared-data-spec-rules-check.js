// The subset rules the generator puts on model-written data specs (lib/shared-data/spec-writer.js checkSubset), on crafted specs:
//   - a member create line on a child table must go through its own parent row (an item cannot be added to another person's order)
//   - a member update line must list its fields and never a ref column (an item cannot be moved under another person's order; review F3)
//   node scripts/shared-data-spec-rules-check.js
const { checkSubset, checkSpec } = require('../lib/shared-data/spec-writer');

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
})();
