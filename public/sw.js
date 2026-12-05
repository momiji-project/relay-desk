const cacheName = 'towanote-shell-v21';
const safeAssets = new Set([
  '/',
  '/index.html',
  '/app.js',
  '/ui.js',
  '/avatars.js',
  '/attachment-formats.js',
  '/attachment-preview.js',
  '/business-profile.js',
  '/attachment-preview.css',
  '/stickers.js',
  '/sticker-ui.js',
  '/emoji-picker.js',
  '/emoji-picker.css',
  '/appearance-ui.js',
  '/room-controls.js',
  '/chat-themes.css',
  '/chat-themes.js',
  '/chat-wallpapers.js',
  '/chat-wallpaper-images.css',
  '/icons/chat-wallpapers/moss-garden.webp',
  '/icons/chat-wallpapers/evening-cloud.webp',
  '/icons/chat-wallpapers/linen-leaf.webp',
  '/sticker.css',
  '/style.css',
  '/member-chat.css',
  '/business.css',
  '/business-ui.js',
  '/menu-layouts.js',
  '/manifest.webmanifest',
  '/favicon.ico',
  '/icons/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/animal-avatars.webp',
  '/icons/towa-reactions.webp'
]);
const stickerImage = /^\/icons\/stickers-v[345]\/[a-z-]{1,16}\/[a-z-]{1,24}\.webp$/;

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
  const isStickerImage = stickerImage.test(url.pathname);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.search ||
      (!safeAssets.has(url.pathname) && !isStickerImage)) return;
  const cachePromise = caches.open(cacheName).catch(()=>null);
  const readCached = async () => (await cachePromise)?.match(url.pathname).catch(()=>null);
  event.respondWith((async () => {
    if (isStickerImage) {
      const cached = await readCached();
      if (cached) return cached;
    }
    try {
      const publicRequest = new Request(url.href, {credentials: 'omit', cache: isStickerImage ? 'default' : 'no-cache'});
      const response = await fetch(publicRequest);
      if (response.ok && (response.type === 'basic' || response.type === 'default')) {
        const cache = await cachePromise;
        await cache?.put(url.pathname,response.clone()).catch(()=>{});
      }
      return response;
    } catch (error) {
      const cached = await readCached();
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
    const existing = windows.find(client => client.url === home);
    if (existing) {
      try {
        return await existing.focus();
      } catch {
        // The window may have closed since matchAll returned it.
      }
    }
    return self.clients.openWindow(home);
  })());
});
