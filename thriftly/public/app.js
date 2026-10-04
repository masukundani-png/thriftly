import { t, getLang, setLang, APP_NAME } from '/i18n.js';
const $ = s => document.querySelector(s);
const app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let CUR = 'E'; // Emalangeni; the server confirms it via /api/meta
const cur = x => x.replace('$', CUR);
const money = n => CUR + Number(n).toFixed(2).replace(/\.00$/, '');
const contact = (email, phone) => '(' + [phone && `<a href="tel:${esc(phone)}">${esc(phone)}</a>`, email && `<a href="mailto:${esc(email)}">${esc(email)}</a>`].filter(Boolean).join(' · ') + ')';
const ago = ts => { const d = (Date.now() - ts) / 60000; return d < 60 ? `${Math.max(1, Math.round(d))} ${t('m ago')}` : d < 1440 ? `${Math.round(d / 60)} ${t('h ago')}` : `${Math.round(d / 1440)} ${t('d ago')}`; };
function timeLeft(end) {
  const s = Math.floor((end - Date.now()) / 1000);
  if (s <= 0) return t('Ended');
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
}

let me = { user: null, shop: null, wallet: 0, wishlist: [] };
let meta = { categories: [], conditions: [], points: [], sub_price: 10, sub_days: 30 };

async function api(path, method = 'GET', body) {
  const opts = { method, headers: { 'X-Requested-With': 'thriftly' } };
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let r;
  try { r = await fetch('/api' + path, opts); }
  catch { const e = new Error(t('Cannot reach the server. Check your connection and try again.')); e.status = 0; throw e; }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(t(data.error || 'Request failed')); e.status = r.status; throw e; }
  return data;
}

function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('show');
  clearTimeout(toast.h); toast.h = setTimeout(() => el.classList.remove('show'), 2800);
}

async function refreshMe() { me = { wallet: 0, wishlist: [], ...await api('/me') }; renderNav(); }
function renderNav() {
  $('#nav').innerHTML = me.user
    ? `<a href="#/wishlist">♡ ${t('Wishlist')}</a><a href="#/wallet">👛 ${money(me.wallet)}</a><a href="#/sell">${t(me.shop ? 'My shop' : 'Open a shop')}</a><a href="#/orders">${t('Orders')}</a><a href="#/account">${t('Account')}</a>${me.point_id ? `<a href="#/point">${t('Pick-up desk')}</a>` : ''}<button id="logout" type="button">${t('Log out')}</button>`
    : `<a href="#/login">${t('Log in')}</a><a href="#/register" class="btn small">${t('Sign up')}</a>`;
  $('#nav').insertAdjacentHTML('beforeend', `<button id="lang" type="button" lang="${getLang() === 'ss' ? 'en' : 'ss'}">${getLang() === 'ss' ? 'English' : 'siSwati'}</button>`);
  $('#lang').addEventListener('click', () => { setLang(getLang() === 'ss' ? 'en' : 'ss'); applyStatic(); renderNav(); route(); });
  $('#logout')?.addEventListener('click', async () => { await api('/logout', 'POST', {}); await refreshMe(); location.hash = '#/'; toast(t('Logged out')); });
}

const thumb = (it, cls = 'thumb') => `<div class="${cls}" ${it.image ? `style="background-image:url('${esc(it.image)}')" role="img" aria-label="${esc(it.title)}"` : 'aria-hidden="true"'}>${it.image ? '' : '🛍'}</div>`;
const isWished = id => me.wishlist.includes(id);
const heart = id => `<button type="button" class="heart ${isWished(id) ? 'on' : ''}" data-wish="${id}" aria-pressed="${isWished(id)}" aria-label="${t('Wishlist')}">${isWished(id) ? '♥' : '♡'}</button>`;
const itemCard = it => `<div class="cardw"><a class="card" href="#/item/${it.id}">${thumb(it)}<div class="b">
  <div class="price">${money(it.price)}${it.sale_type === 'auction' ? ` <span class="tag auc">${t('Auction')}</span>` : ''}</div><div>${esc(it.title)}</div>
  <div class="meta">${it.sale_type === 'auction' ? `<span data-end="${it.auction_end}">${timeLeft(it.auction_end)}</span> · ${it.bid_count} ${t('bids')}` : `${esc(t(it.condition))} · ${esc(it.shop_name)}`}</div></div></a>${heart(it.id)}</div>`;

app.addEventListener('click', e => { if (e.target.closest('[data-retry]')) boot(); });
app.addEventListener('click', async e => {
  const b = e.target.closest('[data-wish]'); if (!b) return;
  if (!me.user) return needLogin();
  const id = Number(b.dataset.wish), on = isWished(id);
  try {
    await api('/wishlist/' + id, on ? 'DELETE' : 'POST', on ? undefined : {});
    me.wishlist = on ? me.wishlist.filter(x => x !== id) : [...me.wishlist, id];
    document.querySelectorAll(`[data-wish="${id}"]`).forEach(h => { h.classList.toggle('on', !on); h.textContent = on ? '♡' : '♥'; h.setAttribute('aria-pressed', String(!on)); });
    if (location.hash === '#/wishlist' && on) route();
    else toast(t(on ? 'Removed from wishlist' : 'Saved to wishlist'));
  } catch (err) { toast(err.message); }
});

// live countdowns; refresh the page once an auction we're looking at ends
setInterval(() => {
  let ended = false;
  document.querySelectorAll('[data-end]').forEach(el => {
    const end = Number(el.dataset.end); el.textContent = timeLeft(end);
    if (end <= Date.now() && !el.dataset.done) { el.dataset.done = '1'; ended = true; }
  });
  if (ended) setTimeout(route, 1500);
}, 1000);

// ---------- pages ----------
async function pageHome(params) {
  const q = params.get('q') || '', category = params.get('category') || '', condition = params.get('condition') || '', type = params.get('type') || '';
  const min = params.get('min') || '', max = params.get('max') || '', sort = params.get('sort') || '';
  const qs = new URLSearchParams({ q, category, condition, type, min, max, sort });
  [...qs.keys()].forEach(k => !qs.get(k) && qs.delete(k));
  const items = await api('/items?' + qs);
  const filtering = qs.size > 0;
  const link = (k, v) => { const p = new URLSearchParams(qs); v ? p.set(k, v) : p.delete(k); return '#/?' + p; };
  app.innerHTML = `
    ${filtering ? '' : `<section class="hero"><h1>${t('Open a shop. Give things a second life.')}</h1>
      <p>${t('Sell what you no longer need and find great pre-loved goods near you.')}</p>
      <a class="btn" href="#/sell">${t('Open your shop')}</a></section>`}
    <div class="chips"><a class="chip ${category ? '' : 'on'}" href="${link('category', '')}">${t('All')}</a>
      ${meta.categories.map(c => `<a class="chip ${c === category ? 'on' : ''}" href="${link('category', c)}">${esc(t(c))}</a>`).join('')}</div>
    <form class="filters" id="filters">
      <select name="type" aria-label="${t('Sale type')}"><option value="">${t('All types')}</option><option value="fixed" ${type === 'fixed' ? 'selected' : ''}>${t('Buy now')}</option><option value="auction" ${type === 'auction' ? 'selected' : ''}>${t('Auctions')}</option></select>
      <select name="condition" aria-label="${t('Condition')}"><option value="">${t('Any condition')}</option>${meta.conditions.map(c => `<option value="${esc(c)}" ${c === condition ? 'selected' : ''}>${esc(t(c))}</option>`).join('')}</select>
      <input name="min" type="number" min="0" placeholder="${cur(t('Min $'))}" value="${esc(min)}" aria-label="${t('Minimum price')}">
      <input name="max" type="number" min="0" placeholder="${cur(t('Max $'))}" value="${esc(max)}" aria-label="${t('Maximum price')}">
      <select name="sort" aria-label="${t('Sort')}"><option value="">${t('Newest')}</option><option value="low" ${sort === 'low' ? 'selected' : ''}>${t('Price: low to high')}</option><option value="high" ${sort === 'high' ? 'selected' : ''}>${t('Price: high to low')}</option></select>
    </form>
    <${filtering ? 'h1' : 'h2 class="sect"'}>${q ? `${t('Results for')} “${esc(q)}”` : category ? esc(t(category)) : t('Fresh finds')}</${filtering ? 'h1' : 'h2'}>
    ${items.length ? `<div class="grid">${items.map(itemCard).join('')}</div>` : `<div class="empty">${t('Nothing here yet.')} <a href="#/sell">${t('Be the first to list something!')}</a></div>`}`;
  $('#filters').addEventListener('change', e => {
    const p = new URLSearchParams(qs);
    for (const [k, v] of new FormData(e.currentTarget)) v ? p.set(k, v) : p.delete(k);
    location.hash = '#/?' + p;
  });
}

async function pageItem(id) {
  const it = await api('/items/' + id);
  const own = me.shop && me.shop.id === it.shop_id;
  const auction = it.sale_type === 'auction';
  const canBuy = it.status === 'available' && !own && it.seller_active;
  const payChoices = (name) => `<fieldset class="pay"><legend>${t('Payment')}</legend>
      <label class="radio"><input type="radio" name="${name}" value="wallet"> ${t('Pay from wallet')} <span class="meta">(${t('balance')} ${money(me.wallet)}; ${t('held until you confirm receipt')})</span></label>
      <label class="radio"><input type="radio" name="${name}" value="cash" checked> ${t('Pay in person')}</label></fieldset>`;
  const collectChoices = p => `<fieldset class="pay"><legend>${t('Collection')}</legend>
      <label class="radio"><input type="radio" name="${p}col" value="seller" checked> ${t('Collect from the seller')}${it.shop_location ? ` <span class="meta">(${esc(it.shop_location)})</span>` : ''}</label>
      <label class="radio"><input type="radio" name="${p}col" value="point"> ${t('Collect from a pick-up point')} <span class="meta">(${t('paid from wallet')})</span></label>
      <select id="${p}pt" hidden aria-label="${t('Pick-up point')}">${meta.points.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>
      <p class="meta">${t('After ordering you get a 6-digit collection PIN. Only give it out when you have the item in your hands.')}</p></fieldset>`;
  const statusLine = it.status === 'sold' ? 'This item is sold.' : it.status === 'ended' ? 'This auction has ended.' : 'This item is reserved.';
  app.innerHTML = `<p><a href="#/">${t('← Back')}</a></p><div class="detail">
    <div>${thumb(it, 'big')}</div>
    <div><div class="titlerow"><h1>${esc(it.title)}</h1>${heart(it.id)}</div>
    <div class="price" style="font-size:1.6rem">${money(it.price)} ${auction ? `<span class="meta">${it.bid_count ? t('current bid') : t('starting bid')}</span>` : ''}</div>
    ${auction ? `<p class="meta">${it.bid_count} ${t('bids')} · ${t('Ends in')} <b data-end="${it.auction_end}">${timeLeft(it.auction_end)}</b></p>` : ''}
    <p><span class="tag">${esc(t(it.condition))}</span><span class="tag">${esc(t(it.category))}</span>${auction ? `<span class="tag auc">${t('Auction')}</span>` : ''}${it.allow_offers ? `<span class="tag">${t('Offers welcome')}</span>` : ''}</p>
    <p style="white-space:pre-wrap">${esc(it.description) || `<span class="meta">${t('No description.')}</span>`}</p>
    <p class="meta">${t('Sold by')} <a href="#/shop/${it.shop_id}">${esc(it.shop_name)}</a>${it.shop_location ? ' · ' + esc(it.shop_location) : ''} · ${t('listed')} ${ago(it.created)}</p>
    ${it.status !== 'available' ? `<p class="status ${it.status}">${t(statusLine)}</p>` : ''}
    ${it.status === 'available' && !own && !it.seller_active ? `<p class="status pending">${t('This seller is not currently taking orders.')}</p>` : ''}
    ${own && it.status === 'available' ? `<a class="btn ghost" href="#/edit/${it.id}">${t('Edit listing')}</a>` : ''}
    ${canBuy && auction ? `${it.you_lead ? `<p class="status completed">${t("You're the highest bidder")}</p>` : ''}
      <form id="bid"><label for="bamt">${t('Your bid')} (${CUR}) — ${t('minimum')} ${money(it.min_bid)}</label>
        <input id="bamt" type="number" step="0.01" min="${it.min_bid}" value="${it.min_bid}" required>
        <p class="meta">${t('Your bid is held from your wallet (balance')} ${money(me.wallet)}${t(') and returned if someone outbids you.')}</p>
        <div class="err" id="err" role="alert"></div><button>${t('Place bid')}</button></form>` : ''}
    ${canBuy && !auction ? `<form id="buy"><h2>${t('Buy now')}</h2>${payChoices('pay')}${collectChoices('b')}
        <label for="note">${t('Message to seller (optional)')}</label>
        <textarea id="note" maxlength="500" placeholder="${t('When and where can we meet?')}"></textarea>
        <div class="err" id="err" role="alert"></div><button>${t('Reserve & contact seller')}</button>
        <p class="meta">${t('Inspect before paying.')}</p></form>` : ''}
    ${canBuy && !auction && it.allow_offers ? (it.my_offer ? `<p class="status pending">${t('Your offer')}: ${money(it.my_offer.amount)} — ${t('waiting for the seller')}. <a href="#/orders">${t('Manage')}</a></p>` :
      `<form id="offer"><h2>${t('Make an offer')}</h2>
        <label for="oamt">${t('Your offer')} (${CUR})</label><input id="oamt" type="number" step="0.01" min="0.01" max="${it.price - 0.01}" required placeholder="${t('Lower than')} ${money(it.price)}">
        ${payChoices('opay')}${collectChoices('o')}
        <div class="err" id="oerr" role="alert"></div><button class="ghost">${t('Send offer')}</button></form>`) : ''}
    ${auction && it.bids?.length ? `<h2>${t('Bid history')}</h2>${it.bids.map(b => `<div class="meta">${money(b.amount)} · ${b.mine ? t('You') : esc(b.bidder)} · ${ago(b.created)}</div>`).join('')}` : ''}
    </div></div>`;
  const need = fn => async e => { e.preventDefault(); if (!me.user) { sessionStorage.setItem('after', location.hash); location.hash = '#/login'; return; } await fn(e); };
  const radio = n => document.querySelector(`input[name="${n}"]:checked`)?.value;
  // a pick-up point order is always paid from the wallet (the seller isn't there to take cash)
  const wireCollect = (p, payName) => {
    if (!document.querySelector(`input[name="${p}col"]`)) return;
    const upd = () => {
      const pt = radio(p + 'col') === 'point';
      $('#' + p + 'pt').hidden = !pt;
      const cash = document.querySelector(`input[name="${payName}"][value="cash"]`);
      cash.disabled = pt;
      if (pt) document.querySelector(`input[name="${payName}"][value="wallet"]`).checked = true;
    };
    document.querySelectorAll(`input[name="${p}col"]`).forEach(r => r.addEventListener('change', upd));
  };
  wireCollect('b', 'pay'); wireCollect('o', 'opay');
  const collBody = p => ({ delivery: radio(p + 'col'), point_id: $('#' + p + 'pt').value });
  $('#buy')?.addEventListener('submit', need(async () => {
    try { await api(`/items/${id}/buy`, 'POST', { note: $('#note').value, payment: radio('pay'), ...collBody('b') }); await refreshMe(); toast(t('Reserved! The seller has been notified.')); location.hash = '#/orders'; }
    catch (err) { $('#err').textContent = err.message; if (err.status === 402) $('#err').innerHTML += ` <a href="#/wallet">${t('Top up wallet')}</a>`; }
  }));
  $('#offer')?.addEventListener('submit', need(async () => {
    try { await api(`/items/${id}/offers`, 'POST', { amount: $('#oamt').value, payment: radio('opay'), ...collBody('o') }); await refreshMe(); toast(t('Offer sent!')); route(); }
    catch (err) { $('#oerr').textContent = err.message; }
  }));
  $('#bid')?.addEventListener('submit', need(async () => {
    try { await api(`/items/${id}/bids`, 'POST', { amount: $('#bamt').value }); await refreshMe(); toast(t('Bid placed!')); route(); }
    catch (err) { $('#err').textContent = err.message; if (err.status === 402) $('#err').innerHTML += ` <a href="#/wallet">${t('Top up wallet')}</a>`; }
  }));
}

async function pageShop(id) {
  const { shop, items } = await api('/shops/' + id);
  app.innerHTML = `<p><a href="#/">${t('← Back')}</a></p><h1>${esc(shop.name)}</h1>
    <p class="meta">${esc(shop.location)}${shop.location ? ' · ' : ''}${t('Open since')} ${new Date(shop.created).toLocaleDateString()}</p>
    <p>${esc(shop.description)}</p><h2>${t('For sale')} (${items.length})</h2>
    ${items.length ? `<div class="grid">${items.map(itemCard).join('')}</div>` : `<div class="empty">${t('No items for sale right now.')}</div>`}`;
}

async function pageWishlist() {
  if (!me.user) return needLogin();
  const items = await api('/wishlist');
  app.innerHTML = `<h1>${t('Wishlist')}</h1>${items.length
    ? `<div class="grid">${items.map(it => it.status === 'available' ? itemCard(it) : itemCard(it).replace('class="card"', 'class="card gone"')).join('')}</div>`
    : `<div class="empty">${t('Tap the heart on any item to save it here.')} <a href="#/">${t('Browse items')}</a></div>`}`;
}

const KINDS = { topup: 'Top-up', hold: 'Held', refund: 'Returned', sale: 'Sale proceeds', subscription: 'Seller subscription', payout: 'Withdrawal' };

// Poll a MoMo payment until the customer approves (or declines) it on their phone.
function watchPayment(id, box, done, kind = 'topup') {
  let tries = 0;
  const tick = async () => {
    if (!box.isConnected) return; // user left the page
    try {
      const p = await api('/wallet/payments/' + id);
      if (p.status === 'successful') { await refreshMe(); toast(t(p.kind === 'payout' ? 'Withdrawal sent to your MoMo' : 'Money added to your wallet')); return done(); }
      if (p.status === 'failed') { box.innerHTML = `<p class="err">${t(p.kind === 'payout' ? 'The withdrawal failed. Your money is back in your wallet.' : 'The payment was declined or cancelled. You were not charged.')}</p>`; await refreshMe(); return; }
    } catch { /* keep trying */ }
    if (++tries > 72) { box.innerHTML = `<p class="meta">${t("We're still waiting for MTN. Your wallet updates automatically once it's confirmed.")}</p>`; return; }
    setTimeout(tick, 2500);
  };
  box.innerHTML = `<p class="pending-msg">⏳ ${t(kind === 'payout' ? 'Sending your money to MoMo…' : 'Waiting for you to approve on your phone. Enter your MoMo PIN when asked…')}</p>`;
  setTimeout(tick, 1500);
}

async function pageWallet() {
  if (!me.user) return needLogin();
  const w = await api('/wallet');
  const momo = w.momo_mode !== 'off';
  const phone = me.user.phone || '';
  app.innerHTML = `<h1>${t('Wallet')}</h1>
    <div class="balance"><div><div class="meta">${t('Available')}</div><div class="big-num">${money(w.balance)}</div></div>
    <div><div class="meta">${t('On hold (bids, offers, orders)')}</div><div class="big-num small">${money(w.held)}</div></div></div>
    ${w.momo_mode === 'mock' ? `<p class="demo">${t('Demo mode: no real MoMo charge is made. A phone number ending in 0000 simulates a declined payment.')}</p>` : ''}
    ${momo ? `<div class="two"><div class="panel"><h2>${t('Add money with MTN MoMo')}</h2>
      <form id="momoTop"><label for="tph">${t('MoMo number')}</label><input id="tph" type="tel" inputmode="tel" placeholder="7612 3456" value="${esc(phone)}" required>
        <label for="tamt">${t('Amount')} (${CUR})</label><input id="tamt" type="number" min="5" max="2000" step="1" value="100" required>
        <div class="err" id="terr" role="alert"></div><button>${t('Pay with MoMo')}</button></form><div id="tbox"></div></div>
      <div class="panel"><h2>${t('Withdraw to MTN MoMo')}</h2>
      <form id="momoWd"><label for="wph">${t('Send to MoMo number')}</label><input id="wph" type="tel" inputmode="tel" placeholder="7612 3456" value="${esc(phone)}" required>
        <label for="wamt">${t('Amount')} (${CUR})</label><input id="wamt" type="number" min="10" step="1" value="${Math.max(10, Math.floor(w.balance))}" required>
        <div class="err" id="werr" role="alert"></div><button class="ghost">${t('Withdraw')}</button></form><div id="wbox"></div></div></div>`
      : `<div class="panel"><p class="meta">${t('Mobile money is not available yet.')}</p></div>`}
    ${w.demo_topup ? `<div class="panel"><h2>${t('Add demo money')}</h2><p class="meta">${t('This is a demo: no real money is charged. Real payments (card / mobile money) are not connected yet.')}</p>
      <form id="topup" class="inline"><input id="tdemo" type="number" min="1" max="1000" step="1" value="100" aria-label="${t('Amount')}" required><button>${t('Add money')}</button></form>
      <div class="err" id="err" role="alert"></div></div>` : ''}
    <h2>${t('History')}</h2>
    ${w.history.length ? w.history.map(h => `<div class="row"><div class="grow"><b>${esc(t(KINDS[h.kind] || h.kind))}</b><div class="meta">${esc(h.ref)} · ${ago(h.created)}</div></div>
      <div class="price ${h.amount < 0 ? 'neg' : 'pos'}">${h.amount < 0 ? '−' : '+'}${money(Math.abs(h.amount))}</div></div>`).join('') : `<div class="empty">${t('No transactions yet.')}</div>`}`;
  const start = (formId, boxId, errId, path, body) => $('#' + formId)?.addEventListener('submit', async e => {
    e.preventDefault(); $('#' + errId).textContent = '';
    try {
      const r = await api(path, 'POST', body());
      const payout = path.endsWith('withdraw');
      if (payout) { await refreshMe(); $('.big-num').textContent = money(me.wallet); } // the money leaves the wallet straight away
      watchPayment(r.id, $('#' + boxId), () => route(), payout ? 'payout' : 'topup');
    }
    catch (err) { $('#' + errId).textContent = err.message; }
  });
  start('momoTop', 'tbox', 'terr', '/wallet/momo/topup', () => ({ amount: $('#tamt').value, phone: $('#tph').value }));
  start('momoWd', 'wbox', 'werr', '/wallet/momo/withdraw', () => ({ amount: $('#wamt').value, phone: $('#wph').value }));
  // a payment left pending earlier: keep watching it
  const pend = w.payments.find(p => p.status === 'pending');
  if (pend) watchPayment(pend.id, $(pend.kind === 'payout' ? '#wbox' : '#tbox') || $('#tbox'), () => route());
  $('#topup')?.addEventListener('submit', async e => {
    e.preventDefault();
    try { await api('/wallet/topup', 'POST', { amount: $('#tdemo').value }); await refreshMe(); toast(t('Money added')); route(); }
    catch (err) { $('#err').textContent = err.message; }
  });
}

// ---------- sign-in: mobile number (SMS code), email, Google ----------
let googleLoading;
function loadGoogle() {
  if (!meta.google_client_id) return Promise.resolve(false);
  if (window.google?.accounts?.id) return Promise.resolve(true);
  return googleLoading ??= new Promise(res => {
    const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = () => res(true); s.onerror = () => { googleLoading = null; res(false); }; document.head.appendChild(s);
  });
}
async function mountGoogleButton(el, { link = false, onDone }) {
  if (!el || !meta.google_client_id) return;
  if (!(await loadGoogle())) { el.innerHTML = `<p class="meta">${t('Google sign-in is unavailable right now.')}</p>`; return; }
  window.google.accounts.id.initialize({
    client_id: meta.google_client_id,
    callback: async resp => { try { const r = await api('/auth/google', 'POST', { credential: resp.credential, link }); await refreshMe(); onDone(r); } catch (err) { toast(err.message); } },
  });
  window.google.accounts.id.renderButton(el, { theme: 'outline', size: 'large', text: 'continue_with', width: Math.min(320, el.clientWidth || 320) });
}

function phoneFlow(box, { link = false, onDone }) {
  let phone = '';
  const step1 = () => {
    box.innerHTML = `<form id="pf1"><label for="pnum">${t('Mobile number')}</label>
      <input id="pnum" type="tel" inputmode="tel" autocomplete="tel" placeholder="7612 3456" required value="${esc(phone)}">
      <p class="meta">${t('We will text you a 6-digit code. You can leave out +268.')}</p>
      <div class="err" id="perr" role="alert"></div><button>${t('Send code')}</button></form>`;
    $('#pf1').addEventListener('submit', async e => {
      e.preventDefault(); $('#perr').textContent = '';
      try { const r = await api('/auth/phone/start', 'POST', { phone: $('#pnum').value, link }); phone = r.phone; step2(r.demo_code); }
      catch (err) { $('#perr').textContent = err.message; }
    });
  };
  const step2 = demo => {
    box.innerHTML = `<form id="pf2"><p>${t('Enter the code we sent to')} <b>${esc(phone)}</b></p>
      ${demo ? `<p class="demo">${t('Demo mode: no SMS is sent. Your code is')} <b>${esc(demo)}</b></p>` : ''}
      <label for="pcode">${t('6-digit code')}</label><input id="pcode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required>
      ${link ? '' : `<label for="pname">${t('Your name')} <span class="meta">(${t('for new accounts')})</span></label><input id="pname" autocomplete="name" maxlength="60">`}
      <div class="err" id="perr" role="alert"></div><button>${t(link ? 'Verify number' : 'Continue')}</button>
      <button type="button" class="ghost" id="pback">${t('Change number')}</button></form>`;
    $('#pcode').focus();
    $('#pback').addEventListener('click', step1);
    $('#pf2').addEventListener('submit', async e => {
      e.preventDefault(); $('#perr').textContent = '';
      try { const r = await api('/auth/phone/verify', 'POST', { phone, code: $('#pcode').value, name: $('#pname')?.value, link }); await refreshMe(); onDone(r); }
      catch (err) { $('#perr').textContent = err.message; }
    });
  };
  step1();
}

function authPage(mode) {
  const reg = mode === 'register';
  const done = r => {
    const after = sessionStorage.getItem('after'); sessionStorage.removeItem('after');
    if (r.created) toast(t('Welcome to Emakethe!'));
    location.hash = after || '#/';
  };
  app.innerHTML = `<div class="panel"><h1>${t(reg ? 'Create your account' : 'Welcome back')}</h1>
    <div class="tabs" role="tablist"><button type="button" class="tab on" role="tab" data-tab="phone">${t('Mobile number')}</button><button type="button" class="tab" role="tab" data-tab="email">${t('Email')}</button></div>
    <div id="tab-phone"></div>
    <div id="tab-email" hidden><form id="f">
      ${reg ? `<label for="name">${t('Your name')}</label><input id="name" name="name" autocomplete="name" required maxlength="60">` : ''}
      <label for="email">${t('Email')}</label><input id="email" name="email" type="email" autocomplete="email" required>
      <label for="pw">${t('Password')} ${reg ? t('(8+ characters)') : ''}</label><input id="pw" name="password" type="password" autocomplete="${reg ? 'new-password' : 'current-password'}" required minlength="${reg ? 8 : 1}">
      <div class="err" id="err" role="alert"></div><button>${t(reg ? 'Sign up' : 'Log in')}</button></form></div>
    ${meta.google_client_id ? `<div class="or"><span>${t('or')}</span></div><div id="gbtn" class="gbtn"></div>` : ''}
    <p class="meta">${t('One account lets you both buy and sell. Buying is always free.')}</p>
    <p class="meta">${reg ? `${t('Have an account?')} <a href="#/login">${t('Log in')}</a>` : `${t('New here?')} <a href="#/register">${t('Create an account')}</a>`}</p></div>`;
  phoneFlow($('#tab-phone'), { onDone: done });
  mountGoogleButton($('#gbtn'), { onDone: done });
  app.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => {
    app.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('on', x === b));
    $('#tab-phone').hidden = b.dataset.tab !== 'phone'; $('#tab-email').hidden = b.dataset.tab !== 'email';
  }));
  $('#f').addEventListener('submit', async e => {
    e.preventDefault();
    try { const r = await api('/' + mode, 'POST', Object.fromEntries(new FormData(e.currentTarget))); await refreshMe(); done({ created: reg && !!r.user }); }
    catch (err) { $('#err').textContent = err.message; }
  });
}

async function pageAccount() {
  if (!me.user) return needLogin();
  const u = me.user;
  const row = (k, v) => `<div class="kv"><span>${k}</span><span>${v}</span></div>`;
  app.innerHTML = `<h1>${t('Account')}</h1>
    <div class="panel"><p><b>${esc(u.name)}</b></p>
      ${row(t('Email'), u.email ? esc(u.email) : `<span class="meta">${t('not set')}</span>`)}
      ${row(t('Mobile number'), u.phone ? esc(u.phone) : `<span class="meta">${t('not set')}</span>`)}
      ${meta.google_client_id ? row('Google', u.google ? t('Linked') : `<span class="meta">${t('Not linked')}</span>`) : ''}</div>
    ${u.phone ? '' : `<div class="panel"><h2>${t('Add your mobile number')}</h2><p class="meta">${t('Needed to use MTN MoMo, and lets you sign in with a code.')}</p><div id="linkphone"></div></div>`}
    ${!u.google && meta.google_client_id ? `<div class="panel"><h2>${t('Link your Google account')}</h2><div id="gbtn" class="gbtn"></div></div>` : ''}`;
  const refresh = () => { toast(t('Saved')); route(); };
  if (!u.phone) phoneFlow($('#linkphone'), { link: true, onDone: refresh });
  if (!u.google) mountGoogleButton($('#gbtn'), { link: true, onDone: refresh });
}

const subCard = () => `<div class="panel sub"><h2>${t('Seller subscription')}</h2>
  ${me.subscribed ? `<p class="status completed">${t('Active until')} ${new Date(me.sub_end).toLocaleDateString()}</p>` : `<p class="status pending">${t('Not active: your items are hidden and you cannot list until you subscribe.')}</p>`}
  <p class="meta">${money(meta.sub_price)} ${t('for')} ${meta.sub_days} ${t('days')}, ${t('paid from your wallet')} (${money(me.wallet)}). ${t('Buying is always free.')}</p>
  <button id="subbtn" type="button">${t(me.subscribed ? 'Renew' : 'Subscribe')} · ${money(meta.sub_price)}</button><div class="err" id="suberr" role="alert"></div></div>`;
function wireSub() {
  $('#subbtn')?.addEventListener('click', async () => {
    try { await api('/subscription', 'POST', {}); await refreshMe(); toast(t('Subscription active')); route(); }
    catch (err) { $('#suberr').innerHTML = esc(err.message) + (err.status === 402 ? ` <a href="#/wallet">${t('Top up wallet')}</a>` : ''); }
  });
}

function needLogin() { sessionStorage.setItem('after', location.hash); location.hash = '#/login'; }

function shopForm(shop) {
  return `<form id="shopf"><label for="sn">${t('Shop name')}</label><input id="sn" name="name" required maxlength="60" value="${esc(shop?.name)}" placeholder="e.g. Grace's Vintage Finds">
    <label for="sl">${t('Location (town/city)')}</label><input id="sl" name="location" maxlength="80" value="${esc(shop?.location)}">
    <label for="sd">${t('About your shop')}</label><textarea id="sd" name="description" maxlength="500">${esc(shop?.description)}</textarea>
    <div class="err" id="err" role="alert"></div><button>${t(shop ? 'Save shop' : 'Open my shop')}</button></form>`;
}

async function pageSell() {
  if (!me.user) return needLogin();
  if (!me.shop) {
    app.innerHTML = `<div class="panel"><h1>${t('Open your shop')}</h1><p class="meta">${t("It's free. Give your shop a name and start listing items.")}</p><p class="meta">${t('Your first month is free.')} ${t('After that, selling costs')} ${money(meta.sub_price)} ${t('for')} ${meta.sub_days} ${t('days')}. ${t('Buying is always free.')}</p>${shopForm()}</div>`;
    $('#shopf').addEventListener('submit', async e => {
      e.preventDefault();
      try { await api('/shops', 'POST', Object.fromEntries(new FormData(e.currentTarget))); await refreshMe(); toast(t('Your shop is open! 🎉')); location.hash = '#/new'; }
      catch (err) { $('#err').textContent = err.message; }
    });
    return;
  }
  const items = await api('/my/items');
  app.innerHTML = `<h1>${esc(me.shop.name)}</h1>
    ${subCard()}
    <p><a class="btn" href="#/new">${t('+ List an item')}</a> <a class="btn ghost" href="#/shop/${me.shop.id}">${t('View public shop')}</a></p>
    <h2>${t('Your listings')} (${items.length})</h2>
    ${items.length ? items.map(it => `<div class="row">${thumb(it)}<div class="grow"><a href="#/item/${it.id}"><b>${esc(it.title)}</b></a>
      <div class="meta">${money(it.price)}${it.sale_type === 'auction' ? ` · ${t('Auction')} (${it.bid_count} ${t('bids')})` : it.allow_offers ? ` · ${t('Offers welcome')}` : ''} · <span class="status ${it.status}">${t(it.status)}</span></div></div>
      ${it.status === 'available' && !(it.sale_type === 'auction' && it.bid_count) ? `<a class="btn small ghost" href="#/edit/${it.id}">${t('Edit')}</a><button class="small danger" data-del="${it.id}">${t('Delete')}</button>` : it.status === 'ended' ? `<button class="small danger" data-del="${it.id}">${t('Delete')}</button>` : ''}</div>`).join('')
      : `<div class="empty">${t('No listings yet.')}</div>`}
    <h2>${t('Shop details')}</h2><div class="panel">${shopForm(me.shop)}</div>`;
  wireSub();
  $('#shopf').addEventListener('submit', async e => {
    e.preventDefault();
    try { await api('/shops/mine', 'PUT', Object.fromEntries(new FormData(e.currentTarget))); await refreshMe(); toast(t('Saved')); }
    catch (err) { $('#err').textContent = err.message; }
  });
  app.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm(t('Delete this listing?'))) return;
    try { await api('/items/' + b.dataset.del, 'DELETE'); route(); } catch (err) { toast(err.message); }
  }));
}

// resize in the browser so phone photos upload quickly
function resizeImage(file, max = 1200) {
  return new Promise((resolve, reject) => {
    const img = new Image(); const u = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u); resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => reject(new Error(t('Could not read that image')));
    img.src = u;
  });
}

async function pageItemForm(id) {
  if (!me.user) return needLogin();
  if (!me.shop) { location.hash = '#/sell'; return; }
  if (!id && !me.subscribed) { app.innerHTML = `<h1>${t('List an item')}</h1>${subCard()}`; wireSub(); return; }
  const it = id ? await api('/items/' + id) : {};
  const auction = it.sale_type === 'auction';
  let image = it.image || '';
  app.innerHTML = `<div class="panel"><h1>${t(id ? 'Edit listing' : 'List an item')}</h1><form id="f">
    <label for="ph">${t('Photo')}</label><input id="ph" type="file" accept="image/*"><img id="pv" class="preview" alt="" ${image ? `src="${esc(image)}"` : 'hidden'}>
    <label for="t">${t('Title')}</label><input id="t" name="title" required maxlength="100" value="${esc(it.title)}" placeholder="e.g. Wooden bookshelf, 5 shelves">
    ${id ? '' : `<label for="st">${t('How do you want to sell it?')}</label><select id="st" name="sale_type"><option value="fixed">${t('Fixed price (Buy now)')}</option><option value="auction">${t('Auction (people bid)')}</option></select>`}
    <label for="p" id="plabel">${cur(t(auction ? 'Starting bid ($)' : 'Price ($)'))}</label><input id="p" name="price" type="number" min="0.01" step="0.01" required value="${esc(it.price)}">
    <div id="aucOpts" hidden><label for="days">${t('Auction length')}</label><select id="days" name="days"><option value="1">1 ${t('day')}</option><option value="3" selected>3 ${t('days')}</option><option value="7">7 ${t('days')}</option><option value="14">14 ${t('days')}</option></select></div>
    <label class="radio" id="offOpt" ${auction ? 'hidden' : ''}><input type="checkbox" name="allow_offers" ${it.allow_offers ? 'checked' : ''}> ${t('Allow buyers to make offers')}</label>
    <label for="c">${t('Category')}</label><select id="c" name="category" required>${meta.categories.map(c => `<option value="${esc(c)}" ${c === it.category ? 'selected' : ''}>${esc(t(c))}</option>`).join('')}</select>
    <label for="cd">${t('Condition')}</label><select id="cd" name="condition" required>${meta.conditions.map(c => `<option value="${esc(c)}" ${c === it.condition ? 'selected' : ''}>${esc(t(c))}</option>`).join('')}</select>
    <label for="d">${t('Description')}</label><textarea id="d" name="description" maxlength="2000" placeholder="${t("Age, size, flaws, why you're selling…")}">${esc(it.description)}</textarea>
    <div class="err" id="err" role="alert"></div><button id="sub">${t(id ? 'Save changes' : 'Publish listing')}</button></form></div>`;
  $('#st')?.addEventListener('change', e => {
    const a = e.target.value === 'auction';
    $('#aucOpts').hidden = !a; $('#offOpt').hidden = a; $('#plabel').textContent = cur(t(a ? 'Starting bid ($)' : 'Price ($)'));
  });
  $('#ph').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      $('#err').textContent = t('Uploading photo…');
      const { url } = await api('/upload', 'POST', { data: await resizeImage(f) });
      image = url; $('#pv').src = url; $('#pv').hidden = false; $('#err').textContent = '';
    } catch (err) { $('#err').textContent = err.message; }
  });
  $('#f').addEventListener('submit', async e => {
    e.preventDefault(); $('#sub').disabled = true;
    try {
      const fd = new FormData(e.currentTarget);
      const body = { ...Object.fromEntries(fd), image, allow_offers: fd.has('allow_offers') };
      const saved = await api(id ? '/items/' + id : '/items', id ? 'PUT' : 'POST', body);
      toast(t(id ? 'Saved' : 'Listing published!')); location.hash = '#/item/' + saved.id;
    } catch (err) { $('#err').textContent = err.message; $('#sub').disabled = false; }
  });
}

async function pageOrders() {
  if (!me.user) return needLogin();
  const [buying, selling, offersIn, offersOut, bids] = await Promise.all([api('/orders/buying'), api('/orders/selling'), api('/offers/received'), api('/offers/mine'), api('/bids/mine')]);
  const where = o => o.delivery === 'point'
    ? `${t('Pick-up point')}: ${esc(o.point_name)}, ${esc(o.point_town)} · ${t(o.stage === 'ready' ? 'ready for collection' : 'waiting for the seller to drop it off')}`
    : t('Collect from the seller');
  const collSelect = o => `<select data-coll="${o.id}" aria-label="${t('Collection')}"><option value="seller" ${o.delivery === 'seller' ? 'selected' : ''}>${t('Collect from the seller')}</option>${meta.points.map(p => `<option value="${p.id}" ${o.delivery === 'point' && o.point_id === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`;
  const payLabel = o => o.payment === 'wallet' ? t('Paid from wallet (held)') : t('Pay in person');
  const row = (o, sell) => `<div class="row">${thumb(o)}<div class="grow"><a href="#/item/${o.item_id}"><b>${esc(o.title)}</b></a>
    <div class="meta">${money(o.price)} · <span class="status ${o.status}">${t(o.status)}</span> · ${ago(o.created)} · ${payLabel(o)}</div>
    <div class="meta">${sell ? `${t('Buyer')}: ${esc(o.buyer_name)} ${contact(o.buyer_email, o.buyer_phone)}` : `${t('Seller')}: ${esc(o.shop_name)} ${contact(o.seller_email, o.seller_phone)}${o.shop_location ? ' · ' + esc(o.shop_location) : ''}`}</div>
    ${o.note ? `<div class="meta">“${esc(o.note)}”</div>` : ''}
    <div class="meta">${where(o)}</div>
    ${!sell && o.status === 'pending' && o.pin ? `<div class="pin">${t('Your collection PIN')}: <b>${esc(o.pin)}</b> <span class="meta">${t('Give it to the seller (or show it at the pick-up point) when you get the item.')}</span></div>` : ''}
    ${!sell && o.status === 'pending' && o.payment === 'wallet' && o.stage === 'new' ? `<div>${collSelect(o)}</div>` : ''}
    ${o.status === 'pending' && o.payment === 'wallet' ? `<div class="meta">${sell ? t('Funds are released to you when the buyer confirms receipt.') : t('Confirm only after you have received the item.')}</div>` : ''}</div>
    ${o.status === 'pending' ? `${sell && o.delivery === 'seller' && o.payment === 'wallet' ? pinForm(o.id) : ''}${sell && o.delivery === 'point' && o.stage === 'new' ? `<button class="small" data-drop="${o.id}">${t("I've dropped it off")}</button>` : ''}${o.payment === 'wallet' ? (sell || (o.delivery === 'point' && o.stage !== 'ready') ? '' : `<button class="small" data-act="completed" data-id="${o.id}">${t('Confirm received & pay')}</button>`) : (sell ? `<button class="small" data-act="completed" data-id="${o.id}">${t('Mark sold')}</button>` : '')}<button class="small ghost" data-act="cancelled" data-id="${o.id}">${t('Cancel')}</button>` : ''}</div>`;
  const offerRow = (o, sell) => `<div class="row">${thumb(o)}<div class="grow"><a href="#/item/${o.item_id}"><b>${esc(o.title)}</b></a>
    <div class="meta">${money(o.amount)} <s>${money(o.list_price)}</s> · <span class="status ${o.status}">${t(o.status)}</span> · ${ago(o.created)} · ${o.payment === 'wallet' ? t('Paid from wallet (held)') : t('Pay in person')}</div>
    ${sell ? `<div class="meta">${t('From')} ${esc(o.buyer_name)}</div>` : ''}</div>
    ${o.status === 'pending' ? (sell ? `<button class="small" data-offer="accept" data-id="${o.id}">${t('Accept')}</button><button class="small ghost" data-offer="decline" data-id="${o.id}">${t('Decline')}</button>` : `<button class="small ghost" data-offer="withdraw" data-id="${o.id}">${t('Withdraw')}</button>`) : ''}</div>`;
  const bidRow = b => `<div class="row">${thumb(b)}<div class="grow"><a href="#/item/${b.item_id}"><b>${esc(b.title)}</b></a>
    <div class="meta">${t('Your bid')}: ${money(b.amount)} · <span class="status ${b.status === 'leading' ? 'completed' : b.status === 'won' ? 'completed' : 'cancelled'}">${t(b.status)}</span> · ${t('High bid')}: ${money(b.high)}
    ${b.item_status === 'available' ? ` · ${t('Ends in')} <span data-end="${b.auction_end}">${timeLeft(b.auction_end)}</span>` : ''}</div></div></div>`;
  const pendingIn = offersIn.filter(o => o.status === 'pending');
  app.innerHTML = `<h1>${t('Orders')}</h1>
    ${pendingIn.length || offersIn.length ? `<h2>${t('Offers received')} (${pendingIn.length} ${t('pending')})</h2>${offersIn.map(o => offerRow(o, true)).join('')}` : ''}
    ${me.shop ? `<h2>${t('Sales')} (${selling.length})</h2>${selling.map(o => row(o, true)).join('') || `<div class="empty">${t('No orders yet.')}</div>`}` : ''}
    <h2>${t('My purchases')} (${buying.length})</h2>${buying.map(o => row(o, false)).join('') || `<div class="empty">${t("You haven't bought anything yet.")} <a href="#/">${t('Browse items')}</a></div>`}
    ${offersOut.length ? `<h2>${t('My offers')}</h2>${offersOut.map(o => offerRow(o, false)).join('')}` : ''}
    ${bids.length ? `<h2>${t('My bids')}</h2>${bids.map(bidRow).join('')}` : ''}`;
  const act = (sel, path, key) => app.querySelectorAll(sel).forEach(b => b.addEventListener('click', async () => {
    if (b.dataset[key] === 'cancelled' && !confirm(t('Cancel this order? The item goes back on sale.'))) return;
    try { await api(path(b), 'POST', key === 'act' ? { status: b.dataset.act } : { action: b.dataset.offer }); await refreshMe(); route(); } catch (err) { toast(err.message); }
  }));
  act('[data-act]', b => `/orders/${b.dataset.id}/status`, 'act');
  wireHandover();
  app.querySelectorAll('[data-drop]').forEach(b => b.addEventListener('click', async () => {
    try { await api(`/orders/${b.dataset.drop}/dropoff`, 'POST', {}); toast(t('Marked as dropped off. The buyer can now collect it.')); route(); } catch (err) { toast(err.message); }
  }));
  app.querySelectorAll('[data-coll]').forEach(sel => sel.addEventListener('change', async () => {
    const v = sel.value;
    try { await api(`/orders/${sel.dataset.coll}/collection`, 'POST', v === 'seller' ? { delivery: 'seller' } : { delivery: 'point', point_id: Number(v) }); toast(t('Collection updated')); route(); } catch (err) { toast(err.message); route(); }
  }));
  act('[data-offer]', b => `/offers/${b.dataset.id}/respond`, 'offer');
}

const pinForm = id => `<form class="inline" data-hf="${id}"><input inputmode="numeric" pattern="\\d{6}" maxlength="6" placeholder="${t("Buyer's PIN")}" aria-label="${t("Buyer's PIN")}" required><button class="small">${t('Confirm handover')}</button></form>`;
function wireHandover() {
  app.querySelectorAll('[data-hf]').forEach(f => f.addEventListener('submit', async e => {
    e.preventDefault();
    try { await api(`/orders/${f.dataset.hf}/handover`, 'POST', { pin: f.querySelector('input').value }); await refreshMe(); toast(t('Handover confirmed. Sale complete!')); route(); }
    catch (err) { toast(err.message); }
  }));
}

// pick-up point staff desk: hand over items against the buyer's PIN
async function pagePoint() {
  if (!me.user) return needLogin();
  const { point, orders } = await api('/point/orders');
  app.innerHTML = `<h1>${t('Pick-up desk')}: ${esc(point.name)}</h1><p class="meta">${esc(point.town)}</p>
    ${orders.length ? orders.map(o => `<div class="row">${thumb(o)}<div class="grow"><b>${esc(o.title)}</b>
      <div class="meta">${t('For')} ${esc(o.buyer_name)} · ${money(o.price)} · ${ago(o.created)} · <span class="status ${o.stage === 'ready' ? 'completed' : 'pending'}">${t(o.stage === 'ready' ? 'ready for collection' : 'waiting for the seller to drop it off')}</span></div></div>
      ${o.stage === 'ready' ? pinForm(o.id) : ''}</div>`).join('') : `<div class="empty">${t('Nothing waiting at this point.')}</div>`}`;
  wireHandover();
}

// ---------- router ----------
async function route() {
  const hash = location.hash.slice(1) || '/';
  const [pathPart, query = ''] = hash.split('?');
  const seg = pathPart.split('/').filter(Boolean);
  const params = new URLSearchParams(query);
  $('#searchInput').value = params.get('q') || '';
  try {
    if (!seg.length) await pageHome(params);
    else if (seg[0] === 'item' && seg[1]) await pageItem(seg[1]);
    else if (seg[0] === 'shop' && seg[1]) await pageShop(seg[1]);
    else if (seg[0] === 'login') authPage('login');
    else if (seg[0] === 'register') authPage('register');
    else if (seg[0] === 'sell') await pageSell();
    else if (seg[0] === 'new') await pageItemForm();
    else if (seg[0] === 'edit' && seg[1]) await pageItemForm(seg[1]);
    else if (seg[0] === 'orders') await pageOrders();
    else if (seg[0] === 'wishlist') await pageWishlist();
    else if (seg[0] === 'wallet') await pageWallet();
    else if (seg[0] === 'account') await pageAccount();
    else if (seg[0] === 'point') await pagePoint();
    else app.innerHTML = `<div class="empty">${t('Page not found.')} <a href="#/">${t('Go home')}</a></div>`;
  } catch (e) {
    if (e.status === 401) return needLogin();
    app.innerHTML = e.status === 0
      ? `<div class="empty"><p>${esc(e.message)}</p><button type="button" data-retry>${t('Retry')}</button></div>`
      : `<div class="empty">${esc(e.message)}. <a href="#/">${t('Go home')}</a></div>`;
  }
  window.scrollTo(0, 0);
}

$('#searchForm').addEventListener('submit', e => {
  e.preventDefault();
  const q = $('#searchInput').value.trim();
  location.hash = q ? '#/?q=' + encodeURIComponent(q) : '#/';
});
window.addEventListener('hashchange', route);

function applyStatic() {
  $('#searchInput').placeholder = t('Search second-hand goods…');
  $('#searchInput').setAttribute('aria-label', t('Search'));
  $('.foot').textContent = `${APP_NAME} · ${t('Give things a second life. Meet safely, inspect before you pay.')}`;
  $('.logo span').textContent = APP_NAME;
  document.title = APP_NAME;
}
applyStatic();
async function boot() {
  try { meta = await api('/meta'); CUR = meta.currency || CUR; await refreshMe(); } catch { /* route() below shows the error with a Retry button */ }
  route();
}
boot();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
