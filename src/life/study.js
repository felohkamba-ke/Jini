// Study cards with spaced repetition (the SM-2 method). Cards you find hard come back soon; easy ones come back later and later.
// Good for exams: a few minutes a day beats a night of cramming.

import { Collection } from '../store.js';
import { uid, clip } from '../util.js';
import { addDays, todayStr } from './when.js';

export function nextReview(card, quality) {
  const q = Math.max(0, Math.min(5, Math.round(quality)));
  let { ease = 2.5, interval = 0, reps = 0 } = card;
  if (q < 3) { reps = 0; interval = 1; }
  else { reps += 1; interval = reps === 1 ? 1 : reps === 2 ? 6 : Math.round(interval * ease); }
  ease = Math.max(1.3, ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)));
  return { ease: Math.round(ease * 100) / 100, interval, reps };
}

export class Study {
  constructor(store, { now = () => new Date(), tz = () => 0 } = {}) { this.coll = new Collection(store, 'card', () => uid('k')); this.now = now; this.tz = tz; }
  today() { return todayStr(this.now(), this.tz()); }
  async add({ front, back, deck = 'general' }) {
    if (!String(front || '').trim() || !String(back || '').trim()) throw new Error('A card needs a front and a back.');
    return this.coll.add({ front: clip(front, 400), back: clip(back, 800), deck: clip(String(deck).toLowerCase(), 40), ease: 2.5, interval: 0, reps: 0, due: this.today() });
  }
  async due({ deck = null, limit = 10 } = {}) {
    const t = this.today();
    return (await this.coll.all()).filter((c) => c.due <= t && (!deck || c.deck === String(deck).toLowerCase())).sort((a, b) => a.due.localeCompare(b.due)).slice(0, limit);
  }
  async grade(id, quality) {
    const c = await this.coll.get(id); if (!c) throw new Error('No such card.');
    const n = nextReview(c, quality);
    const next = { ...c, ...n, due: addDays(this.today(), n.interval), lastGrade: quality };
    await this.coll.put(next); return { before: c, after: next };
  }
  async decks() { const by = {}; const t = this.today(); for (const c of await this.coll.all()) { const d = (by[c.deck] ||= { deck: c.deck, cards: 0, due: 0 }); d.cards++; if (c.due <= t) d.due++; } return Object.values(by); }
}
