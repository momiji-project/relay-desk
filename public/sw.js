const cacheName = 'towanote-shell-v3';
const safeAssets = new Set([
  '/',
  '/index.html',
  '/app.js',
  '/ui.js',
  '/style.css',
  '/manifest.webmanifest',
  '/favicon.ico',
  '/icons/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png'
]);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await Promise.all([...safeAssets].filter(path => path !== '/index.html').map(async path => {
      try {
        const response = await fetch(new Request(new URL(path, self.location.origin), {
          credentials: 'omit', cache: 'reload'
        }));
        if (response.ok && (response.type === 'basic' || response.type === 'default')) {
          await cache.put(path, response);
        }
      } catch {
        // Installation remains usable online if one optional shell asset is unavailable.
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name === 'relay-desk-shell-v1' || (name.startsWith('towanote-shell-') && name !== cacheName))
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.search || !safeAssets.has(url.pathname)) return;
  event.respondWith((async () => {
    try {
      const publicRequest = new Request(url.href, {credentials: 'omit', cache: 'no-cache'});
      const response = await fetch(publicRequest);
      if (response.ok && (response.type === 'basic' || response.type === 'default')) {
        const cache = await caches.open(cacheName);
        await cache.put(url.pathname, response.clone());
      }
      return response;
    } catch (error) {
      const cached = await caches.match(url.pathname);
      if (cached) return cached;
      throw error;
    }
  })());
});

self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('TowaNote', {
    body: '新しいお知らせがあります。',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: 'relay-message',
    renotify: true,
    data: {url: '/'}
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const home = new URL('/', self.location.origin).href;
    const windows = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    const existing = windows.find(client => new URL(client.url).origin === self.location.origin);
    if (existing) {
      if ('navigate' in existing) await existing.navigate(home);
      return existing.focus();
    }
    return self.clients.openWindow(home);
  })());
});
