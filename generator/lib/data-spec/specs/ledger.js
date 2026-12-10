// Worked example 3 of docs/research/data-spec-design.md B-5, written by hand: a couple's ledger. One shared book
// (a group: members are rows of book_members), accounts that may be private to the person who made them, entries
// that follow their account's rule (a restricted parent rule: the parent account is looked at, not just its
// existence), a balance per account, and two actions: one elevated (creating a book also makes the creator a
// member, in one step) and one that runs with the caller's own rights (a transfer: if the other account cannot be
// seen, the whole call fails). Recurring entries are a schedule (milestone M4).
const line = (who, can, what, which, text, extra = {}) => ({ who, can, what, which, text, source: 'user', ...extra });
const PRIVATE_OR_OWN = { or: [{ field: 'private', equals: false }, { own: true }] };

function ledger(app = 'ledger') {
  const books = `public.${app}__books`;
  const members = `public.${app}__book_members`;
  const accounts = `public.${app}__accounts`;
  const entries = `public.${app}__entries`;
  const group = (column) => ({ column, membersTable: 'book_members', memberColumn: 'member', groupColumn: 'book' });
  return {
    specVersion: 1,
    app,
    roles: [],
    join: { method: 'invite_code' },
    tables: [
      { name: 'books', label: '가계부', owner: 'created_by', group: group('id'),
        columns: [
          { name: 'created_by', label: '만든 사람', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'title', label: '이름', type: 'text', required: true, max: 60 },
        ] },
      { name: 'book_members', label: '가계부 구성원', unique: [['book', 'member']], group: group('book'),
        columns: [
          { name: 'book', label: '가계부', type: 'ref', required: true, ref: { table: 'books', onDelete: 'cascade' } },
          { name: 'member', label: '구성원', type: 'user', required: true },
        ] },
      { name: 'accounts', label: '계좌', owner: 'created_by', group: group('book'),
        columns: [
          { name: 'book', label: '가계부', type: 'ref', required: true, ref: { table: 'books', onDelete: 'cascade' } },
          { name: 'created_by', label: '만든 사람', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'name', label: '이름', type: 'text', required: true, max: 60 },
          { name: 'private', label: '나만 보기', type: 'bool', default: false },
          { name: 'currency', label: '통화', type: 'enum', values: ['KRW', 'USD', 'JPY', 'EUR'], default: 'KRW', required: true },
        ] },
      { name: 'entries', label: '내역', owner: 'created_by', group: group('book'),
        columns: [
          { name: 'book', label: '가계부', type: 'ref', required: true, ref: { table: 'books', onDelete: 'cascade' } },
          { name: 'account', label: '계좌', type: 'ref', required: true, ref: { table: 'accounts', onDelete: 'cascade' } },
          { name: 'created_by', label: '만든 사람', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'amount', label: '금액', type: 'money', required: true },
          { name: 'kind', label: '종류', type: 'enum', values: ['수입', '지출', '이체'], default: '지출', required: true },
        ] },
    ],
    access: [
      line('member', ['read'], 'books', { member: true }, '구성원은 가계부를 본다'),
      line('member', ['create'], 'books', { own: true }, '누구나 가계부를 만든다'),
      line('member', ['update', 'delete'], 'books', { own: true }, '만든 사람이 가계부를 고치고 지운다', { fields: ['title'] }),
      line('member', ['read'], 'book_members', { member: true }, '구성원은 같은 가계부의 구성원을 본다'),
      line('member', ['create'], 'book_members', { parent: 'books', via: 'book', which: { own: true } }, '가계부를 만든 사람이 구성원을 넣는다'),
      line('member', ['delete'], 'book_members', { or: [{ parent: 'books', via: 'book', which: { own: true } }, { field: 'member', equals: '$me' }] }, '만든 사람이 내보내거나 본인이 나간다'),
      line('member', ['read', 'create', 'update', 'delete'], 'accounts', { and: [{ member: true }, PRIVATE_OR_OWN] }, '같은 가계부 사람은 계좌를 보고 쓴다. 나만 보기 계좌는 만든 사람만'),
      line('member', ['read', 'create', 'update', 'delete'], 'entries',
        { and: [{ member: true }, { parent: 'accounts', via: 'account', which: { member: true } }, { parent: 'accounts', via: 'account', which: PRIVATE_OR_OWN }] },
        '내역도 계좌와 같은 규칙'),
    ],
    derived: [
      { name: 'balance', kind: 'sum', of: 'entries.amount', groupBy: 'account', visibleTo: ['member'] },
    ],
    actions: [
      { name: 'create_book', who: ['member'], elevated: true, returns: 'ref', args: [{ name: 'p_title', type: 'text' }],
        text: '가계부를 만들면서 만든 사람을 구성원으로 넣는다',
        body: `begin atomic
  with b as (insert into ${books} (title) values (p_title) returning id),
       m as (insert into ${members} (book, member) select b.id, app_builder.uid() from b)
  select b.id from b;
end` },
      { name: 'transfer', who: ['member'], elevated: false, args: [{ name: 'p_from', type: 'ref' }, { name: 'p_to', type: 'ref' }, { name: 'p_amt', type: 'money' }],
        text: '계좌 간 이체: 두 줄을 한 번에. 상대 계좌가 안 보이면 전체가 취소된다',
        body: `begin atomic
  select app_builder.require(p_amt > 0 and p_from <> p_to, 'bad_transfer');
  select app_builder.require((select count(*) from ${accounts} a where a.id in (p_from, p_to)) = 2, 'account_not_visible');
  insert into ${entries} (book, account, amount, kind) select a.book, a.id, -p_amt, '이체' from ${accounts} a where a.id = p_from;
  insert into ${entries} (book, account, amount, kind) select a.book, a.id, p_amt, '이체' from ${accounts} a where a.id = p_to;
end` },
    ],
  };
}
module.exports = { ledger };
