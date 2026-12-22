/* FinJournal OS v13.17.7 — service worker (safe cache + update).
   Supersedes the v13.15.3 network-passthrough worker, which was
   registered only from Market and could neither speed up repeat
   visits nor coordinate an update — a stale cached document/chunk
   after a deploy crashed Dashboard until a manual reload.

   Cache contract (financial data is NEVER cached here):
   - Hashed code assets (…/assets/<name>-<hash>.js|css|…) are
     content-addressed, so cache-first is exact and makes repeat
     visits and preloaded pages (Guide included) instant.
   - The app document, version.json and sw.js are network-first /
     no-store, so a new deploy is picked up immediately while
     online; the cached document is only an offline fallback.
   - Everything else (Supabase API/Auth/Storage, any cross-origin
     request, any non-GET) goes straight to the network untouched.
   - Caches are versioned; activation deletes every older cache,
     skipWaiting + clients.claim make the update take over at once,
     and the page reloads itself once (deferred while typing) so
     code and worker are never mixed-version.
   v13.17.7: cache writes are awaited (a worker terminated
   mid-write could otherwise lose the fresh shell/asset), and
   the page-side --fj-css-version check (src/lib/serviceWorker.js)
   guarantees fresh JS never renders on stale CSS — the exact
   mixed-version state behind the iPad consolidated-panel report.
   Push/notification handling is unchanged: closed-app push only
   arrives when VAPID server keys are configured. */

const SW_VERSION = '13.17.7';
const ASSET_CACHE = `finjournal-assets-v${SW_VERSION}`;
const SHELL_CACHE = `finjournal-shell-v${SW_VERSION}`;
const CURRENT_CACHES = [ASSET_CACHE, SHELL_CACHE];

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => !CURRENT_CACHES.includes(key))
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const type = event.data && event.data.type;
  if (type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (type === 'CLEAR_CACHES') {
    event.waitUntil((async () => {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    })());
  } else if (type === 'GET_VERSION' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: SW_VERSION });
  }
});

const isHashedAsset = (url) => /\/assets\/[^/]+-[A-Za-z0-9_-]{6,}\.(?:js|mjs|css|svg|png|jpg|jpeg|webp|woff2?)$/
  .test(url.pathname);
const isShellDocument = (request, url) => request.mode === 'navigate'
  || url.pathname.endsWith('/')
  || url.pathname.endsWith('/index.html');
const isVersionMarker = (url) => url.pathname.endsWith('/version.json')
  || url.pathname.endsWith('/sw.js');

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Cross-origin (Supabase API/Auth/Storage, CDNs): never intercept.
  if (url.origin !== self.location.origin) return;

  if (isVersionMarker(url)) {
    // Deploy marker + worker script: always fresh from the network.
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }

  if (isShellDocument(request, url)) {
    // Network-first document: a new deploy wins immediately; the
    // cached shell is only for offline opening of the installed app.
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request, { cache: 'no-store' });
        if (fresh && fresh.ok) {
          const cache = await caches.open(SHELL_CACHE);
          await cache.put('./index.html', fresh.clone());
        }
        return fresh;
      } catch (err) {
        const cached = await caches.match('./index.html');
        if (cached) return cached;
        throw err;
      }
    })());
    return;
  }

  if (isHashedAsset(url)) {
    // Content-addressed code: cache-first is exact, never stale.
    event.respondWith((async () => {
      const cache = await caches.open(ASSET_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      const fresh = await fetch(request);
      if (fresh && fresh.ok) await cache.put(request, fresh.clone());
      return fresh;
    })());
    return;
  }

  // Icons/manifest/other same-origin files: network, cache fallback.
  event.respondWith((async () => {
    try {
      const fresh = await fetch(request);
      if (fresh && fresh.ok) {
        const cache = await caches.open(SHELL_CACHE);
        await cache.put(request, fresh.clone());
      }
      return fresh;
    } catch (err) {
      const cached = await caches.match(request);
      if (cached) return cached;
      throw err;
    }
  })());
});

self.addEventListener('push', (event) => {
  let title = 'FinJournal OS signal';
  let body = 'A Market signal changed.';
  try {
    const data = event.data ? event.data.json() : {};
    if (data.title) title = String(data.title);
    if (data.body) body = String(data.body);
  } catch {
    if (event.data) body = event.data.text() || body;
  }
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: './favicon.svg',
    badge: './favicon.svg',
    tag: 'finjournal-signal',
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({
      type: 'window', includeUncontrolled: true,
    });
    for (const client of windows) {
      if ('focus' in client) return client.focus();
    }
    if (self.clients.openWindow) return self.clients.openWindow('./');
    return undefined;
  })());
});
