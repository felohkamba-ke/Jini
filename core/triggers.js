// Triggers start routines or missions: on a schedule, when a webhook arrives, when a folder changes,
// or when something shows up in the Log. Each has a daily cap, and nothing fires while Jini is locked.

import { nextRun } from './cron.js';
import { uid } from '../src/util.js';

export class Triggers {
  // fire(trigger, payload) -> Promise. readDir(dir) -> [{ name, mtime, size }].
  constructor({ store, engine, fire, readDir = async () => [], now = () => new Date() }) { Object.assign(this, { store, engine, fire, readDir, now }); }

  async all() { return Promise.all((await this.store.keys('trigger:')).map((k) => this.store.get(k))); }
  async add(t) {
    if (!['schedule', 'webhook', 'file-change', 'event'].includes(t.type)) throw new Error('Trigger type must be schedule, webhook, file-change or event.');
    if (t.type === 'schedule') nextRun(t.cron, this.now(), t.tzOffset || 0) ?? (() => { throw new Error('That schedule never runs.'); })();
    const trig = { id: uid('g'), enabled: true, maxPerDay: 20, fired: [], ...t };
    await this.store.set(`trigger:${trig.id}`, trig);
    return trig;
  }
  async remove(id) { await this.store.delete(`trigger:${id}`); }

  async run(t, payload, why) {
    if (this.engine?.locked) { await this.engine.journal.append('trigger.skipped', { id: t.id, why: 'locked' }, 'policy'); return false; }
    const dayAgo = this.now().getTime() - 864e5;
    const fired = (t.fired || []).filter((x) => x > dayAgo);
    if (fired.length >= t.maxPerDay) { await this.engine?.journal.append('trigger.skipped', { id: t.id, why: 'daily cap' }, 'policy'); return false; }
    t.fired = [...fired, this.now().getTime()];
    await this.store.set(`trigger:${t.id}`, t);
    await this.engine?.journal.append('trigger.fired', { id: t.id, type: t.type, why }, 'policy');
    try { await this.fire(t, payload); } catch (e) { await this.engine?.journal.append('trigger.error', { id: t.id, message: String(e.message || e) }, 'policy'); }
    return true;
  }

  // Called every minute or so by Core.
  async tick() {
    let n = 0;
    for (const t of await this.all()) {
      if (!t.enabled) continue;
      if (t.type === 'schedule') {
        const last = new Date(t.lastCheck || t.created || this.now().getTime() - 60000);
        const due = nextRun(t.cron, last, t.tzOffset || 0);
        t.lastCheck = this.now().toISOString();
        if (due && due <= this.now()) { if (await this.run(t, {}, 'schedule')) n++; } else await this.store.set(`trigger:${t.id}`, t);
      } else if (t.type === 'file-change') {
        const files = await this.readDir(t.dir);
        const snap = Object.fromEntries(files.map((f) => [f.name, `${f.mtime}:${f.size}`]));
        if (t.snapshot) {
          const changed = Object.keys(snap).filter((k) => t.snapshot[k] !== snap[k]);
          t.snapshot = snap;
          if (changed.length && (await this.run(t, { changed }, 'files changed'))) n++;
          else await this.store.set(`trigger:${t.id}`, t);
        } else { t.snapshot = snap; await this.store.set(`trigger:${t.id}`, t); }
      } else if (t.type === 'event') {
        const entries = await this.engine.journal.find((e) => e.seq > (t.afterSeq ?? -1) && e.kind === t.kind && !String(e.kind).startsWith('trigger.'));
        if (entries.length) { t.afterSeq = entries[entries.length - 1].seq; if (await this.run(t, { count: entries.length }, `event ${t.kind}`)) n++; }
        else if (t.afterSeq === undefined) { t.afterSeq = (await this.engine.journal.tail(1))[0]?.seq ?? -1; await this.store.set(`trigger:${t.id}`, t); }
      }
    }
    return n;
  }

  // For webhooks: the webhook handler calls this with the hook id.
  async onWebhook(hookId, payload) {
    let n = 0;
    for (const t of await this.all()) if (t.enabled && t.type === 'webhook' && t.hookId === hookId && (await this.run(t, { payload }, 'webhook'))) n++;
    return n;
  }
}
