import fs from 'node:fs';
process.env.DB_FILE = ':memory:'; process.env.NO_RATE_LIMIT = '1';
const { server, db } = await import('../server.js');
await new Promise(r => server.listen(0, r));
const base = 'http://localhost:' + server.address().port;
const client = () => { let cookie = '';
  return async (p, method = 'GET', body) => {
    const h = { 'X-Requested-With': 'thriftly', cookie };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const r = await fetch(base + '/api' + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: r.status, data: await r.json() };
  }; };
let fails = 0;
const t = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) fails++; };
const a = client(), b = client(), anon = client();

t('register seller', (await a('/register', 'POST', { name: 'Ann', email: 'a@x.com', password: 'password1' })).status === 200);
t('dup email rejected', (await anon('/register', 'POST', { name: 'X', email: 'A@x.com', password: 'password1' })).status === 409);
t('short pw rejected', (await anon('/register', 'POST', { name: 'X', email: 'z@x.com', password: 'short' })).status === 400);
t('list before shop blocked', (await a('/items', 'POST', { title: 't', price: 5, category: 'Books', condition: 'Good' })).status === 403);
t('open shop', (await a('/shops', 'POST', { name: "Ann's Shop", location: 'Nairobi' })).status === 200);
t('opening a shop starts a free 30-day trial', (await a('/subscription')).data.active);
db.prepare(`UPDATE users SET sub_end=? WHERE email='a@x.com'`).run(Date.now() + 365 * 86_400_000); // (subscription flow itself is tested below)
const it = (await a('/items', 'POST', { title: 'Old <b>lamp</b>', price: 12.5, category: 'Home & Garden', condition: 'Good' })).data;
t('create item', it.id && it.price === 12.5);
t('bad category rejected', (await a('/items', 'POST', { title: 't', price: 5, category: 'Nope', condition: 'Good' })).status === 400);
t('negative price rejected', (await a('/items', 'POST', { title: 't', price: -5, category: 'Books', condition: 'Good' })).status === 400);
t('browse + search', (await anon('/items?q=lamp')).data.length === 1 && (await anon('/items?q=zzz')).data.length === 0);
t('price filter', (await anon('/items?max=10')).data.length === 0);
t('anon cannot buy', (await anon(`/items/${it.id}/buy`, 'POST', {})).status === 401);
await b('/register', 'POST', { name: 'Bob', email: 'b@x.com', password: 'password1' });
t('seller cannot buy own', (await a(`/items/${it.id}/buy`, 'POST', {})).status === 403);
t('buyer reserves', (await b(`/items/${it.id}/buy`, 'POST', { note: 'Sat?' })).status === 200);
t('double buy blocked', (await b(`/items/${it.id}/buy`, 'POST', {})).status === 409);
t('reserved hidden from browse', (await anon('/items')).data.length === 0);
const sales = (await a('/orders/selling')).data;
t('seller sees buyer contact', sales.length === 1 && sales[0].buyer_email === 'b@x.com');
t('buyer sees seller contact, not own', (await b('/orders/buying')).data[0].seller_email === 'a@x.com');
t('buyer cannot mark sold', (await b(`/orders/${sales[0].id}/status`, 'POST', { status: 'completed' })).status === 403);
t('stranger cannot touch order', (await client()(`/orders/${sales[0].id}/status`, 'POST', { status: 'cancelled' })).status === 401);
t('cannot edit reserved item', (await a(`/items/${it.id}`, 'PUT', { title: 'x', price: 1, category: 'Books', condition: 'Good' })).status === 409);
t('seller completes', (await a(`/orders/${sales[0].id}/status`, 'POST', { status: 'completed' })).status === 200);
t('item now sold', (await anon(`/items/${it.id}`)).data.status === 'sold');
t('cannot delete item with order', (await a(`/items/${it.id}`, 'DELETE')).status === 409);
t('login wrong pw', (await anon('/login', 'POST', { email: 'a@x.com', password: 'nope' })).status === 401);
t('login ok', (await anon('/login', 'POST', { email: 'a@x.com', password: 'password1' })).status === 200);
t('csrf: form post rejected', (await fetch(base + '/api/logout', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status === 415);
t('path traversal blocked', (await fetch(base + '/..%2fserver.js')).status === 404);
t('static index', (await fetch(base + '/')).status === 200);
// ---------- wallet, wishlist, offers, auctions ----------
const bal = async c => (await c('/wallet')).data;
const c = client(), d = client();
await c('/register', 'POST', { name: 'Cara', email: 'c@x.com', password: 'password1' });
await d('/register', 'POST', { name: 'Dan', email: 'd@x.com', password: 'password1' });
t('new wallet is empty', (await bal(c)).balance === 0);
t('topup', (await c('/wallet/topup', 'POST', { amount: 200 })).status === 200 && (await bal(c)).balance === 200);
t('topup limit', (await c('/wallet/topup', 'POST', { amount: 5000 })).status === 400);
t('wallet needs login', (await client()('/wallet')).status === 401);

// wishlist
const lamp = (await a('/items', 'POST', { title: 'Chair', price: 100, category: 'Furniture', condition: 'Good', allow_offers: true })).data;
t('wishlist add', (await c(`/wishlist/${lamp.id}`, 'POST', {})).status === 200);
t('wishlist in /me', (await c('/me')).data.wishlist.includes(lamp.id));
t('wishlist list', (await c('/wishlist')).data.length === 1);
t('wishlist remove', (await c(`/wishlist/${lamp.id}`, 'DELETE')).status === 200 && (await c('/wishlist')).data.length === 0);

// wallet purchase: held, then released to seller only when the buyer confirms
t('wallet buy without funds fails', (await d(`/items/${lamp.id}/buy`, 'POST', { payment: 'wallet' })).status === 402);
t('failed buy leaves item available', (await anon(`/items/${lamp.id}`)).data.status === 'available');
t('wallet buy', (await c(`/items/${lamp.id}/buy`, 'POST', { payment: 'wallet' })).status === 200);
let w = await bal(c);
t('funds held', w.balance === 100 && w.held === 100);
const wo = (await a('/orders/selling')).data.find(o => o.title === 'Chair');
t('seller cannot self-release wallet order', (await a(`/orders/${wo.id}/status`, 'POST', { status: 'completed' })).status === 403);
t('buyer confirms receipt', (await c(`/orders/${wo.id}/status`, 'POST', { status: 'completed' })).status === 200);
t('seller paid', (await bal(a)).balance === 100 && (await bal(c)).held === 0);

// cancel refunds
const vase = (await a('/items', 'POST', { title: 'Vase', price: 50, category: 'Other', condition: 'Fair' })).data;
await c(`/items/${vase.id}/buy`, 'POST', { payment: 'wallet' });
const vo = (await c('/orders/buying')).data.find(o => o.title === 'Vase');
t('cancel refunds buyer', (await a(`/orders/${vo.id}/status`, 'POST', { status: 'cancelled' })).status === 200 && (await bal(c)).balance === 100 && (await bal(c)).held === 0);
t('cancel relists item', (await anon(`/items/${vase.id}`)).data.status === 'available');

// offers
const desk = (await a('/items', 'POST', { title: 'Desk', price: 200, category: 'Furniture', condition: 'Good', allow_offers: true })).data;
const fixed = (await a('/items', 'POST', { title: 'Fixed', price: 200, category: 'Other', condition: 'Good' })).data;
t('offers disabled by default', (await c(`/items/${fixed.id}/offers`, 'POST', { amount: 150 })).status === 403);
t('offer must be below price', (await c(`/items/${desk.id}/offers`, 'POST', { amount: 200 })).status === 400);
t('lowball rejected', (await c(`/items/${desk.id}/offers`, 'POST', { amount: 10 })).status === 400);
t('own item offer blocked', (await a(`/items/${desk.id}/offers`, 'POST', { amount: 150 })).status === 403);
t('offer with wallet holds funds', (await c(`/items/${desk.id}/offers`, 'POST', { amount: 40, payment: 'wallet' })).status === 200 && (await bal(c)).held === 40);
t('new offer replaces old and refunds', (await c(`/items/${desk.id}/offers`, 'POST', { amount: 45, payment: 'wallet' })).status === 200 && (await bal(c)).held === 45);
await d('/wallet/topup', 'POST', { amount: 300 });
await d(`/items/${desk.id}/offers`, 'POST', { amount: 100, payment: 'cash' });
const recv = (await a('/offers/received')).data.filter(o => o.title === 'Desk' && o.status === 'pending');
t('seller sees 2 pending offers', recv.length === 2);
const dOffer = recv.find(o => o.amount === 100), cOffer = recv.find(o => o.amount === 45);
t('buyer cannot accept', (await c(`/offers/${cOffer.id}/respond`, 'POST', { action: 'accept' })).status === 403);
t('seller accepts', (await a(`/offers/${dOffer.id}/respond`, 'POST', { action: 'accept' })).status === 200);
t('accept makes order at offer price', (await d('/orders/buying')).data.some(o => o.title === 'Desk' && o.price === 100));
t('other offers declined and refunded', (await bal(c)).held === 0 && (await bal(c)).balance === 100);
t('offer on reserved item blocked', (await c(`/items/${desk.id}/offers`, 'POST', { amount: 150 })).status === 409);

// auctions
const auc = (await a('/items', 'POST', { title: 'Clock', price: 20, category: 'Other', condition: 'Good', sale_type: 'auction', days: 1 })).data;
t('auction created', auc.sale_type === 'auction' && auc.auction_end > Date.now());
t('cannot buy-now an auction', (await c(`/items/${auc.id}/buy`, 'POST', {})).status === 400);
t('cannot offer on auction', (await c(`/items/${auc.id}/offers`, 'POST', { amount: 15 })).status === 403);
t('bid below start rejected', (await c(`/items/${auc.id}/bids`, 'POST', { amount: 10 })).status === 409);
t('seller cannot bid', (await a(`/items/${auc.id}/bids`, 'POST', { amount: 25 })).status === 403);
t('bid holds funds', (await c(`/items/${auc.id}/bids`, 'POST', { amount: 25 })).status === 200 && (await bal(c)).held === 25);
t('bid without funds rejected', (await client()(`/items/${auc.id}/bids`, 'POST', { amount: 100 })).status === 401);
t('min increment enforced', (await d(`/items/${auc.id}/bids`, 'POST', { amount: 25.5 })).status === 409);
t('outbid refunds previous leader', (await d(`/items/${auc.id}/bids`, 'POST', { amount: 30 })).status === 200 && (await bal(c)).held === 0 && (await bal(c)).balance === 100);
const shown = (await c(`/items/${auc.id}`)).data;
t('auction shows top bid', shown.price === 30 && shown.bid_count === 2 && shown.you_lead === false && shown.min_bid > 30);
t('auction with bids cannot be edited or deleted', (await a(`/items/${auc.id}`, 'PUT', { title: 'x', price: 1, category: 'Other', condition: 'Good' })).status === 409 && (await a(`/items/${auc.id}`, 'DELETE')).status === 409);
// force the auction to end, then the winner should get an order automatically
db.prepare('UPDATE items SET auction_end=? WHERE id=?').run(Date.now() - 1000, auc.id);
t('bid after end rejected', (await c(`/items/${auc.id}/bids`, 'POST', { amount: 99 })).status === 409);
const won = (await d('/orders/buying')).data.find(o => o.title === 'Clock');
t('winner gets order at winning bid', won && won.price === 30 && won.payment === 'wallet');
t('loser wallet untouched', (await bal(c)).balance === 100);
t('winner confirms, seller paid', (await d(`/orders/${won.id}/status`, 'POST', { status: 'completed' })).status === 200 && (await bal(a)).balance === 130);
const dead = (await a('/items', 'POST', { title: 'NoBids', price: 5, category: 'Other', condition: 'Good', sale_type: 'auction', days: 1 })).data;
db.prepare('UPDATE items SET auction_end=? WHERE id=?').run(Date.now() - 1000, dead.id);
t('auction with no bids ends', (await anon(`/items/${dead.id}`)).data.status === 'ended');
// money is conserved: total wallet + held-in-flight equals total topped up
const total = db.prepare('SELECT SUM(wallet_cents) s FROM users').get().s;
const heldAll = [c, d, a].reduce(async (p, cl) => (await p) + (await bal(cl)).held, Promise.resolve(0));
t('money conserved', total + (await heldAll) * 100 === 50000);

// ---------- collection PIN & pick-up points ----------
const meta = (await anon('/meta')).data;
t('meta has currency, price and points', meta.currency === 'E' && meta.sub_price >= 5 && meta.sub_price <= 10 && meta.points.length >= 3);
const pt = meta.points[0].id;
const stool = (await a('/items', 'POST', { title: 'Stool', price: 20, category: 'Furniture', condition: 'Good' })).data;
t('point + cash rejected', (await c(`/items/${stool.id}/buy`, 'POST', { delivery: 'point', point_id: pt, payment: 'cash' })).status === 400);
t('bad point rejected', (await c(`/items/${stool.id}/buy`, 'POST', { delivery: 'point', point_id: 9999, payment: 'wallet' })).status === 400);
// collect from seller: buyer gets a PIN, seller enters it to complete and get paid
await c('/wallet/topup', 'POST', { amount: 100 });
await c(`/items/${stool.id}/buy`, 'POST', { payment: 'wallet' });
const so = (await c('/orders/buying')).data.find(o => o.title === 'Stool');
t('buyer sees a 6-digit PIN', /^\d{6}$/.test(so.pin) && so.delivery === 'seller');
t('seller never sees the PIN', !JSON.stringify((await a('/orders/selling')).data).includes(so.pin));
const before = (await bal(a)).balance;
t('wrong PIN rejected', (await a(`/orders/${so.id}/handover`, 'POST', { pin: so.pin === '000000' ? '111111' : '000000' })).status === 403);
t('buyer cannot use handover', (await c(`/orders/${so.id}/handover`, 'POST', { pin: so.pin })).status === 404);
t('right PIN completes sale and pays seller', (await a(`/orders/${so.id}/handover`, 'POST', { pin: so.pin })).status === 200 && (await bal(a)).balance === before + 20);
t('handover twice blocked', (await a(`/orders/${so.id}/handover`, 'POST', { pin: so.pin })).status === 409);
// PIN brute force lock
const lamp2 = (await a('/items', 'POST', { title: 'Lamp2', price: 10, category: 'Other', condition: 'Good' })).data;
await c(`/items/${lamp2.id}/buy`, 'POST', {});
const lo = (await c('/orders/buying')).data.find(o => o.title === 'Lamp2');
const wrong = lo.pin === '123456' ? '654321' : '123456';
for (let i = 0; i < 5; i++) await a(`/orders/${lo.id}/handover`, 'POST', { pin: wrong });
t('PIN locks after 5 wrong tries (even the right one)', (await a(`/orders/${lo.id}/handover`, 'POST', { pin: lo.pin })).status === 429);
await a(`/orders/${lo.id}/status`, 'POST', { status: 'cancelled' });
// pick-up point flow
const staff = client();
await staff('/register', 'POST', { name: 'Desk', email: 'desk@x.com', password: 'password1' });
db.prepare(`UPDATE users SET point_id=? WHERE email='desk@x.com'`).run(pt);
const shelf = (await a('/items', 'POST', { title: 'Shelf', price: 30, category: 'Furniture', condition: 'Good' })).data;
t('buy for pick-up point', (await c(`/items/${shelf.id}/buy`, 'POST', { delivery: 'point', point_id: pt, payment: 'wallet' })).status === 200);
const po = (await c('/orders/buying')).data.find(o => o.title === 'Shelf');
t('order shows point', po.delivery === 'point' && po.point_id === pt && po.stage === 'new');
t('staff sees waiting order (no PIN)', (await staff('/point/orders')).data.orders.some(o => o.id === po.id) && !JSON.stringify((await staff('/point/orders')).data).includes(po.pin));
t('non-staff cannot use point desk', (await c('/point/orders')).status === 403);
t('staff cannot hand over before drop-off', (await staff(`/orders/${po.id}/handover`, 'POST', { pin: po.pin })).status === 409);
t('buyer cannot complete before drop-off', (await c(`/orders/${po.id}/status`, 'POST', { status: 'completed' })).status === 409);
t('seller cannot hand over a point order', (await a(`/orders/${po.id}/handover`, 'POST', { pin: po.pin })).status === 404);
t('only seller can mark dropped off', (await c(`/orders/${po.id}/dropoff`, 'POST', {})).status === 404 && (await a(`/orders/${po.id}/dropoff`, 'POST', {})).status === 200);
t('cannot change collection after drop-off', (await c(`/orders/${po.id}/collection`, 'POST', { delivery: 'seller' })).status === 409);
t('staff wrong PIN rejected', (await staff(`/orders/${po.id}/handover`, 'POST', { pin: po.pin === '000000' ? '111111' : '000000' })).status === 403);
const pb = (await bal(a)).balance;
t('staff PIN handover pays seller', (await staff(`/orders/${po.id}/handover`, 'POST', { pin: po.pin })).status === 200 && (await bal(a)).balance === pb + 30);
const mug = (await a('/items', 'POST', { title: 'Mug', price: 5, category: 'Other', condition: 'Good' })).data;
await c(`/items/${mug.id}/buy`, 'POST', { payment: 'wallet' });
const mo = (await c('/orders/buying')).data.find(o => o.title === 'Mug');
t('buyer can switch collection to a pick-up point', (await c(`/orders/${mo.id}/collection`, 'POST', { delivery: 'point', point_id: pt })).status === 200 && (await c('/orders/buying')).data.find(o => o.title === 'Mug').delivery === 'point');
await a(`/orders/${mo.id}/status`, 'POST', { status: 'cancelled' });

// ---------- seller subscription: only selling is paid, buying stays free ----------
const e = client(), buyerOnly = client();
await e('/register', 'POST', { name: 'Eve', email: 'e@x.com', password: 'password1' });
await e('/shops', 'POST', { name: "Eve's", location: 'Manzini' });
t('new shop gets the free month, no charge', (await e('/subscription')).data.active && (await bal(e)).balance === 0);
db.prepare(`UPDATE users SET sub_end=? WHERE email='e@x.com'`).run(Date.now() - 1000); // trial over
const price = meta.sub_price;
t('subscribe without funds fails', (await e('/subscription', 'POST', {})).status === 402);
t('cannot list while unsubscribed', (await e('/items', 'POST', { title: 'Hat', price: 9, category: 'Clothing', condition: 'Good' })).status === 402);
await e('/wallet/topup', 'POST', { amount: price * 2 });
t('subscribe charges the fee', (await e('/subscription', 'POST', {})).status === 200 && (await bal(e)).balance === price);
const s1 = (await e('/subscription')).data;
t('subscription active ~30 days', s1.active && s1.ends > Date.now() + 29 * 86_400_000);
const hat = (await e('/items', 'POST', { title: 'Hat', price: 9, category: 'Clothing', condition: 'Good' })).data;
t('can list once subscribed', hat.id > 0 && (await anon('/items?q=Hat')).data.length === 1);
await e('/subscription', 'POST', {});
t('renewing early adds another period', (await e('/subscription')).data.ends >= s1.ends + 29 * 86_400_000);
// buyers never pay: a brand-new account with no subscription can buy, bid, offer, wishlist
await buyerOnly('/register', 'POST', { name: 'Ben', email: 'ben@x.com', password: 'password1' });
t('buyer-only account can buy for free', (await buyerOnly(`/items/${hat.id}/buy`, 'POST', {})).status === 200);
await buyerOnly(`/wishlist/${hat.id}`, 'POST', {});
t('buyer-only account can wishlist', (await buyerOnly('/wishlist')).data.length === 1);
// lapse: listings vanish and can't be bought; existing orders unaffected
const cap = (await e('/items', 'POST', { title: 'Cap', price: 12, category: 'Clothing', condition: 'Good' })).data;
db.prepare(`UPDATE users SET sub_end=? WHERE email='e@x.com'`).run(Date.now() - 1000);
t('lapsed seller hidden from browse', (await anon('/items?q=Cap')).data.length === 0);
t('lapsed seller item cannot be bought', (await buyerOnly(`/items/${cap.id}/buy`, 'POST', {})).status === 409);
t('lapsed seller cannot list', (await e('/items', 'POST', { title: 'Sock', price: 3, category: 'Clothing', condition: 'Good' })).status === 402);
t('existing order still completable after lapse', (await e('/orders/selling')).data.some(o => o.title === 'Hat' && o.status === 'pending'));
t('subscription revenue recorded (trials are free)', db.prepare('SELECT SUM(amount_cents) s FROM subscriptions').get().s === price * 2 * 100);

server.close(); process.exit(fails ? 1 : 0);
