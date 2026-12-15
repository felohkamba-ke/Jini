// Temporal facts: "Felix's college is X" was true FROM a date and (maybe) TO a date.
// Changing a fact never deletes the old one, so Jini can answer "what was true then?" and show its history.
// Facts Jini only inferred are kept apart as "proposed" until the owner confirms them.

import { Collection } from './store.js';
import { uid } from './util.js';

const norm = (s) => String(s).trim().toLowerCase();
const same = (a, b) => norm(a) === norm(b);
let order = 0; // keeps history in the order things were recorded, even with identical timestamps

export class Facts {
  constructor(store, now = () => new Date()) {
    this.coll = new Collection(store, 'fact', () => uid('f'));
    this.now = now;
  }
  all() { return this.coll.all(); }

  async open(entity, attribute) {
    return (await this.all()).filter((f) => !f.validTo && !f.proposed && !f.retracted && same(f.entity, entity) && same(f.attribute, attribute));
  }

  async assert({ entity, attribute, value, source = 'owner', confidence = 1, provenance = {}, validFrom }) {
    if (!entity || !attribute || value === undefined || value === '') throw new Error('A fact needs an entity, an attribute and a value.');
    const from = validFrom || this.now().toISOString();
    const open = await this.open(entity, attribute);
    const current = open[0];
    if (current && same(current.value, value)) return { fact: current, changed: false };
    const base = { order: ++order, entity: String(entity), attribute: String(attribute), value, source, confidence, provenance, validFrom: from, validTo: null };
    // A guess can never replace something the owner said.
    if (source === 'inferred' && current && current.source === 'owner') {
      return { fact: await this.coll.add({ ...base, proposed: true }), changed: false, proposed: true };
    }
    let closed = null;
    if (current) { closed = current; await this.coll.update(current.id, { validTo: from }); }
    return { fact: await this.coll.add(base), changed: true, closed };
  }

  async asOf(date, entity = null) {
    const t = new Date(date).getTime();
    return (await this.all()).filter((f) => !f.proposed && !f.retracted && new Date(f.validFrom).getTime() <= t && (!f.validTo || new Date(f.validTo).getTime() > t) && (!entity || same(f.entity, entity)));
  }

  async history(entity, attribute) {
    return (await this.all()).filter((f) => same(f.entity, entity) && same(f.attribute, attribute)).sort((a, b) => a.validFrom.localeCompare(b.validFrom) || (a.order || 0) - (b.order || 0));
  }

  async retract(id) { return this.coll.update(id, { retracted: true, validTo: this.now().toISOString() }); }

  // The owner confirms a proposed (inferred) fact.
  async promote(id) {
    const f = await this.coll.get(id);
    if (!f?.proposed) throw new Error('That fact is not waiting for confirmation.');
    const open = await this.open(f.entity, f.attribute);
    for (const o of open) await this.coll.update(o.id, { validTo: this.now().toISOString() });
    return this.coll.update(id, { proposed: false, source: 'owner', validFrom: this.now().toISOString() });
  }

  async contradictions() {
    const all = await this.all();
    const out = all.filter((f) => f.proposed && !f.retracted).map((f) => ({ kind: 'proposed-differs', fact: f }));
    const groups = new Map();
    for (const f of all.filter((x) => !x.validTo && !x.proposed && !x.retracted)) {
      const k = norm(f.entity) + '|' + norm(f.attribute);
      groups.set(k, [...(groups.get(k) || []), f]);
    }
    for (const g of groups.values()) if (g.length > 1) out.push({ kind: 'two-open', facts: g });
    return out;
  }
}
