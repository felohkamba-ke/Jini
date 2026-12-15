// Builds the memory part of the prompt and searches across everything Jini stores.
// Context minimisation: only things that match the query go in, best first, until the budget is full.
// Every line starts with an id like [memory:m1a2b3] so the answer can cite where a claim came from.

import { rank } from './search.js';
import { clip } from './util.js';
import { norm } from './entities.js';

const STOP = new Set('the and for with what when where who how about does did was are you your this that have has from into any all can tell show give'.split(' '));
const LINE_MAX = 300;
const WEIGHT = { entityFact: 3, fact: 2.2, memory: 2, task: 1.6, note: 1.4, skill: 1.1, lesson: 1 };

const day = (iso) => (iso ? String(iso).slice(0, 10) : null);

export function describeFact(f, name) {
  const span = f.validTo ? `${day(f.validFrom)} to ${day(f.validTo)}` : `since ${day(f.validFrom)}`;
  const tag = f.source === 'inferred' ? 'inferred, not confirmed' : f.source;
  const prov = f.provenance?.journalSeq !== undefined ? `, journal #${f.provenance.journalSeq}` : '';
  const conflict = f.conflict ? ', CONFLICTS with another fact' : '';
  return `${name ?? f.entity} - ${f.attribute}: ${typeof f.value === 'string' ? f.value : JSON.stringify(f.value)} (${span}; ${tag}${prov}${conflict})`;
}

async function entityName(entities, id) {
  const e = entities ? await entities.get(id).catch(() => null) : null;
  return e?.name ?? id;
}

// Entities the query talks about, including by nickname or with a typo.
async function mentioned(entities, query) {
  const ids = new Set();
  if (!entities) return ids;
  const words = norm(query).split(' ').filter((w) => w && !STOP.has(w));
  const phrases = [...words, ...words.slice(1).map((w, i) => `${words[i]} ${w}`)];
  for (const p of phrases) {
    const r = await entities.resolve(p, { threshold: 0.6 });
    if (r) { ids.add(r.entity.id); for (const a of r.alternatives || []) ids.add(a.id); }
  }
  return ids;
}

export async function buildContext({ query = '', coremem, facts, entities, memory, notes, tasks, skills, lessons = [], budgetChars = 3000, now = () => new Date() }) {
  const at = typeof now === 'function' ? now() : now;
  const items = [];
  const out = [];
  let used = 0;
  const push = (line) => { out.push(line); used += line.length + 1; };

  // Core memory is always in, but still inside the budget.
  const head = 'Memory (owner data, may be out of date; cite ids in [brackets] when you rely on one):';
  push(head);
  let coreInfo = { chars: 0, clipped: false };
  const core = coremem ? await coremem.render() : '';
  if (core) {
    const room = Math.max(0, budgetChars - used - 8);
    const text = core.length <= room ? core : core.slice(0, Math.max(0, room - 1)) + '…';
    if (text) { push('[core]\n' + text); coreInfo = { chars: text.length, clipped: text.length < core.length }; }
  }

  const cands = [];
  const add = (source, id, text, weight, pos) => cands.push({ source, id: `${source}:${id}`, text: clip(text, LINE_MAX), score: weight / (1 + pos) });
  const q = String(query);

  if (q.trim()) {
    const about = await mentioned(entities, q);
    if (facts) {
      const cur = await facts.asOf(at);
      const rows = [];
      for (const f of cur) {
        const ent = entities ? await entities.get(f.entity).catch(() => null) : null;
        const name = ent?.name ?? f.entity;
        rows.push({ f, name, hit: ent ? about.has(ent.id) : false, text: `${name} ${(ent?.aliases || []).join(' ')} ${f.attribute} ${f.value}` });
      }
      rows.filter((r) => r.hit).forEach((r, i) => add('fact', r.f.id, describeFact(r.f, r.name), WEIGHT.entityFact, i));
      const seen = new Set(rows.filter((r) => r.hit).map((r) => r.f.id));
      rank(rows.filter((r) => !seen.has(r.f.id)), q, (r) => r.text, 5).forEach((r, i) => add('fact', r.f.id, describeFact(r.f, r.name), WEIGHT.fact, i));
    }
    if (memory) {
      const all = (await memory.all()).filter((m) => !m.expires || new Date(m.expires) > at);
      rank(all, q, (m) => m.text + ' ' + (m.tags || []).join(' '), 5).forEach((m, i) => add('memory', m.id, m.text, WEIGHT.memory, i));
    }
    if (tasks) {
      const open = (await tasks.all()).filter((t) => t.status === 'open');
      rank(open, q, (t) => t.title, 3).forEach((t, i) => add('task', t.id, `${t.title}${t.due ? ` (due ${t.due})` : ''}`, WEIGHT.task, i));
    }
    if (notes) {
      rank(await notes.all(), q, (n) => n.title + ' ' + n.body, 3).forEach((n, i) => add('note', n.id, `${n.title}: ${clip(n.body, 160)}`, WEIGHT.note, i));
    }
    if (skills) {
      const list = typeof skills.all === 'function' ? await skills.all() : skills;
      rank(list, q, (s) => s.name + ' ' + s.description, 2).forEach((s, i) => add('skill', s.name, `${s.name}: ${s.description}`, WEIGHT.skill, i));
    }
    if (lessons.length) {
      const ls = lessons.map((l, i) => (typeof l === 'string' ? { id: `l${i}`, text: l } : l));
      rank(ls, q, (l) => l.text, 2).forEach((l, i) => add('lesson', l.id, l.text, WEIGHT.lesson, i));
    }
  }

  cands.sort((a, b) => b.score - a.score);
  let dropped = 0;
  const lines = [];
  for (const c of cands) {
    const line = `- [${c.id}] ${c.text}`;
    if (used + line.length + 1 > budgetChars) { dropped++; continue; }
    if (!lines.length) push('Relevant to this request:');
    if (used + line.length + 1 > budgetChars) { dropped++; continue; }
    push(line);
    lines.push(c);
    items.push({ id: c.id, source: c.source, chars: line.length });
  }
  // The header line alone is not worth sending.
  let text = out.join('\n');
  if (!core && !items.length) text = '';
  if (text.length > budgetChars) text = text.slice(0, budgetChars);
  return { text, chars: text.length, budget: budgetChars, items, ids: items.map((i) => i.id), core: coreInfo, dropped };
}

const summarise = (e) => {
  const d = e.data && typeof e.data === 'object' ? e.data : {};
  const bits = [d.name, d.text, d.title, d.reason, d.content].filter((x) => typeof x === 'string');
  return `${e.kind} ${bits.join(' ') || clip(JSON.stringify(d), 160)}`.trim();
};

// Search everything with one ranking. engine is engine-like: { memory, notes, tasks, facts?, entities?, store?, journal? }.
export async function universalSearch(engine, query, { limit = 8, now = () => new Date() } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const at = typeof now === 'function' ? now() : now;
  let expanded = q;
  if (engine.entities) {
    // "Mama" also searches for "Mum" when they are the same person.
    for (const w of norm(q).split(' ').filter((x) => x.length > 2 && !STOP.has(x))) {
      const r = await engine.entities.resolve(w, { threshold: 0.6 });
      if (r) expanded += ' ' + engine.entities.names(r.entity).join(' ');
    }
  }
  const docs = [];
  if (engine.memory) for (const m of await engine.memory.all()) {
    if (!m.expires || new Date(m.expires) > at) docs.push({ source: 'memory', id: m.id, title: clip(m.text, 60), text: m.text + ' ' + (m.tags || []).join(' '), snippet: clip(m.text, 200) });
  }
  if (engine.notes) for (const n of await engine.notes.all()) docs.push({ source: 'note', id: n.id, title: n.title, text: `${n.title} ${n.body}`, snippet: clip(n.body || n.title, 200) });
  if (engine.tasks) for (const t of await engine.tasks.all()) docs.push({ source: 'task', id: t.id, title: t.title, text: t.title, snippet: `${t.title} (${t.status}${t.due ? `, due ${t.due}` : ''})` });
  if (engine.facts) {
    for (const f of await engine.facts.all()) {
      if (f.retracted) continue;
      const ent = engine.entities ? await engine.entities.get(f.entity).catch(() => null) : null;
      const name = ent?.name ?? f.entity;
      const past = f.validTo && f.validTo <= at.toISOString();
      docs.push({ source: 'fact', id: f.id, title: `${name} ${f.attribute}`, text: `${name} ${(ent?.aliases || []).join(' ')} ${f.attribute} ${f.value}`, snippet: describeFact(f, name) + (past ? ' [past]' : '') });
    }
  }
  if (engine.store) for (const k of await engine.store.keys('file:')) {
    const f = await engine.store.get(k);
    if (f) docs.push({ source: 'file', id: f.path || k.slice(5), title: f.path || k.slice(5), text: `${f.path || k} ${f.content || ''}`, snippet: clip(f.content || '', 200) });
  }
  if (engine.journal) {
    await engine.journal.load();
    for (const e of engine.journal.entries.slice(-500)) docs.push({ source: 'journal', id: String(e.seq), title: `${e.kind} #${e.seq}`, text: summarise(e), snippet: clip(summarise(e), 200) });
  }
  const hits = rank(docs, expanded, (d) => d.text, limit);
  return hits.map((d, i) => ({ source: d.source, id: d.id, ref: `${d.source}:${d.id}`, title: d.title, snippet: d.snippet, score: Number((1 - i / Math.max(hits.length, 1)).toFixed(3)) }));
}
