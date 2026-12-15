// Temporal facts: things that were true for a period of time.
// A new value never overwrites the old one. It closes the old fact (sets validTo) and starts a new one,
// so "where did Mum live in March?" still has an answer. Nothing here is ever deleted.
// Facts the model guessed are marked 'inferred'. They are always shown as such and never become
// 'owner' facts unless the owner confirms them.

import { Collection } from './store.js';
import { uid } from './util.js';

export const SOURCES = ['owner', 'import', 'inferred'];
const TRUST = { owner: 3, import: 2, inferred: 1 };
const DEFAULT_CONFIDENCE = { owner: 1, import: 0.8, inferred: 0.5 };

// One undo op stays as it is (the existing Toolbox understands it). Several become a batch,
// which applyUndo() in memory-tools.js understands.
export function packUndo(ops) {
  const list = ops.filter(Boolean);
  if (!list.length) return null;
  return list.length === 1 ? list[0] : { op: 'batch', ops: list };
}

export const kvRestore = (key, before) => (before === undefined ? { op: 'kv-delete', key } : { op: 'kv-set', key, value: before });

const toIso = (d, what = 'date') => {
  const t = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(t.getTime())) throw new Error(`That ${what} is not a valid date.`);
  return t.toISOString();
};
const attrKey = (a) => String(a).trim().toLowerCase().replace(/\s+/g, ' ');
const valueKey = (v) => (typeof v === 'string' ? v.trim().toLowerCase().replace(/\s+/g, ' ') : JSON.stringify(v));

export function labelOf(fact) {
  return fact.source === 'inferred' ? 'inferred (not confirmed by the owner)' : fact.source;
}

export class Facts {
  constructor(store, { name = 'facts', canon = async (id) => id, now = () => new Date() } = {}) {
    this.store = store;
    this.coll = new Collection(store, name, () => uid('f'));
    this.canon = canon;
    this.now = now;
  }

  async #live() {
    return (await this.coll.all()).filter((f) => !f.retracted);
  }

  async #forKey(entity, attribute) {
    const e = await this.canon(entity);
    const k = attrKey(attribute);
    const out = [];
    for (const f of await this.#live()) if (attrKey(f.attribute) === k && (await this.canon(f.entity)) === e) out.push(f);
    return out.sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1));
  }

  async get(id) {
    return this.coll.get(id);
  }

  async assert({ entity, attribute, value, validFrom, source = 'owner', confidence, provenance = {} }) {
    if (!entity || !attribute || value === undefined || value === '') throw new Error('A fact needs an entity, an attribute and a value.');
    if (!SOURCES.includes(source)) throw new Error(`Source must be one of: ${SOURCES.join(', ')}.`);
    const from = toIso(validFrom ?? this.now(), 'start date');
    const open = (await this.#forKey(entity, attribute)).filter((f) => f.validTo === null);
    const same = open.find((f) => valueKey(f.value) === valueKey(value));

    // Saying the same thing again changes nothing. An owner saying it confirms a guess.
    if (same) {
      if (source === 'owner' && same.source !== 'owner') {
        const upgraded = await this.coll.update(same.id, { source: 'owner', confidence: 1, provenance: { ...same.provenance, ...provenance, confirmedAt: this.now().toISOString() } });
        return { fact: upgraded, closed: [], reaffirmed: true, confirmed: true, undo: kvRestore(this.coll.key(same.id), same) };
      }
      return { fact: same, closed: [], reaffirmed: true, undo: null };
    }
    // A guess never replaces something the owner or an import said. It sits beside it and is flagged.
    const toClose = source === 'inferred' ? open.filter((f) => f.source === 'inferred') : open;
    for (const p of toClose) if (from <= p.validFrom) throw new Error('A newer fact has to start after the one it replaces.');

    const ops = [];
    const closed = [];
    for (const p of toClose) {
      ops.push(kvRestore(this.coll.key(p.id), p));
      closed.push(await this.coll.update(p.id, { validTo: from }));
    }
    const conf = Math.min(1, Math.max(0, Number.isFinite(confidence) ? confidence : DEFAULT_CONFIDENCE[source]));
    const fact = await this.coll.add({ entity, attribute: String(attribute).trim(), value, validFrom: from, validTo: null, source, confidence: conf, provenance });
    ops.push({ op: 'kv-delete', key: this.coll.key(fact.id) });
    return { fact, closed, reaffirmed: false, undo: packUndo(ops) };
  }

  // The owner agrees with a guess. The guess becomes an owner fact; conflicting open facts are closed.
  async confirm(id) {
    const f = await this.coll.get(id);
    if (!f || f.retracted) throw new Error(`No fact with id ${id}.`);
    if (f.source === 'owner') return { fact: f, undo: null };
    const ops = [kvRestore(this.coll.key(id), f)];
    const up = await this.coll.update(id, { source: 'owner', confidence: 1, provenance: { ...f.provenance, confirmedAt: this.now().toISOString() } });
    for (const o of (await this.#forKey(f.entity, f.attribute)).filter((x) => x.id !== id && x.validTo === null && valueKey(x.value) !== valueKey(f.value))) {
      ops.push(kvRestore(this.coll.key(o.id), o));
      await this.coll.update(o.id, { validTo: o.validFrom > f.validFrom ? o.validFrom : f.validFrom });
    }
    return { fact: up, undo: packUndo(ops) };
  }

  // Close a fact (it stopped being true). Keeps it in history.
  async close(id, at) {
    const f = await this.coll.get(id);
    if (!f || f.retracted) throw new Error(`No fact with id ${id}.`);
    if (f.validTo !== null) return { fact: f, undo: null };
    const when = toIso(at ?? this.now(), 'end date');
    const to = when < f.validFrom ? f.validFrom : when;
    return { fact: await this.coll.update(id, { validTo: to }), undo: kvRestore(this.coll.key(id), f) };
  }

  // "That was never true." The fact stays stored (marked retracted) but leaves every answer.
  async retract(id, { reason = '' } = {}) {
    const f = await this.coll.get(id);
    if (!f) throw new Error(`No fact with id ${id}.`);
    if (f.retracted) return { fact: f, reopened: null, undo: null };
    const ops = [kvRestore(this.coll.key(id), f)];
    const fact = await this.coll.update(id, { retracted: true, retractedAt: this.now().toISOString(), retractReason: reason });
    let reopened = null;
    const prev = (await this.#forKey(f.entity, f.attribute)).filter((p) => p.validTo === f.validFrom).pop();
    if (prev && f.validTo === null) {
      ops.push(kvRestore(this.coll.key(prev.id), prev));
      reopened = await this.coll.update(prev.id, { validTo: null });
    }
    return { fact, reopened, undo: packUndo(ops) };
  }

  // What was true at a moment. Where an owner fact and a guess disagree, the owner fact wins and
  // the answer says a conflict exists. Guesses are labelled.
  async asOf(date = this.now(), { entity } = {}) {
    const at = toIso(date);
    const ent = entity === undefined ? null : await this.canon(entity);
    const groups = new Map();
    for (const f of await this.#live()) {
      if (f.validFrom > at || (f.validTo !== null && f.validTo <= at)) continue;
      const e = await this.canon(f.entity);
      if (ent !== null && e !== ent) continue;
      const k = e + '\u0000' + attrKey(f.attribute);
      (groups.get(k) || groups.set(k, []).get(k)).push(f);
    }
    const out = [];
    for (const list of groups.values()) {
      list.sort((a, b) => TRUST[b.source] - TRUST[a.source] || (a.validFrom < b.validFrom ? 1 : -1));
      const [best, ...rest] = list;
      const conflicting = rest.filter((r) => valueKey(r.value) !== valueKey(best.value));
      out.push({ ...best, label: labelOf(best), ...(conflicting.length ? { conflict: true, alternatives: conflicting.map((r) => r.id) } : {}) });
    }
    return out.sort((a, b) => (a.entity + a.attribute < b.entity + b.attribute ? -1 : 1));
  }

  async history(entity, attribute, { includeRetracted = false } = {}) {
    const e = await this.canon(entity);
    const k = attrKey(attribute);
    const out = [];
    for (const f of await this.coll.all()) {
      if (f.retracted && !includeRetracted) continue;
      if (attrKey(f.attribute) === k && (await this.canon(f.entity)) === e) out.push({ ...f, label: labelOf(f) });
    }
    return out.sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1));
  }

  // Facts that claim different values for the same thing at the same time.
  async contradictions() {
    const groups = new Map();
    for (const f of await this.#live()) {
      const k = (await this.canon(f.entity)) + '\u0000' + attrKey(f.attribute);
      (groups.get(k) || groups.set(k, []).get(k)).push(f);
    }
    const found = [];
    for (const list of groups.values()) {
      const bad = new Map();
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i], b = list[j];
          const overlap = a.validFrom < (b.validTo ?? '9999') && b.validFrom < (a.validTo ?? '9999');
          if (overlap && valueKey(a.value) !== valueKey(b.value)) { bad.set(a.id, a); bad.set(b.id, b); }
        }
      }
      if (bad.size) {
        const facts = [...bad.values()].sort((a, b) => TRUST[b.source] - TRUST[a.source] || (a.validFrom < b.validFrom ? 1 : -1));
        found.push({ entity: facts[0].entity, attribute: facts[0].attribute, facts: facts.map((f) => ({ ...f, label: labelOf(f) })) });
      }
    }
    return found;
  }

  async all() {
    return this.coll.all();
  }
}
