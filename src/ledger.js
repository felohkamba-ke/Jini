// Data ledger: who Jini talked to, how much, and why. No content is ever stored, only host, size and purpose.

import { hostOf } from './risk.js';

const CAP = 2000;

export class DataLedger {
  constructor(store, now = () => new Date()) { this.store = store; this.now = now; }
  month() { return this.now().toISOString().slice(0, 7); }
  async record({ host, bytesOut = 0, bytesIn = 0, purpose = '' }) {
    const key = `ledger:${this.month()}`;
    const rows = (await this.store.get(key)) || [];
    rows.push({ ts: this.now().toISOString(), host, bytesOut, bytesIn, purpose });
    await this.store.set(key, rows.slice(-CAP));
  }
  async rows(month = this.month()) { return (await this.store.get(`ledger:${month}`)) || []; }
  async knownHosts() {
    const set = new Set();
    for (const k of await this.store.keys('ledger:')) for (const r of (await this.store.get(k)) || []) set.add(r.host);
    return set;
  }
  async summary(month = this.month()) {
    const by = {};
    for (const r of await this.rows(month)) {
      const h = (by[r.host] ||= { host: r.host, calls: 0, bytesOut: 0, bytesIn: 0, purposes: new Set() });
      h.calls++; h.bytesOut += r.bytesOut; h.bytesIn += r.bytesIn; if (r.purpose) h.purposes.add(r.purpose);
    }
    return Object.values(by).map((h) => ({ ...h, purposes: [...h.purposes] })).sort((a, b) => b.bytesOut - a.bytesOut);
  }
  // Wrap any fetch so every outbound call is counted.
  wrapFetch(fetchImpl, purpose = () => '') {
    return async (url, opts = {}) => {
      const host = hostOf(String(url));
      const bytesOut = typeof opts.body === 'string' ? opts.body.length : 0;
      let res;
      try { res = await fetchImpl(url, opts); }
      finally { await this.record({ host, bytesOut, purpose: typeof purpose === 'function' ? purpose(url) : purpose }); }
      return res;
    };
  }
}
