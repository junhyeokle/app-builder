// Hand-written spec: the club board (design H, M1 first target). Join with an
// invite code, one role (회장 = president), posts and comments, authors edit
// their own, the president deletes anything. No model is involved.
// clubBoard('other') gives the same board under another app name (the "other
// app" in the cross-app tests).
function clubBoard(app = 'club') {
  return {
    specVersion: 1,
    app,
    roles: [{ name: 'president', label: '회장', grantedBy: { code: true }, max: 1, canSuspend: true }],
    join: { method: 'invite_code' },
    tables: [
      {
        name: 'posts', label: '게시글', owner: 'author',
        columns: [
          { name: 'author', label: '작성자', type: 'user', required: true, userOnDelete: 'cascade', serverSet: { kind: 'uid' } },
          { name: 'title', label: '제목', type: 'text', required: true, max: 200 },
          { name: 'body', label: '내용', type: 'text', required: true, max: 5000 },
        ],
      },
      {
        name: 'comments', label: '댓글', owner: 'author',
        columns: [
          { name: 'post_id', label: '글', type: 'ref', required: true, ref: { table: 'posts', onDelete: 'cascade' } },
          { name: 'author', label: '작성자', type: 'user', required: true, userOnDelete: 'cascade', serverSet: { kind: 'uid' } },
          { name: 'body', label: '내용', type: 'text', required: true, max: 1000 },
        ],
      },
    ],
    access: [
      { who: 'member', can: ['read'], what: 'posts', which: { all: true }, text: '회원은 모든 글을 본다', source: 'user' },
      { who: 'member', can: ['create'], what: 'posts', which: { all: true }, text: '회원은 글을 쓴다', source: 'user' },
      { who: 'member', can: ['update'], what: 'posts', which: { own: true }, fields: ['title', 'body'], text: '글은 쓴 사람만 고친다', source: 'user' },
      { who: 'member', can: ['delete'], what: 'posts', which: { own: true }, text: '쓴 사람은 자기 글을 지운다', source: 'user' },
      { who: { role: 'president' }, can: ['delete'], what: 'posts', which: { all: true }, text: '회장은 아무 글이나 지운다', source: 'user' },
      { who: 'member', can: ['read', 'create'], what: 'comments', which: { parent: 'posts', via: 'post_id', which: { all: true } }, text: '회원은 글에 달린 댓글을 보고 쓴다', source: 'user' },
      { who: 'member', can: ['update'], what: 'comments', which: { own: true }, fields: ['body'], text: '댓글은 쓴 사람만 고친다', source: 'user' },
      { who: 'member', can: ['delete'], what: 'comments', which: { own: true }, text: '쓴 사람은 자기 댓글을 지운다', source: 'user' },
      { who: { role: 'president' }, can: ['delete'], what: 'comments', which: { all: true }, text: '회장은 아무 댓글이나 지운다', source: 'user' },
    ],
  };
}

module.exports = { clubBoard };
