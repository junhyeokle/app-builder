// Worked example 1 of docs/research/data-spec-design.md B-3, written by hand: a cafe with an owner, staff and
// customers. Order status transitions, prices copied from the menu, stamps that only the server may raise, a
// restricted parent rule (items may be added only to the customer's own order while it is still new) and the
// daily sales sum for the owner. Automations (push, stamp-on-pickup by the relay) are milestone M4; stamping is
// an action here, called by the owner or staff after pickup.
const line = (who, can, what, which, text, extra = {}) => ({ who, can, what, which, text, source: 'user', ...extra });

function cafe(app = 'cafe') {
  const orders = `public.${app}__orders`;
  const items = `public.${app}__order_items`;
  const stamps = `public.${app}__stamps`;
  return {
    specVersion: 1,
    app,
    roles: [
      { name: 'owner', label: '사장님', grantedBy: { code: true }, max: 1 },
      { name: 'staff', label: '직원', grantedBy: { role: 'owner' } },
    ],
    join: { method: 'anyone' },
    tables: [
      { name: 'menu', label: '메뉴', public: 'read', checks: [{ kind: 'not_negative', column: 'price' }],
        columns: [
          { name: 'name', label: '이름', type: 'text', required: true },
          { name: 'price', label: '가격', type: 'money', required: true },
          { name: 'sold_out', label: '품절', type: 'bool', default: false },
        ] },
      { name: 'orders', label: '주문', owner: 'customer',
        columns: [
          { name: 'customer', label: '손님', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'status', label: '상태', type: 'enum', values: ['접수', '확정', '만드는중', '준비완료', '픽업', '거절'], default: '접수', required: true },
          { name: 'total', label: '합계', type: 'money', serverSet: { kind: 'action_only' } },
          { name: 'stamped', label: '스탬프 처리', type: 'bool', default: false, serverSet: { kind: 'action_only' } },
          { name: 'reject_reason', label: '거절 사유', type: 'text' },
        ] },
      { name: 'order_items', label: '주문 품목', checks: [{ kind: 'range', column: 'qty', min: 1, max: 20 }],
        columns: [
          { name: 'order_id', label: '주문', type: 'ref', required: true, ref: { table: 'orders', onDelete: 'cascade' } },
          { name: 'menu_id', label: '메뉴', type: 'ref', required: true, ref: { table: 'menu', onDelete: 'restrict' } },
          { name: 'qty', label: '수량', type: 'int', required: true },
          { name: 'unit_price', label: '단가', type: 'money', required: true, serverSet: { kind: 'copy', from: { table: 'menu', via: 'menu_id', column: 'price' } } },
        ] },
      { name: 'stamps', label: '스탬프', owner: 'customer', unique: [['customer']],
        columns: [
          { name: 'customer', label: '손님', type: 'user', required: true, serverSet: { kind: 'uid', forOthers: true } },
          { name: 'stamp_count', label: '개수', type: 'int', default: 0, serverSet: { kind: 'action_only' } },
        ] },
    ],
    access: [
      line('anyone', ['read'], 'menu', { all: true }, '메뉴는 누구나 본다'),
      line({ role: 'owner' }, ['create', 'update', 'delete'], 'menu', { all: true }, '메뉴는 사장님만 고친다'),
      line({ role: 'staff' }, ['update'], 'menu', { all: true }, '직원은 품절만 표시한다', { fields: ['sold_out'] }),
      line('member', ['read'], 'orders', { own: true }, '손님은 자기 주문만 본다'),
      line('member', ['create'], 'orders', { own: true }, '손님은 주문을 넣는다'),
      line({ role: 'owner' }, ['read', 'update'], 'orders', { all: true }, '사장님은 모든 주문을 보고 상태를 바꾼다', { fields: ['status', 'reject_reason'] }),
      line({ role: 'staff' }, ['read', 'update'], 'orders', { all: true }, '직원은 주문을 보고 상태를 바꾼다', { fields: ['status'] }),
      line('member', ['read'], 'order_items', { parent: 'orders', via: 'order_id', which: { own: true } }, '손님은 자기 주문의 품목을 본다'),
      line('member', ['create'], 'order_items', { parent: 'orders', via: 'order_id', which: { and: [{ own: true }, { field: 'status', equals: '접수' }] } }, '손님은 아직 접수 전인 자기 주문에만 품목을 넣는다'),
      line({ role: 'owner' }, ['read'], 'order_items', { all: true }, '사장님은 모든 품목을 본다'),
      line({ role: 'staff' }, ['read'], 'order_items', { all: true }, '직원은 모든 품목을 본다'),
      line('member', ['read'], 'stamps', { own: true }, '손님은 자기 스탬프를 본다'),
    ],
    transitions: [
      { table: 'orders', column: 'status', from: '확정', to: '만드는중', who: [{ role: 'owner' }, { role: 'staff' }] },
      { table: 'orders', column: 'status', from: '접수', to: '확정', by: ['confirm_order'] },
      { table: 'orders', column: 'status', from: '접수', to: '거절', who: [{ role: 'owner' }] },
      { table: 'orders', column: 'status', from: '확정', to: '거절', who: [{ role: 'owner' }] },
      { table: 'orders', column: 'status', from: '만드는중', to: '준비완료', who: [{ role: 'owner' }, { role: 'staff' }] },
      { table: 'orders', column: 'status', from: '준비완료', to: '픽업', who: [{ role: 'owner' }, { role: 'staff' }] },
    ],
    derived: [
      { name: 'daily_sales', kind: 'sum', of: 'orders.total', groupBy: 'day(created_at)', where: { field: 'status', equals: '픽업' }, visibleTo: [{ role: 'owner' }] },
    ],
    invariants: [
      { name: 'total_matches', table: 'orders', column: 'total', op: '=', of: { table: 'order_items', via: 'order_id', sum: { column: 'qty', times: 'unit_price' } } },
    ],
    actions: [
      { name: 'confirm_order', who: ['member'], elevated: true, returns: 'money', args: [{ name: 'p_order', type: 'ref' }],
        text: '주문 확정: 합계는 서버가 메뉴 가격으로 계산하고, 같은 순간 주문을 확정 상태로 바꿔 품목을 더 넣을 수 없게 닫는다',
        body: `begin atomic
  select app_builder.require(exists (select 1 from ${orders} o where o.id = p_order and o.customer = app_builder.uid() and o.status = '접수'), 'not_your_order');
  update ${orders} set total = (select coalesce(sum(i.qty * i.unit_price), 0) from ${items} i where i.order_id = p_order), status = '확정' where id = p_order;
  select o.total from ${orders} o where o.id = p_order;
end` },
      { name: 'add_stamp', who: [{ role: 'owner' }, { role: 'staff' }], elevated: true, args: [{ name: 'p_order', type: 'ref' }],
        text: '픽업한 주문에 스탬프 1개 (한 주문에 한 번)',
        body: `begin atomic
  select app_builder.require(exists (select 1 from ${orders} o where o.id = p_order and o.status = '픽업' and o.stamped = false), 'not_pickup_or_stamped');
  insert into ${stamps} (customer, stamp_count) select o.customer, 1 from ${orders} o where o.id = p_order
    on conflict (customer) do update set stamp_count = ${stamps}.stamp_count + 1;
  update ${orders} set stamped = true where id = p_order;
end` },
    ],
  };
}
module.exports = { cafe };
