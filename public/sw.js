/* Kade's Money Rules service worker: offline app shell + reminders. No money data is cached here. */
const CACHE = 'kmr-shell-v2';
const SHELL = ['/', '/index.html', '/style.css', '/engine.js', '/app.js', '/vendor/simplewebauthn-browser.umd.min.js', '/manifest.webmanifest', '/icons/icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok && SHELL.includes(u.pathname)) { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); } return r; }).catch(() => caches.match(e.request).then(r => r || caches.match('/index.html'))));
});
self.addEventListener('push', e => {
  e.waitUntil(fetch('/api/notice', { credentials: 'same-origin' }).then(r => r.json()).catch(() => ({ title: "Kade's Money Rules", body: 'Time for your daily check-in.' }))
    .then(n => self.registration.showNotification(n.title, { body: n.body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: 'kmr-reminder', renotify: false, silent: false, data: { url: n.url || '/' } })));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(cs => { for (const c of cs) if ('focus' in c) { c.navigate(url).catch(() => { }); return c.focus(); } return self.clients.openWindow(url); }));
});
