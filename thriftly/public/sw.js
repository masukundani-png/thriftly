// Minimal service worker: makes the site installable and keeps the app shell available offline.
const CACHE = 'emakethe-shell-v8';
const SHELL = ['/', '/style.css', '/app.js', '/i18n.js', '/icon.svg', '/logo.svg', '/manifest.webmanifest'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  // network first, fall back to cache
  e.respondWith(fetch(e.request).then(r => { if (SHELL.includes(u.pathname)) caches.open(CACHE).then(c => c.put(e.request, r.clone())); return r; }).catch(() => caches.match(e.request)));
});
