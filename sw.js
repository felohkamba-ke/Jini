// Offline shell with safe updates.
// - The installed app files live in BASE and are served cache-first.
// - A verified update is staged in "jini-app-<version>" by the page. A tiny pointer (jini-pointer) says which cache to serve.
//   The page only moves the pointer when the owner says yes, and moves it back if the new version fails its checks.
// Model calls and anything not on this site always go to the network.
const BASE = 'jini-base-0.4.1';
const POINTER = 'jini-pointer';
const FILES = ['./',
  'index.html',
  'style.css',
  'app.js',
  'manifest.webmanifest',
  'assets/icon.svg',
  'src/agent.js',
  'src/calc.js',
  'src/care/cache-store.js',
  'src/care/heal.js',
  'src/care/health.js',
  'src/care/improve.js',
  'src/care/lessons.js',
  'src/care/selftest.js',
  'src/care/update.js',
  'src/consolidate.js',
  'src/context.js',
  'src/core-client.js',
  'src/coremem.js',
  'src/device.js',
  'src/docs-read.js', 'src/pdf-read.js',
  'src/engine.js',
  'src/entities.js',
  'src/facts.js',
  'src/files.js',
  'src/format.js',
  'src/gate.js',
  'src/guardian.js',
  'src/idb-store.js',
  'src/journal.js',
  'src/learn.js',
  'src/ledger.js',
  'src/life/commitments.js',
  'src/life/habits.js',
  'src/life/money.js',
  'src/life/planner.js',
  'src/life/study.js',
  'src/life/tools.js',
  'src/life/when.js',
  'src/mcp.js',
  'src/memory-tools.js',
  'src/meter.js',
  'src/missions.js',
  'src/models.js',
  'src/packs/arch.js',
  'src/packs/code.js',
  'src/packs/engineering.js',
  'src/packs/index.js',
  'src/packs/planning.js',
  'src/packs/research.js',
  'src/packs/units.js',
  'src/packs/work.js',
  'src/playbooks.js',
  'src/profiles.js',
  'src/quarantine.js',
  'src/redact.js',
  'src/risk.js',
  'src/rules.js',
  'src/sandbox.js',
  'src/scheduler.js',
  'src/search.js',
  'src/skills.js',
  'src/sse.js',
  'src/store.js',
  'src/sync.js',
  'src/tools.js',
  'src/trust.js',
  'src/util.js',
  'src/vault.js',
  'src/version.js',
  'src/voice-client.js',
  'src/websearch.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(BASE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k !== BASE && k !== POINTER && !k.startsWith('jini-app-')).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// A freshly switched version must confirm it started ("healthy"). If it cannot (three page loads without
// confirmation), the pointer is removed and the files that came with the installed page are served again.
const MARK = '/__booting';
async function readMarker() { const r = await (await caches.open(POINTER)).match(MARK); return r ? JSON.parse(await r.text()) : null; }
async function rollBack() { const c = await caches.open(POINTER); await c.delete('/__pointer'); await c.delete(MARK); }
self.addEventListener('message', (e) => {
  if (e.data?.type === 'healthy') e.waitUntil(caches.open(POINTER).then((c) => c.delete(MARK)));
});
async function activeCache() {
  try {
    const p = await (await caches.open(POINTER)).match('/__pointer');
    const name = p ? await p.text() : '';
    if (name && (await caches.has(name))) return caches.open(name);
  } catch { /* fall back to the installed files */ }
  return null;
}
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    if (e.request.mode === 'navigate') {
      const m = await readMarker();
      if (m) {
        m.loads = (m.loads || 0) + 1;
        if (m.loads > 2) await rollBack();
        else await (await caches.open(POINTER)).put(MARK, new Response(JSON.stringify(m)));
      }
    }
    const staged = await activeCache();
    const hit = (staged && (await staged.match(e.request, { ignoreSearch: true }))) || (await (await caches.open(BASE)).match(e.request, { ignoreSearch: true }));
    return hit || fetch(e.request);
  })());
});
