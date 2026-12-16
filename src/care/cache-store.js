// Browser side of safe self-update: staged app versions live in their own caches (jini-app-<version>),
// and a tiny "pointer" says which one the service worker should serve. Rolling back just moves the pointer.

const PREFIX = 'jini-app-';
const POINTER_CACHE = 'jini-pointer';
const POINTER_KEY = '/__pointer';
const TYPES = { js: 'text/javascript', html: 'text/html; charset=utf-8', css: 'text/css', json: 'application/json', svg: 'image/svg+xml', webmanifest: 'application/manifest+json' };
const mime = (p) => TYPES[p.split('.').pop()] || 'application/octet-stream';

export class CacheStorageCache {
  constructor({ caches = globalThis.caches, base = globalThis.location?.href } = {}) { this.caches = caches; this.base = base; }
  async put(version, path, bytes) {
    const c = await this.caches.open(PREFIX + version);
    await c.put(new URL(path, this.base).href, new Response(bytes, { headers: { 'content-type': mime(path) } }));
  }
  async remove(version) { await this.caches.delete(PREFIX + version); }
  async versions() { return (await this.caches.keys()).filter((k) => k.startsWith(PREFIX)).map((k) => k.slice(PREFIX.length)); }
  async current() {
    const c = await this.caches.open(POINTER_CACHE);
    const r = await c.match(POINTER_KEY);
    const name = r ? await r.text() : '';
    return name.startsWith(PREFIX) ? name.slice(PREFIX.length) : null;
  }
  async setCurrent(version) {
    const c = await this.caches.open(POINTER_CACHE);
    if (version && (await this.caches.has(PREFIX + version))) {
      await c.put(POINTER_KEY, new Response(PREFIX + version));
      await c.put('/__booting', new Response(JSON.stringify({ version, loads: 0 }))); // the new version must confirm it started
    } else {
      await c.delete(POINTER_KEY); // back to the app files that came with the installed page
      await c.delete('/__booting');
    }
  }
  async get(version, path) { const c = await this.caches.open(PREFIX + version); const r = await c.match(new URL(path, this.base).href); return r ? new Uint8Array(await r.arrayBuffer()) : undefined; }
}

// Tells the service worker this version started fine, so it stops counting.
export function confirmHealthy() { try { navigator.serviceWorker?.controller?.postMessage({ type: 'healthy' }); } catch { /* no service worker */ } }
