// Entity registry: one record per person, place or thing, with every name it goes by.
// "Mum", "Mama" and "Mom" are three names for one person. Typos still resolve ("Mombassa" -> Mombasa).

import { Collection } from './store.js';
import { uid } from './util.js';
import { packUndo, kvRestore } from './facts.js';

export const norm = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const grams = (w) => {
  const p = `  ${w} `;
  const out = new Set();
  for (let i = 0; i + 3 <= p.length; i++) out.add(p.slice(i, i + 3));
  return out;
};

// Trigram overlap, 0..1 (same idea as src/search.js).
export function similarity(a, b) {
  const x = norm(a), y = norm(b);
  if (x === y) return 1;
  if (!x || !y || Math.abs(x.length - y.length) > 3) return 0;
  const A = grams(x), B = grams(y);
  let hit = 0;
  for (const g of A) if (B.has(g)) hit++;
  return hit / (A.size + B.size - hit);
}

export class Entities {
  constructor(store, { name = 'entities' } = {}) {
    this.store = store;
    this.coll = new Collection(store, name, () => uid('e'));
  }

  async #active() {
    return (await this.coll.all()).filter((e) => !e.mergedInto);
  }

  // Follows merges, so an old id always leads to the entity it became part of.
  async canonicalId(id) {
    let cur = id;
    for (let i = 0; i < 20; i++) {
      const e = await this.coll.get(cur);
      if (!e || !e.mergedInto) return cur;
      cur = e.mergedInto;
    }
    return cur;
  }

  async get(id) {
    return this.coll.get(await this.canonicalId(id));
  }

  async all() {
    return this.#active();
  }

  names(e) {
    return [e.name, ...(e.aliases || [])];
  }

  async add({ name, type = 'thing', aliases = [] }) {
    if (!String(name || '').trim()) throw new Error('An entity needs a name.');
    const hit = await this.resolve(name, { exactOnly: true });
    if (hit) return { entity: hit.entity, existed: true, undo: null };
    const entity = await this.coll.add({ name: String(name).trim(), type, aliases: [...new Set(aliases.map((a) => String(a).trim()).filter(Boolean))], links: [] });
    return { entity, existed: false, undo: { op: 'kv-delete', key: this.coll.key(entity.id) } };
  }

  async addAlias(idOrName, alias) {
    const e = await this.#find(idOrName);
    const a = String(alias || '').trim();
    if (!a) throw new Error('Give an alias.');
    const owner = await this.resolve(a, { exactOnly: true });
    if (owner && owner.entity.id !== e.id) throw new Error(`"${a}" already belongs to ${owner.entity.name}. Merge them if they are the same.`);
    if (this.names(e).some((n) => norm(n) === norm(a))) return { entity: e, undo: null };
    const next = await this.coll.update(e.id, { aliases: [...(e.aliases || []), a] });
    return { entity: next, undo: kvRestore(this.coll.key(e.id), e) };
  }

  async #find(idOrName) {
    const direct = await this.get(idOrName);
    if (direct) return direct;
    const r = await this.resolve(idOrName);
    if (!r) throw new Error(`I do not know anyone or anything called "${idOrName}".`);
    if (r.ambiguous) throw new Error(`"${idOrName}" could mean ${[r.entity, ...r.alternatives].map((x) => x.name).join(' or ')}. Be more specific.`);
    return r.entity;
  }

  // Best matches for a name, best first. Names under 4 letters must match exactly.
  async candidates(name, { threshold = 0.5, limit = 5, exactOnly = false } = {}) {
    const q = norm(name);
    if (!q) return [];
    const out = [];
    for (const e of await this.#active()) {
      let best = 0, matched = null;
      for (const n of this.names(e)) {
        const s = norm(n) === q ? 1 : exactOnly || q.length < 4 || norm(n).length < 4 ? 0 : similarity(q, n);
        if (s > best) { best = s; matched = n; }
      }
      if (best >= (exactOnly ? 1 : threshold)) out.push({ entity: e, score: best, matched, exact: best === 1 });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  async resolve(name, opts = {}) {
    const c = await this.candidates(name, opts);
    if (!c.length) return null;
    const [top, ...rest] = c;
    const close = rest.filter((r) => !top.exact && top.score - r.score < 0.05);
    return { ...top, ...(close.length ? { ambiguous: true, alternatives: close.map((r) => r.entity) } : {}) };
  }

  // Fold b into a. b stays stored (marked merged) so the merge can be undone and old ids still work.
  async merge(a, b) {
    const keep = await this.#find(a);
    const gone = await this.#find(b);
    if (keep.id === gone.id) throw new Error('Those are already the same entity.');
    const ops = [kvRestore(this.coll.key(keep.id), keep), kvRestore(this.coll.key(gone.id), gone)];
    const aliases = [...(keep.aliases || [])];
    for (const n of this.names(gone)) if (!this.names(keep).concat(aliases).some((x) => norm(x) === norm(n))) aliases.push(n);
    const links = [...(keep.links || [])];
    for (const l of gone.links || []) {
      const to = l.to === keep.id ? null : l.to;
      if (to && !links.some((x) => x.rel === l.rel && x.to === to)) links.push({ rel: l.rel, to });
    }
    const merged = await this.coll.update(keep.id, { aliases, links });
    await this.coll.update(gone.id, { mergedInto: keep.id, mergedAt: new Date().toISOString() });
    for (const o of await this.#active()) {
      if (o.id === keep.id || !(o.links || []).some((l) => l.to === gone.id)) continue;
      ops.push(kvRestore(this.coll.key(o.id), o));
      const fixed = [];
      for (const l of o.links) {
        const l2 = l.to === gone.id ? { ...l, to: keep.id } : l;
        if (l2.to !== o.id && !fixed.some((x) => x.rel === l2.rel && x.to === l2.to)) fixed.push(l2);
      }
      await this.coll.update(o.id, { links: fixed });
    }
    return { entity: merged, absorbed: gone, undo: packUndo(ops) };
  }

  // "Amina is Felix's sister": link(amina, felix, 'sister of').
  async link(a, b, rel, { inverse } = {}) {
    if (!String(rel || '').trim()) throw new Error('Say how they are related.');
    const from = await this.#find(a);
    const to = await this.#find(b);
    if (from.id === to.id) throw new Error('An entity cannot be linked to itself.');
    const ops = [kvRestore(this.coll.key(from.id), from)];
    const add = async (src, dst, r) => {
      const cur = await this.coll.get(src.id);
      if ((cur.links || []).some((l) => l.rel === r && l.to === dst.id)) return cur;
      return this.coll.update(src.id, { links: [...(cur.links || []), { rel: r, to: dst.id }] });
    };
    const entity = await add(from, to, rel.trim());
    if (inverse) {
      ops.push(kvRestore(this.coll.key(to.id), to));
      await add(to, from, inverse.trim());
    }
    return { entity, undo: packUndo(ops) };
  }
}
