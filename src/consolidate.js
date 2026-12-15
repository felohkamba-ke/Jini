// The daily review: looks over memories, notes and facts and PROPOSES tidy-ups in plain language.
// It never changes anything by itself and never deletes without the owner applying a proposal.
// Every applied proposal returns an undo, and removed memories are kept in that undo so they can come back.

import { kvRestore, packUndo } from './facts.js';
import { norm } from './entities.js';

const STALE_GUESS_DAYS = 60;
const hash = (s) => { let h = 5381; for (const c of s) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0; return h.toString(36); };
const tokens = (s) => new Set(norm(s).split(' ').filter((w) => w.length > 2));
const jaccard = (a, b) => {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  for (const t of a) if (b.has(t)) hit++;
  return hit / (a.size + b.size - hit);
};
const prop = (kind, key, summary, why, action) => ({ id: `${kind}-${hash(key)}`, kind, summary, why, action });

// "my phone is a Pixel 8" / "I live in Nairobi" -> { attribute, value }
export function extractClaims(text) {
  const out = [];
  for (const raw of String(text).split(/[.!?\n]+/)) {
    const s = raw.trim();
    let m;
    if ((m = s.match(/^my ([a-z][a-z' -]{1,30}?) (?:is|are) (.{1,60})$/i))) out.push({ attribute: m[1].toLowerCase(), value: m[2].trim() });
    else if ((m = s.match(/^i (live in|work at|study at|drive) (.{1,60})$/i))) out.push({ attribute: m[1].toLowerCase(), value: m[2].trim() });
  }
  return out;
}

export async function dailyReview({ memory, facts, notes, now = () => new Date() }) {
  const at = typeof now === 'function' ? now() : now;
  const iso = at.toISOString();
  const proposals = [];
  const mems = memory ? (await memory.all()).slice(0, 500) : [];

  // 1. Expired memories.
  const expiredIds = new Set();
  for (const m of mems) {
    if (m.expires && m.expires <= iso) {
      expiredIds.add(m.id);
      proposals.push(prop('expire-memory', m.id, `This memory has passed its end date: "${m.text}". Remove it?`, `It was set to expire on ${m.expires.slice(0, 10)}.`, { type: 'remove-memory', id: m.id }));
    }
  }

  // 2. Duplicate memories (newer one folds into the older one).
  const live = mems.filter((m) => !expiredIds.has(m.id)).sort((a, b) => (a.created < b.created ? -1 : 1));
  const gone = new Set();
  const toks = new Map(live.map((m) => [m.id, tokens(m.text)]));
  for (let i = 0; i < live.length; i++) {
    if (gone.has(live[i].id)) continue;
    for (let j = i + 1; j < live.length; j++) {
      if (gone.has(live[j].id)) continue;
      const same = norm(live[i].text) === norm(live[j].text) || (toks.get(live[i].id).size >= 3 && jaccard(toks.get(live[i].id), toks.get(live[j].id)) >= 0.85);
      if (!same) continue;
      gone.add(live[j].id);
      proposals.push(prop('merge-duplicates', live[i].id + live[j].id, `Two memories say nearly the same thing: "${live[i].text}" and "${live[j].text}". Keep one?`, 'They match almost word for word. The newer one would be removed and its tags added to the older one.', { type: 'remove-memory', id: live[j].id, keepId: live[i].id }));
    }
  }

  // 3. Repeated mentions -> propose an inferred fact (never an owner fact).
  if (facts) {
    const seen = new Map();
    const sources = [...live.map((m) => ({ ref: `memory:${m.id}`, text: m.text })), ...(notes ? (await notes.all()).slice(0, 200).map((n) => ({ ref: `note:${n.id}`, text: `${n.title}. ${n.body}` })) : [])];
    for (const src of sources) {
      for (const c of extractClaims(src.text)) {
        const k = c.attribute + '\u0000' + norm(c.value);
        const e = seen.get(k) || seen.set(k, { ...c, refs: new Set() }).get(k);
        e.refs.add(src.ref);
      }
    }
    const current = await facts.asOf(at, { entity: 'owner' });
    for (const c of seen.values()) {
      if (c.refs.size < 2) continue;
      if (current.some((f) => f.attribute.toLowerCase() === c.attribute && norm(f.value) === norm(c.value))) continue;
      const refs = [...c.refs];
      proposals.push(prop('promote-fact', c.attribute + c.value, `You mentioned "${c.attribute}: ${c.value}" ${refs.length} times. Save it as a fact? It will be marked as a guess until you confirm it.`, `Seen in ${refs.join(', ')}.`, { type: 'assert-fact', entity: 'owner', attribute: c.attribute, value: c.value, source: 'inferred', provenance: { note: `repeated in ${refs.join(', ')}` } }));
    }

    // 4. Old guesses nobody confirmed.
    for (const f of await facts.all()) {
      if (f.retracted || f.validTo !== null || f.source !== 'inferred') continue;
      const age = (at - new Date(f.validFrom)) / 86_400_000;
      if (age >= STALE_GUESS_DAYS) proposals.push(prop('expire-fact', f.id, `A guess has gone unconfirmed for ${Math.floor(age)} days: ${f.entity} ${f.attribute} = ${f.value}. Mark it as no longer current?`, 'Guesses that are never confirmed should not stay forever. It stays in history.', { type: 'close-fact', id: f.id }));
    }

    // 5. Contradictions.
    for (const c of await facts.contradictions()) {
      const [keep, ...others] = c.facts;
      const list = c.facts.map((f) => `"${f.value}" (${f.label})`).join(' vs ');
      proposals.push(prop('contradiction', c.facts.map((f) => f.id).join(), `${c.entity} ${c.attribute} has conflicting values: ${list}. Keep "${keep.value}"?`, 'Two facts claim to be true at the same time. The most trusted one is suggested.', { type: 'resolve-contradiction', keep: keep.id, close: others.map((f) => f.id) }));
    }
  }
  return proposals;
}

// Carries out one proposal the owner agreed to. Returns { summary, undo }.
export async function applyProposal({ proposal, memory, facts, now = () => new Date() }) {
  const a = proposal?.action;
  if (!a) throw new Error('That proposal has nothing to apply.');
  const at = typeof now === 'function' ? now() : now;
  if (a.type === 'remove-memory') {
    const item = await memory.get(a.id);
    if (!item) throw new Error('That memory is already gone.');
    const ops = [kvRestore(memory.key(a.id), item)];
    if (a.keepId) {
      const keep = await memory.get(a.keepId);
      if (keep) {
        ops.push(kvRestore(memory.key(keep.id), keep));
        await memory.update(keep.id, { tags: [...new Set([...(keep.tags || []), ...(item.tags || [])])].slice(0, 8) });
      }
    }
    await memory.remove(a.id);
    return { summary: `Removed "${item.text}". Undo brings it back.`, undo: packUndo(ops) };
  }
  if (a.type === 'close-fact') {
    const r = await facts.close(a.id, at);
    return { summary: `Marked ${r.fact.entity} ${r.fact.attribute} = ${r.fact.value} as no longer current.`, undo: r.undo };
  }
  if (a.type === 'assert-fact') {
    const r = await facts.assert({ entity: a.entity, attribute: a.attribute, value: a.value, source: a.source || 'inferred', provenance: a.provenance, validFrom: at });
    return { summary: `Saved "${a.attribute}: ${a.value}" as a guess (not confirmed).`, undo: r.undo };
  }
  if (a.type === 'resolve-contradiction') {
    const ops = [];
    for (const id of a.close) {
      const r = await facts.close(id, at);
      ops.push(r.undo);
    }
    return { summary: `Kept one value and marked ${a.close.length} conflicting fact(s) as no longer current.`, undo: packUndo(ops) };
  }
  throw new Error(`Unknown proposal type "${a.type}".`);
}
