// Tests for phone/SMS sign-in, Google sign-in and MTN MoMo top-ups/withdrawals.
// Google and MoMo are faked: a local key server for Google, and the built-in mock provider for MoMo.
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// --- fake Google: our own RSA key, published as a JWKS on a local port ---
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const keyServer = http.createServer((q, r) => { r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify({ keys: [jwk] })); });
await new Promise(r => keyServer.listen(0, r));
const CLIENT_ID = 'test-client.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
process.env.GOOGLE_JWKS_URL = `http://localhost:${keyServer.address().port}/certs`;
process.env.DB_FILE = ':memory:'; process.env.NO_RATE_LIMIT = '1'; process.env.MOMO_MOCK_DELAY_MS = '400';
const sign = (claims, key = privateKey, kid = 'k1') => {
  const b = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const data = `${b({ alg: 'RS256', kid, typ: 'JWT' })}.${b(claims)}`;
  return `${data}.${crypto.sign('RSA-SHA256', Buffer.from(data), key).toString('base64url')}`;
};
const good = (o = {}) => ({ iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: 'g-1', email: 'gina@gmail.com', email_verified: true, name: 'Gina G', exp: Math.floor(Date.now() / 1000) + 600, ...o });

const providers = await import('../providers.js');
const { server, db } = await import('../server.js');
await new Promise(r => server.listen(0, r));
const base = 'http://localhost:' + server.address().port;
const client = () => { let cookie = ''; return async (p, method = 'GET', body) => {
  const r = await fetch(base + '/api' + p, { method, headers: { 'X-Requested-With': 'thriftly', cookie, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return { status: r.status, data: await r.json().catch(() => null) }; }; };
let fails = 0;
const t = (name, ok, extra = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (!ok && extra ? '  -> ' + extra : '')); if (!ok) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ================= phone numbers =================
const n = providers.normalizePhone;
t('normalize: local 8-digit', n('7612 3456') === '+26876123456');
t('normalize: +268 with spaces/dashes', n('+268 7612-3456') === '+26876123456');
t('normalize: 268 prefix', n('26876123456') === '+26876123456');
t('normalize: 00 prefix', n('0026876123456') === '+26876123456');
t('normalize: other country', n('+27 82 123 4567') === '+27821234567');
t('normalize: rejects junk', [n('abc'), n('123'), n(''), n(null), n('+0123456789'), n('7612345'), n('+' + '9'.repeat(20))].every(x => x === null));

// ================= SMS code sign-in =================
const a = client();
t('start rejects invalid number', (await a('/auth/phone/start', 'POST', { phone: '12' })).status === 400);
const s1 = await a('/auth/phone/start', 'POST', { phone: '7612 3456' });
t('start sends a code (demo mode returns it)', s1.status === 200 && /^\d{6}$/.test(s1.data.demo_code) && s1.data.phone === '+26876123456');
t('code is stored hashed, not in plain text', !JSON.stringify(db.prepare('SELECT * FROM otps').all()).includes(s1.data.demo_code));
const wrongCode = s1.data.demo_code === '000000' ? '111111' : '000000';
t('wrong code rejected', (await a('/auth/phone/verify', 'POST', { phone: '7612 3456', code: wrongCode })).status === 400);
const v1 = await a('/auth/phone/verify', 'POST', { phone: '76123456', code: s1.data.demo_code, name: 'Sipho' });
t('right code creates an account and signs in', v1.status === 200 && v1.data.created && v1.data.user.phone === '+26876123456' && v1.data.user.name === 'Sipho');
t('session works after phone sign-in', (await a('/me')).data.user.phone === '+26876123456');
t('a used code cannot be replayed', (await client()('/auth/phone/verify', 'POST', { phone: '76123456', code: s1.data.demo_code })).status === 400);
const uid = v1.data.user.id;
const b = client();
const s2 = await b('/auth/phone/start', 'POST', { phone: '+268 76 12 34 56' });
const v2 = await b('/auth/phone/verify', 'POST', { phone: '26876123456', code: s2.data.demo_code });
t('same number in another format signs into the same account', v2.status === 200 && !v2.data.created && v2.data.user.id === uid);
const c = client();
const v3 = await c('/auth/phone/verify', 'POST', { phone: '79999999', code: (await c('/auth/phone/start', 'POST', { phone: '79999999' })).data.demo_code });
t('no name given: friendly default name', v3.data.user.name === 'Member 9999');
// brute force: 5 wrong guesses burn the code
const d = client();
const s4 = await d('/auth/phone/start', 'POST', { phone: '78000001' });
const bad4 = s4.data.demo_code === '123456' ? '654321' : '123456';
for (let i = 0; i < 5; i++) await d('/auth/phone/verify', 'POST', { phone: '78000001', code: bad4 });
t('5 wrong tries lock the code, even the right one', (await d('/auth/phone/verify', 'POST', { phone: '78000001', code: s4.data.demo_code })).status === 400);
const s4b = await d('/auth/phone/start', 'POST', { phone: '78000001' });
t('requesting a new code resets it', (await d('/auth/phone/verify', 'POST', { phone: '78000001', code: s4b.data.demo_code })).status === 200);
// expiry
const e = client();
const s5 = await e('/auth/phone/start', 'POST', { phone: '78000002' });
db.prepare('UPDATE otps SET expires=? WHERE phone=?').run(Date.now() - 1, '+26878000002');
t('expired code rejected', (await e('/auth/phone/verify', 'POST', { phone: '78000002', code: s5.data.demo_code })).status === 400);
// rate limit (turn the test bypass off for this one)
delete process.env.NO_RATE_LIMIT;
const f = client(); const rl = [];
for (let i = 0; i < 4; i++) rl.push((await f('/auth/phone/start', 'POST', { phone: '78000003' })).status);
process.env.NO_RATE_LIMIT = '1';
t('SMS sending is rate limited per number (4th within 10 min blocked)', rl.join() === '200,200,200,429', rl.join());
// link a phone to an existing email account (keeps wallet and shop)
const g = client();
await g('/register', 'POST', { name: 'Emma', email: 'emma@x.com', password: 'password1' });
await g('/wallet/topup', 'POST', { amount: 50 });
t('link requires login', (await client()('/auth/phone/start', 'POST', { phone: '78000004', link: true })).status === 401);
const s6 = await g('/auth/phone/start', 'POST', { phone: '78000004', link: true });
t('link phone to existing account', (await g('/auth/phone/verify', 'POST', { phone: '78000004', code: s6.data.demo_code, link: true })).data.linked === true && (await g('/me')).data.user.phone === '+26878000004');
t('cannot link a number another account already uses', (await g('/auth/phone/start', 'POST', { phone: '7612 3456', link: true })).status === 409);
const h = client();
await h('/auth/phone/verify', 'POST', { phone: '78000004', code: (await h('/auth/phone/start', 'POST', { phone: '78000004' })).data.demo_code });
t('signing in with the linked phone reaches the same account and wallet', (await h('/wallet')).data.balance === 50 && (await h('/me')).data.user.email === 'emma@x.com');
t('phone-only account cannot sign in with email+password (and does not crash)', (await client()('/login', 'POST', { email: 'nobody@x.com', password: 'x' })).status === 401);

// ================= Google =================
const meta = (await client()('/meta')).data;
t('meta exposes the Google client id (public) but no secrets', meta.google_client_id === CLIENT_ID && !JSON.stringify(meta).includes('TWILIO'));
const gg = client();
const gr = await gg('/auth/google', 'POST', { credential: sign(good()) });
t('valid Google token creates an account', gr.status === 200 && gr.data.created && gr.data.user.email === 'gina@gmail.com' && gr.data.user.name === 'Gina G' && gr.data.user.google);
t('Google session works', (await gg('/me')).data.user.email === 'gina@gmail.com');
const gr2 = await client()('/auth/google', 'POST', { credential: sign(good()) });
t('same Google account signs into the same user', gr2.status === 200 && !gr2.data.created && gr2.data.user.id === gr.data.user.id);
const bads = {
  'wrong audience': sign(good({ aud: 'someone-else' })),
  'expired': sign(good({ exp: Math.floor(Date.now() / 1000) - 10 })),
  'wrong issuer': sign(good({ iss: 'https://evil.example' })),
  'forged signature (other key)': sign(good(), other.privateKey),
  'unknown key id': sign(good(), privateKey, 'nope'),
  'not a JWT': 'abc.def',
  'alg none': `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(good())).toString('base64url')}.`,
};
for (const [name, tok] of Object.entries(bads)) t(`Google token rejected: ${name}`, (await client()('/auth/google', 'POST', { credential: tok })).status === 401);
t('Google: missing credential rejected', (await client()('/auth/google', 'POST', {})).status === 401);
// existing password account + Google with the same verified email -> linked, not duplicated
const before = db.prepare('SELECT COUNT(*) c FROM users').get().c;
const gm = await client()('/auth/google', 'POST', { credential: sign(good({ sub: 'g-emma', email: 'emma@x.com', name: 'Emma' })) });
t('verified Google email links to the existing account', gm.data.user.email === 'emma@x.com' && db.prepare('SELECT COUNT(*) c FROM users').get().c === before && (await (async () => { const x = client(); await x('/auth/google', 'POST', { credential: sign(good({ sub: 'g-emma', email: 'emma@x.com' })) }); return (await x('/wallet')).data.balance; })()) === 50);
// an UNVERIFIED Google email must never take over an existing account
const gu = await client()('/auth/google', 'POST', { credential: sign(good({ sub: 'g-evil', email: 'emma@x.com', email_verified: false })) });
t('unverified Google email does NOT take over an account', gu.status === 200 && gu.data.created && gu.data.user.id !== gm.data.user.id && gu.data.user.email === null);
// link Google to a phone-only account
const gl = client();
await gl('/auth/phone/verify', 'POST', { phone: '78000005', code: (await gl('/auth/phone/start', 'POST', { phone: '78000005' })).data.demo_code });
const link = await gl('/auth/google', 'POST', { credential: sign(good({ sub: 'g-phone', email: 'phoneuser@gmail.com' })), link: true });
t('link Google to a phone account (also fills in the missing email)', link.data.linked && link.data.user.google && link.data.user.email === 'phoneuser@gmail.com');
t('cannot link a Google account already used by someone else', (await gl('/auth/google', 'POST', { credential: sign(good()), link: true })).status === 409);

// ================= MTN MoMo (mock provider) =================
const m = client();
await m('/auth/phone/verify', 'POST', { phone: '78111111', code: (await m('/auth/phone/start', 'POST', { phone: '78111111' })).data.demo_code, name: 'Momo User' });
const bal = async () => (await m('/wallet')).data;
t('MoMo needs login', (await client()('/wallet/momo/topup', 'POST', { amount: 50 })).status === 401);
t('top-up rejects tiny / huge / junk amounts', (await m('/wallet/momo/topup', 'POST', { amount: 1 })).status === 400 && (await m('/wallet/momo/topup', 'POST', { amount: 99999 })).status === 400 && (await m('/wallet/momo/topup', 'POST', { amount: 'abc' })).status === 400 && (await m('/wallet/momo/topup', 'POST', { amount: -5 })).status === 400);
t('top-up rejects a bad phone number', (await m('/wallet/momo/topup', 'POST', { amount: 50, phone: '12' })).status === 400);
const tp = await m('/wallet/momo/topup', 'POST', { amount: 50 }); // defaults to the account's number
t('top-up starts as pending (nothing credited yet)', tp.status === 200 && tp.data.status === 'pending' && (await bal()).balance === 0);
t('still pending before the customer approves', (await m(`/wallet/payments/${tp.data.id}`)).data.status === 'pending');
await sleep(500);
const polls = await Promise.all([1, 2, 3, 4, 5].map(() => m(`/wallet/payments/${tp.data.id}`)));
t('after approval it is successful', polls.every(p => p.data.status === 'successful'));
const momoUser = (await m('/me')).data.user.id;
t('wallet credited exactly once despite 5 parallel polls', (await bal()).balance === 50 && db.prepare(`SELECT COUNT(*) c FROM wallet_tx WHERE kind='topup' AND user_id=?`).get(momoUser).c === 1);
await m(`/wallet/payments/${tp.data.id}`);
t('polling again later does not credit again', (await bal()).balance === 50);
t("another user cannot see someone else's payment", (await g(`/wallet/payments/${tp.data.id}`)).status === 404);
// declined payment
const dp = await m('/wallet/momo/topup', 'POST', { amount: 20, phone: '78550000' });
await sleep(50);
t('declined top-up ends failed and credits nothing', (await m(`/wallet/payments/${dp.data.id}`)).data.status === 'failed' && (await bal()).balance === 50);
// callback path: pay, close the page, MTN calls back -> credited without anyone polling
const cb = await m('/wallet/momo/topup', 'POST', { amount: 25 });
await sleep(500);
t('MoMo callback triggers a re-check and credits', (await client()('/momo/callback', 'POST', { externalId: String(cb.data.id), status: 'SUCCESSFUL' })).status === 200 && (await bal()).balance === 75);
t('a forged callback cannot credit anything by itself', (await (async () => { const p = await m('/wallet/momo/topup', 'POST', { amount: 100 }); await client()('/momo/callback', 'POST', { externalId: String(p.data.id), status: 'SUCCESSFUL' }); return (await bal()).balance; })()) === 75);
await sleep(500); await m('/wallet'); // settle the pending 100 via poll below
const lastPay = db.prepare(`SELECT id FROM payments WHERE status='pending' ORDER BY id DESC LIMIT 1`).get();
await m(`/wallet/payments/${lastPay.id}`);
t('...it only credits once MTN itself reports success', (await bal()).balance === 175);

// withdrawals
t('withdraw below the minimum rejected', (await m('/wallet/momo/withdraw', 'POST', { amount: 5 })).status === 400);
t('cannot withdraw more than the balance', (await m('/wallet/momo/withdraw', 'POST', { amount: 500 })).status === 402);
const wd = await m('/wallet/momo/withdraw', 'POST', { amount: 100, phone: '78222222' });
t('withdrawal takes the money out of the wallet immediately', wd.status === 200 && (await bal()).balance === 75);
await sleep(500);
t('successful payout stays deducted (no refund)', (await m(`/wallet/payments/${wd.data.id}`)).data.status === 'successful' && (await bal()).balance === 75);
const wf = await m('/wallet/momo/withdraw', 'POST', { amount: 50, phone: '78330000' }); // number ending 0000: MoMo declines
t('a declined payout returns the money exactly once', wf.status === 200 && (await bal()).balance === 25 && (await m(`/wallet/payments/${wf.data.id}`)).data.status === 'failed' && (await bal()).balance === 75 && (await m(`/wallet/payments/${wf.data.id}`)).data.status === 'failed' && (await bal()).balance === 75);
// money held for bids/orders cannot be withdrawn
const sellerX = client(); await sellerX('/register', 'POST', { name: 'Sel', email: 'sel@x.com', password: 'password1' }); await sellerX('/shops', 'POST', { name: 'S' });
const item = (await sellerX('/items', 'POST', { title: 'Thing', price: 60, category: 'Other', condition: 'Good' })).data;
await m('/wallet/momo/withdraw', 'POST', { amount: 10, phone: '78222222' }); await sleep(500);
const bought = await m(`/items/${item.id}/buy`, 'POST', { payment: 'wallet' });
t('buying with the wallet holds the money', bought.status === 200 && (await bal()).balance === 5 && (await bal()).held === 60);
t('held money cannot be withdrawn', (await m('/wallet/momo/withdraw', 'POST', { amount: 60, phone: '78222222' })).status === 402);
t('wallet payments list shows the history', (await bal()).payments.length >= 5 && (await bal()).payments.every(p => ['pending', 'successful', 'failed'].includes(p.status)));
// history: every completed cent is accounted for
const acct = (await m('/me')).data.user.id;
const net = db.prepare('SELECT SUM(amount_cents) s FROM wallet_tx WHERE user_id=?').get(acct).s;
t('ledger matches the wallet balance exactly', net === db.prepare('SELECT wallet_cents FROM users WHERE id=?').get(acct).wallet_cents, `${net}`);

// ================= production safety (fresh process) =================
const run = code => execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, NODE_ENV: 'production', DB_FILE: ':memory:', GOOGLE_CLIENT_ID: '', MOMO_MODE: '', TWILIO_SID: '', SMS_WEBHOOK_URL: '' }, cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const prod = JSON.parse(run(`
const {server}=await import('./server.js'); await new Promise(r=>server.listen(0,r)); const b='http://localhost:'+server.address().port;
const H={'Content-Type':'application/json','X-Requested-With':'thriftly'};
const post=async(p,body,c)=>{const r=await fetch(b+'/api'+p,{method:'POST',headers:{...H,...(c?{cookie:c}:{})},body:JSON.stringify(body)});return {s:r.status,c:r.headers.get('set-cookie'),j:await r.json()}};
const reg=await post('/register',{name:'P',email:'p@x.com',password:'password1'}); const ck=reg.c.split(';')[0];
const out={ sms:(await post('/auth/phone/start',{phone:'76123456'})).s, google:(await post('/auth/google',{credential:'x'})).s,
  momo:(await post('/wallet/momo/topup',{amount:50,phone:'76123456'},ck)).s, demo:(await post('/wallet/topup',{amount:50},ck)).s };
console.log(JSON.stringify(out)); server.closeAllConnections(); server.close();`).trim().split('\n').pop());
t('production without config: SMS, Google, MoMo and demo top-ups all refuse (never fake-succeed)', prod.sms === 503 && prod.google === 503 && prod.momo === 503 && prod.demo === 403, JSON.stringify(prod));

// ================= upgrading an old database =================
const tmp = path.join(os.tmpdir(), `emakethe-old-${Date.now()}.db`);
const { DatabaseSync } = await import('node:sqlite');
const old = new DatabaseSync(tmp);
old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL);`);
const salt = 'aa'.repeat(16); old.prepare('INSERT INTO users VALUES(1,?,?,?,?,?)').run('Old User', 'old@x.com', salt, crypto.scryptSync('oldpassword', salt, 64).toString('hex'), 1);
old.close();
const upg2 = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
const {server,db}=await import('./server.js'); await new Promise(r=>server.listen(0,r)); const b='http://localhost:'+server.address().port;
const r=await fetch(b+'/api/login',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'thriftly'},body:JSON.stringify({email:'old@x.com',password:'oldpassword'})});
const cols=db.prepare('PRAGMA table_info(users)').all(); const emailNullable=!cols.find(c=>c.name==='email').notnull;
db.prepare("INSERT INTO users(name,phone,created) VALUES('P','+26870000000',1)").run();
console.log(JSON.stringify({login:r.status, hasPhone:cols.some(c=>c.name==='phone'), emailNullable, users:db.prepare('SELECT COUNT(*) c FROM users').get().c})); server.closeAllConnections(); server.close();`],
  { env: { ...process.env, DB_FILE: tmp }, cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop());
t('old database upgrades in place: existing user keeps their password login', upg2.login === 200 && upg2.hasPhone && upg2.emailNullable && upg2.users === 2, JSON.stringify(upg2));
try { fs.unlinkSync(tmp); } catch {}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
server.close(); keyServer.close(); process.exit(fails ? 1 : 0);
