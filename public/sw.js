/* FinJournal OS v13.15.1 — service worker.
   Handles browser-notification clicks and Web Push display.
   It deliberately does NOT cache the app: financial data and app
   code always come from the network, so nothing stale is served.
   Closed-app push only arrives when VAPID server keys are
   configured (VITE_VAPID_PUBLIC_KEY in the build + a push sender
   holding the private key); without them this worker simply
   supports notifications while the app is open/installed. */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

/* Network passthrough (no caching) so the app stays installable
   without ever serving a stale build. */
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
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
