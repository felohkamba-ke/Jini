// Offline shell: cache the app files, serve them cache-first. Model calls always go to the network.
const CACHE = 'jini-v2';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'assets/icon.svg',
  'src/util.js', 'src/store.js', 'src/idb-store.js', 'src/journal.js', 'src/vault.js', 'src/calc.js', 'src/search.js',
  'src/gate.js', 'src/tools.js', 'src/format.js', 'src/skills.js', 'src/scheduler.js', 'src/models.js', 'src/agent.js',
  'src/engine.js', 'src/rules.js', 'src/redact.js', 'src/meter.js', 'src/sse.js', 'src/files.js', 'src/sandbox.js', 'src/websearch.js',
  'src/mcp.js', 'src/missions.js', 'src/profiles.js', 'src/learn.js', 'src/core-client.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});
