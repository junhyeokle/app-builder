// Round 3, H1: a copied column whose source table is NOT readable by everybody. Secrets are readable by their owner only; notes copy the pin of
// the secret they point at. Writing a note that points at somebody else's secret must neither read that secret nor store a note.
// The attack itself is in scripts/data-spec-r3-probe.js; here the generated matrix (create with a via the actor cannot read) and the
// mutation tests (the helper made SECURITY DEFINER again, the source check removed) are what keep the rule in place.
const line = (who, can, what, which, text, extra = {}) => ({ who, can, what, which, text, source: 'user', ...extra });

function lockbox(app = 'lockbox') {
  return {
    specVersion: 1,
    app,
    roles: [],
    join: { method: 'anyone' },
    tables: [
      { name: 'secrets', label: '비밀', owner: 'who',
        columns: [
          { name: 'who', label: '주인', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'pin', label: '핀', type: 'text', max: 50 },
        ] },
      { name: 'notes', label: '메모', owner: 'who',
        columns: [
          { name: 'who', label: '쓴 사람', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'secret_id', label: '비밀', type: 'ref', required: true, ref: { table: 'secrets', onDelete: 'cascade' } },
          { name: 'pin', label: '핀 사본', type: 'text', max: 50, serverSet: { kind: 'copy', from: { table: 'secrets', via: 'secret_id', column: 'pin' } } },
          { name: 'memo', label: '메모', type: 'text', max: 100 },
        ] },
    ],
    access: [
      line('member', ['read', 'create', 'update', 'delete'], 'secrets', { own: true }, '자기 비밀만 보고 쓴다'),
      line('member', ['read', 'create', 'update', 'delete'], 'notes', { own: true }, '자기 메모만 보고 쓴다'),
    ],
  };
}
module.exports = { lockbox };
