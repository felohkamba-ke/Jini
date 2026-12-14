// Browser storage: IndexedDB, same contract as MemoryStore (get/set/delete/keys/snapshot/restore).
// Data never leaves this browser unless you export a vault file.

export class IdbStore {
  constructor(dbName = 'jini') {
    this.dbName = dbName;
    this.dbp = null;
  }

  db() {
    this.dbp ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.dbp;
  }

  async tx(mode, fn) {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const t = db.transaction('kv', mode);
      const out = fn(t.objectStore('kv'));
      t.oncomplete = () => resolve(out.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  get(key) {
    return this.tx('readonly', (s) => s.get(key));
  }

  async set(key, value) {
    await this.tx('readwrite', (s) => s.put(structuredClone(value), key));
  }

  async delete(key) {
    await this.tx('readwrite', (s) => s.delete(key));
  }

  async keys(prefix = '') {
    const all = await this.tx('readonly', (s) => s.getAllKeys());
    return all.filter((k) => k.startsWith(prefix)).sort();
  }

  async snapshot() {
    const keys = await this.keys();
    const out = {};
    for (const k of keys) out[k] = await this.get(k);
    return out;
  }

  async restore(obj) {
    const db = await this.db();
    await new Promise((resolve, reject) => {
      const t = db.transaction('kv', 'readwrite');
      const s = t.objectStore('kv');
      s.clear();
      for (const [k, v] of Object.entries(obj)) s.put(structuredClone(v), k);
      t.oncomplete = resolve;
      t.onerror = () => reject(t.error);
    });
  }
}
