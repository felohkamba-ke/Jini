// The daily review: Jini tidies its own memory by PROPOSING changes. Nothing is applied until the owner says so,
// and every applied change can be undone.

const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
const DAY = 864e5;

export async function dailyReview({ memory, facts, now = () => new Date() }) {
  const items = await memory.all();
  const out = [];

  const byText = new Map();
  for (const m of items) byText.set(norm(m.text), [...(byText.get(norm(m.text)) || []), m]);
  for (const [t, g] of byText) if (g.length > 1 && t) out.push({ id: `dup:${g[0].id}`, kind: 'merge-duplicates', text: `"${g[0].text}" is saved ${g.length} times. Keep one.`, keep: g[0].id, drop: g.slice(1).map((x) => x.id) });

  for (const m of items) {
    const age = now() - new Date(m.created || 0);
    if (/\b(today|tonight|tomorrow|this (week|morning|afternoon)|right now)\b/i.test(m.text) && age > 7 * DAY && !m.expires) {
      out.push({ id: `stale:${m.id}`, kind: 'expire-stale', text: `"${m.text}" sounds temporary and is over a week old. Remove it?`, drop: [m.id] });
    }
    const mm = m.text.match(/^my ([a-z ]{2,30}?) is (.{1,80})$/i);
    if (mm && facts) out.push({ id: `promote:${m.id}`, kind: 'promote-fact', text: `Turn "${m.text}" into a tracked fact (so changes keep their history)?`, fact: { entity: 'me', attribute: mm[1].trim(), value: mm[2].trim().replace(/\.$/, '') }, from: m.id });
  }

  if (facts) for (const c of await facts.contradictions()) {
    out.push(c.kind === 'proposed-differs'
      ? { id: `conf:${c.fact.id}`, kind: 'confirm-inferred', text: `Jini guessed ${c.fact.entity}'s ${c.fact.attribute} is "${c.fact.value}". Is that right?`, factId: c.fact.id }
      : { id: `two:${c.facts[0].id}`, kind: 'two-open', text: `Two different answers for ${c.facts[0].entity}'s ${c.facts[0].attribute}.`, factIds: c.facts.map((f) => f.id) });
  }
  return out;
}

// Applies one proposal. Returns { summary, undo } where undo is a list of store-level steps.
export async function applyProposal(p, { memory, facts }) {
  if (p.kind === 'merge-duplicates' || p.kind === 'expire-stale') {
    const removed = [];
    for (const id of p.drop) { const item = await memory.get(id); if (item) { removed.push(item); await memory.remove(id); } }
    return { summary: `Removed ${removed.length} item(s).`, undo: { coll: 'memory', restore: removed } };
  }
  if (p.kind === 'promote-fact') {
    const r = await facts.assert({ ...p.fact, source: 'owner', provenance: { memoryId: p.from } });
    return { summary: `Saved fact: ${p.fact.attribute} = ${p.fact.value}.`, undo: { coll: 'fact', remove: [r.fact.id], reopen: r.closed ? [r.closed] : [] } };
  }
  if (p.kind === 'confirm-inferred') {
    const f = await facts.coll.get(p.factId);
    const open = await facts.open(f.entity, f.attribute);
    await facts.promote(p.factId);
    return { summary: 'Confirmed.', undo: { coll: 'fact', restore: [f, ...open] } };
  }
  throw new Error('This kind of proposal needs you to decide it by hand.');
}

export async function undoProposal(undo, { memory, facts }) {
  const coll = undo.coll === 'memory' ? memory : facts.coll;
  for (const item of undo.restore || []) await coll.put(item);
  for (const item of undo.reopen || []) await coll.put(item);
  for (const id of undo.remove || []) await coll.remove(id);
}
