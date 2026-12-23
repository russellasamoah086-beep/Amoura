'use strict';

// Lets Amoura install like an app and open its screens even with no signal.
// Only the app's own files are kept. Messages, pictures and everything else
// private always come live from the server and are never stored here.

const CACHE = 'amoura-shell-v8';
const SHARED = 'amoura-shared'; // one picture, waiting for you to pick who gets it
const SHELL = ['/', '/styles.css', '/app.js', '/calls.js', '/icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE && key !== SHARED).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Another app shared a picture to Amoura (see share_target in the manifest).
  if (request.method === 'POST' && url.pathname === '/share-target') {
    event.respondWith((async () => {
      const file = (await request.formData()).get('picture');
      if (file && file.type.startsWith('image/')) {
        const box = await caches.open(SHARED);
        await box.put('/shared-picture', new Response(file, { headers: { 'Content-Type': file.type } }));
      }
      return Response.redirect('/?shared=1', 303);
    })());
    return;
  }
  if (request.method !== 'GET') return;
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
