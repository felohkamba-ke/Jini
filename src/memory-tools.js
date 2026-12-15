// Tools for Memory v2. Same shape as src/tools.js: { name, description, risk, parameters, run } -> { result, undo }.
// Undo is a single existing op when one change was made, or { op: 'batch', ops } when several were.
// Use applyUndo(undo, toolbox) to undo either kind (it hands each op to toolbox.applyUndo).

import { clip } from './util.js';
import { kvRestore } from './facts.js';
import { dailyReview, applyProposal } from './consolidate.js';
import { universalSearch } from './context.js';
import { SECTIONS } from './coremem.js';

const str = (description) => ({ type: 'string', description });

export async function applyUndo(undo, toolbox) {
  if (undo?.op === 'batch') {
    for (const op of [...undo.ops].reverse()) await toolbox.applyUndo(op);
    return;
  }
  return toolbox.applyUndo(undo);
}

const batch = (...ops) => {
  const list = ops.flat().filter(Boolean).flatMap((o) => (o.op === 'batch' ? o.ops : [o]));
  return !list.length ? null : list.length === 1 ? list[0] : { op: 'batch', ops: list };
};

export function memoryV2Tools({ facts, entities, coremem, memory, notes, tasks, store, journal = null, now = () => new Date() }) {
  const engine = { facts, entities, memory, notes, tasks, store, journal };
  return [
    {
      name: 'fact_assert',
      description: 'Record that something is true from a date (for example "Mum lives in Nairobi"). The old value is closed, not deleted. Use source "inferred" unless the owner said it directly; inferred facts are shown as unconfirmed.',
      risk: 'write',
      parameters: {
        type: 'object',
        properties: {
          entity: str('Who or what it is about, by name.'),
          attribute: str('For example "lives in" or "phone".'),
          value: str('The value.'),
          source: { type: 'string', enum: ['owner', 'import', 'inferred'], description: 'Defaults to inferred.' },
          valid_from: str('When it became true (ISO date). Defaults to now.'),
          confidence: { type: 'number', description: '0 to 1.' },
          note: str('Why you believe it.'),
          journal_seq: { type: 'number', description: 'Journal entry this came from.' },
        },
        required: ['entity', 'attribute', 'value'],
      },
      async run({ entity, attribute, value, source = 'inferred', valid_from, confidence, note, journal_seq }) {
        const ops = [];
        let ent = null;
        let r = await entities.resolve(entity);
        if (r?.ambiguous) throw new Error(`"${entity}" could mean ${[r.entity, ...r.alternatives].map((e) => e.name).join(' or ')}. Which one?`);
        if (r) ent = r.entity;
        else {
          const made = await entities.add({ name: entity });
          ent = made.entity;
          ops.push(made.undo);
        }
        const provenance = { ...(note ? { note: clip(note, 300) } : {}), ...(Number.isFinite(journal_seq) ? { journalSeq: journal_seq } : {}) };
        const out = await facts.assert({ entity: ent.id, attribute, value: clip(value, 500), validFrom: valid_from, source, confidence, provenance });
        ops.push(out.undo);
        return {
          result: {
            id: out.fact.id, entity: ent.name, attribute: out.fact.attribute, value: out.fact.value, validFrom: out.fact.validFrom,
            source: out.fact.source, label: out.fact.source === 'inferred' ? 'inferred - not confirmed by the owner' : out.fact.source,
            closed: out.closed.map((c) => ({ id: c.id, value: c.value, validTo: c.validTo })), reaffirmed: out.reaffirmed,
          },
          undo: batch(ops),
        };
      },
    },
    {
      name: 'fact_history',
      description: 'Show how a fact changed over time, oldest first.',
      risk: 'read',
      parameters: { type: 'object', properties: { entity: str('Name.'), attribute: str('Attribute.'), as_of: str('Optional ISO date: show only what was true then.') }, required: ['entity'] },
      async run({ entity, attribute, as_of }) {
        const r = await entities.resolve(entity);
        if (!r) throw new Error(`I do not know "${entity}".`);
        if (!attribute) {
          const rows = await facts.asOf(as_of || now(), { entity: r.entity.id });
          return { result: { entity: r.entity.name, as_of: as_of || now().toISOString(), facts: rows.map((f) => ({ id: f.id, attribute: f.attribute, value: f.value, since: f.validFrom, label: f.label, ...(f.conflict ? { conflict: true } : {}) })) } };
        }
        const h = await facts.history(r.entity.id, attribute);
        return { result: { entity: r.entity.name, attribute, history: h.map((f) => ({ id: f.id, value: f.value, from: f.validFrom, to: f.validTo, label: f.label })) } };
      },
    },
    {
      name: 'entity_alias',
      description: 'Add another name for a person, place or thing ("Mama" for Mum).',
      risk: 'write',
      parameters: { type: 'object', properties: { entity: str('Existing name.'), alias: str('The new name.') }, required: ['entity', 'alias'] },
      async run({ entity, alias }) {
        const r = await entities.resolve(entity);
        const ent = r?.entity || (await entities.add({ name: entity })).entity;
        const created = !r;
        const out = await entities.addAlias(ent.id, alias);
        return {
          result: { id: ent.id, name: out.entity.name, aliases: out.entity.aliases, createdEntity: created },
          undo: batch(created ? { op: 'kv-delete', key: entities.coll.key(ent.id) } : null, out.undo),
        };
      },
    },
    {
      name: 'entity_merge',
      description: 'Say two names are the same thing. The second is folded into the first. Can be undone.',
      risk: 'write',
      parameters: { type: 'object', properties: { keep: str('Name to keep.'), absorb: str('Name to fold in.') }, required: ['keep', 'absorb'] },
      async run({ keep, absorb }) {
        const out = await entities.merge(keep, absorb);
        return { result: { id: out.entity.id, name: out.entity.name, aliases: out.entity.aliases, absorbed: out.absorbed.name }, undo: out.undo };
      },
    },
    {
      name: 'core_memory_get',
      description: 'Read the always-on core memory (about-me, preferences, standing-instructions).',
      risk: 'read',
      parameters: { type: 'object', properties: { section: { type: 'string', enum: SECTIONS } } },
      async run({ section }) {
        const g = await coremem.get();
        return { result: { ...(section ? { [section]: g.sections[section] } : g.sections), ...(await coremem.stats()) } };
      },
    },
    {
      name: 'core_memory_set',
      description: 'Change one section of core memory. Limited in size. Refuses passwords, keys and other secrets.',
      risk: 'write',
      parameters: {
        type: 'object',
        properties: { section: { type: 'string', enum: SECTIONS }, text: str('New text.'), mode: { type: 'string', enum: ['replace', 'append'] } },
        required: ['section', 'text'],
      },
      async run({ section, text, mode = 'replace' }) {
        const out = await coremem.set(section, text, { mode });
        return { result: { section, text: out.after, chars: out.chars, max: out.max, was: out.before }, undo: out.undo };
      },
    },
    {
      name: 'daily_review',
      description: 'Look over memories, notes and facts and list suggested tidy-ups. Changes nothing.',
      risk: 'read',
      parameters: { type: 'object', properties: {} },
      async run() {
        const proposals = await dailyReview({ memory, facts, notes, now });
        return { result: { count: proposals.length, proposals: proposals.map(({ id, kind, summary, why }) => ({ id, kind, summary, why })) } };
      },
    },
    {
      name: 'apply_proposal',
      description: 'Carry out one suggestion from daily_review, by its id. Nothing is deleted for good; it can be undone.',
      risk: 'write',
      parameters: { type: 'object', properties: { id: str('Proposal id from daily_review.') }, required: ['id'] },
      async run({ id }) {
        const proposal = (await dailyReview({ memory, facts, notes, now })).find((p) => p.id === id);
        if (!proposal) throw new Error('That suggestion no longer applies. Run daily_review again.');
        const out = await applyProposal({ proposal, memory, facts, now });
        return { result: { id, summary: out.summary }, undo: out.undo };
      },
    },
    {
      name: 'search_everything',
      description: 'Search memories, notes, tasks, facts, files and the activity log at once. Forgives typos and nicknames.',
      risk: 'read',
      parameters: { type: 'object', properties: { query: str('What to look for.'), limit: { type: 'number' } }, required: ['query'] },
      async run({ query, limit = 8 }) {
        const hits = await universalSearch(engine, query, { limit: Math.min(Math.max(1, limit), 25), now });
        return { result: hits };
      },
    },
  ];
}
