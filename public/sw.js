/**
 * Slowmail — service worker
 *  1) deixa o app instalável (PWA) e abre rápido, com cache de segurança offline;
 *  2) recebe os avisos push ("Chegou uma carta!") mesmo com o app fechado.
 * Chamadas /api/* NUNCA passam pelo cache (cartas e fotos são privadas e sensíveis ao tempo).
 */
const CACHE = 'slowmail-v3';
const SHELL = ['/', '/style.css', '/app.js', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Rede primeiro (sempre a versão mais nova); se estiver offline, usa o cache.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match('/')))
  );
});

// ── Aviso push ──
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || '💌 Chegou uma carta!', {
      body: data.body || 'Abra o Slowmail para ler.',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      tag: 'slowmail-letter',
      renotify: true,
      data: { url: data.url || '/' },
    })
  );
});

// Toque no aviso: foca o app se já estiver aberto (e pede para atualizar), senão abre.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ('focus' in client) {
          client.postMessage({ type: 'refresh' });
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});
