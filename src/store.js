// Storage contract used everywhere: get / set / delete / keys / snapshot / restore.
// MemoryStore is used by tests and as a fallback. The browser uses IdbStore (idb-store.js).

export class MemoryStore {
  #m = new Map();

  async get(key) {
    const v = this.#m.get(key);
    return v === undefined ? undefined : structuredClone(v);
  }

  async set(key, value) {
    this.#m.set(key, structuredClone(value));
  }

  async delete(key) {
    this.#m.delete(key);
  }

  async keys(prefix = '') {
    return [...this.#m.keys()].filter((k) => k.startsWith(prefix)).sort();
  }

  async snapshot() {
    const out = {};
    for (const [k, v] of this.#m) out[k] = structuredClone(v);
    return out;
  }

  async restore(obj) {
    this.#m.clear();
    for (const [k, v] of Object.entries(obj)) this.#m.set(k, structuredClone(v));
  }
}

// A named group of records stored as `${name}:${id}`.
export class Collection {
  constructor(store, name, makeId) {
    this.store = store;
    this.name = name;
    this.makeId = makeId;
  }

  key(id) {
    return `${this.name}:${id}`;
  }

  async add(fields) {
    const id = this.makeId();
    const item = { id, created: new Date().toISOString(), ...fields };
    await this.store.set(this.key(id), item);
    return item;
  }

  async get(id) {
    return this.store.get(this.key(id));
  }

  async put(item) {
    await this.store.set(this.key(item.id), item);
    return item;
  }

  async update(id, patch) {
    const cur = await this.get(id);
    if (!cur) return undefined;
    const next = { ...cur, ...patch };
    await this.store.set(this.key(id), next);
    return next;
  }

  async remove(id) {
    await this.store.delete(this.key(id));
  }

  async all() {
    const keys = await this.store.keys(this.name + ':');
    const items = await Promise.all(keys.map((k) => this.store.get(k)));
    return items.filter(Boolean).sort((a, b) => (a.created < b.created ? 1 : -1));
  }
}
