// Offline support: network first, cached copy when offline.
// Google sign-in and Drive need the network and are never cached.
const CACHE = 'billdesk-v24';
const SHELL = ['./', 'index.html', 'app.css', 'theme.js', 'config.js', 'manifest.webmanifest',
  'logo.svg', 'privacy.html', 'privacy.js', 'icons/favicon-32.png', 'icons/icon-192.png', 'vendor/graphite/graphite.css', 'vendor/graphite/graphite-ui-fixes.css', 'data/hsn-sac.json', 'js/hsn.js', 'js/icons.js',
  'js/analytics.js', 'js/app.js', 'js/auth.js', 'js/billEditor.js', 'js/bills.js', 'js/calc.js', 'js/combo.js',
  'js/company.js', 'js/db.js', 'js/drive.js', 'js/entities.js', 'js/gst.js', 'js/ui.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))),
  );
});
