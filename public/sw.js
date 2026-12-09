// Service worker for leadership's "VP updated something" push notifications (see
// routes/push.js and dashboard.html's initPushNotifications()), and for making
// "Antier Insights" installable as a PWA (see manifest.json) — Chrome on Android won't
// offer "Install app"/"Add to Home screen" unless the registered service worker has a
// fetch handler, even a no-op passthrough like this one. No caching/offline behavior is
// added — every request still goes straight to the network exactly as before.
self.addEventListener('fetch', (event) => {
  event.respondWith(fetch(event.request));
});

self.addEventListener('push', (event) => {
  let data = { title: 'antier · Insights', body: 'Something changed in the dashboard.' };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch (err) {
    // Non-JSON payload (shouldn't happen — routes/push.js always sends JSON) — fall back
    // to the default text above rather than letting the whole push event throw.
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/favicon.ico',
      tag: data.tag || 'antier-insights',
      renotify: true
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) return client.focus();
      }
      if (clients.openWindow) return clients.openWindow('/');
    })
  );
});
