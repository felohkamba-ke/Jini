// Commitments: things promised to someone (I owe) and things promised to you (they owe).
// Dropping the ball on a promise is how trust breaks, so these get their own list with nudges.

import { Collection } from '../store.js';
import { uid, clip } from '../util.js';
import { addDays, daysBetween, todayStr } from './when.js';

export class Commitments {
  constructor(store, { now = () => new Date(), tz = () => 0 } = {}) {
    this.coll = new Collection(store, 'commit', () => uid('c'));
    this.now = now; this.tz = tz;
  }
  today() { return todayStr(this.now(), this.tz()); }
  all() { return this.coll.all(); }

  async add({ text, who = '', direction = 'i-owe', due = null }) {
    if (!String(text || '').trim()) throw new Error('A commitment needs some words.');
    if (!['i-owe', 'they-owe'].includes(direction)) throw new Error('direction is i-owe or they-owe.');
    return this.coll.add({ text: clip(text, 300), who: clip(who, 80), direction, due, status: 'open' });
  }
  async setStatus(id, status) {
    const c = await this.coll.get(id);
    if (!c) throw new Error('No such commitment.');
    await this.coll.put({ ...c, status, closed: status === 'open' ? null : this.now().toISOString() });
    return c; // the old version, for undo
  }
  async open() { return (await this.all()).filter((c) => c.status === 'open').sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999')); }

  // What needs attention now: late, due today, or due within `soon` days.
  async nudges(soon = 2) {
    const today = this.today();
    const out = { overdue: [], today: [], soon: [] };
    for (const c of await this.open()) {
      if (!c.due) continue;
      const d = daysBetween(today, c.due);
      const row = { ...c, days: d };
      if (d < 0) out.overdue.push(row); else if (d === 0) out.today.push(row); else if (d <= soon) out.soon.push(row);
    }
    return out;
  }
  async forPerson(name) { const n = name.toLowerCase(); return (await this.all()).filter((c) => c.who.toLowerCase().includes(n)); }
  static line(c, today) {
    const dir = c.direction === 'i-owe' ? 'I owe' : 'Owed to me by';
    const when = c.due ? (c.due < today ? ` (late since ${c.due})` : ` (due ${c.due})`) : '';
    return `${dir}${c.who ? ' ' + c.who : ''}: ${c.text}${when}`;
  }
}
export { addDays };
