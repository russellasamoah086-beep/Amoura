'use strict';

// Lets Amoura install like an app and open its screens even with no signal.
// Only the app's own files are kept. Messages, pictures and everything else
// private always come live from the server and are never stored here.

const CACHE = 'amoura-shell-v9';
const SHELL = ['/', '/styles.css', '/app.js', '/calls.js', '/icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (!SHELL.includes(url.pathname) && !url.pathname.startsWith('/icons/')) return; // api and media go straight out

  // Newest copy when online, the saved copy when not.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true })),
  );
});

self.addEventListener('push', (event) => {
  let message = {};
  try { message = event.data ? event.data.json() : {}; } catch { /* Empty push payloads use the fallback title. */ }
  const options = {
    body: message.body || 'You have a new message.',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: message.tag || 'amoura-message',
    renotify: Boolean(message.important),
    requireInteraction: Boolean(message.important),
    vibrate: message.important ? [110, 70, 110, 70, 220] : [140],
    actions: [{ action: 'reply', title: 'Reply' }, { action: 'open', title: 'Open' }],
    data: { url: message.url || '/', important: Boolean(message.important) },
  };
  event.waitUntil(self.registration.showNotification(message.title || 'Amoura', options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const destination = new URL(event.notification.data?.url || '/', self.location.origin);
  if (destination.origin !== self.location.origin) return;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
    const open = clients.find((client) => new URL(client.url).origin === self.location.origin);
    if (open) return open.navigate(destination.href).then(() => open.focus());
    return self.clients.openWindow(destination.href);
  }));
});
