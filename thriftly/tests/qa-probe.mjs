// QA probe: hostile / odd inputs. Anything that returns 500 or hangs is a bug.
process.env.DB_FILE = ':memory:'; process.env.NO_RATE_LIMIT = '1';
const { server, db } = await import('../server.js');
await new Promise(r => server.listen(0, r));
const base = 'http://localhost:' + server.address().port;
const client = () => { let cookie = ''; return async (p, method = 'GET', body, raw) => {
  const h = { 'X-Requested-With': 'thriftly', cookie, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) };
  const r = await fetch(base + p, { method, headers: h, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  let data = null; try { data = await r.json(); } catch {} return { status: r.status, data }; }; };
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log((ok ? 'ok   ' : 'BUG  ') + name + (extra ? '  -> ' + extra : '')); };

const a = client(), b = client(), anon = client();
await a('/api/register', 'POST', { name: 'S', email: 's@x.com', password: 'password1' });
await a('/api/shops', 'POST', { name: 'S', location: 'M' });
const it = (await a('/api/items', 'POST', { title: 'T', price: 10, category: 'Other', condition: 'Good', allow_offers: true })).data;
await b('/api/register', 'POST', { name: 'B', email: 'b@x.com', password: 'password1' });
await b('/api/wallet/topup', 'POST', { amount: 100 });

// 1. malformed bodies must be 4xx, never 500
for (const raw of ['null', '[]', '"str"', '123', '{"name":{"a":1},"email":[],"password":{}}', '{bad json']) {
  const r = await anon('/api/register', 'POST', 0, raw);
  const r2 = await b(`/api/items/${it.id}/buy`, 'POST', 0, raw);
  check(`body ${raw.slice(0, 20)} -> no 500`, r.status < 500 && r2.status < 500, `register ${r.status}, buy ${r2.status}`);
}
// 2. weird query / path values
for (const p of ['/api/items?page=-5', '/api/items?page=abc', '/api/items?min=abc&max=-1', '/api/items?q=%25%25%25', '/api/items?sort=;drop', '/api/items/abc', '/api/items/99999', '/api/items/1e3', "/api/items/1'or'1'='1", '/api/shops/xyz', '/api/%00', '/api/items?q=' + 'a'.repeat(5000)]) {
  const r = await anon(p); check(`GET ${p.slice(0, 40)}`, r.status < 500, String(r.status));
}
// 3. type confusion on money fields
for (const amount of ['abc', null, {}, [], '1e999', -1, 0, NaN, Infinity, '0x10', ' 5 ', true]) {
  const r = await b(`/api/items/${it.id}/offers`, 'POST', { amount });
  check(`offer amount ${JSON.stringify(amount)}`, r.status < 500 && r.status !== 200 || amount === ' 5 ' || amount === '0x10' || amount === true, String(r.status));
}
const topupBad = await b('/api/wallet/topup', 'POST', { amount: '1e999' });
check('topup 1e999 rejected', topupBad.status === 400, String(topupBad.status));
// 4. negative / float cents: money must always be whole cents
await b(`/api/items/${it.id}/offers`, 'POST', { amount: 5.555, payment: 'wallet' });
const w = (await b('/api/wallet')).data;
check('wallet balance stays a whole number of cents', Number.isInteger(Math.round(w.balance * 100)) && Math.abs(w.balance * 100 - Math.round(w.balance * 100)) < 1e-6, `balance ${w.balance}`);
// 5. concurrency: two buyers race for one item; only one wins, money is conserved
const c = client(); await c('/api/register', 'POST', { name: 'C', email: 'c@x.com', password: 'password1' }); await c('/api/wallet/topup', 'POST', { amount: 100 });
const it2 = (await a('/api/items', 'POST', { title: 'Race', price: 50, category: 'Other', condition: 'Good' })).data;
const [r1, r2] = await Promise.all([b(`/api/items/${it2.id}/buy`, 'POST', { payment: 'wallet' }), c(`/api/items/${it2.id}/buy`, 'POST', { payment: 'wallet' })]);
check('race: exactly one buyer wins', [r1.status, r2.status].filter(s => s === 200).length === 1, `${r1.status}/${r2.status}`);
const held = (await b('/api/wallet')).data.held + (await c('/api/wallet')).data.held;
const sum = db.prepare('SELECT SUM(wallet_cents) s FROM users').get().s + held * 100;
check('race: money conserved (200.00 topped up in total)', sum === 20000, `wallets+held=${sum / 100}`);
// 6. auction that ends: final price must still show after it is won
const auc = (await a('/api/items', 'POST', { title: 'Auc', price: 20, category: 'Other', condition: 'Good', sale_type: 'auction', days: 1 })).data;
await b(`/api/items/${auc.id}/bids`, 'POST', { amount: 30 });
db.prepare('UPDATE items SET auction_end=? WHERE id=?').run(Date.now() - 1, auc.id);
const after = (await anon(`/api/items/${auc.id}`)).data;
check('ended auction still shows the winning price (30, not start 20)', after.price === 30, `shows ${after.price}`);
// 7. a poisoned auction must not break every request
db.prepare(`INSERT INTO items(shop_id,title,price_cents,category,condition,sale_type,auction_end,created,status) VALUES(1,'Bad',100,'Other','Good','auction',1,1,'available')`).run();
db.prepare(`INSERT INTO bids(item_id,bidder_id,amount_cents,created) VALUES((SELECT MAX(id) FROM items),1,100,1)`).run();
db.prepare(`UPDATE items SET status='reserved' WHERE title='Bad'`).run(); // simulates an inconsistent row
const ok = await anon('/api/items'); check('inconsistent auction row does not 500 the whole API', ok.status === 200, String(ok.status));
check('demo top-up is on in development', (await b('/api/wallet')).data.demo_topup === true);
// 8. sessions
const stale = client(); await stale('/api/login', 'POST', { email: 's@x.com', password: 'password1' });
db.prepare('UPDATE sessions SET created=?').run(Date.now() - 40 * 86_400_000);
check('30+ day old session is rejected server-side', (await stale('/api/me')).data.user === null, 'cookie Max-Age alone is not enforcement');
// 9. demo top-up default

console.log(`\n${results.filter(Boolean).length}/${results.length} ok`);
server.close(); process.exit(0);
