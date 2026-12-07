// A one-table spec for platform tests (join methods, roles, caps). Not a
// product spec: it exists so the migration's roster logic can be exercised
// through the real compiler.
function mini(app, { join = { method: 'invite_code' }, roles = [] } = {}) {
  return {
    specVersion: 1,
    app,
    roles,
    join,
    tables: [{
      name: 'notes', label: '메모', owner: 'author',
      columns: [
        { name: 'author', label: '작성자', type: 'user', required: true, serverSet: { kind: 'uid' } },
        { name: 'title', label: '제목', type: 'text', required: true, max: 100 },
      ],
    }],
    access: [
      { who: 'member', can: ['read', 'create'], what: 'notes', which: { all: true }, text: '회원은 메모를 보고 쓴다', source: 'user' },
      { who: 'member', can: ['update', 'delete'], what: 'notes', which: { own: true }, fields: ['title'], text: '쓴 사람만 고치고 지운다', source: 'user' },
    ],
  };
}
module.exports = { mini };
