// External services: SMS codes, Google sign-in, MTN MoMo. Configuration is read from the environment at call time.
//
//   SMS:     TWILIO_SID + TWILIO_TOKEN + TWILIO_FROM   or   SMS_WEBHOOK_URL (+ SMS_WEBHOOK_TOKEN)   (none = demo mode, dev only)
//   Google:  GOOGLE_CLIENT_ID   (from Google Cloud Console > Credentials > OAuth client ID, type "Web")
//   MoMo:    MOMO_MODE = mock (default in dev) | live | off
//            live needs MOMO_BASE_URL, MOMO_TARGET_ENV, MOMO_CURRENCY, MOMO_COLLECTION_KEY/_USER/_APIKEY,
//            MOMO_DISBURSEMENT_KEY/_USER/_APIKEY and (optional) MOMO_CALLBACK_URL
import crypto from 'node:crypto';

const env = k => process.env[k] || '';
const isProd = () => env('NODE_ENV') === 'production';
export class ProviderError extends Error { constructor(msg, status = 502) { super(msg); this.status = status; } }

// ---------- phone numbers ----------
// Accepts local Eswatini numbers (7612 3456), 268..., +268..., 00268... and other international numbers. Returns +E.164 or null.
export function normalizePhone(raw) {
  let p = String(raw ?? '').replace(/[\s\-().]/g, '');
  if (p.startsWith('00')) p = '+' + p.slice(2);
  if (/^7\d{7}$/.test(p)) p = '+268' + p;
  else if (/^268\d{8}$/.test(p)) p = '+' + p;
  return /^\+[1-9]\d{7,14}$/.test(p) ? p : null;
}
export const msisdn = phone => phone.replace(/^\+/, ''); // MoMo wants digits only

// ---------- SMS ----------
export const smsMode = () => env('TWILIO_SID') ? 'twilio' : env('SMS_WEBHOOK_URL') ? 'webhook' : isProd() ? 'off' : 'demo';
export async function sendSms(to, text) {
  const mode = smsMode();
  if (mode === 'demo') { console.log(`[demo SMS to ${to}] ${text}`); return { demo: true }; }
  if (mode === 'off') throw new ProviderError('SMS sign-in is not configured', 503);
  let r;
  try {
    if (mode === 'twilio') {
      r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env('TWILIO_SID')}/Messages.json`, {
        method: 'POST', signal: AbortSignal.timeout(10_000),
        headers: { Authorization: 'Basic ' + Buffer.from(`${env('TWILIO_SID')}:${env('TWILIO_TOKEN')}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ To: to, From: env('TWILIO_FROM'), Body: text }),
      });
    } else {
      r = await fetch(env('SMS_WEBHOOK_URL'), {
        method: 'POST', signal: AbortSignal.timeout(10_000),
        headers: { 'Content-Type': 'application/json', ...(env('SMS_WEBHOOK_TOKEN') ? { Authorization: 'Bearer ' + env('SMS_WEBHOOK_TOKEN') } : {}) },
        body: JSON.stringify({ to, message: text }),
      });
    }
  } catch { throw new ProviderError('Could not send the SMS. Please try again.'); }
  if (!r.ok) throw new ProviderError('Could not send the SMS. Please try again.');
  return {};
}

// ---------- Google sign-in (verifies the ID token locally against Google's public keys) ----------
export const googleClientId = () => env('GOOGLE_CLIENT_ID');
let jwks = { at: 0, keys: [] };
async function googleKeys(force = false) {
  if (!force && Date.now() - jwks.at < 3_600_000 && jwks.keys.length) return jwks.keys;
  const r = await fetch(env('GOOGLE_JWKS_URL') || 'https://www.googleapis.com/oauth2/v3/certs', { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error('could not load Google keys');
  jwks = { at: Date.now(), keys: (await r.json()).keys || [] };
  return jwks.keys;
}
export async function verifyGoogleToken(idToken) {
  const parts = String(idToken).split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
  if (header.alg !== 'RS256') throw new Error('unsupported algorithm');
  let jwk = (await googleKeys()).find(k => k.kid === header.kid);
  if (!jwk) jwk = (await googleKeys(true)).find(k => k.kid === header.kid); // keys rotate
  if (!jwk) throw new Error('unknown signing key');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new Error('bad signature');
  const c = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(c.iss)) throw new Error('wrong issuer');
  if (c.aud !== googleClientId()) throw new Error('wrong audience');
  if (!(c.exp * 1000 > Date.now())) throw new Error('expired');
  if (!c.sub) throw new Error('no subject');
  return { sub: String(c.sub), email: c.email_verified ? String(c.email || '').toLowerCase() : '', name: String(c.name || '') };
}

// ---------- MTN MoMo (Collections = money in, Disbursements = money out) ----------
export const momoMode = () => env('MOMO_MODE') || (isProd() ? 'off' : 'mock');

const mock = new Map(); // ref -> { at, fail }
const mockDelay = () => env('MOMO_MOCK_DELAY_MS') === '' ? 4000 : Number(env('MOMO_MOCK_DELAY_MS'));
const mockStart = (ref, phone) => { mock.set(ref, { at: Date.now(), fail: phone.endsWith('0000') }); }; // numbers ending 0000 simulate a declined payment
const mockStatus = ref => {
  const m = mock.get(ref); if (!m) return { status: 'FAILED', reason: 'unknown reference' };
  if (m.fail) return { status: 'FAILED', reason: 'declined (demo)' };
  return { status: Date.now() - m.at >= mockDelay() ? 'SUCCESSFUL' : 'PENDING' };
};

const tokens = {};
async function momoToken(product) {
  const t = tokens[product]; if (t && t.exp > Date.now() + 30_000) return t.value;
  const P = product.toUpperCase();
  const r = await fetch(`${env('MOMO_BASE_URL')}/${product}/token/`, {
    method: 'POST', signal: AbortSignal.timeout(15_000),
    headers: { Authorization: 'Basic ' + Buffer.from(`${env(`MOMO_${P}_USER`)}:${env(`MOMO_${P}_APIKEY`)}`).toString('base64'), 'Ocp-Apim-Subscription-Key': env(`MOMO_${P}_KEY`) },
  });
  if (!r.ok) throw new ProviderError('MoMo authentication failed');
  const j = await r.json();
  tokens[product] = { value: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return j.access_token;
}
async function momoCall(product, method, path, ref, body) {
  const P = product.toUpperCase();
  const headers = { Authorization: 'Bearer ' + await momoToken(product), 'X-Target-Environment': env('MOMO_TARGET_ENV'), 'Ocp-Apim-Subscription-Key': env(`MOMO_${P}_KEY`) };
  if (body) { headers['Content-Type'] = 'application/json'; headers['X-Reference-Id'] = ref; if (env('MOMO_CALLBACK_URL')) headers['X-Callback-Url'] = env('MOMO_CALLBACK_URL'); }
  return fetch(`${env('MOMO_BASE_URL')}/${product}/v1_0/${path}`, { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
}
const amountStr = cents => (cents / 100).toFixed(2);
const liveOrOff = () => { const m = momoMode(); if (m === 'off') throw new ProviderError('Mobile money is not configured', 503); return m; };

// Ask the customer to approve a payment on their phone (they enter their MoMo PIN).
export async function requestToPay({ ref, cents, phone, externalId, message }) {
  if (liveOrOff() === 'mock') return mockStart(ref, phone);
  const r = await momoCall('collection', 'POST', 'requesttopay', ref, {
    amount: amountStr(cents), currency: env('MOMO_CURRENCY') || 'SZL', externalId: String(externalId),
    payer: { partyIdType: 'MSISDN', partyId: msisdn(phone) }, payerMessage: message, payeeNote: message,
  });
  if (r.status !== 202) throw new ProviderError('MoMo did not accept the payment request');
}
// Send money out to a MoMo wallet.
export async function transfer({ ref, cents, phone, externalId, message }) {
  if (liveOrOff() === 'mock') return mockStart(ref, phone);
  const r = await momoCall('disbursement', 'POST', 'transfer', ref, {
    amount: amountStr(cents), currency: env('MOMO_CURRENCY') || 'SZL', externalId: String(externalId),
    payee: { partyIdType: 'MSISDN', partyId: msisdn(phone) }, payerMessage: message, payeeNote: message,
  });
  if (r.status !== 202) throw new ProviderError('MoMo did not accept the payout request');
}
// -> { status: 'PENDING' | 'SUCCESSFUL' | 'FAILED', reason? }
export async function paymentStatus(kind, ref) {
  if (liveOrOff() === 'mock') return mockStatus(ref);
  const r = await momoCall(kind === 'payout' ? 'disbursement' : 'collection', 'GET', `${kind === 'payout' ? 'transfer' : 'requesttopay'}/${ref}`);
  if (r.status === 404) return { status: 'FAILED', reason: 'not found' };
  if (!r.ok) throw new ProviderError('Could not check the MoMo payment');
  const j = await r.json();
  return { status: ['SUCCESSFUL', 'FAILED', 'PENDING'].includes(j.status) ? j.status : 'PENDING', reason: j.reason };
}
