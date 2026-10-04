// Creates two demo accounts (safe to re-run). Demo only: do not use these on a public server.
import crypto from 'node:crypto';
import { db, hashPw } from './server.js';

const PASSWORD = 'demo1234';
const now = Date.now();

function user(name, email) {
  const existing = db.prepare('SELECT id FROM users WHERE email=?').get(email);
  if (existing) return existing.id;
  const salt = crypto.randomBytes(16).toString('hex');
  return Number(db.prepare('INSERT INTO users(name,email,salt,hash,created) VALUES(?,?,?,?,?)').run(name, email, salt, hashPw(PASSWORD, salt), now).lastInsertRowid);
}

const sellerId = user('Sipho Dlamini', 'seller@demo.com');
user('Thandi Nkosi', 'buyer@demo.com');

let shop = db.prepare('SELECT id FROM shops WHERE user_id=?').get(sellerId);
if (!shop) {
  const id = Number(db.prepare('INSERT INTO shops(user_id,name,description,location,created) VALUES(?,?,?,?,?)')
    .run(sellerId, "Sipho's Pre-Loved Goods", 'Quality second-hand furniture, clothes and electronics, honestly described.', 'Mbabane', now).lastInsertRowid);
  shop = { id };
  const items = [
    ['Wooden bookshelf, 5 shelves', 'Solid wood, a few scratches on the side. Buyer collects.', 450, 'Furniture', 'Good'],
    ['Samsung 32" LED TV', 'Works perfectly, comes with remote. Selling because I upgraded.', 1200, 'Electronics', 'Good'],
    ['Men\'s leather jacket (size L)', 'Worn a handful of times, no tears.', 350, 'Clothing', 'Like new'],
    ['Children\'s bicycle, ages 6-9', 'Small rust on the chain, otherwise sturdy.', 280, 'Baby & Kids', 'Fair'],
    ['Set of 4 dining chairs', 'Padded seats, one has a small stain.', 600, 'Furniture', 'Fair'],
  ];
  items.forEach(([title, description, price, category, condition], i) =>
    db.prepare('INSERT INTO items(shop_id,title,description,price_cents,category,condition,created) VALUES(?,?,?,?,?,?,?)')
      .run(shop.id, title, description, price * 100, category, condition, now - i * 3_600_000));
}

// offers on two items, a live auction, and demo wallet money (each only added once)
db.prepare(`UPDATE items SET allow_offers=1 WHERE shop_id=? AND title IN ('Wooden bookshelf, 5 shelves','Samsung 32" LED TV')`).run(shop.id);
if (!db.prepare(`SELECT 1 FROM items WHERE shop_id=? AND sale_type='auction'`).get(shop.id)) {
  const auctions = [
    ['Vintage record player (works)', 'Belt-driven turntable from the 1980s. Comes with 10 records.', 150, 'Electronics', 'Fair', 3],
    ['Handwoven grass basket set', 'Set of 3 traditional baskets, never used.', 60, 'Home & Garden', 'Like new', 1],
  ];
  for (const [title, description, price, category, condition, days] of auctions)
    db.prepare('INSERT INTO items(shop_id,title,description,price_cents,category,condition,sale_type,auction_end,created) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(shop.id, title, description, price * 100, category, condition, 'auction', now + days * 86_400_000, now);
}
for (const [email, amount] of [['buyer@demo.com', 500], ['seller@demo.com', 100]]) {
  const u = db.prepare('SELECT id FROM users WHERE email=?').get(email);
  if (!db.prepare(`SELECT 1 FROM wallet_tx WHERE user_id=? AND kind='topup'`).get(u.id)) {
    db.prepare('UPDATE users SET wallet_cents=wallet_cents+? WHERE id=?').run(amount * 100, u.id);
    db.prepare('INSERT INTO wallet_tx(user_id,amount_cents,kind,ref,created) VALUES(?,?,?,?,?)').run(u.id, amount * 100, 'topup', 'Demo top-up (no real money)', now);
  }
}

// seller subscription (so the demo shop is visible) and a pick-up desk staff account
db.prepare('UPDATE users SET sub_end=? WHERE id=? AND sub_end<?').run(now + 30 * 86_400_000, sellerId, now);
const deskId = user('Mbabane Pick-up Desk', 'point@demo.com');
db.prepare('UPDATE users SET point_id=(SELECT id FROM points ORDER BY id LIMIT 1) WHERE id=?').run(deskId);

// demo phone numbers, so sign-in by mobile number and MoMo work out of the box (+268 7600 0001 = seller, 0002 = buyer)
db.prepare(`UPDATE users SET phone='+26876000001' WHERE email='seller@demo.com' AND phone IS NULL`).run();
db.prepare(`UPDATE users SET phone='+26876000002' WHERE email='buyer@demo.com' AND phone IS NULL`).run();

console.log('Demo accounts ready (password for all: ' + PASSWORD + ')');
console.log('  Seller: seller@demo.com  (shop with 7 listings incl. 2 auctions, 2 accept offers; subscribed; E100 wallet)');
console.log('  Buyer:  buyer@demo.com  (E500 wallet)');
console.log('  Pick-up desk staff: point@demo.com  (works at the first pick-up point)');
