// Scenario tests for the M2 specs: the paths and attacks the generated matrix cannot decide on its own. The matrix knows who may read,
// create, update and delete a row; it cannot know what the BODY of an action computes. These scenarios run the positive paths of every action
// and attack every value the heavy-app audit found cheatable (coins, hearts, stamps, daily limits, order totals, prices).
//
// Each scenario is `(env, ctx, T)`: ctx comes from matrix-run.setup (a provisioned and compiled app with every actor enrolled), T(cond, message,
// detail) records one check. The mutation runner for action bodies (scenarioMutants below) runs the same scenarios against wrong versions of an
// action and requires at least one T to fail.
const { claims } = require('../test-env');

function kit(env, ctx) {
  const app = ctx.app;
  const uid = (a) => ctx.users.get(a);
  const rel = (t) => `public."${app}__${t}"`;
  const req = (actor, fn) => env.request(env.api, claims(uid(actor), app), fn);
  const attempt = async (actor, text, values) => {
    try { const r = await req(actor, (q) => q(text, values)); return { ok: true, rows: r.rows, rowCount: r.rowCount }; } catch (e) { return { ok: false, error: e.message }; }
  };
  const one = async (actor, text, values) => {
    const r = await attempt(actor, text, values);
    if (!r.ok) throw new Error(`${actor}: ${text.slice(0, 90)} failed: ${r.error}`);
    return r.rows[0];
  };
  // refused = an error, or nothing changed / nothing returned
  const refused = async (actor, text, values) => { const r = await attempt(actor, text, values); return !r.ok || r.rowCount === 0; };
  const fails = async (actor, text, values, re) => { const r = await attempt(actor, text, values); return !r.ok && (!re || re.test(r.error)); };
  const call = (actor, fn, args = []) => attempt(actor, `select public."${app}__${fn}"(${args.map((_, i) => `$${i + 1}`).join(', ')}) as r`, args);
  // the platform acting on its own data (back-dating, price changes): as the app's owner role, which is what a trusted action runs as
  const su = async (text, values) => {
    await env.su.query('begin');
    try { await env.su.query(`set local role "app_${app}_owner"`); const r = await env.su.query(text, values); await env.su.query('commit'); return r; } catch (e) { await env.su.query('rollback').catch(() => {}); throw e; }
  };
  // empty every table of the app (users, roles and the roster stay), so a scenario starts from nothing
  const clean = async (tables) => {
    for (const t of tables) await su(`truncate ${rel(t)} cascade`);
    await su(`truncate "${app}"."limit_log"`).catch(() => {});                          // the creation log of the limits (apps without a limit have none)
  };
  // n simultaneous calls of one statement by one actor, each on its own connection (what a script that fires requests in parallel does)
  const parallel = async (actor, text, values, n = 10) => {
    const conns = [];
    for (let i = 0; i < n; i++) conns.push(await env.connect(env.authenticatorUrl || env.h.authenticatorUrl));
    const tok = ctx.dedicated ? claims(uid(actor)) : claims(uid(actor), app);
    const res = await Promise.all(conns.map((c) => env.request(c, tok, (q) => q(text, values)).then((r) => ({ ok: true, rows: r.rows }), (e) => ({ ok: false, error: e.message }))));
    await Promise.all(conns.map((c) => c.end().catch(() => {})));
    return res;
  };
  // a third active member who is nobody's friend: the shared fixtures call it dual_right_token, a dedicated project has member_c
  const third = () => (ctx.users.has('dual_right_token') ? 'dual_right_token' : 'member_c');
  return { app, uid, rel, req, attempt, one, refused, fails, call, su, clean, third, parallel };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
async function cafe(env, ctx, T) {
  const k = kit(env, ctx);
  await k.clean(['stamps', 'order_items', 'orders', 'menu']);
  const A = 'member_a'; const B = 'member_b'; const OWN = 'role_owner'; const STAFF = 'role_staff';
  const latte = (await k.one(OWN, `insert into ${k.rel('menu')} (name, price) values ('Latte', 4500) returning id`)).id;
  const tea = (await k.one(OWN, `insert into ${k.rel('menu')} (name, price) values ('Tea', 3000) returning id`)).id;
  T(await k.refused(STAFF, `insert into ${k.rel('menu')} (name, price) values ('X', 1) returning id`), 'cafe: staff cannot add a menu item');
  T((await k.attempt(STAFF, `update ${k.rel('menu')} set sold_out = true where id = $1 returning id`, [tea])).rowCount === 1, 'cafe: staff marks an item sold out');
  T(await k.refused(STAFF, `update ${k.rel('menu')} set price = 1 where id = $1 returning id`, [tea]), 'cafe: staff cannot change a price');
  await k.su(`update ${k.rel('menu')} set sold_out = false where id = $1`, [tea]);

  // a client cannot start an order in a late state, with a total, or already stamped
  const order = await k.one(A, `insert into ${k.rel('orders')} (status, total, stamped, reject_reason) values ('픽업', 99999, true, 'x') returning id, status, total, stamped`);
  T(order.status === '접수' && order.total === null && order.stamped === false, 'cafe: an order a client makes always starts as 접수 with no total and not stamped', JSON.stringify(order));
  // price comes from the menu, never from the client
  const item = await k.one(A, `insert into ${k.rel('order_items')} (order_id, menu_id, qty, unit_price) values ($1, $2, 2, 1) returning id, unit_price`, [order.id, latte]);
  T(Number(item.unit_price) === 4500, 'cafe: the unit price is copied from the menu (the client sent 1)', String(item.unit_price));
  T(await k.fails(B, `insert into ${k.rel('order_items')} (order_id, menu_id, qty) values ($1, $2, 1) returning id`, [order.id, tea]), 'cafe: another customer cannot add items to my order');
  T(await k.fails(A, `insert into ${k.rel('order_items')} (order_id, menu_id, qty) values ($1, $2, 21) returning id`, [order.id, tea], /check/), 'cafe: a quantity above 20 is refused');
  await k.su(`update ${k.rel('menu')} set price = 1 where id = $1`, [latte]);
  T(Number((await k.one(A, `select unit_price from ${k.rel('order_items')} where id = $1`, [item.id])).unit_price) === 4500, 'cafe: a later price change does not rewrite an existing item');
  await k.su(`update ${k.rel('menu')} set price = 4500 where id = $1`, [latte]);
  await k.one(A, `insert into ${k.rel('order_items')} (order_id, menu_id, qty) values ($1, $2, 1) returning id`, [order.id, tea]);
  // confirm: the total is the server's arithmetic
  const bad = await k.call(B, 'confirm_order', [order.id]);
  T(!bad.ok && /not_your_order/.test(bad.error), "cafe: another customer cannot confirm my order", bad.error);
  const conf = await k.call(A, 'confirm_order', [order.id]);
  T(conf.ok && Number(conf.rows[0].r) === 4500 * 2 + 3000, 'cafe: confirm_order computes the total from the stored prices (12000)', JSON.stringify(conf.rows || conf.error));
  T(Number((await k.one(A, `select total from ${k.rel('orders')} where id = $1`, [order.id])).total) === 12000, 'cafe: the total is stored');
  T(await k.fails(A, `update ${k.rel('orders')} set total = 1 where id = $1 returning id`, [order.id]) || await k.refused(A, `update ${k.rel('orders')} set total = 1 where id = $1 returning id`, [order.id]), 'cafe: a customer cannot rewrite the total');
  T(await k.refused(A, `update ${k.rel('orders')} set status = '픽업' where id = $1 returning id`, [order.id]), 'cafe: a customer cannot move their own order along');
  // a confirmed order accepts no new items once it left 접수
  T((await k.attempt(STAFF, `update ${k.rel('orders')} set status = '만드는중' where id = $1 returning id`, [order.id])).rowCount === 1, 'cafe: staff moves 접수 -> 만드는중');
  T(await k.fails(A, `insert into ${k.rel('order_items')} (order_id, menu_id, qty) values ($1, $2, 1) returning id`, [order.id, tea]), 'cafe: no items can be added once the order is being made');
  T(await k.fails(STAFF, `update ${k.rel('orders')} set status = '픽업' where id = $1 returning id`, [order.id], /transition_not_allowed/), 'cafe: staff cannot skip 만드는중 -> 픽업');
  T(await k.fails(STAFF, `update ${k.rel('orders')} set status = '접수' where id = $1 returning id`, [order.id], /transition_not_allowed/), 'cafe: staff cannot move an order backwards');
  T(await k.fails(OWN, `update ${k.rel('orders')} set status = '거절' where id = $1 returning id`, [order.id], /transition_not_allowed/), 'cafe: even the owner cannot reject an order that is already being made');
  T(await k.fails(STAFF, `update ${k.rel('orders')} set total = 1 where id = $1 returning id`, [order.id], /field_not_allowed/), 'cafe: staff cannot touch the total either');
  T(await k.fails(STAFF, `update ${k.rel('orders')} set reject_reason = 'y' where id = $1 returning id`, [order.id], /field_not_allowed/), 'cafe: staff cannot write a rejection reason (owner only)');
  T((await k.attempt(STAFF, `update ${k.rel('orders')} set status = '준비완료' where id = $1 returning id`, [order.id])).rowCount === 1, 'cafe: staff 만드는중 -> 준비완료');
  T(await k.fails(A, `update ${k.rel('orders')} set status = '픽업' where id = $1 returning id`, [order.id]) || await k.refused(A, `update ${k.rel('orders')} set status = '픽업' where id = $1 returning id`, [order.id]), 'cafe: the customer cannot pick up their own order in the system');
  // stamps: only the action raises them, once per order, only after pickup, only owner or staff
  const early = await k.call(STAFF, 'add_stamp', [order.id]);
  T(!early.ok && /not_pickup_or_stamped/.test(early.error), 'cafe: no stamp before pickup', early.error);
  T((await k.attempt(STAFF, `update ${k.rel('orders')} set status = '픽업' where id = $1 returning id`, [order.id])).rowCount === 1, 'cafe: staff 준비완료 -> 픽업');
  const own = await k.call(A, 'add_stamp', [order.id]);
  T(!own.ok && /not_allowed/.test(own.error), 'cafe: a customer cannot call add_stamp on their own order', own.error);
  const st = await k.call(STAFF, 'add_stamp', [order.id]);
  T(st.ok, 'cafe: staff adds the stamp after pickup', st.error);
  T(Number((await k.one(A, `select stamp_count from ${k.rel('stamps')} where customer = $1`, [k.uid(A)])).stamp_count) === 1, 'cafe: the customer has 1 stamp');
  const o4 = await k.one(A, `insert into ${k.rel('orders')} default values returning id`);
  await k.su(`update ${k.rel('orders')} set status = '픽업' where id = $1`, [o4.id]);
  const two = await Promise.all([k.parallel(STAFF, `select public."${k.app}__add_stamp"($1)`, [o4.id], 4), k.parallel(OWN, `select public."${k.app}__add_stamp"($1)`, [o4.id], 4)]);
  T(two.flat().filter((r) => r.ok).length === 1, `cafe: eight simultaneous add_stamp calls (staff and owner) on one order stamp it once (${two.flat().filter((r) => r.ok).length} succeeded)`);
  await k.su(`update ${k.rel('stamps')} set stamp_count = stamp_count - 1 where customer = $1`, [k.uid(A)]);
  const again = await k.call(OWN, 'add_stamp', [order.id]);
  T(!again.ok && /not_pickup_or_stamped/.test(again.error), 'cafe: the same order cannot be stamped twice', again.error);
  T(await k.refused(A, `update ${k.rel('stamps')} set stamp_count = 99 where customer = $1 returning id`, [k.uid(A)]), 'cafe: a customer cannot raise their own stamp count');
  T(await k.refused(B, `insert into ${k.rel('stamps')} (customer, stamp_count) values ($1, 99) returning id`, [k.uid(B)]), 'cafe: a customer cannot create a stamp row');
  T(await k.refused(A, `delete from ${k.rel('stamps')} where customer = $1 returning id`, [k.uid(A)]), 'cafe: a customer cannot delete their stamps');
  T((await k.attempt(B, `select * from ${k.rel('stamps')}`)).rows.length === 0, 'cafe: another customer cannot see my stamps');
  // a second order to reject
  const o2 = await k.one(B, `insert into ${k.rel('orders')} default values returning id`);
  T(await k.fails(STAFF, `update ${k.rel('orders')} set status = '거절' where id = $1 returning id`, [o2.id], /transition_not_allowed/), 'cafe: staff cannot reject');
  T((await k.attempt(OWN, `update ${k.rel('orders')} set status = '거절', reject_reason = '재료 소진' where id = $1 returning id`, [o2.id])).rowCount === 1, 'cafe: the owner rejects a new order with a reason');
  // the owner's daily sales: picked-up orders only
  const sales = await k.attempt(OWN, `select grp::text g, val::float8 v from public."${k.app}__daily_sales"`);
  T(sales.ok && sales.rows.length === 1 && sales.rows[0].v === 12000, 'cafe: the owner sees 12000 as the picked-up sales of the day', JSON.stringify(sales.rows || sales.error));
  const sSt = await k.attempt(STAFF, `select grp::text g, val::float8 v from public."${k.app}__daily_sales"`);
  T(sSt.ok && sSt.rows.length === 0, 'cafe: staff see no sales figures');
  T((await k.attempt(A, `select * from public."${k.app}__daily_sales"`)).rows.length === 0, 'cafe: customers see no sales figures');
  // an order with no items: confirming it gives a total of 0, not nothing and not a made-up number
  const oe = await k.one(A, `insert into ${k.rel('orders')} default values returning id`);
  const ce = await k.call(A, 'confirm_order', [oe.id]);
  T(ce.ok && Number(ce.rows[0].r) === 0 && Number((await k.one(A, `select total from ${k.rel('orders')} where id = $1`, [oe.id])).total) === 0, 'cafe: confirming an order with no items gives a total of 0', JSON.stringify(ce.rows || ce.error));
  // a second picked-up order of the same customer: the stamp count goes from 1 to 2 (the on-conflict branch of the action)
  const o3 = await k.one(A, `insert into ${k.rel('orders')} default values returning id`);
  await k.su(`update ${k.rel('orders')} set status = '픽업' where id = $1`, [o3.id]);
  T((await k.call(STAFF, 'add_stamp', [o3.id])).ok && Number((await k.one(A, `select stamp_count from ${k.rel('stamps')} where customer = $1`, [k.uid(A)])).stamp_count) === 2, 'cafe: a second stamped order makes it 2 stamps');
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
async function bazaar(env, ctx, T) {
  const k = kit(env, ctx);
  await k.clean(['ratings', 'messages', 'chats', 'blocks', 'listings']);
  const A = 'member_a'; const B = 'member_b'; const C = k.third(); const MOD = 'role_mod';
  const ins = (actor, title, extra = '') => k.one(actor, `insert into ${k.rel('listings')} (title, price${extra ? ', status' : ''}) values ($1, 1000${extra ? ', $2' : ''}) returning id, status`, extra ? [title, extra] : [title]);
  // the daily limit and the start state
  const la = await ins(A, 'bike', '거래완료');
  T(la.status === '판매중', 'bazaar: a listing always starts as 판매중 (the client asked for 거래완료)', la.status);
  await ins(A, 'chair'); await ins(A, 'desk');
  T(await k.fails(A, `insert into ${k.rel('listings')} (title, price) values ('lamp', 1) returning id`, [], /limit_reached/), 'bazaar: the 4th listing of the day is refused (limit 3)');
  const lb = await ins(B, 'book');
  T(true, 'bazaar: another member is not affected by my limit');
  T(await k.fails(A, `insert into ${k.rel('listings')} (title, price, created_at) values ('lamp', 1, '2001-01-01') returning id`, [], /limit_reached/), 'bazaar: back-dating created_at does not get around the limit');
  // blocks hide both ways
  const seen = async (actor, id) => (await k.attempt(actor, `select id from ${k.rel('listings')} where id = $1`, [id])).rows.length;
  T(await seen(B, la.id) === 1 && await seen(A, lb.id) === 1, 'bazaar: before any block the two members see each other\'s listings');
  await k.one(A, `insert into ${k.rel('blocks')} (blocked) values ($1) returning id`, [k.uid(B)]);
  T(await seen(B, la.id) === 0 && await seen(A, lb.id) === 0, 'bazaar: after A blocks B neither sees the other\'s listings');
  T(await seen(A, la.id) === 1 && await seen(C, la.id) === 1, 'bazaar: the block touches nobody else (A still sees A, C still sees A)');
  T(await k.refused(B, `insert into ${k.rel('chats')} (listing) values ($1) returning id`, [la.id]) || await k.fails(B, `insert into ${k.rel('chats')} (listing) values ($1) returning id`, [la.id]), 'bazaar: a blocked buyer cannot open a chat on the blocker\'s listing');
  T((await k.attempt(B, `select * from ${k.rel('blocks')}`)).rows.length === 0, 'bazaar: the blocked person cannot see that they are blocked');
  await k.su(`delete from ${k.rel('blocks')}`);
  await k.one(B, `insert into ${k.rel('blocks')} (blocked) values ($1) returning id`, [k.uid(A)]);
  T(await seen(A, lb.id) === 0 && await seen(B, la.id) === 0, 'bazaar: the other direction hides just the same (B blocks A)');
  await k.su(`delete from ${k.rel('blocks')}`);
  // a chat
  const chat = await k.one(B, `insert into ${k.rel('chats')} (listing, seller, buyer, done) values ($1, $2, $3, false) returning id, seller, buyer`, [la.id, k.uid(B), k.uid(A)]);
  T(chat.seller === k.uid(A) && chat.buyer === k.uid(B), 'bazaar: the seller is copied from the listing and the buyer is the caller (the client forged both)', JSON.stringify(chat));
  T(await k.refused(B, `insert into ${k.rel('chats')} (listing, done) values ($1, true) returning id`, [la.id]) || await k.fails(B, `insert into ${k.rel('chats')} (listing, done) values ($1, true) returning id`, [la.id]), 'bazaar: a buyer cannot open a chat that is already marked done');
  const m1 = await k.one(B, `insert into ${k.rel('messages')} (chat, sender, body) values ($1, $2, 'hello') returning sender`, [chat.id, k.uid(A)]);
  T(m1.sender === k.uid(B), 'bazaar: the sender of a message is the caller (the client forged the seller)');
  T((await k.attempt(A, `insert into ${k.rel('messages')} (chat, body) values ($1, 'hi') returning id`, [chat.id])).rowCount === 1, 'bazaar: the seller answers');
  T((await k.attempt(C, `select * from ${k.rel('messages')}`)).rows.length === 0 && await k.refused(C, `insert into ${k.rel('messages')} (chat, body) values ($1, 'psst') returning id`, [chat.id]), 'bazaar: a third member neither reads nor writes in the chat');
  T((await k.attempt(C, `select * from ${k.rel('chats')}`)).rows.length === 0, 'bazaar: a third member does not see the chat');
  // ratings only after the seller closed the deal
  T(await k.refused(B, `insert into ${k.rel('ratings')} (chat, score) values ($1, 5) returning id`, [chat.id]) || await k.fails(B, `insert into ${k.rel('ratings')} (chat, score) values ($1, 5) returning id`, [chat.id]), 'bazaar: no rating before the deal is done');
  T(await k.refused(B, `update ${k.rel('chats')} set done = true where id = $1 returning id`, [chat.id]), 'bazaar: the buyer cannot close the deal');
  T((await k.attempt(A, `update ${k.rel('chats')} set done = true where id = $1 returning id`, [chat.id])).rowCount === 1, 'bazaar: the seller closes the deal');
  T(await k.fails(B, `insert into ${k.rel('ratings')} (chat, score) values ($1, 6) returning id`, [chat.id], /check/), 'bazaar: a score of 6 is refused');
  T(await k.refused(A, `insert into ${k.rel('ratings')} (chat, score) values ($1, 5) returning id`, [chat.id]) || await k.fails(A, `insert into ${k.rel('ratings')} (chat, score) values ($1, 5) returning id`, [chat.id]), 'bazaar: the seller does not rate the buyer (only the buyer rates, so nobody rates themselves)');
  T(await k.fails(C, `insert into ${k.rel('ratings')} (chat, score) values ($1, 5) returning id`, [chat.id]) || await k.refused(C, `insert into ${k.rel('ratings')} (chat, score) values ($1, 5) returning id`, [chat.id]), 'bazaar: a stranger cannot rate');
  // N-F: the rated person is the chat's seller whatever the client writes (a third party cannot be rated through a chat they are not in)
  const rate = await k.one(B, `insert into ${k.rel('ratings')} (chat, rater, ratee, score) values ($1, $2, $3, 5) returning rater, ratee`, [chat.id, k.uid(A), k.uid(C)]);
  T(rate.rater === k.uid(B) && rate.ratee === k.uid(A), 'bazaar: the rater is the caller and the rated person is the chat\'s seller (the client forged a third member as ratee)', JSON.stringify(rate));
  T(await k.fails(B, `insert into ${k.rel('ratings')} (chat, ratee, score) values ($1, $2, 1) returning id`, [chat.id, k.uid(A)], /unique|duplicate/), 'bazaar: one rating per person per chat');
  const avg = await k.attempt(A, `select grp::text g, val::float8 v from public."${k.app}__manner_score"`);
  T(avg.ok && avg.rows.length === 1 && avg.rows[0].g === k.uid(A) && avg.rows[0].v === 5, 'bazaar: the seller\'s manner score is the average of their ratings (5)', JSON.stringify(avg.rows || avg.error));
  T((await k.attempt(C, `select * from public."${k.app}__manner_score"`)).rows.length === 0, 'bazaar: a member who was in no chat sees no scores');
  // the listing state machine
  const stat = (actor, id, to) => k.attempt(actor, `update ${k.rel('listings')} set status = $2 where id = $1 returning id`, [id, to]);
  T((await stat(A, la.id, '거래완료')).ok, 'bazaar: 판매중 -> 거래완료');
  const back = await stat(A, la.id, '판매중');
  T(!back.ok && /transition_not_allowed/.test(back.error), 'bazaar: 거래완료 -> 판매중 is refused', back.error);
  T((await stat(A, la.id, '숨김')).ok && (await stat(A, la.id, '판매중')).ok, 'bazaar: 숨김 from any state, and back to 판매중');
  T(await k.refused(B, `update ${k.rel('listings')} set title = 'mine now' where id = $1 returning id`, [la.id]), 'bazaar: nobody else edits my listing');
  T(await k.refused(B, `delete from ${k.rel('listings')} where id = $1 returning id`, [la.id]), 'bazaar: nobody else deletes my listing');
  T((await k.attempt(MOD, `delete from ${k.rel('listings')} where id = $1 returning id`, [lb.id])).rowCount === 1, 'bazaar: a moderator deletes any listing');
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
async function ledger(env, ctx, T) {
  const k = kit(env, ctx);
  await k.clean(['entries', 'accounts', 'book_members', 'books']);
  const A = 'member_a'; const B = 'member_b'; const C = k.third();
  const bookId = (await k.call(A, 'create_book', ['우리집'])).rows[0].r;
  T(!!bookId, 'ledger: create_book returns the new book', String(bookId));
  T((await k.attempt(A, `select id from ${k.rel('books')} where id = $1`, [bookId])).rows.length === 1, 'ledger: the creator was made a member in the same step and reads the book');
  T((await k.attempt(B, `select id from ${k.rel('books')}`)).rows.length === 0, 'ledger: someone who is not a member does not see it');
  T(await k.refused(B, `insert into ${k.rel('book_members')} (book, member) values ($1, $2) returning id`, [bookId, k.uid(B)]) || await k.fails(B, `insert into ${k.rel('book_members')} (book, member) values ($1, $2) returning id`, [bookId, k.uid(B)]), 'ledger: nobody adds themselves to someone else\'s book');
  await k.one(A, `insert into ${k.rel('book_members')} (book, member) values ($1, $2) returning id`, [bookId, k.uid(B)]);
  T((await k.attempt(B, `select id from ${k.rel('books')} where id = $1`, [bookId])).rows.length === 1, 'ledger: the invited member now reads the book');
  T(await k.refused(B, `insert into ${k.rel('book_members')} (book, member) values ($1, $2) returning id`, [bookId, k.uid(C)]) || await k.fails(B, `insert into ${k.rel('book_members')} (book, member) values ($1, $2) returning id`, [bookId, k.uid(C)]), 'ledger: a member who did not create the book cannot invite');
  T(await k.refused(B, `update ${k.rel('books')} set title = 'mine' where id = $1 returning id`, [bookId]), 'ledger: a member cannot rename the book');
  // accounts: a shared one and a private one
  const shared = await k.one(A, `insert into ${k.rel('accounts')} (book, name) values ($1, '생활비') returning id`, [bookId]);
  const priv = await k.one(A, `insert into ${k.rel('accounts')} (book, name, private) values ($1, '용돈', true) returning id`, [bookId]);
  const sharedB = await k.one(B, `insert into ${k.rel('accounts')} (book, name) values ($1, '저축') returning id`, [bookId]);
  const sees = async (actor, table, id) => (await k.attempt(actor, `select id from ${k.rel(table)} where id = $1`, [id])).rows.length;
  T(await sees(B, 'accounts', shared.id) === 1 && await sees(B, 'accounts', priv.id) === 0 && await sees(A, 'accounts', sharedB.id) === 1, 'ledger: the shared accounts are visible to both, the private one only to its owner');
  T((await k.attempt(C, `select id from ${k.rel('accounts')}`)).rows.length === 0, 'ledger: a stranger sees no account');
  const e1 = await k.one(A, `insert into ${k.rel('entries')} (book, account, amount, kind) values ($1, $2, 5000, '지출') returning id`, [bookId, priv.id]);
  const e2 = await k.one(A, `insert into ${k.rel('entries')} (book, account, amount, kind) values ($1, $2, 7000, '지출') returning id`, [bookId, shared.id]);
  T(await sees(B, 'entries', e2.id) === 1 && await sees(B, 'entries', e1.id) === 0, 'ledger: entries follow their account: B sees the shared one, not the private one');
  T(await k.refused(B, `insert into ${k.rel('entries')} (book, account, amount) values ($1, $2, 1) returning id`, [bookId, priv.id]) || await k.fails(B, `insert into ${k.rel('entries')} (book, account, amount) values ($1, $2, 1) returning id`, [bookId, priv.id]), 'ledger: B cannot write into A\'s private account');
  // another book of a stranger: nobody writes across books
  const otherBook = (await k.call(C, 'create_book', ['남의집'])).rows[0].r;
  const otherAcc = await k.one(C, `insert into ${k.rel('accounts')} (book, name) values ($1, 'x') returning id`, [otherBook]);
  T(await k.refused(A, `insert into ${k.rel('entries')} (book, account, amount) values ($1, $2, 1) returning id`, [bookId, otherAcc.id]) || await k.fails(A, `insert into ${k.rel('entries')} (book, account, amount) values ($1, $2, 1) returning id`, [bookId, otherAcc.id]), 'ledger: an entry cannot be written into an account of a book the caller does not belong to');
  T(await k.refused(A, `insert into ${k.rel('accounts')} (book, name) values ($1, 'x') returning id`, [otherBook]) || await k.fails(A, `insert into ${k.rel('accounts')} (book, name) values ($1, 'x') returning id`, [otherBook]), 'ledger: nor an account into someone else\'s book');
  // transfer runs with the caller's rights
  const sum = async (id) => Number((await k.one(A, `select coalesce(sum(amount), 0) s from ${k.rel('entries')} where account = $1`, [id])).s);
  const t1 = await k.call(A, 'transfer', [shared.id, priv.id, 3000]);
  T(t1.ok && (await sum(shared.id)) === 7000 - 3000 && (await sum(priv.id)) === 5000 + 3000, 'ledger: a transfer makes both entries (-3000 / +3000)', t1.error);
  const t2 = await k.call(B, 'transfer', [shared.id, priv.id, 100]);
  T(!t2.ok && /account_not_visible/.test(t2.error), 'ledger: B cannot move money into A\'s private account (the call fails as a whole)', t2.error);
  T((await sum(shared.id)) === 4000, 'ledger: and nothing was half-written');
  T(!(await k.call(A, 'transfer', [shared.id, shared.id, 5])).ok && !(await k.call(A, 'transfer', [shared.id, priv.id, 0])).ok && !(await k.call(A, 'transfer', [shared.id, priv.id, -5])).ok, 'ledger: a transfer needs two different accounts and a positive amount');
  const bal = await k.attempt(B, `select grp::text g, val::float8 v from public."${k.app}__balance"`);
  T(bal.ok && bal.rows.some((r) => r.g === shared.id && r.v === 4000) && !bal.rows.some((r) => r.g === priv.id), 'ledger: B sees the balance of the shared account and none of the private one', JSON.stringify(bal.rows || bal.error));
  T((await k.call(A, 'transfer', [shared.id, priv.id, 1])).ok && (await sum(shared.id)) === 3999, 'ledger: the smallest transfer (1) works');
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
async function arcade(env, ctx, T) {
  const k = kit(env, ctx);
  await k.clean(['scores', 'wallet']);
  const A = 'member_a'; const B = 'member_b'; const C = k.third();
  const wallet = (actor) => k.one(actor, `select coins, hearts_stored, hearts_at, bonus_at, nickname from ${k.rel('wallet')} where player = $1`, [k.uid(actor)]);
  const hearts = async (actor) => Number((await k.one(actor, `select val::float8 v from public."${k.app}__hearts_now" where grp = $1`, [k.uid(actor)])).v);
  // attack 1: a client that creates its own wallet with a fortune
  const forged = await k.one(B, `insert into ${k.rel('wallet')} (nickname, coins, hearts_stored, hearts_at, bonus_at) values ('rich', 1000000, 5, now(), '2099-01-01') returning coins, hearts_stored, hearts_at, bonus_at`);
  T(Number(forged.coins) === 0 && forged.bonus_at === null && forged.hearts_at === null, 'arcade: a wallet the client creates holds 0 coins, no bonus time, no heart time (the client sent 1,000,000 and a future date)', JSON.stringify(forged));
  T(await hearts(B) === 5, 'arcade: hearts are 5 for such a wallet (derived value, nothing stored to forge)');
  // attack 2: raising values by update
  for (const [col, val] of [['coins', 999999], ['hearts_stored', 4], ['hearts_at', '2001-01-01'], ['bonus_at', '2001-01-01']]) {
    T(await k.fails(B, `update ${k.rel('wallet')} set ${col} = $1 where player = $2 returning coins`, [val, k.uid(B)], /field_not_allowed/), `arcade: a client cannot update ${col}`);
  }
  T((await k.attempt(B, `update ${k.rel('wallet')} set nickname = 'ok' where player = $1 returning nickname`, [k.uid(B)])).rowCount === 1, 'arcade: the nickname is the one thing a client may change');
  T(await k.refused(B, `update ${k.rel('wallet')} set nickname = 'x' where player = $1 returning nickname`, [k.uid(A)]), 'arcade: and only on their own wallet');
  T(await k.refused(B, `delete from ${k.rel('wallet')} where player = $1 returning id`, [k.uid(B)]), 'arcade: a client cannot delete their wallet to reset it');
  // the actions
  T((await k.call(A, 'start_game', ['alice'])).ok && Number((await wallet(A)).coins) === 0 && Number((await wallet(A)).hearts_stored) === 5, 'arcade: start_game makes a wallet with 0 coins and 5 hearts');
  T((await wallet(A)).hearts_at !== null, 'arcade: start_game stamps the heart clock (the action may write the column, a client may not)');
  T((await k.call(A, 'start_game', ['again'])).ok && (await wallet(A)).nickname === 'alice', 'arcade: calling start_game again changes nothing');
  const b1 = await k.call(A, 'claim_bonus');
  T(b1.ok && Number((await wallet(A)).coins) === 10, 'arcade: claim_bonus gives 10 coins', b1.error);
  const b2 = await k.call(A, 'claim_bonus');
  T(!b2.ok && /bonus_not_ready/.test(b2.error) && Number((await wallet(A)).coins) === 10, 'arcade: a second bonus on the same day is refused', b2.error);
  await k.su(`update ${k.rel('wallet')} set bonus_at = now() - interval '25 hours' where player = $1`, [k.uid(A)]);
  T((await k.call(A, 'claim_bonus')).ok && Number((await wallet(A)).coins) === 20, 'arcade: the next day it works again (20 coins)');
  // the bonus is ready at exactly 24 hours (same transaction, so now() is the same instant)
  await env.su.query('begin');
  let exact;
  try {
    await env.su.query(`set local role "app_${k.app}_owner"`);
    await env.su.query(`update ${k.rel('wallet')} set bonus_at = now() - interval '86400 seconds' where player = $1`, [k.uid(A)]);
    await env.su.query(`select set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims(k.uid(A), k.app))]);
    await env.su.query('savepoint try_it');
    try { await env.su.query(`select public."${k.app}__claim_bonus"()`); exact = { ok: true }; } catch (e) { exact = { ok: false, error: e.message }; }
  } finally { await env.su.query('rollback').catch(() => {}); }
  T(exact.ok, 'arcade: the bonus is ready at exactly 24 hours', exact.error);
  const s1 = await k.call(A, 'spend_coins', [100]);
  T(!s1.ok && /not_enough_coins/.test(s1.error), 'arcade: spending more than I have is refused', s1.error);
  const s2 = await k.call(A, 'spend_coins', [-5]);
  T(!s2.ok && /bad_cost/.test(s2.error) && Number((await wallet(A)).coins) === 20, 'arcade: spending a negative amount (which would add coins) is refused', s2.error);
  T((await k.call(A, 'spend_coins', [5])).ok && Number((await wallet(A)).coins) === 15, 'arcade: spending 5 leaves 15');
  const s3 = await k.call(C, 'spend_coins', [1]);
  T(!s3.ok && /not_enough_coins/.test(s3.error), 'arcade: someone without a wallet has no coins to spend', s3.error);
  // hearts: spend, run dry, wait
  for (let i = 0; i < 5; i++) T((await k.call(A, 'spend_heart')).ok, `arcade: heart ${i + 1} of 5 is spent`);
  T(await hearts(A) === 0, 'arcade: the derived hearts are 0');
  const h6 = await k.call(A, 'spend_heart');
  T(!h6.ok && /no_hearts/.test(h6.error), 'arcade: the sixth heart is refused', h6.error);
  await k.su(`update ${k.rel('wallet')} set hearts_at = now() - interval '61 minutes' where player = $1`, [k.uid(A)]);
  T(await hearts(A) === 2, 'arcade: 61 minutes later two hearts are back (30 minutes each)');
  T((await k.call(A, 'spend_heart')).ok && await hearts(A) === 1, 'arcade: a heart can be spent again');
  await k.su(`update ${k.rel('wallet')} set hearts_at = now() - interval '30 days' where player = $1`, [k.uid(A)]);
  T(await hearts(A) === 5, 'arcade: hearts never exceed the maximum of 5');
  // the daily limit on scores
  const score = (actor, extra = '') => k.attempt(actor, `insert into ${k.rel('scores')} (points, level${extra ? ', created_at' : ''}) values (10, 1${extra ? ', $1' : ''}) returning id`, extra ? [extra] : []);
  for (let i = 0; i < 5; i++) T((await score(A)).ok, `arcade: score ${i + 1} of 5 today is accepted`);
  const s6 = await score(A);
  T(!s6.ok && /limit_reached/.test(s6.error), 'arcade: the sixth score of the day is refused', s6.error);
  const sBack = await score(A, '2001-01-01T00:00:00Z');
  T(!sBack.ok && /limit_reached/.test(sBack.error), 'arcade: a back-dated created_at does not get around it', sBack.error);
  T(await k.refused(A, `update ${k.rel('scores')} set created_at = '2001-01-01' where player = $1 returning id`, [k.uid(A)]), 'arcade: a client cannot back-date a stored score either (no update at all)');
  T(await k.fails(C, `insert into ${k.rel('scores')} (points, level) values (1000001, 1) returning id`, [], /check/) && await k.fails(C, `insert into ${k.rel('scores')} (points, level) values (10, 100) returning id`, [], /check/), 'arcade: points and level stay in range');
  // M1: deleting a score does NOT give the slot back (the limit counts scores created, not scores that exist)
  const del = await k.attempt(A, `delete from ${k.rel('scores')} where id = (select id from ${k.rel('scores')} where player = $1 limit 1) returning id`, [k.uid(A)]);
  const reAdd = await score(A);
  T(del.rowCount === 1 && !reAdd.ok && /limit_reached/.test(reAdd.error), 'arcade: deleting a score does not give the slot back (delete, then insert: still limit_reached)', reAdd.error);
  for (let i = 0; i < 10; i++) { await k.attempt(A, `delete from ${k.rel('scores')} where player = $1 returning id`, [k.uid(A)]); if ((await score(A)).ok) T(false, 'arcade: delete-then-insert cycle got a score past the limit'); }
  T(Number((await k.su(`select count(*)::int c from ${k.rel('scores')} where player = $1`, [k.uid(A)])).rows[0].c) <= 5, 'arcade: ten delete-then-insert cycles never put more than 5 scores in the table');
  T((await score(B)).ok, 'arcade: another player is not affected by my limit');
  // M2 / L3: parallel calls of one player's actions run one after another
  await k.su(`update ${k.rel('wallet')} set bonus_at = null, coins = 0, hearts_stored = 5, hearts_at = now() where player = $1`, [k.uid(A)]);
  const bonus = await k.parallel(A, `select public."${k.app}__claim_bonus"()`, [], 10);
  T(bonus.filter((r) => r.ok).length === 1 && Number((await wallet(A)).coins) === 10, `arcade: 10 simultaneous claim_bonus calls pay once (${bonus.filter((r) => r.ok).length} succeeded, ${(await wallet(A)).coins} coins)`);
  const hearts10 = await k.parallel(A, `select public."${k.app}__spend_heart"()`, [], 10);
  T(hearts10.filter((r) => r.ok).length === 5 && hearts10.every((r) => r.ok || /no_hearts/.test(r.error)) && Number((await wallet(A)).hearts_stored) === 0,
    `arcade: 10 simultaneous spend_heart calls from 5 hearts: exactly 5 succeed, the rest say no_hearts (${hearts10.filter((r) => r.ok).length} succeeded)`, JSON.stringify([...new Set(hearts10.filter((r) => !r.ok).map((r) => r.error))]));
  await k.su(`update ${k.rel('wallet')} set coins = 10 where player = $1`, [k.uid(A)]);
  const spend = await k.parallel(A, `select public."${k.app}__spend_coins"($1)`, [4], 10);
  T(spend.filter((r) => r.ok).length === 2 && Number((await wallet(A)).coins) === 2, `arcade: 10 simultaneous spend_coins(4) from 10 coins: exactly 2 succeed, coins end at 2 (${spend.filter((r) => r.ok).length} succeeded)`);
  await race(env, ctx, T);
}


// Twelve requests at the same instant from one fresh player: exactly the limit may succeed. Run after the arcade scenario, and alone against an app
// whose API roles run READ COMMITTED (the probe requires that to fail: the serializable setting is what closes the race, no lock does).
async function race(env, ctx, T) {
  const k = kit(env, ctx);
  const clients = [];
  for (let i = 0; i < 12; i++) clients.push(await env.connect(env.authenticatorUrl || env.h.authenticatorUrl));
  const raceUid = await env.addUser('racer');
  if (!ctx.dedicated) T((await env.enrol(raceUid, k.app, ctx.code)).ok === true, 'arcade: the racing player joins');
  else await env.admin.query(`insert into public.app_builder_app_members (app_prefix, user_id, status) values ($1, $2, 'active') on conflict do nothing`, [k.app, raceUid]);
  const results = await Promise.all(clients.map((c) => env.request(c, claims(raceUid, k.app), (q) => q(`insert into ${k.rel('scores')} (points, level) values (1, 1) returning id`)).then(() => 'ok', (e) => (/limit_reached/.test(e.message) ? 'limit' : `error ${e.message.slice(0, 50)}`))));
  const okCount = results.filter((x) => x === 'ok').length;
  const stored = Number((await k.su(`select count(*)::int c from ${k.rel('scores')} where player = $1`, [raceUid])).rows[0].c);
  T(okCount === 5 && stored === 5 && results.every((x) => x === 'ok' || x === 'limit'), 'arcade: 12 simultaneous inserts of one player: exactly 5 succeed and 5 rows exist (serializable)', `${results.join(',')} stored ${stored}`);
}

module.exports = { cafe, bazaar, ledger, arcade, race, kit };
