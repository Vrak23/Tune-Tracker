const CACHE_NAME = 'tunetracker-v147';
const STATIC_ASSETS = [
  '/',
  '/tops',
  '/analisis',
  '/curador',
  '/perfil',
  '/progreso',
  '/index.html',
  '/styles.css',
  '/stats-engine.js',
  '/live-scrobble.js',
  '/profile-utils.js',
  '/app.js',
  '/logo.png',
  '/logo-192.png',
  '/favicon.png',
  '/apple-touch-icon.png',
  '/brand-lockup.png',
  '/manifest.json',
  '/data/fast_home.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// Soporte para clicks en Notificaciones Push de Hitos
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url && 'focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('/');
      }
    })
  );
});

// Network-first strategy: siempre intenta traer la versión más fresca del servidor
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Ignorar peticiones a APIs externas de Spotify, Last.fm, Supabase, endpoints /api/ o no GET
  if (event.request.method !== 'GET' || url.origin.includes('spotify.com') || url.origin.includes('audioscrobbler.com') || url.origin.includes('supabase.co') || url.pathname.startsWith('/api/')) {
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
        }
        return networkResponse;
      })
      .catch(() => {
        return caches.match(event.request, { ignoreSearch: true }).then((cachedResponse) => {
          if (cachedResponse) {
            return cachedResponse;
          }
          if (event.request.mode === 'navigate') {
            return caches.match('/index.html');
          }
          return new Response('', { status: 404, statusText: 'Offline - Not in cache' });
        });
      })
  );
});
