// Storage for Jini Core: one JSON file, written safely (temp file then rename), readable only by you.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';

export class FileStore {
  #m = new Map();
  #timer = null;

  constructor(path) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (existsSync(path)) {
      try { for (const [k, v] of Object.entries(JSON.parse(readFileSync(path, 'utf8')))) this.#m.set(k, v); }
      catch { throw new Error(`Could not read ${path}. It may be damaged. Move it aside to start fresh.`); }
    }
  }

  #save() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush(), 150);
  }

  flush() {
    clearTimeout(this.#timer);
    const tmp = this.path + '.tmp';
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.#m)), { mode: 0o600 });
    renameSync(tmp, this.path);
    try { chmodSync(this.path, 0o600); } catch { /* not supported everywhere */ }
  }

  async get(k) { const v = this.#m.get(k); return v === undefined ? undefined : structuredClone(v); }
  async set(k, v) { this.#m.set(k, structuredClone(v)); this.#save(); }
  async delete(k) { this.#m.delete(k); this.#save(); }
  async keys(prefix = '') { return [...this.#m.keys()].filter((k) => k.startsWith(prefix)).sort(); }
  async snapshot() { return Object.fromEntries([...this.#m].map(([k, v]) => [k, structuredClone(v)])); }
  async restore(obj) { this.#m.clear(); for (const [k, v] of Object.entries(obj)) this.#m.set(k, structuredClone(v)); this.#save(); }
}
