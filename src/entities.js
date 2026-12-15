// People, places and things, with every name they go by ("Mum", "Mama", "Mom" are one person).

import { Collection } from './store.js';
import { uid } from './util.js';
import { rank } from './search.js';

const norm = (s) => String(s).trim().toLowerCase();

export class Entities {
  constructor(store) { this.coll = new Collection(store, 'entity', () => uid('e')); }
  all() { return this.coll.all(); }

  async add({ name, kind = 'thing', aliases = [] }) {
    if (!name || !String(name).trim()) throw new Error('An entity needs a name.');
    const existing = await this.resolve(name, { exact: true });
    if (existing) return this.addAliases(existing.id, aliases);
    return this.coll.add({ name: String(name).trim(), kind, aliases: [...new Set(aliases.map((a) => String(a).trim()).filter(Boolean))], links: [] });
  }

  async addAliases(id, aliases) {
    const e = await this.coll.get(id);
    if (!e) throw new Error('Unknown entity.');
    const set = new Map([...(e.aliases || []), ...aliases].map((a) => [norm(a), String(a).trim()]));
    set.delete(norm(e.name));
    return this.coll.update(id, { aliases: [...set.values()] });
  }

  async resolve(name, { exact = false } = {}) {
    const all = await this.all();
    const n = norm(name);
    const hit = all.find((e) => norm(e.name) === n || (e.aliases || []).some((a) => norm(a) === n));
    if (hit || exact) return hit || null;
    // Typos: "Mumm" or "Wanjiuk" still find the right one.
    return rank(all, name, (e) => [e.name, ...(e.aliases || [])].join(' '), 1)[0] || null;
  }

  // Joins two entries into one. Returns what is needed to undo it.
  async merge(keepId, dropId) {
    const keep = await this.coll.get(keepId), drop = await this.coll.get(dropId);
    if (!keep || !drop || keepId === dropId) throw new Error('Pick two different entities that exist.');
    const merged = await this.addAliases(keepId, [drop.name, ...(drop.aliases || [])]);
    await this.coll.update(keepId, { links: [...new Set([...(keep.links || []), ...(drop.links || [])].map((l) => JSON.stringify(l)))].map((l) => JSON.parse(l)) });
    await this.coll.remove(dropId);
    return { merged: await this.coll.get(keepId), undo: { items: [keep, drop] } };
  }
  async undoMerge(undo) { for (const item of undo.items) await this.coll.put(item); }

  async link(aId, relation, bId) {
    const a = await this.coll.get(aId), b = await this.coll.get(bId);
    if (!a || !b) throw new Error('Unknown entity.');
    const links = [...(a.links || []).filter((l) => !(l.rel === relation && l.to === bId)), { rel: relation, to: bId }];
    return this.coll.update(aId, { links });
  }
}
