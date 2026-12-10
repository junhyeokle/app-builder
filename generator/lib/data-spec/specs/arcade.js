// The cheat-proof spec (M2 goal 2). The heavy-app audit found apps that let the client raise its own daily limit,
// coins, hearts and stamp counts. Here every such value is either a platform LIMIT (a trigger the client cannot
// touch), an action_only column (only a server action writes it; a client insert is answered with the default),
// or a derived value computed from stored columns. scripts/data-spec-m2-probe.js attacks each one.
const line = (who, can, what, which, text, extra = {}) => ({ who, can, what, which, text, source: 'user', ...extra });

function arcade(app = 'arcade') {
  const wallet = `public.${app}__wallet`;
  return {
    specVersion: 1,
    app,
    roles: [],
    join: { method: 'invite_code' },
    tables: [
      { name: 'wallet', label: '지갑', owner: 'player', unique: [['player']],
        checks: [{ kind: 'not_negative', column: 'coins' }, { kind: 'range', column: 'hearts_stored', min: 0, max: 5 }],
        columns: [
          { name: 'player', label: '플레이어', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'nickname', label: '별명', type: 'text', max: 20 },
          { name: 'coins', label: '코인', type: 'int', default: 0, required: true, serverSet: { kind: 'action_only' } },
          { name: 'hearts_stored', label: '저장된 하트', type: 'int', default: 5, required: true, serverSet: { kind: 'action_only' } },
          { name: 'hearts_at', label: '하트 기준 시각', type: 'timestamp', serverSet: { kind: 'action_only' } },
          { name: 'bonus_at', label: '마지막 보너스', type: 'timestamp', serverSet: { kind: 'action_only' } },
        ] },
      { name: 'scores', label: '점수', owner: 'player', checks: [{ kind: 'range', column: 'points', min: 0, max: 1000000 }, { kind: 'range', column: 'level', min: 1, max: 99 }],
        columns: [
          { name: 'player', label: '플레이어', type: 'user', required: true, serverSet: { kind: 'uid' } },
          { name: 'points', label: '점수', type: 'int', required: true },
          { name: 'level', label: '레벨', type: 'int', required: true },
        ] },
    ],
    access: [
      line('member', ['read', 'create'], 'wallet', { own: true }, '플레이어는 자기 지갑을 보고 만든다'),
      line('member', ['update'], 'wallet', { own: true }, '별명만 직접 바꾼다', { fields: ['nickname'] }),
      line('member', ['read'], 'scores', { all: true }, '점수판은 모두가 본다'),
      line('member', ['create', 'delete'], 'scores', { own: true }, '플레이어는 자기 점수를 올리고 지운다'),
    ],
    limits: [{ table: 'scores', op: 'create', who: 'member', max: 5, per: 'day' }],
    derived: [
      { name: 'hearts_now', kind: 'time_refill', table: 'wallet', stored: 'hearts_stored', at: 'hearts_at', every: '30 minutes', max: 5, visibleTo: ['member'] },
      { name: 'best_score', kind: 'max', of: 'scores.points', groupBy: 'player', visibleTo: ['member'] },
    ],
    actions: [
      { name: 'start_game', who: ['member'], elevated: true, args: [{ name: 'p_nickname', type: 'text' }], text: '지갑이 없으면 만든다 (하트 5개)',
        body: `begin atomic
  insert into ${wallet} (nickname, hearts_at) values (p_nickname, now()) on conflict (player) do nothing;
end` },
      { name: 'claim_bonus', who: ['member'], elevated: true, text: '하루에 한 번 코인 10개',
        body: `begin atomic
  select app_builder.require(exists (select 1 from ${wallet} w where w.player = app_builder.uid() and (w.bonus_at is null or extract(epoch from now() - w.bonus_at) >= 86400)), 'bonus_not_ready');
  update ${wallet} set coins = coins + 10, bonus_at = now() where player = app_builder.uid();
end` },
      { name: 'spend_heart', who: ['member'], elevated: true, text: '하트 1개 쓰기 (30분에 1개씩 다시 차오른다)',
        body: `begin atomic
  select app_builder.require((select least(5, w.hearts_stored + greatest(0, coalesce(floor(extract(epoch from now() - w.hearts_at) / 1800), 0))) from ${wallet} w where w.player = app_builder.uid()) >= 1, 'no_hearts');
  update ${wallet} set hearts_stored = least(5, hearts_stored + greatest(0, coalesce(floor(extract(epoch from now() - hearts_at) / 1800), 0))::int) - 1, hearts_at = now() where player = app_builder.uid();
end` },
      { name: 'spend_coins', who: ['member'], elevated: true, args: [{ name: 'p_cost', type: 'int' }], text: '코인 쓰기: 모자라면 거절',
        body: `begin atomic
  select app_builder.require(p_cost > 0, 'bad_cost');
  select app_builder.require(coalesce((select w.coins from ${wallet} w where w.player = app_builder.uid()), 0) >= p_cost, 'not_enough_coins');
  update ${wallet} set coins = coins - p_cost where player = app_builder.uid();
end` },
    ],
  };
}
module.exports = { arcade };
