// Shows notifications and opens the app when one is tapped. It stores nothing and does not work offline.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* shown with the default words */ }
  e.waitUntil(self.registration.showNotification(m.title || 'PostAcross', { body: m.body || 'Something needs your attention.', icon: '/icon-192.png', badge: '/icon-192.png', data: { url: m.url || '/' } }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  // Only ever open this app's own pages.
  const to = new URL(e.notification.data?.url || '/', self.location.origin);
  const url = to.origin === self.location.origin ? to.href : self.location.origin;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
    // Reuse an open app window, never a client's review page or a link page.
    const app = open.find((c) => new URL(c.url).pathname === '/');
    return app ? app.navigate(url).then((c) => c?.focus()).catch(() => self.clients.openWindow(url)) : self.clients.openWindow(url);
  }));
});
