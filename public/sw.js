/* © 2026 Selamet Efendi MHKN. Hak cipta dilindungi. Dilarang menghapus, mengubah, atau mengklaim kepemilikan tanpa izin pembuat. Pembuat: Selamet Efendi MHKN. */
const CACHE_NAME = 'fms-mhkn-shell-v93-kuis-semua-akun-lock-timeout';
const CACHE_PREFIX = 'fms-mhkn-shell-';
const PRECACHE_URLS = [
  './',
  './index.html',
  './logo.png',
  './icon-192.png',
  './icon-512.png',
  './manifest.webmanifest',
  './pwa-install.js',
  './legacy/app.css',
  './legacy/app.js',
  './legacy/builtin-quiz.json',
  './legacy/logo-data-url.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        // Satu aset non-kritis 404 tidak boleh menggagalkan update shell.
        // Index + bundle legacy tetap wajib; kegagalannya menggagalkan install
        // agar klien tidak pindah ke shell setengah jadi.
        const critical = ['./index.html', './legacy/app.js', './legacy/app.css'];
        await Promise.all(
          PRECACHE_URLS.map(async (url) => {
            try {
              await cache.add(url);
            } catch (err) {
              if (critical.includes(url)) throw err;
            }
          })
        );
        try {
          const htmlRes = await cache.match('./index.html');
          if (htmlRes) {
            const htmlText = await htmlRes.text();
            const assetMatches = htmlText.match(/(?:\.\/|\/)?assets\/[^"'\s>]+\.(?:js|css)/g) || [];
            const normalized = Array.from(
              new Set(assetMatches.map((u) => (u.startsWith('./') ? u : u.startsWith('/') ? `.${u}` : `./${u}`)))
            );
            if (normalized.length > 0) {
              await cache.addAll(normalized).catch(() => {});
            }
          }
        } catch {
          // non-blocking asset precache
        }
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Never cache Google Apps Script API, Google Drive uploads, or cross-origin APIs
  if (
    url.hostname.includes('script.google.com') ||
    url.hostname.includes('script.googleusercontent.com') ||
    url.hostname.includes('googleapis.com') ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  // Navigation requests: network-first with cached index.html fallback (works offline in basement!)
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy)));
          }
          return res;
        })
        .catch(() => caches.match('./index.html') || caches.match('./'))
    );
    return;
  }

  // Legacy bundle ber-hash (legacy/app.[hash].js|css): cache-first.
  // Nama file berubah hanya bila isinya berubah, jadi cache tidak pernah basi
  // dan reload tidak lagi mengunduh ulang ±590 kB. Update terdeteksi lewat
  // index.html (network-first di atas) yang menunjuk nama hash baru.
  // Nama tanpa hash hanya muncul saat dev / transisi dari versi lama.
  if (/\/legacy\/app(\.[a-f0-9]{8})?\.(js|css)$/.test(url.pathname)) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then(
        (cached) =>
          cached ||
          fetch(req).then((networkRes) => {
            if (networkRes && networkRes.status === 200) {
              const copy = networkRes.clone();
              event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)));
            }
            return networkRes;
          })
      )
    );
    return;
  }

  // Bank soal bawaan: network-first agar perubahan isi tidak menunggu
  // kunjungan berikutnya; cache hanya fallback offline.
  if (url.pathname.endsWith('/legacy/builtin-quiz.json')) {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const copy = networkRes.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)));
          }
          return networkRes;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // Static app assets: stale-while-revalidate (instant boot offline + silent background update online)
  event.respondWith(
    caches.match(req).then((cached) => {
      const fetchPromise = fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const copy = networkRes.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)));
          }
          return networkRes;
        })
        .catch(() => cached);

      return cached || fetchPromise;
    })
  );
});
