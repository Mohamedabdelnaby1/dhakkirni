importScripts('./notification-store.js');

const scope = self.registration.scope;
const prefix = 'dhakkirni-shell:' + scope;
const version = prefix + ':4.1.0-local-r2';
const files = [
  'index.html', 'app.css', 'app.js', 'content.js', 'core.js', 'data.js', 'player.js', 'web-state.js',
  'notification-store.js', 'notifications.js', 'android-plan.js', 'icons/ui.svg', 'icons/prayer-arch.svg', 'icons/notification-badge.png',
  'vendor/prayer.mjs', 'assets/quran-uthmani.json',
  'fonts/sans-arabic.woff2', 'fonts/naskh-arabic.woff2',
  'manifest.webmanifest', 'icons/icon16.png', 'icons/icon128.png', 'icons/icon192.png',
  'icons/icon512.png', 'icons/maskable512.png',
  'audio/adhan.mp3', 'audio/adhan-fajr.mp3', 'audio/dhikr-tone.mp3',
];
const assets = new Set(files.map(file => new URL(file, scope).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(version).then(cache => cache.addAll(
    [...assets].map(url => new Request(url, { cache: 'reload' })),
  )));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix + ':') && key !== version).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function serve(request) {
  const cache = await caches.open(version);
  const url = new URL(request.url);
  if (request.mode === 'navigate' && (url.pathname === new URL(scope).pathname || url.pathname === new URL('index.html', scope).pathname)) {
    return (await cache.match(new URL('index.html', scope))) ?? fetch(request);
  }
  const hit = await cache.match(request.url);
  if (!hit) return fetch(request);
  const range = request.headers.get('Range');
  if (!range) return hit;
  // Safari and Chromium may request MP3 segments even when the entire file is cached.
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return fetch(request);
  const content = await hit.arrayBuffer();
  const size = content.byteLength;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
  return new Response(content.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': hit.headers.get('Content-Type') ?? 'audio/mpeg',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    },
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return;
  if (request.mode === 'navigate' || assets.has(request.url)) event.respondWith(serve(request));
});

const routes = /^(prayer|wird|azkar-morning|azkar-evening|daily|notifications)$/;

async function announceInbox() {
  try { await DhakkirniNotificationStore.badge(); } catch { /* Notifications can still display without local history. */ }
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) client.postMessage({ type: 'inboxChanged' });
}

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const view = event.notification.data?.view ?? 'prayer';
  if (!routes.test(view)) return;
  const url = new URL('./#' + view, scope).href;
  event.waitUntil((async () => {
    if (event.notification.data?.id) {
      try { await DhakkirniNotificationStore.read(event.notification.data.id); await announceInbox(); } catch { /* Opening the target still works. */ }
    }
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const root = new URL(scope).pathname;
    const existing = clients.find(client => [root, root + 'index.html'].includes(new URL(client.url).pathname));
    if (existing) {
      await existing.focus();
      existing.postMessage({ type: 'reminderView', view });
    } else {
      await self.clients.openWindow(url);
    }
  })());
});
