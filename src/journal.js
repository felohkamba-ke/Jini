// The journal is Jini's memory of what it did and why.
// Every entry carries the hash of the entry before it, so changing or deleting any
// past entry breaks the chain and verify() says exactly where.
// This is tamper-evidence on your own device, not a defence against someone who
// can rewrite the whole chain; exports carry the head hash so you can compare.

import { sha256Hex, canonical } from './util.js';

const KEY = 'journal';

export class Journal {
  constructor(store, { redact = null } = {}) {
    this.store = store;
    this.redact = redact;
    this.entries = null;
    this.queue = Promise.resolve();
  }

  async load() {
    if (!this.entries) this.entries = (await this.store.get(KEY)) || [];
    return this.entries;
  }

  // Appends are serialised so two quick events can never fork the chain.
  append(kind, data = {}, actor = 'jini') {
    const run = async () => {
      await this.load();
      const prev = this.entries.length ? this.entries[this.entries.length - 1].hash : 'GENESIS';
      const body = {
        seq: this.entries.length,
        ts: new Date().toISOString(),
        kind,
        actor,
        data: this.redact ? this.redact(data) : data,
        prev,
      };
      const hash = await sha256Hex(canonical(body));
      const entry = { ...body, hash };
      this.entries.push(entry);
      await this.store.set(KEY, this.entries);
      return entry;
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  async verify() {
    await this.load();
    let prev = 'GENESIS';
    for (let i = 0; i < this.entries.length; i++) {
      const { hash, ...body } = this.entries[i];
      if (body.seq !== i) return { ok: false, at: i, reason: 'sequence number is wrong' };
      if (body.prev !== prev) return { ok: false, at: i, reason: 'link to previous entry is broken' };
      if ((await sha256Hex(canonical(body))) !== hash) {
        return { ok: false, at: i, reason: 'entry content was changed' };
      }
      prev = hash;
    }
    return { ok: true, count: this.entries.length, head: prev };
  }

  async tail(n = 50) {
    await this.load();
    return this.entries.slice(-n);
  }

  async find(predicate) {
    await this.load();
    return this.entries.filter(predicate);
  }

  // Called after a vault import replaced the stored journal.
  reset() {
    this.entries = null;
  }
}
