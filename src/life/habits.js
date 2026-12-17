// Habits with streaks. One check per habit per day; missing a day resets the current streak but never the best one.

import { Collection } from '../store.js';
import { uid, clip } from '../util.js';
import { addDays, daysBetween, todayStr } from './when.js';

export class Habits {
  constructor(store, { now = () => new Date(), tz = () => 0 } = {}) { this.coll = new Collection(store, 'habit', () => uid('h')); this.now = now; this.tz = tz; }
  today() { return todayStr(this.now(), this.tz()); }
  async add(name, { perWeek = 7 } = {}) {
    if (!String(name || '').trim()) throw new Error('A habit needs a name.');
    return this.coll.add({ name: clip(name, 60), perWeek: Math.min(7, Math.max(1, Number(perWeek) || 7)), days: [] });
  }
  async find(nameOrId) { const q = String(nameOrId).toLowerCase(); const all = await this.coll.all(); return all.find((h) => h.id === nameOrId) || all.find((h) => h.name.toLowerCase() === q) || all.find((h) => h.name.toLowerCase().includes(q)); }
  async check(nameOrId, date = this.today()) {
    const h = await this.find(nameOrId); if (!h) throw new Error('No such habit.');
    if (h.days.includes(date)) return { habit: h, before: h, already: true };
    const next = { ...h, days: [...h.days, date].sort().slice(-400) };
    await this.coll.put(next); return { habit: next, before: h, already: false };
  }
  static stats(h, today) {
    const set = new Set(h.days); let cur = 0; let d = set.has(today) ? today : addDays(today, -1);
    while (set.has(d)) { cur++; d = addDays(d, -1); }
    let best = 0, run = 0, prev = null;
    for (const day of [...h.days].sort()) { run = prev && daysBetween(prev, day) === 1 ? run + 1 : 1; best = Math.max(best, run); prev = day; }
    const last7 = h.days.filter((x) => daysBetween(x, today) >= 0 && daysBetween(x, today) < 7).length;
    return { id: h.id, name: h.name, doneToday: set.has(today), current: cur, best, last7, goal: h.perWeek, onTrack: last7 >= Math.min(h.perWeek, daysBetween(addDays(today, -6), today) + 1) - 0 ? true : last7 >= h.perWeek };
  }
  async status() { const t = this.today(); return (await this.coll.all()).map((h) => Habits.stats(h, t)); }
}
