// Tools for the new memory. Same shape as every other tool: name, risk, parameters, run -> { result, undo }.

import { dailyReview, applyProposal, undoProposal } from './consolidate.js';
import { universalSearch } from './context.js';

const str = (description) => ({ type: 'string', description });

export function memoryV2Tools({ facts, entities, coremem, memory, notes, tasks, store, journal = null, now = () => new Date() }) {
  const proposals = new Map(); // proposals from the latest review, by id
  return [
    { name: 'fact_assert', description: 'Record a fact that can change over time (e.g. my college is X). Old values keep their history.', risk: 'write',
      parameters: { type: 'object', properties: { entity: str('Who or what, e.g. "me" or "Mum".'), attribute: str('e.g. "college"'), value: str('The value.'), valid_from: str('ISO date it became true (optional).') }, required: ['entity', 'attribute', 'value'] },
      async run({ entity, attribute, value, valid_from }) {
        const r = await facts.assert({ entity, attribute, value, validFrom: valid_from, source: 'owner' });
        return { result: { id: r.fact.id, changed: r.changed }, undo: r.changed ? { op: 'fact-undo', remove: r.fact.id, reopen: r.closed || null } : null };
      } },
    { name: 'fact_history', description: 'Show how a fact changed over time.', risk: 'read',
      parameters: { type: 'object', properties: { entity: str('Who or what.'), attribute: str('Which attribute.'), as_of: str('Optional ISO date: what was true then?') }, required: ['entity'] },
      async run({ entity, attribute, as_of }) {
        if (as_of) return { result: await facts.asOf(as_of, entity) };
        return { result: attribute ? await facts.history(entity, attribute) : (await facts.all()).filter((f) => f.entity.toLowerCase() === entity.toLowerCase()) };
      } },
    { name: 'entity_alias', description: 'Say that two names are the same person or thing, or add another name for one.', risk: 'write',
      parameters: { type: 'object', properties: { name: str('The main name.'), alias: str('Another name for it.'), kind: str('person, place or thing') }, required: ['name', 'alias'] },
      async run({ name, alias, kind }) {
        const before = await entities.resolve(name, { exact: true });
        const e = await entities.add({ name, kind, aliases: [alias] });
        return { result: e, undo: before ? { op: 'restore-entity', item: before } : { op: 'remove-entity', id: e.id } };
      } },
    { name: 'entity_merge', description: 'Join two entries that are really the same person or thing.', risk: 'write',
      parameters: { type: 'object', properties: { keep: str('Name to keep.'), drop: str('Name to merge in.') }, required: ['keep', 'drop'] },
      async run({ keep, drop }) {
        const a = await entities.resolve(keep), b = await entities.resolve(drop);
        if (!a || !b) throw new Error('Could not find both names.');
        const r = await entities.merge(a.id, b.id);
        return { result: { kept: r.merged.name, aliases: r.merged.aliases }, undo: { op: 'unmerge-entities', ...r.undo } };
      } },
    { name: 'core_memory_get', description: 'Read the always-on core memory.', risk: 'read', parameters: { type: 'object', properties: {} },
      async run() { return { result: await coremem.get() }; } },
    { name: 'core_memory_set', description: 'Set a section of core memory (about-me, preferences, standing-instructions). Limited to 2000 characters in total.', risk: 'write',
      parameters: { type: 'object', properties: { section: str('about-me, preferences or standing-instructions'), text: str('New text for the section.') }, required: ['section', 'text'] },
      async run({ section, text }) { const r = await coremem.set(section, text); return { result: r.after, undo: { op: 'kv-set', key: 'coremem', value: r.before } }; } },
    { name: 'daily_review', description: 'Look over memory and suggest tidy-ups. Nothing changes until you accept one.', risk: 'read', parameters: { type: 'object', properties: {} },
      async run() { const p = await dailyReview({ memory, facts, now }); proposals.clear(); p.forEach((x) => proposals.set(x.id, x)); return { result: p.map((x) => ({ id: x.id, text: x.text })) }; } },
    { name: 'apply_review', description: 'Accept one tidy-up suggestion from the daily review by its id.', risk: 'write',
      parameters: { type: 'object', properties: { id: str('Suggestion id.') }, required: ['id'] },
      async run({ id }) { const p = proposals.get(id); if (!p) throw new Error('Run daily_review first, then use one of its ids.'); const r = await applyProposal(p, { memory, facts }); proposals.delete(id); return { result: r.summary, undo: { op: 'review-undo', undo: r.undo } }; } },
    { name: 'search_everything', description: 'Search memory, notes, tasks, facts, people, files and past chats at once.', risk: 'read',
      parameters: { type: 'object', properties: { query: str('What to look for.') }, required: ['query'] },
      async run({ query }) { return { result: await universalSearch({ store, memory, notes, tasks, facts, entities, journal }, query) }; } },
  ];
}

// Undo handler for the ops above. Wire it into Toolbox.applyUndo through `extraUndo`.
export async function applyMemoryUndo(undo, { facts, entities, memory, coremem }) {
  switch (undo.op) {
    case 'fact-undo': await facts.coll.remove(undo.remove); if (undo.reopen) await facts.coll.put(undo.reopen); return true;
    case 'restore-entity': await entities.coll.put(undo.item); return true;
    case 'remove-entity': await entities.coll.remove(undo.id); return true;
    case 'unmerge-entities': await entities.undoMerge(undo); return true;
    case 'review-undo': await undoProposal(undo.undo, { memory, facts }); return true;
    default: return false;
  }
}
