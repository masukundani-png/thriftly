// Read-only stand-in for the server API, used by the GitHub Pages demo. Answers GETs from demo-data.js.
(() => {
  const D = window.DEMO_DATA, shift = Date.now() - D.generated;
  const json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  const live = it => it.auction_end ? { ...it, auction_end: it.auction_end + shift } : it;
  const real = window.fetch.bind(window);
  window.fetch = (url, opts = {}) => {
    const u = new URL(String(url), location.href);
    const m = u.pathname.match(/\/api(\/.*)$/);
    if (!m) return real(url, opts);
    const p = m[1], method = (opts.method || 'GET').toUpperCase();
    if (method !== 'GET') return json({ error: 'This is a read-only preview. Run the full app on a server to sign up, buy or sell.' }, 403);
    if (p === '/meta') return json(D.meta);
    if (p === '/me') return json({ user: null, shop: null, wallet: 0, wishlist: [] });
    let x;
    if (p === '/items') {
      const q = u.searchParams, term = (q.get('q') || '').toLowerCase();
      let list = D.items.filter(i =>
        (!term || (i.title + ' ' + i.description).toLowerCase().includes(term)) &&
        (!q.get('category') || i.category === q.get('category')) &&
        (!q.get('condition') || i.condition === q.get('condition')) &&
        (!q.get('type') || i.sale_type === q.get('type')) &&
        (!(+q.get('min') > 0) || i.price >= +q.get('min')) && (!(+q.get('max') > 0) || i.price <= +q.get('max')));
      const s = q.get('sort');
      if (s) list = [...list].sort((a, b) => s === 'low' ? a.price - b.price : b.price - a.price);
      return json(list.map(live));
    }
    if ((x = p.match(/^\/items\/(\d+)$/))) return D.itemDetail[x[1]] ? json(live(D.itemDetail[x[1]])) : json({ error: 'Item not found' }, 404);
    if ((x = p.match(/^\/shops\/(\d+)$/))) { const s = D.shops[x[1]]; return s ? json({ ...s, items: s.items.map(live) }) : json({ error: 'Shop not found' }, 404); }
    return json({ error: 'Log in to see this' }, 401);
  };
})();
