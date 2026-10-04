import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import * as providers from './providers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const UPLOADS = process.env.UPLOADS_DIR || path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });
const SECURE_COOKIE = process.env.NODE_ENV === 'production' ? '; Secure' : '';
// Behind one trusted proxy (Render, Fly) the real client IP is the last X-Forwarded-For entry.
const clientIp = req => process.env.TRUST_PROXY ? (req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress;

const USERS_DDL = name => `CREATE TABLE IF NOT EXISTS ${name} (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE, salt TEXT, hash TEXT,
  phone TEXT UNIQUE, google_sub TEXT UNIQUE,
  wallet_cents INTEGER NOT NULL DEFAULT 0, sub_end INTEGER NOT NULL DEFAULT 0, point_id INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`;
const DB_PATH = process.env.DB_FILE || path.join(__dirname, 'thriftly.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
export const db = new DatabaseSync(DB_PATH);
db.exec(`
PRAGMA foreign_keys = ON;
${USERS_DDL('users')};
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS shops (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
  name TEXT NOT NULL, description TEXT DEFAULT '', location TEXT DEFAULT '', created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL REFERENCES shops(id),
  title TEXT NOT NULL, description TEXT DEFAULT '', price_cents INTEGER NOT NULL,
  category TEXT NOT NULL, condition TEXT NOT NULL, image TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'available', created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id),
  buyer_id INTEGER NOT NULL REFERENCES users(id), price_cents INTEGER NOT NULL,
  note TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_items_status ON items(status, created);
CREATE TABLE IF NOT EXISTS wallet_tx (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  amount_cents INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT DEFAULT '', created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS wishlist (
  user_id INTEGER NOT NULL REFERENCES users(id), item_id INTEGER NOT NULL REFERENCES items(id),
  created INTEGER NOT NULL, PRIMARY KEY (user_id, item_id));
CREATE TABLE IF NOT EXISTS offers (
  id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id),
  buyer_id INTEGER NOT NULL REFERENCES users(id), amount_cents INTEGER NOT NULL,
  payment TEXT NOT NULL DEFAULT 'cash', held_cents INTEGER NOT NULL DEFAULT 0,
  note TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), kind TEXT NOT NULL, ref TEXT NOT NULL UNIQUE,
  amount_cents INTEGER NOT NULL, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', note TEXT DEFAULT '',
  created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS otps (
  phone TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS bids (
  id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id),
  bidder_id INTEGER NOT NULL REFERENCES users(id), amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'leading', created INTEGER NOT NULL);
`);
// migrations for databases created before wallet/offers/auctions existed
const addCol = (table, col, def) => {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
};
addCol('users', 'wallet_cents', 'INTEGER NOT NULL DEFAULT 0');
addCol('items', 'sale_type', `TEXT NOT NULL DEFAULT 'fixed'`);
addCol('items', 'allow_offers', 'INTEGER NOT NULL DEFAULT 0');
addCol('items', 'auction_end', 'INTEGER NOT NULL DEFAULT 0');
addCol('orders', 'payment', `TEXT NOT NULL DEFAULT 'cash'`);
addCol('orders', 'held_cents', 'INTEGER NOT NULL DEFAULT 0');
// collection (seller or pick-up point) with a PIN, seller subscriptions, pick-up point staff
db.exec(`
CREATE TABLE IF NOT EXISTS points (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, town TEXT NOT NULL, address TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), amount_cents INTEGER NOT NULL,
  starts INTEGER NOT NULL, ends INTEGER NOT NULL, created INTEGER NOT NULL);
`);
addCol('orders', 'delivery', `TEXT NOT NULL DEFAULT 'seller'`);
addCol('orders', 'point_id', 'INTEGER NOT NULL DEFAULT 0');
addCol('orders', 'pin', `TEXT NOT NULL DEFAULT ''`);
addCol('orders', 'pin_tries', 'INTEGER NOT NULL DEFAULT 0');
addCol('orders', 'stage', `TEXT NOT NULL DEFAULT 'new'`); // point orders: new -> ready (seller dropped it off)
addCol('offers', 'delivery', `TEXT NOT NULL DEFAULT 'seller'`);
addCol('offers', 'point_id', 'INTEGER NOT NULL DEFAULT 0');
addCol('users', 'sub_end', 'INTEGER NOT NULL DEFAULT 0');
addCol('users', 'point_id', 'INTEGER NOT NULL DEFAULT 0'); // set for pick-up point staff
{
  const cols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  if (!cols.includes('phone')) { // older database: rebuild the users table so email/password are optional (SQLite can't relax NOT NULL in place)
    const keep = ['id', 'name', 'email', 'salt', 'hash', 'wallet_cents', 'sub_end', 'point_id', 'created'].filter(c => cols.includes(c)).join(',');
    db.exec('PRAGMA foreign_keys=OFF; BEGIN');
    try {
      db.exec(USERS_DDL('users_new') + `; INSERT INTO users_new(${keep}) SELECT ${keep} FROM users; DROP TABLE users; ALTER TABLE users_new RENAME TO users; COMMIT`);
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    db.exec('PRAGMA foreign_keys=ON');
  }
}
if (!db.prepare('SELECT 1 FROM points').get()) {
  // starter list: replace with your real partner locations
  const ins = db.prepare('INSERT INTO points(name,town,address) VALUES(?,?,?)');
  for (const [n, town] of [['Mbabane Pick-up Point', 'Mbabane'], ['Manzini Pick-up Point', 'Manzini'], ['Matsapha Pick-up Point', 'Matsapha'],
    ['Ezulwini Pick-up Point', 'Ezulwini'], ['Nhlangano Pick-up Point', 'Nhlangano'], ['Siteki Pick-up Point', 'Siteki']]) ins.run(n, town, 'Address to be confirmed');
}
const DEMO_TOPUP = process.env.NODE_ENV !== 'production' && !process.env.NO_DEMO_TOPUP; // simulated top-ups: never enabled in production
export const CURRENCY = 'E'; // emalangeni (pegged 1:1 to the South African rand)
export const SUB_PRICE_CENTS = Math.round(Math.min(10, Math.max(5, Number(process.env.SUB_PRICE) || 10)) * 100); // seller subscription: E5-E10 per 30 days
const SUB_DAYS = 30;

export const CATEGORIES = ['Clothing', 'Shoes', 'Electronics', 'Home & Garden', 'Furniture', 'Books', 'Toys & Games', 'Sports', 'Baby & Kids', 'Vehicles & Parts', 'Other'];
export const CONDITIONS = ['Like new', 'Good', 'Fair', 'Worn'];

// ---------- helpers ----------
const now = () => Date.now();
export const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg, status = 400) => { throw new HttpError(status, msg); };
const str = (v, max, name, required = true) => {
  v = typeof v === 'string' ? v.trim() : '';
  if (required && !v) bad(`${name} is required`);
  if (v.length > max) bad(`${name} is too long (max ${max})`);
  return v;
};

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Payload too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { const v = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}; if (v === null || typeof v !== 'object' || Array.isArray(v)) throw 0; resolve(v); } catch { reject(new HttpError(400, 'Invalid JSON')); } });
    req.on('error', reject);
  });
}

function getUser(req) {
  const m = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  return db.prepare('SELECT u.id,u.name,u.email,u.phone FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.created>?').get(m[1], now() - SESSION_MS) || null;
}
const SESSION_MS = 30 * 86_400_000;
const requireUser = u => u || bad('Please log in', 401);

// naive in-memory rate limit for auth endpoints
const hits = new Map();
function rateLimit(key, max = 10, windowMs = 60_000) {
  if (process.env.NO_RATE_LIMIT) return;
  const t = now(); const arr = (hits.get(key) || []).filter(x => t - x < windowMs);
  arr.push(t); hits.set(key, arr);
  if (arr.length > max) bad('Too many attempts, try again in a minute', 429);
}

// ---------- wallet & money helpers ----------
const tx = fn => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
function walletMove(userId, cents, kind, ref = '') {
  if (cents < 0) {
    const r = db.prepare('UPDATE users SET wallet_cents=wallet_cents+? WHERE id=? AND wallet_cents>=?').run(cents, userId, -cents);
    if (!r.changes) bad('Not enough wallet balance. Top up your wallet first.', 402);
  } else db.prepare('UPDATE users SET wallet_cents=wallet_cents+? WHERE id=?').run(cents, userId);
  db.prepare('INSERT INTO wallet_tx(user_id,amount_cents,kind,ref,created) VALUES(?,?,?,?,?)').run(userId, cents, kind, ref, now());
}
const heldFor = id => db.prepare(`SELECT
  (SELECT COALESCE(SUM(held_cents),0) FROM orders WHERE buyer_id=?1 AND status='pending') +
  (SELECT COALESCE(SUM(held_cents),0) FROM offers WHERE buyer_id=?1 AND status='pending') +
  (SELECT COALESCE(SUM(amount_cents),0) FROM bids WHERE bidder_id=?1 AND status='leading') AS held`).get(id).held;

const itemSelect = `SELECT i.*, s.name AS shop_name, s.location AS shop_location, s.user_id AS seller_id,
  (SELECT amount_cents FROM bids b WHERE b.item_id=i.id AND b.status IN ('leading','won')) AS top_bid,
  (SELECT COUNT(*) FROM bids b WHERE b.item_id=i.id) AS bid_count
  FROM items i JOIN shops s ON s.id=i.shop_id`;
const shapeItem = r => r && ({ id: r.id, shop_id: r.shop_id, shop_name: r.shop_name, shop_location: r.shop_location,
  title: r.title, description: r.description, price: (r.top_bid || r.price_cents) / 100, start_price: r.price_cents / 100,
  category: r.category, condition: r.condition, image: r.image, status: r.status, created: r.created,
  sale_type: r.sale_type, allow_offers: !!r.allow_offers, auction_end: r.auction_end, bid_count: r.bid_count });

// order creation shared by buy-now, accepted offers and won auctions
function closeOffer(o, status) {
  db.prepare('UPDATE offers SET status=? WHERE id=?').run(status, o.id);
  if (o.held_cents) walletMove(o.buyer_id, o.held_cents, 'refund', `offer #${o.id}`);
}
// how the buyer will collect: from the seller, or from a pick-up point (which needs wallet payment: the seller isn't there to take cash)
function collectionFrom(b, payment) {
  if (b.delivery !== 'point') return { delivery: 'seller', point_id: 0 };
  const p = db.prepare('SELECT id FROM points WHERE id=? AND active=1').get(Number(b.point_id)) || bad('Choose a pick-up point');
  if (payment !== 'wallet') bad('Pick-up point orders must be paid from your wallet');
  return { delivery: 'point', point_id: p.id };
}
const sellerActive = sellerId => db.prepare('SELECT sub_end FROM users WHERE id=?').get(sellerId).sub_end > now();
const assertSellerActive = it => sellerActive(it.seller_id) || bad('This seller is not currently taking orders', 409);
const newPin = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

function createOrder(it, buyerId, priceCents, payment, heldCents, note, keepOfferId = 0, col = { delivery: 'seller', point_id: 0 }) {
  const r = db.prepare(`UPDATE items SET status='reserved' WHERE id=? AND status='available'`).run(it.id);
  if (!r.changes) bad('Sorry, this item is no longer available', 409);
  const id = Number(db.prepare('INSERT INTO orders(item_id,buyer_id,price_cents,note,payment,held_cents,delivery,point_id,pin,created) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(it.id, buyerId, priceCents, note, payment, heldCents, col.delivery, col.point_id, newPin(), now()).lastInsertRowid);
  for (const o of db.prepare(`SELECT * FROM offers WHERE item_id=? AND status='pending' AND id<>?`).all(it.id, keepOfferId)) closeOffer(o, 'declined');
  return id;
}
// finish auctions whose time is up: the top bidder gets an order, otherwise the auction just ends
function settleAuctions() {
  const due = db.prepare(`SELECT * FROM items WHERE sale_type='auction' AND status='available' AND auction_end<=?`).all(now());
  for (const it of due) try { tx(() => {
    const top = db.prepare(`SELECT * FROM bids WHERE item_id=? AND status='leading'`).get(it.id);
    if (!top) return db.prepare(`UPDATE items SET status='ended' WHERE id=?`).run(it.id);
    db.prepare(`UPDATE bids SET status='won' WHERE id=?`).run(top.id);
    createOrder(it, top.bidder_id, top.amount_cents, 'wallet', top.amount_cents, 'Won at auction');
  }); } catch (e) { console.error(`Could not settle auction ${it.id}:`, e.message); }
}

function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token,user_id,created) VALUES(?,?,?)').run(token, userId, now());
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 30}${SECURE_COOKIE}`);
}

function parsePrice(v) {
  const n = Math.round(Number(v) * 100);
  if (!Number.isFinite(n) || n <= 0 || n > 100_000_000) bad('Enter a valid price');
  return n;
}
function itemFields(b) {
  const category = CATEGORIES.includes(b.category) ? b.category : bad('Choose a category');
  const condition = CONDITIONS.includes(b.condition) ? b.condition : bad('Choose a condition');
  const sale_type = b.sale_type === 'auction' ? 'auction' : 'fixed';
  const days = [1, 3, 7, 14].includes(Number(b.days)) ? Number(b.days) : 3;
  return { sale_type, allow_offers: sale_type === 'fixed' && b.allow_offers ? 1 : 0, days,
    title: str(b.title, 100, 'Title'), description: str(b.description, 2000, 'Description', false),
    price_cents: parsePrice(b.price), category, condition,
    image: typeof b.image === 'string' && /^\/uploads\/[a-f0-9]+\.(jpg|png|webp)$/.test(b.image) ? b.image : '' };
}

// ---------- API routes ----------
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });

route('GET', '/api/meta', () => ({ categories: CATEGORIES, conditions: CONDITIONS, currency: CURRENCY, google_client_id: providers.googleClientId(), sms_mode: providers.smsMode(), momo_mode: providers.momoMode(), sub_price: SUB_PRICE_CENTS / 100, sub_days: SUB_DAYS,
  points: db.prepare('SELECT id,name,town,address FROM points WHERE active=1 ORDER BY town,name').all() }));

route('POST', '/api/register', ({ res, body, ip }) => {
  rateLimit('reg' + ip);
  const name = str(body.name, 60, 'Name'), email = str(body.email, 120, 'Email').toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) bad('Enter a valid email');
  if (typeof body.password !== 'string' || body.password.length < 8) bad('Password must be at least 8 characters');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) bad('That email is already registered', 409);
  const salt = crypto.randomBytes(16).toString('hex');
  const id = db.prepare('INSERT INTO users(name,email,salt,hash,created) VALUES(?,?,?,?,?)')
    .run(name, email, salt, hashPw(body.password, salt), now()).lastInsertRowid;
  startSession(res, Number(id));
  return { user: { id: Number(id), name, email } };
});

route('POST', '/api/login', ({ res, body, ip }) => {
  rateLimit('login' + ip);
  const email = str(body.email, 120, 'Email').toLowerCase();
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  const ok = u && u.hash && crypto.timingSafeEqual(Buffer.from(hashPw(String(body.password || ''), u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
  if (!ok) bad('Wrong email or password', 401);
  startSession(res, u.id);
  return { user: { id: u.id, name: u.name, email: u.email } };
});

route('POST', '/api/logout', ({ req, res }) => {
  const m = /sid=([a-f0-9]+)/.exec(req.headers.cookie || '');
  if (m) db.prepare('DELETE FROM sessions WHERE token=?').run(m[1]);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0' + SECURE_COOKIE);
  return { ok: true };
});

route('GET', '/api/me', ({ user }) => {
  if (!user) return { user: null, shop: null, wallet: 0, wishlist: [] };
  const shop = db.prepare('SELECT * FROM shops WHERE user_id=?').get(user.id) || null;
  const wallet = db.prepare('SELECT wallet_cents FROM users WHERE id=?').get(user.id).wallet_cents / 100;
  const wishlist = db.prepare('SELECT item_id FROM wishlist WHERE user_id=?').all(user.id).map(r => r.item_id);
  const u = db.prepare('SELECT sub_end,point_id FROM users WHERE id=?').get(user.id);
  return { user: publicUser(user.id), shop, wallet, wishlist, sub_end: u.sub_end, subscribed: u.sub_end > now(), point_id: u.point_id };
});

// ---------- sign in with a mobile number (SMS code) or Google; both can also be linked to an existing account ----------
const OTP_TTL = 5 * 60_000;
const otpHash = (phone, code) => crypto.createHash('sha256').update(`${phone}:${code}`).digest('hex');
const publicUser = id => {
  const u = db.prepare('SELECT id,name,email,phone,google_sub FROM users WHERE id=?').get(id);
  return { id: u.id, name: u.name, email: u.email, phone: u.phone, google: !!u.google_sub };
};
const phoneTaken = (phone, exceptId = 0) => db.prepare('SELECT id FROM users WHERE phone=? AND id<>?').get(phone, exceptId);

route('POST', '/api/auth/phone/start', async ({ user, body, ip }) => {
  const phone = providers.normalizePhone(body.phone) || bad('Enter a valid mobile number, e.g. 7612 3456');
  if (body.link) { requireUser(user); if (phoneTaken(phone, user.id)) bad('That number is already used by another account', 409); }
  rateLimit('otp-ip' + ip, 10, 600_000); rateLimit('otp-' + phone, 3, 600_000);
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  db.prepare('INSERT INTO otps(phone,code_hash,expires,tries) VALUES(?,?,?,0) ON CONFLICT(phone) DO UPDATE SET code_hash=excluded.code_hash, expires=excluded.expires, tries=0')
    .run(phone, otpHash(phone, code), now() + OTP_TTL);
  const sent = await providers.sendSms(phone, `Your Emakethe code is ${code}. It expires in 5 minutes. Never share it.`);
  return { ok: true, phone, ...(sent.demo ? { demo_code: code } : {}) }; // the code is only ever returned in demo mode (no SMS provider, not production)
});
route('POST', '/api/auth/phone/verify', ({ user, res, body, ip }) => {
  rateLimit('otpv-ip' + ip, 20, 600_000);
  const phone = providers.normalizePhone(body.phone) || bad('Enter a valid mobile number');
  const row = db.prepare('SELECT * FROM otps WHERE phone=?').get(phone);
  const wrong = () => bad('That code is wrong or has expired. Request a new one.');
  if (!row || row.expires < now() || row.tries >= 5) wrong();
  const given = otpHash(phone, String(body.code || '').trim());
  if (!crypto.timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(row.code_hash, 'hex'))) { db.prepare('UPDATE otps SET tries=tries+1 WHERE phone=?').run(phone); wrong(); }
  db.prepare('DELETE FROM otps WHERE phone=?').run(phone);
  const existing = phoneTaken(phone);
  if (body.link) {
    requireUser(user);
    if (existing && existing.id !== user.id) bad('That number is already used by another account', 409);
    db.prepare('UPDATE users SET phone=? WHERE id=?').run(phone, user.id);
    return { user: publicUser(user.id), linked: true };
  }
  if (existing) { startSession(res, existing.id); return { user: publicUser(existing.id) }; }
  const name = str(body.name, 60, 'Name', false) || `Member ${phone.slice(-4)}`;
  const id = Number(db.prepare('INSERT INTO users(name,phone,created) VALUES(?,?,?)').run(name, phone, now()).lastInsertRowid);
  startSession(res, id);
  return { user: publicUser(id), created: true };
});

route('POST', '/api/auth/google', async ({ user, res, body, ip }) => {
  if (!providers.googleClientId()) bad('Google sign-in is not configured', 503);
  rateLimit('goog' + ip, 20, 60_000);
  let c;
  try { c = await providers.verifyGoogleToken(body.credential); } catch { bad('Google sign-in failed. Please try again.', 401); }
  const bySub = db.prepare('SELECT id FROM users WHERE google_sub=?').get(c.sub);
  if (body.link) {
    requireUser(user);
    if (bySub && bySub.id !== user.id) bad('That Google account is already used by another account', 409);
    db.prepare('UPDATE users SET google_sub=? WHERE id=?').run(c.sub, user.id);
    if (c.email && !db.prepare('SELECT email FROM users WHERE id=?').get(user.id).email && !db.prepare('SELECT 1 FROM users WHERE email=?').get(c.email))
      db.prepare('UPDATE users SET email=? WHERE id=?').run(c.email, user.id);
    return { user: publicUser(user.id), linked: true };
  }
  if (bySub) { startSession(res, bySub.id); return { user: publicUser(bySub.id) }; }
  // Google verified this email, so it is safe to attach to the existing account that uses it
  const byEmail = c.email && db.prepare('SELECT id FROM users WHERE email=?').get(c.email);
  if (byEmail) { db.prepare('UPDATE users SET google_sub=? WHERE id=?').run(c.sub, byEmail.id); startSession(res, byEmail.id); return { user: publicUser(byEmail.id) }; }
  const id = Number(db.prepare('INSERT INTO users(name,email,google_sub,created) VALUES(?,?,?,?)')
    .run((c.name || c.email.split('@')[0] || 'Member').slice(0, 60), c.email || null, c.sub, now()).lastInsertRowid);
  startSession(res, id);
  return { user: publicUser(id), created: true };
});

// shops
route('POST', '/api/shops', ({ user, body }) => {
  requireUser(user);
  if (db.prepare('SELECT 1 FROM shops WHERE user_id=?').get(user.id)) bad('You already have a shop', 409);
  const name = str(body.name, 60, 'Shop name');
  const id = db.prepare('INSERT INTO shops(user_id,name,description,location,created) VALUES(?,?,?,?,?)')
    .run(user.id, name, str(body.description, 500, 'Description', false), str(body.location, 80, 'Location', false), now()).lastInsertRowid;
  // first month free: opening a shop starts a 30-day trial (each account has only one shop, so it can only happen once)
  const trialEnd = now() + SUB_DAYS * 86_400_000;
  db.prepare('UPDATE users SET sub_end=? WHERE id=? AND sub_end<?').run(trialEnd, user.id, now());
  db.prepare('INSERT INTO subscriptions(user_id,amount_cents,starts,ends,created) VALUES(?,?,?,?,?)').run(user.id, 0, now(), trialEnd, now());
  return db.prepare('SELECT * FROM shops WHERE id=?').get(id);
});
route('PUT', '/api/shops/mine', ({ user, body }) => {
  requireUser(user);
  const s = db.prepare('SELECT * FROM shops WHERE user_id=?').get(user.id) || bad('Open a shop first', 404);
  db.prepare('UPDATE shops SET name=?,description=?,location=? WHERE id=?')
    .run(str(body.name, 60, 'Shop name'), str(body.description, 500, 'Description', false), str(body.location, 80, 'Location', false), s.id);
  return db.prepare('SELECT * FROM shops WHERE id=?').get(s.id);
});
route('GET', '/api/shops', () => db.prepare(`SELECT s.id,s.name,s.description,s.location,
  (SELECT COUNT(*) FROM items i WHERE i.shop_id=s.id AND i.status='available') AS items
  FROM shops s ORDER BY s.created DESC LIMIT 60`).all());
route('GET', '/api/shops/:id', ({ params }) => {
  const s = db.prepare('SELECT id,name,description,location,created FROM shops WHERE id=?').get(params.id) || bad('Shop not found', 404);
  const items = db.prepare(itemSelect + ` WHERE i.shop_id=? AND i.status='available' AND s.user_id IN (SELECT id FROM users WHERE sub_end>?) ORDER BY i.created DESC`).all(s.id, now()).map(shapeItem);
  return { shop: s, items };
});

// items
route('GET', '/api/items', ({ query }) => {
  // only sellers with an active subscription are visible
  const where = [`i.status='available'`, 's.user_id IN (SELECT id FROM users WHERE sub_end>?)'], args = [now()];
  if (query.q) { where.push('(i.title LIKE ? OR i.description LIKE ?)'); const l = `%${query.q.slice(0, 60)}%`; args.push(l, l); }
  if (query.category && CATEGORIES.includes(query.category)) { where.push('i.category=?'); args.push(query.category); }
  if (query.condition && CONDITIONS.includes(query.condition)) { where.push('i.condition=?'); args.push(query.condition); }
  if (query.type === 'auction' || query.type === 'fixed') { where.push('i.sale_type=?'); args.push(query.type); }
  if (Number(query.min) > 0) { where.push('i.price_cents>=?'); args.push(Math.round(query.min * 100)); }
  if (Number(query.max) > 0) { where.push('i.price_cents<=?'); args.push(Math.round(query.max * 100)); }
  const order = { low: 'i.price_cents ASC', high: 'i.price_cents DESC' }[query.sort] || 'i.created DESC';
  const limit = 48, offset = Math.max(0, parseInt(query.page || '0', 10) || 0) * limit;
  return db.prepare(`${itemSelect} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`).all(...args).map(shapeItem);
});
route('GET', '/api/items/:id', ({ params, user }) => {
  const r = db.prepare(itemSelect + ' WHERE i.id=?').get(params.id) || bad('Item not found', 404);
  const out = shapeItem(r);
  out.seller_active = sellerActive(r.seller_id);
  if (r.sale_type === 'auction') {
    out.bids = db.prepare('SELECT amount_cents,created,bidder_id FROM bids WHERE item_id=? ORDER BY amount_cents DESC LIMIT 10').all(r.id)
      .map(b => ({ amount: b.amount_cents / 100, created: b.created, bidder: 'Bidder #' + b.bidder_id, mine: !!user && b.bidder_id === user.id }));
    const top = db.prepare(`SELECT bidder_id,amount_cents FROM bids WHERE item_id=? AND status='leading'`).get(r.id);
    const inc = Math.max(100, Math.round((top?.amount_cents || 0) * 0.05));
    out.min_bid = (top ? top.amount_cents + inc : r.price_cents) / 100;
    out.you_lead = !!(user && top && top.bidder_id === user.id);
  }
  if (user) {
    const o = db.prepare(`SELECT amount_cents,payment FROM offers WHERE item_id=? AND buyer_id=? AND status='pending'`).get(r.id, user.id);
    if (o) out.my_offer = { amount: o.amount_cents / 100, payment: o.payment };
  }
  return out;
});

route('GET', '/api/my/items', ({ user }) => {
  requireUser(user);
  return db.prepare(itemSelect + ' WHERE s.user_id=? ORDER BY i.created DESC').all(user.id).map(shapeItem);
});
route('POST', '/api/items', ({ user, body }) => {
  requireUser(user);
  const shop = db.prepare('SELECT id FROM shops WHERE user_id=?').get(user.id) || bad('Open a shop before listing items', 403);
  if (!sellerActive(user.id)) bad('A seller subscription is required to list items', 402);
  const f = itemFields(body);
  const id = db.prepare('INSERT INTO items(shop_id,title,description,price_cents,category,condition,image,sale_type,allow_offers,auction_end,created) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(shop.id, f.title, f.description, f.price_cents, f.category, f.condition, f.image, f.sale_type, f.allow_offers,
      f.sale_type === 'auction' ? now() + f.days * 86_400_000 : 0, now()).lastInsertRowid;
  return shapeItem(db.prepare(itemSelect + ' WHERE i.id=?').get(id));
});
const ownItem = (user, id) => db.prepare(itemSelect + ' WHERE i.id=? AND s.user_id=?').get(id, requireUser(user).id) || bad('Item not found', 404);
route('PUT', '/api/items/:id', ({ user, params, body }) => {
  const it = ownItem(user, params.id);
  if (it.status !== 'available') bad('Only available items can be edited', 409);
  const f = itemFields({ ...body, sale_type: it.sale_type }); // sale type can't change after listing
  if (it.sale_type === 'auction' && it.bid_count) bad('An auction with bids cannot be edited', 409);
  db.prepare('UPDATE items SET title=?,description=?,price_cents=?,category=?,condition=?,image=?,allow_offers=? WHERE id=?')
    .run(f.title, f.description, f.price_cents, f.category, f.condition, f.image || it.image, f.allow_offers, it.id);
  return shapeItem(db.prepare(itemSelect + ' WHERE i.id=?').get(it.id));
});
route('DELETE', '/api/items/:id', ({ user, params }) => {
  const it = ownItem(user, params.id);
  if (db.prepare(`SELECT 1 FROM orders WHERE item_id=? AND status<>'cancelled'`).get(it.id)) bad('This item has orders and cannot be deleted', 409);
  if (it.bid_count) bad('This auction has bids and cannot be deleted', 409);
  tx(() => {
    for (const o of db.prepare(`SELECT * FROM offers WHERE item_id=? AND status='pending'`).all(it.id)) closeOffer(o, 'declined');
    for (const t of ['offers', 'wishlist', 'orders']) db.prepare(`DELETE FROM ${t} WHERE item_id=?`).run(it.id);
    db.prepare('DELETE FROM items WHERE id=?').run(it.id);
  });
  return { ok: true };
});

// buying: pay from the wallet (held until the buyer confirms receipt) or pay the seller in person
route('POST', '/api/items/:id/buy', ({ user, params, body }) => {
  requireUser(user);
  const it = db.prepare(itemSelect + ' WHERE i.id=?').get(params.id) || bad('Item not found', 404);
  if (it.seller_id === user.id) bad("You can't buy your own item", 403);
  if (it.sale_type === 'auction') bad('This item is an auction. Place a bid instead.');
  const payment = body.payment === 'wallet' ? 'wallet' : 'cash';
  const note = str(body.note, 500, 'Note', false);
  assertSellerActive(it);
  const col = collectionFrom(body, payment);
  return tx(() => {
    if (payment === 'wallet') walletMove(user.id, -it.price_cents, 'hold', `Purchase: ${it.title}`);
    return { id: createOrder(it, user.id, it.price_cents, payment, payment === 'wallet' ? it.price_cents : 0, note, 0, col) };
  });
});

const orderSelect = `SELECT o.id,o.status,o.note,o.price_cents,o.payment,o.created,o.delivery,o.point_id,o.pin,o.pin_tries,o.stage,
  i.id AS item_id,i.title,i.image,i.sale_type,
  s.name AS shop_name, s.location AS shop_location, s.user_id AS seller_id, o.buyer_id,
  b.name AS buyer_name, b.email AS buyer_email, b.phone AS buyer_phone, su.email AS seller_email, su.phone AS seller_phone, p.name AS point_name, p.address AS point_address, p.town AS point_town
  FROM orders o JOIN items i ON i.id=o.item_id JOIN shops s ON s.id=i.shop_id
  JOIN users b ON b.id=o.buyer_id JOIN users su ON su.id=s.user_id LEFT JOIN points p ON p.id=o.point_id`;
const shapeOrder = (o, role) => ({ id: o.id, status: o.status, note: o.note, price: o.price_cents / 100, payment: o.payment, created: o.created,
  item_id: o.item_id, title: o.title, image: o.image, shop_name: o.shop_name, shop_location: o.shop_location,
  delivery: o.delivery, stage: o.stage, point_id: o.point_id, point_name: o.point_name, point_address: o.point_address, point_town: o.point_town,
  // contact details go only to the other party; the collection PIN goes only to the buyer
  ...(role === 'seller' ? { buyer_name: o.buyer_name, buyer_email: o.buyer_email, buyer_phone: o.buyer_phone } : { seller_email: o.seller_email, seller_phone: o.seller_phone, pin: o.pin }) });
function completeOrder(o) {
  const held = db.prepare('SELECT held_cents FROM orders WHERE id=?').get(o.id).held_cents;
  db.prepare(`UPDATE orders SET status='completed' WHERE id=?`).run(o.id);
  db.prepare(`UPDATE items SET status='sold' WHERE id=?`).run(o.item_id);
  if (held) walletMove(o.seller_id, held, 'sale', `Sold: ${o.title}`);
}

route('GET', '/api/orders/buying', ({ user }) => db.prepare(orderSelect + ' WHERE o.buyer_id=? ORDER BY o.created DESC').all(requireUser(user).id).map(o => shapeOrder(o, 'buyer')));
route('GET', '/api/orders/selling', ({ user }) => db.prepare(orderSelect + ' WHERE s.user_id=? ORDER BY o.created DESC').all(requireUser(user).id).map(o => shapeOrder(o, 'seller')));
// Cash orders: the seller marks them sold. Wallet orders: the buyer confirms receipt, which pays the seller.
route('POST', '/api/orders/:id/status', ({ user, params, body }) => {
  requireUser(user);
  return tx(() => {
    const o = db.prepare(orderSelect + ' WHERE o.id=?').get(params.id) || bad('Order not found', 404);
    const isSeller = o.seller_id === user.id, isBuyer = o.buyer_id === user.id;
    if (!isSeller && !isBuyer) bad('Order not found', 404);
    if (o.status !== 'pending') bad('This order is already closed', 409);
    const held = db.prepare('SELECT held_cents FROM orders WHERE id=?').get(o.id).held_cents;
    if (body.status === 'completed' && (o.payment === 'wallet' ? isBuyer : isSeller)) {
      if (o.delivery === 'point' && o.stage !== 'ready') bad('The item has not been dropped off at the pick-up point yet', 409);
      completeOrder(o);
    } else if (body.status === 'cancelled') {
      db.prepare(`UPDATE orders SET status='cancelled' WHERE id=?`).run(o.id);
      db.prepare(`UPDATE items SET status=? WHERE id=?`).run(o.sale_type === 'auction' ? 'ended' : 'available', o.item_id);
      if (held) walletMove(o.buyer_id, held, 'refund', `Cancelled: ${o.title}`);
    } else bad('Not allowed', 403);
    return { ok: true };
  });
});

// collection: change how you'll collect (before the seller drops the item off), drop-off, and PIN handover
route('POST', '/api/orders/:id/collection', ({ user, params, body }) => {
  requireUser(user);
  const o = db.prepare(orderSelect + ' WHERE o.id=? AND o.buyer_id=?').get(params.id, user.id) || bad('Order not found', 404);
  if (o.status !== 'pending' || o.stage !== 'new') bad('The collection method can no longer be changed', 409);
  const col = collectionFrom(body, o.payment);
  db.prepare('UPDATE orders SET delivery=?, point_id=? WHERE id=?').run(col.delivery, col.point_id, o.id);
  return { ok: true };
});
route('POST', '/api/orders/:id/dropoff', ({ user, params }) => {
  requireUser(user);
  const o = db.prepare(orderSelect + ' WHERE o.id=?').get(params.id) || bad('Order not found', 404);
  if (o.seller_id !== user.id) bad('Order not found', 404);
  if (o.status !== 'pending' || o.delivery !== 'point') bad('Nothing to drop off for this order', 409);
  db.prepare(`UPDATE orders SET stage='ready' WHERE id=?`).run(o.id);
  return { ok: true };
});
// The buyer gives their 6-digit PIN to the seller (or shows it at the pick-up point); entering it completes the sale and pays the seller.
route('POST', '/api/orders/:id/handover', ({ user, params, body }) => {
  requireUser(user);
  const o = db.prepare(orderSelect + ' WHERE o.id=?').get(params.id) || bad('Order not found', 404);
  const staffPoint = db.prepare('SELECT point_id FROM users WHERE id=?').get(user.id).point_id;
  const allowed = o.delivery === 'seller' ? o.seller_id === user.id : (staffPoint && staffPoint === o.point_id);
  if (!allowed) bad('Order not found', 404);
  if (o.status !== 'pending') bad('This order is already closed', 409);
  if (o.delivery === 'point' && o.stage !== 'ready') bad('The seller has not dropped this item off yet', 409);
  if (o.pin_tries >= 5) bad('Too many wrong PIN attempts. Please contact support.', 429);
  const pin = String(body.pin || '').trim();
  const ok = o.pin.length === 6 && pin.length === 6 && crypto.timingSafeEqual(Buffer.from(pin), Buffer.from(o.pin));
  if (!ok) { db.prepare('UPDATE orders SET pin_tries=pin_tries+1 WHERE id=?').run(o.id); bad('Wrong PIN', 403); }
  tx(() => completeOrder(o));
  return { ok: true };
});
// pick-up point staff: what is waiting at their point
route('GET', '/api/point/orders', ({ user }) => {
  requireUser(user);
  const pt = db.prepare('SELECT point_id FROM users WHERE id=?').get(user.id).point_id;
  if (!pt) bad('Not a pick-up point account', 403);
  const point = db.prepare('SELECT id,name,town,address FROM points WHERE id=?').get(pt);
  const orders = db.prepare(orderSelect + ` WHERE o.point_id=? AND o.delivery='point' AND o.status='pending' ORDER BY o.created DESC`).all(pt)
    .map(o => ({ id: o.id, title: o.title, image: o.image, stage: o.stage, price: o.price_cents / 100, buyer_name: o.buyer_name, created: o.created }));
  return { point, orders };
});

// seller subscription (buying is always free; only selling needs it)
route('GET', '/api/subscription', ({ user }) => {
  requireUser(user);
  const end = db.prepare('SELECT sub_end FROM users WHERE id=?').get(user.id).sub_end;
  return { price: SUB_PRICE_CENTS / 100, days: SUB_DAYS, ends: end, active: end > now() };
});
route('POST', '/api/subscription', ({ user }) => {
  requireUser(user);
  db.prepare('SELECT 1 FROM shops WHERE user_id=?').get(user.id) || bad('Open a shop first', 403);
  return tx(() => {
    walletMove(user.id, -SUB_PRICE_CENTS, 'subscription', `Seller subscription (${SUB_DAYS} days)`);
    const start = Math.max(now(), db.prepare('SELECT sub_end FROM users WHERE id=?').get(user.id).sub_end); // renewing early adds on to the current period
    const end = start + SUB_DAYS * 86_400_000;
    db.prepare('UPDATE users SET sub_end=? WHERE id=?').run(end, user.id);
    db.prepare('INSERT INTO subscriptions(user_id,amount_cents,starts,ends,created) VALUES(?,?,?,?,?)').run(user.id, SUB_PRICE_CENTS, start, end, now());
    return { ends: end };
  });
});

// offers (only on fixed-price items where the seller enabled them)
route('POST', '/api/items/:id/offers', ({ user, params, body }) => {
  requireUser(user);
  return tx(() => {
    const it = db.prepare(itemSelect + ' WHERE i.id=?').get(params.id) || bad('Item not found', 404);
    if (it.seller_id === user.id) bad("You can't make an offer on your own item", 403);
    if (it.sale_type !== 'fixed' || !it.allow_offers) bad('The seller is not accepting offers on this item', 403);
    if (it.status !== 'available') bad('Sorry, this item is no longer available', 409);
    const amount = parsePrice(body.amount);
    if (amount >= it.price_cents) bad('Your offer must be lower than the asking price. Use Buy instead.');
    if (amount < it.price_cents * 0.2) bad('That offer is too low (minimum is 20% of the asking price)');
    const prev = db.prepare(`SELECT * FROM offers WHERE item_id=? AND buyer_id=? AND status='pending'`).get(it.id, user.id);
    if (prev) closeOffer(prev, 'withdrawn'); // a new offer replaces the old one
    assertSellerActive(it);
    const payment = body.payment === 'wallet' ? 'wallet' : 'cash';
    const col = collectionFrom(body, payment);
    if (payment === 'wallet') walletMove(user.id, -amount, 'hold', `Offer: ${it.title}`);
    const id = db.prepare('INSERT INTO offers(item_id,buyer_id,amount_cents,payment,held_cents,note,delivery,point_id,created) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(it.id, user.id, amount, payment, payment === 'wallet' ? amount : 0, str(body.note, 300, 'Note', false), col.delivery, col.point_id, now()).lastInsertRowid;
    return { id: Number(id) };
  });
});
const offerSelect = `SELECT o.*, i.title, i.image, i.price_cents AS list_price, i.status AS item_status, s.name AS shop_name, s.user_id AS seller_id, u.name AS buyer_name
  FROM offers o JOIN items i ON i.id=o.item_id JOIN shops s ON s.id=i.shop_id JOIN users u ON u.id=o.buyer_id`;
const shapeOffer = o => ({ id: o.id, item_id: o.item_id, title: o.title, image: o.image, shop_name: o.shop_name, buyer_name: o.buyer_name,
  amount: o.amount_cents / 100, list_price: o.list_price / 100, payment: o.payment, note: o.note, status: o.status, created: o.created });
route('GET', '/api/offers/mine', ({ user }) => db.prepare(offerSelect + ' WHERE o.buyer_id=? ORDER BY o.created DESC LIMIT 50').all(requireUser(user).id).map(shapeOffer));
route('GET', '/api/offers/received', ({ user }) => db.prepare(offerSelect + ' WHERE s.user_id=? ORDER BY o.created DESC LIMIT 50').all(requireUser(user).id).map(shapeOffer));
route('POST', '/api/offers/:id/respond', ({ user, params, body }) => {
  requireUser(user);
  return tx(() => {
    const o = db.prepare(offerSelect + ' WHERE o.id=?').get(params.id) || bad('Offer not found', 404);
    const isSeller = o.seller_id === user.id, isBuyer = o.buyer_id === user.id;
    if (!isSeller && !isBuyer) bad('Offer not found', 404);
    if (o.status !== 'pending') bad('This offer is already closed', 409);
    if (body.action === 'accept' && isSeller) {
      const it = db.prepare(itemSelect + ' WHERE i.id=?').get(o.item_id);
      const off = db.prepare('SELECT delivery,point_id FROM offers WHERE id=?').get(o.id);
      createOrder(it, o.buyer_id, o.amount_cents, o.payment, o.held_cents, o.note ? `Offer accepted: ${o.note}` : 'Offer accepted', o.id, off);
      db.prepare(`UPDATE offers SET status='accepted' WHERE id=?`).run(o.id); // its held funds now belong to the order
    } else if (body.action === 'decline' && isSeller) closeOffer(o, 'declined');
    else if (body.action === 'withdraw' && isBuyer) closeOffer(o, 'withdrawn');
    else bad('Not allowed', 403);
    return { ok: true };
  });
});

// auctions: every bid holds wallet funds; being outbid releases them
route('POST', '/api/items/:id/bids', ({ user, params, body }) => {
  requireUser(user);
  return tx(() => {
    const it = db.prepare(itemSelect + ' WHERE i.id=?').get(params.id) || bad('Item not found', 404);
    if (it.sale_type !== 'auction') bad('This item is not an auction');
    if (it.seller_id === user.id) bad("You can't bid on your own item", 403);
    if (it.status !== 'available' || it.auction_end <= now()) bad('This auction has ended', 409);
    assertSellerActive(it);
    const amount = parsePrice(body.amount);
    const top = db.prepare(`SELECT * FROM bids WHERE item_id=? AND status='leading'`).get(it.id);
    const min = top ? top.amount_cents + Math.max(100, Math.round(top.amount_cents * 0.05)) : it.price_cents;
    if (amount < min) bad(`Minimum bid is ${CURRENCY}${(min / 100).toFixed(2)}`, 409);
    if (top) {
      db.prepare(`UPDATE bids SET status='outbid' WHERE id=?`).run(top.id);
      walletMove(top.bidder_id, top.amount_cents, 'refund', `Outbid: ${it.title}`);
    }
    walletMove(user.id, -amount, 'hold', `Bid: ${it.title}`);
    db.prepare('INSERT INTO bids(item_id,bidder_id,amount_cents,created) VALUES(?,?,?,?)').run(it.id, user.id, amount, now());
    // anti-sniping: a bid in the last 2 minutes extends the auction by 2 minutes
    if (it.auction_end - now() < 120_000) db.prepare('UPDATE items SET auction_end=? WHERE id=?').run(now() + 120_000, it.id);
    return { ok: true };
  });
});
route('GET', '/api/bids/mine', ({ user }) => db.prepare(`SELECT b.status,b.amount_cents,b.created,i.id AS item_id,i.title,i.image,i.status AS item_status,i.auction_end,
  (SELECT MAX(amount_cents) FROM bids x WHERE x.item_id=i.id) AS high FROM bids b JOIN items i ON i.id=b.item_id
  WHERE b.bidder_id=? ORDER BY b.created DESC LIMIT 50`).all(requireUser(user).id)
  .map(b => ({ status: b.status, amount: b.amount_cents / 100, created: b.created, item_id: b.item_id, title: b.title, image: b.image,
    item_status: b.item_status, auction_end: b.auction_end, high: b.high / 100 })));

// wishlist
route('GET', '/api/wishlist', ({ user }) => db.prepare(itemSelect + ' WHERE i.id IN (SELECT item_id FROM wishlist WHERE user_id=?) ORDER BY i.created DESC').all(requireUser(user).id).map(shapeItem));
route('POST', '/api/wishlist/:id', ({ user, params }) => {
  requireUser(user);
  db.prepare('SELECT 1 FROM items WHERE id=?').get(params.id) || bad('Item not found', 404);
  db.prepare('INSERT OR IGNORE INTO wishlist(user_id,item_id,created) VALUES(?,?,?)').run(user.id, params.id, now());
  return { ok: true };
});
route('DELETE', '/api/wishlist/:id', ({ user, params }) => {
  db.prepare('DELETE FROM wishlist WHERE user_id=? AND item_id=?').run(requireUser(user).id, params.id);
  return { ok: true };
});

// wallet (top-ups are simulated until a real payment provider is connected)
route('GET', '/api/wallet', ({ user }) => {
  requireUser(user);
  const bal = db.prepare('SELECT wallet_cents FROM users WHERE id=?').get(user.id).wallet_cents;
  return { balance: bal / 100, held: heldFor(user.id) / 100, demo_topup: DEMO_TOPUP, momo_mode: providers.momoMode(),
    payments: db.prepare('SELECT * FROM payments WHERE user_id=? ORDER BY id DESC LIMIT 10').all(user.id).map(shapePayment),
    history: db.prepare('SELECT amount_cents,kind,ref,created FROM wallet_tx WHERE user_id=? ORDER BY id DESC LIMIT 50').all(user.id)
      .map(t => ({ amount: t.amount_cents / 100, kind: t.kind, ref: t.ref, created: t.created })) };
});
route('POST', '/api/wallet/topup', ({ user, body }) => {
  requireUser(user);
  if (!DEMO_TOPUP) bad('Top-ups are not available', 403);
  const amount = Math.round(Number(body.amount) * 100);
  if (!Number.isFinite(amount) || amount < 100 || amount > 100_000) bad('Enter an amount between 1 and 1000');
  tx(() => walletMove(user.id, amount, 'topup', 'Demo top-up (no real money)'));
  return { ok: true };
});


// ---------- MTN MoMo: top up the wallet (money in) and withdraw earnings (money out) ----------
// Every payment is a row in `payments`. The provider is the source of truth: we only credit / refund after it reports the final status,
// and the status update is a compare-and-set (pending -> final), so polling, callbacks and the background job can never double-credit.
async function refreshPayment(p) {
  if (p.status !== 'pending') return p;
  const r = await providers.paymentStatus(p.kind, p.ref);
  if (r.status === 'PENDING') return p;
  tx(() => {
    const changed = db.prepare(`UPDATE payments SET status=?, updated=? WHERE id=? AND status='pending'`).run(r.status === 'SUCCESSFUL' ? 'successful' : 'failed', now(), p.id).changes;
    if (!changed) return;
    if (p.kind === 'topup' && r.status === 'SUCCESSFUL') walletMove(p.user_id, p.amount_cents, 'topup', 'MTN MoMo top-up');
    if (p.kind === 'payout' && r.status !== 'SUCCESSFUL') walletMove(p.user_id, p.amount_cents, 'refund', 'Withdrawal failed: returned to your wallet');
  });
  return db.prepare('SELECT * FROM payments WHERE id=?').get(p.id);
}
async function settlePayments() { // background: finish payments the customer approved after closing the page
  for (const p of db.prepare(`SELECT * FROM payments WHERE status='pending' AND created>? ORDER BY id LIMIT 20`).all(now() - 86_400_000)) {
    try { await refreshPayment(p); } catch (e) { console.error(`Could not check payment ${p.id}:`, e.message); }
  }
}
const momoAvailable = () => providers.momoMode() !== 'off' || bad('Mobile money is not configured', 503);
const shapePayment = p => ({ id: p.id, kind: p.kind, status: p.status, amount: p.amount_cents / 100, phone: p.phone, created: p.created });

route('POST', '/api/wallet/momo/topup', async ({ user, body }) => {
  requireUser(user); momoAvailable();
  rateLimit('momo' + user.id, 6, 60_000);
  const cents = Math.round(Number(body.amount) * 100);
  if (!Number.isFinite(cents) || cents < 500 || cents > 200_000) bad('Enter an amount between 5 and 2000');
  const phone = providers.normalizePhone(body.phone || user.phone) || bad('Enter your MTN MoMo number, e.g. 7612 3456');
  const ref = crypto.randomUUID();
  const id = Number(db.prepare('INSERT INTO payments(user_id,kind,ref,amount_cents,phone,created,updated) VALUES(?,?,?,?,?,?,?)').run(user.id, 'topup', ref, cents, phone, now(), now()).lastInsertRowid);
  try { await providers.requestToPay({ ref, cents, phone, externalId: id, message: 'Emakethe wallet top-up' }); }
  catch (e) { db.prepare(`UPDATE payments SET status='failed', updated=? WHERE id=?`).run(now(), id); throw e; }
  return { id, status: 'pending' };
});
route('POST', '/api/wallet/momo/withdraw', async ({ user, body }) => {
  requireUser(user); momoAvailable();
  rateLimit('momo' + user.id, 6, 60_000);
  const cents = Math.round(Number(body.amount) * 100);
  const balance = db.prepare('SELECT wallet_cents FROM users WHERE id=?').get(user.id).wallet_cents;
  if (!Number.isFinite(cents) || cents < 1000) bad('The minimum withdrawal is 10');
  if (cents > balance) bad(`You can withdraw up to ${CURRENCY}${(balance / 100).toFixed(2)} (money on hold can't be withdrawn)`, 402);
  const phone = providers.normalizePhone(body.phone || user.phone) || bad('Enter the MTN MoMo number to send the money to');
  const ref = crypto.randomUUID();
  const id = tx(() => { // take the money out of the wallet first, so it can't be spent twice while the payout is in flight
    walletMove(user.id, -cents, 'payout', 'Withdrawal to MTN MoMo');
    return Number(db.prepare('INSERT INTO payments(user_id,kind,ref,amount_cents,phone,created,updated) VALUES(?,?,?,?,?,?,?)').run(user.id, 'payout', ref, cents, phone, now(), now()).lastInsertRowid);
  });
  try { await providers.transfer({ ref, cents, phone, externalId: id, message: 'Emakethe payout' }); }
  catch (e) {
    tx(() => { if (db.prepare(`UPDATE payments SET status='failed', updated=? WHERE id=? AND status='pending'`).run(now(), id).changes) walletMove(user.id, cents, 'refund', 'Withdrawal failed: returned to your wallet'); });
    throw e;
  }
  return { id, status: 'pending' };
});
route('GET', '/api/wallet/payments/:id', async ({ user, params }) => {
  requireUser(user);
  const p = db.prepare('SELECT * FROM payments WHERE id=? AND user_id=?').get(params.id, user.id) || bad('Payment not found', 404);
  try { return shapePayment(await refreshPayment(p)); } catch { return shapePayment(p); } // provider hiccup: report the last known status
});
route('POST', '/api/momo/callback', async ({ body, ip }) => { // MTN calls this when a payment finishes; we never trust the body, we re-check with MTN
  rateLimit('momocb' + ip, 120, 60_000);
  const p = db.prepare('SELECT * FROM payments WHERE id=?').get(Number(body.externalId));
  if (p) try { await refreshPayment(p); } catch {}
  return { ok: true };
});

// image upload (client sends a resized data URL)
route('POST', '/api/upload', ({ user, body }) => {
  requireUser(user);
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(body.data || '') || bad('Unsupported image');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 4 * 1024 * 1024) bad('Image too large (max 4MB)', 413);
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  const name = crypto.randomBytes(12).toString('hex') + '.' + ext;
  fs.writeFileSync(path.join(UPLOADS, name), buf);
  return { url: '/uploads/' + name };
});

// ---------- server ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
function serveFile(res, dir, rel) {
  const file = path.normalize(path.join(dir, rel));
  if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(file).pipe(res);
  return true;
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) {
      const method = req.method;
      settleAuctions();
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = r.re.exec(url.pathname); if (!m) continue;
        // CSRF: state-changing requests must be JSON (cross-site forms cannot send this)
        const hasBody = method !== 'GET' && method !== 'DELETE';
        if (method !== 'GET' && req.headers['content-type']?.split(';')[0] !== 'application/json' && hasBody) bad('Content-Type must be application/json', 415);
        if (method !== 'GET' && !hasBody && req.headers['x-requested-with'] !== 'thriftly') bad('Missing header', 403);
        const body = hasBody ? await readBody(req) : {};
        const out = await r.handler({ req, res, body, params: m.groups || {}, query: Object.fromEntries(url.searchParams), user: getUser(req), ip: clientIp(req) });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify(out));
      }
      bad('Not found', 404);
    }
    if (url.pathname.startsWith('/uploads/')) { if (serveFile(res, UPLOADS, url.pathname.slice(9))) return; }
    else if (serveFile(res, PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname.slice(1))) return;
    res.writeHead(404).end('Not found');
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: status === 500 ? 'Something went wrong' : e.message }));
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  setInterval(() => { settleAuctions(); settlePayments(); db.prepare('DELETE FROM sessions WHERE created<?').run(now() - SESSION_MS); }, 30_000).unref();
  server.listen(PORT, () => console.log(`Emakethe running at http://localhost:${PORT}`));
}
