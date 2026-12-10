// Worked example 2 of docs/research/data-spec-design.md B-4, written by hand: a second-hand marketplace. Two-way
// blocks (a blocked pair cannot see each other's listings, nor open a chat), 1:1 chats whose messages only the two
// people read and write, ratings only after the seller closed the deal, a state machine on the listing, a daily
// listing limit and the average rating. Photos, price-drop alerts and keyword alerts are milestones M4 and M6.
const line = (who, can, what, which, text, extra = {}) => ({ who, can, what, which, text, source: 'user', ...extra });
const NOT_BLOCKED = { notBlocked: { table: 'blocks', blocker: 'blocker', blocked: 'blocked', rowUser: 'seller' } };

function bazaar(app = 'bazaar') {
  return {
    specVersion: 1,
    app,
    roles: [{ name: 'mod', label: '운영자', grantedBy: { code: true } }],
    join: { method: 'invite_code' },
    tables: [
      { name: 'listings', label: '판매글', owner: 'seller', checks: [{ kind: 'not_negative', column: 'price' }],
        columns: [
          { name: 'seller', label: '판매자', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'title', label: '제목', type: 'text', required: true, max: 100 },
          { name: 'price', label: '가격', type: 'money', required: true },
          { name: 'status', label: '상태', type: 'enum', values: ['판매중', '예약중', '거래완료', '숨김'], default: '판매중', required: true },
        ] },
      { name: 'blocks', label: '차단', owner: 'blocker', unique: [['blocker', 'blocked']],
        columns: [
          { name: 'blocker', label: '차단한 사람', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'blocked', label: '차단당한 사람', type: 'user', required: true },
        ] },
      { name: 'chats', label: '대화', owner: 'buyer',
        columns: [
          { name: 'listing', label: '판매글', type: 'ref', required: true, ref: { table: 'listings', onDelete: 'cascade' } },
          { name: 'seller', label: '판매자', type: 'user', required: true, serverSet: { kind: 'copy', from: { table: 'listings', via: 'listing', column: 'seller' } } },
          { name: 'buyer', label: '구매자', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'done', label: '거래 끝', type: 'bool', default: false },
        ] },
      { name: 'messages', label: '메시지', owner: 'sender',
        columns: [
          { name: 'chat', label: '대화', type: 'ref', required: true, ref: { table: 'chats', onDelete: 'cascade' } },
          { name: 'sender', label: '보낸 사람', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'body', label: '내용', type: 'text', required: true, max: 500 },
        ] },
      { name: 'ratings', label: '평가', owner: 'rater', unique: [['chat', 'rater']],
        checks: [{ kind: 'range', column: 'score', min: 1, max: 5 }, { kind: 'compare', left: 'rater', op: '<>', right: 'ratee' }],
        columns: [
          { name: 'chat', label: '대화', type: 'ref', required: true, ref: { table: 'chats', onDelete: 'cascade' } },
          { name: 'rater', label: '평가한 사람', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'ratee', label: '평가받은 사람', type: 'user', required: true, serverSet: { kind: 'copy', from: { table: 'chats', via: 'chat', column: 'seller' } } },
          { name: 'score', label: '점수', type: 'int', required: true },
        ] },
    ],
    access: [
      line('member', ['read'], 'listings', { and: [{ fieldIn: 'status', values: ['판매중', '예약중', '거래완료'] }, NOT_BLOCKED] }, '회원은 글을 본다. 차단한 사이면 서로 안 보인다'),
      line('member', ['read'], 'listings', { own: true }, '판매자는 자기 글을 모두 본다'),
      line('member', ['create'], 'listings', { own: true }, '회원은 글을 올린다'),
      line('member', ['update'], 'listings', { own: true }, '판매자는 자기 글을 고친다', { fields: ['title', 'price', 'status'] }),
      line('member', ['delete'], 'listings', { own: true }, '판매자는 자기 글을 지운다'),
      line({ role: 'mod' }, ['read', 'delete'], 'listings', { all: true }, '운영자는 모든 글을 보고 지운다'),
      line('member', ['read', 'create', 'delete'], 'blocks', { own: true }, '차단은 한 사람이 자기 목록만 본다'),
      line('member', ['read'], 'chats', { participant: ['seller', 'buyer'] }, '대화는 두 사람만 본다'),
      line('member', ['create'], 'chats', { and: [{ own: true }, { field: 'done', equals: false }, { parent: 'listings', via: 'listing', which: { and: [{ fieldIn: 'status', values: ['판매중', '예약중'] }, NOT_BLOCKED] } }] }, '구매자는 판매 중인 글, 차단 사이가 아닌 글에만, 끝나지 않은 상태로 대화를 연다'),
      line('member', ['update'], 'chats', { field: 'seller', equals: '$me' }, '판매자가 거래 끝을 표시한다', { fields: ['done'] }),
      line('member', ['read'], 'messages', { parent: 'chats', via: 'chat', which: { participant: ['seller', 'buyer'] } }, '메시지는 그 대화의 두 사람만 본다'),
      line('member', ['create'], 'messages', { and: [{ own: true }, { parent: 'chats', via: 'chat', which: { participant: ['seller', 'buyer'] } }] }, '두 사람만 메시지를 보낸다'),
      line('member', ['read'], 'ratings', { parent: 'chats', via: 'chat', which: { participant: ['seller', 'buyer'] } }, '평가는 그 대화의 두 사람이 본다'),
      line('member', ['create'], 'ratings', { and: [{ own: true }, { parent: 'chats', via: 'chat', which: { and: [{ participant: ['seller', 'buyer'] }, { field: 'buyer', equals: '$me' }, { field: 'done', equals: true }] } }] }, '거래가 끝난 대화의 구매자만 판매자를 평가한다 (평가받는 사람은 서버가 대화의 판매자로 채운다)'),
    ],
    transitions: [
      { table: 'listings', column: 'status', from: '판매중', to: '예약중', who: ['member'] },
      { table: 'listings', column: 'status', from: '예약중', to: '판매중', who: ['member'] },
      { table: 'listings', column: 'status', from: '판매중', to: '거래완료', who: ['member'] },
      { table: 'listings', column: 'status', from: '예약중', to: '거래완료', who: ['member'] },
      { table: 'listings', column: 'status', from: '*', to: '숨김', who: ['member'] },
      { table: 'listings', column: 'status', from: '숨김', to: '판매중', who: ['member'] },
    ],
    limits: [{ table: 'listings', op: 'create', who: 'member', max: 3, per: 'day' }],
    derived: [
      { name: 'manner_score', kind: 'avg', of: 'ratings.score', groupBy: 'ratee', visibleTo: ['member'] },
    ],
  };
}
module.exports = { bazaar };
