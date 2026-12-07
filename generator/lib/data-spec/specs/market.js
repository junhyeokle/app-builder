// A second hand-written spec that exercises more of the `which` grammar
// (fieldIn, or/and, field equals, $me, participant, anyone/public) so the
// access matrix covers it as well. It is a test fixture, not a product spec.
function market(app = 'mkt') {
  return {
    specVersion: 1,
    app,
    roles: [],
    join: { method: 'invite_code' },
    tables: [{
      name: 'items', label: '물건', owner: 'seller', public: 'read',
      columns: [
        { name: 'seller', label: '판매자', type: 'user', required: true, serverSet: { kind: 'uid' } },
        { name: 'buyer', label: '구매자', type: 'user' },
        { name: 'status', label: '상태', type: 'enum', values: ['open', 'reserved', 'done'], default: 'open', required: true },
        { name: 'price', label: '가격', type: 'money', required: true },
        { name: 'place', label: '장소', type: 'geo' },
      ],
      checks: [{ kind: 'range', column: 'price', min: 0, max: 1000000 }],
    }],
    access: [
      { who: 'anyone', can: ['read'], what: 'items', which: { field: 'status', equals: 'open' }, text: '열린 물건은 누구나 본다', source: 'user' },
      { who: 'member', can: ['read'], what: 'items', which: { or: [{ fieldIn: 'status', values: ['open', 'reserved'] }, { own: true }, { field: 'buyer', equals: '$me' }] }, text: '회원은 열린·예약 물건과 자기 거래를 본다', source: 'user' },
      { who: 'member', can: ['create'], what: 'items', which: { all: true }, text: '회원은 물건을 올린다', source: 'user' },
      { who: 'member', can: ['update'], what: 'items', which: { and: [{ own: true }, { fieldIn: 'status', values: ['open', 'reserved'] }] }, fields: ['price', 'status', 'place'], text: '판매자는 거래 전 물건을 고친다', source: 'user' },
      { who: 'member', can: ['update'], what: 'items', which: { field: 'buyer', equals: '$me' }, fields: ['status'], text: '구매자는 상태만 바꾼다', source: 'user' },
      { who: 'member', can: ['read'], what: 'items', which: { participant: ['seller', 'buyer'] }, text: '거래 당사자는 항상 본다', source: 'user' },
      { who: 'member', can: ['delete'], what: 'items', which: { and: [{ own: true }, { field: 'status', equals: 'done' }] }, text: '끝난 거래는 판매자가 지운다', source: 'user' },
    ],
  };
}
module.exports = { market };
