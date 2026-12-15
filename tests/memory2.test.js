import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore, Collection } from '../src/store.js';
import { Facts } from '../src/facts.js';
import { Entities } from '../src/entities.js';
import { CoreMemory, MAX_CHARS } from '../src/coremem.js';
import { dailyReview, applyProposal, undoProposal } from '../src/consolidate.js';
import { buildContext, universalSearch } from '../src/context.js';
import { memoryV2Tools, applyMemoryUndo } from '../src/memory-tools.js';
import { Lessons } from '../src/care/lessons.js';
import { Journal } from '../src/journal.js';
import { uid } from '../src/util.js';

let clock = new Date('2026-12-15T09:00:00Z');
const now = () => clock;
const setup = () => {
  const store = new MemoryStore();
  const c = (n) => new Collection(store, n, () => uid(n[0]));
  return { store, memory: c('memory'), notes: c('notes'), tasks: c('tasks'), facts: new Facts(store, now), entities: new Entities(store), coremem: new CoreMemory(store), journal: new Journal(store) };
};

test('facts: changes keep history and answer "as of"', async () => {
  const { facts } = setup();
  await facts.assert({ entity: 'me', attribute: 'college', value: 'Alpha', validFrom: '2025-01-01T00:00:00Z' });
  const r = await facts.assert({ entity: 'Me', attribute: 'College', value: 'Beta', validFrom: '2026-06-01T00:00:00Z' });
  assert.ok(r.changed); assert.equal(r.closed.value, 'Alpha');
  assert.equal((await facts.asOf('2025-12-01', 'me'))[0].value, 'Alpha');
  assert.equal((await facts.asOf('2026-12-01', 'me'))[0].value, 'Beta');
  assert.equal((await facts.asOf('2024-01-01', 'me')).length, 0);
  assert.equal((await facts.history('me', 'college')).length, 2);
  assert.equal((await facts.assert({ entity: 'me', attribute: 'college', value: 'beta' })).changed, false);
  await assert.rejects(facts.assert({ entity: 'me', attribute: 'x' }));
});

test('facts: a guess never replaces what the owner said until confirmed', async () => {
  const { facts } = setup();
  await facts.assert({ entity: 'me', attribute: 'city', value: 'Mombasa' });
  const g = await facts.assert({ entity: 'me', attribute: 'city', value: 'Nairobi', source: 'inferred' });
  assert.ok(g.proposed);
  assert.equal((await facts.open('me', 'city'))[0].value, 'Mombasa');
  assert.equal((await facts.contradictions()).length, 1);
  await facts.promote(g.fact.id);
  assert.equal((await facts.open('me', 'city'))[0].value, 'Nairobi');
  await assert.rejects(facts.promote(g.fact.id));
  const r = (await facts.history('me', 'city'));
  assert.equal(r.length, 2);
  await facts.retract(r[1].id);
  assert.equal((await facts.open('me', 'city')).length, 0);
});

test('entities: aliases, typo tolerance, merge and undo, links', async () => {
  const { entities } = setup();
  const mum = await entities.add({ name: 'Mum', kind: 'person', aliases: ['Mama', 'Mom'] });
  assert.equal((await entities.resolve('mama')).id, mum.id);
  assert.equal((await entities.resolve('Mumm')).id, mum.id);
  assert.equal(await entities.resolve('Zebra', { exact: true }), null);
  const again = await entities.add({ name: 'mama', aliases: ['Mummy'] });
  assert.equal(again.id, mum.id); assert.ok(again.aliases.includes('Mummy'));
  const w = await entities.add({ name: 'Wanjiku', kind: 'person' });
  const r = await entities.merge(mum.id, w.id);
  assert.ok(r.merged.aliases.includes('Wanjiku'));
  assert.equal((await entities.all()).length, 1);
  await entities.undoMerge(r.undo);
  assert.equal((await entities.all()).length, 2);
  await assert.rejects(entities.merge(mum.id, mum.id));
  await entities.link(mum.id, 'mother-of', w.id);
  assert.equal((await entities.resolve('Mum')).links[0].rel, 'mother-of');
  await assert.rejects(entities.add({ name: ' ' }));
});

test('core memory: bounded, secret-refusing, restorable', async () => {
  const { coremem } = setup();
  const r = await coremem.set('preferences', 'Simple plain language');
  assert.equal((await coremem.get()).preferences, 'Simple plain language');
  assert.ok((await coremem.render()).includes('How I like things'));
  await assert.rejects(coremem.set('about-me', 'my key is sk-abcdefghijklmnopqrstuvwx'), /password or key/);
  await assert.rejects(coremem.set('about-me', 'x'.repeat(MAX_CHARS + 1)), /limited/);
  await assert.rejects(coremem.set('nonsense', 'a'));
  await coremem.restore(r.before);
  assert.deepEqual(await coremem.get(), {});
});

test('consolidation proposes, applies and undoes; never auto-deletes', async () => {
  const { memory, facts } = setup();
  await memory.add({ text: 'I like chai', created: '2026-01-01T00:00:00Z' });
  await memory.add({ text: 'i like chai!', created: '2026-01-02T00:00:00Z' });
  await memory.add({ text: 'Meeting tomorrow at 3', created: '2026-11-01T00:00:00Z' });
  await memory.add({ text: 'my college is Alpha', created: '2026-12-01T00:00:00Z' });
  const p = await dailyReview({ memory, facts, now });
  assert.equal((await memory.all()).length, 4);
  const kinds = p.map((x) => x.kind).sort();
  assert.deepEqual(kinds, ['expire-stale', 'merge-duplicates', 'promote-fact']);
  const dup = p.find((x) => x.kind === 'merge-duplicates');
  const r = await applyProposal(dup, { memory, facts });
  assert.equal((await memory.all()).length, 3);
  await undoProposal(r.undo, { memory, facts });
  assert.equal((await memory.all()).length, 4);
  const pr = await applyProposal(p.find((x) => x.kind === 'promote-fact'), { memory, facts });
  assert.equal((await facts.open('me', 'college'))[0].value, 'Alpha');
  await undoProposal(pr.undo, { memory, facts });
  assert.equal((await facts.open('me', 'college')).length, 0);
});

test('context: budget respected, relevant only, cites ids, hides expired', async () => {
  const s = setup();
  await s.coremem.set('preferences', 'Simple plain language');
  const mum = await s.entities.add({ name: 'Mum', aliases: ['Mama'] });
  await s.facts.assert({ entity: 'Mum', attribute: 'birthday', value: '3 May' });
  await s.memory.add({ text: 'Mum likes mandazi on Sundays' });
  await s.memory.add({ text: 'Old fact about mandazi', expires: '2020-01-01T00:00:00Z' });
  await s.memory.add({ text: 'The car needs an oil change' });
  await s.tasks.add({ title: 'Call Mama', status: 'open' });
  const lessons = new Lessons(s.store, now); await lessons.add('Answer about family in short sentences');
  const c = await buildContext({ query: 'what does Mama like on Sunday? family', ...s, lessons, now });
  assert.ok(c.text.includes('Simple plain language')); assert.ok(c.text.includes('birthday = 3 May'));
  assert.ok(c.text.includes('mandazi')); assert.ok(!c.text.includes('Old fact')); assert.ok(!c.text.includes('oil change'));
  assert.ok(c.used.includes(mum.id)); assert.ok(c.text.includes('Lesson:'));
  const tiny = await buildContext({ query: 'mandazi Mama', ...s, budgetChars: 120, now });
  assert.ok(tiny.text.length <= 400); assert.ok(tiny.budgetLeft >= 0);
});

test('universal search crosses sources and forgives typos', async () => {
  const s = setup();
  await s.memory.add({ text: 'Brake pads were replaced in March' });
  await s.notes.add({ title: 'Brake system notes', body: 'hydraulic circuit' });
  await s.tasks.add({ title: 'Buy brake fluid', status: 'open' });
  await s.facts.assert({ entity: 'car', attribute: 'brake pads', value: 'ceramic' });
  await s.store.set('file:plan.md', 'Study brake torque calculations');
  await s.journal.append('user.msg', { text: 'how do brakes work?' }, 'owner');
  const hits = await universalSearch({ ...s }, 'brakse');
  const sources = new Set(hits.map((h) => h.source));
  for (const x of ['memory', 'note', 'task', 'fact', 'file', 'chat']) assert.ok(sources.has(x), x);
});

test('memory tools: right risk levels, work end to end, undo handlers', async () => {
  const s = setup();
  const tools = Object.fromEntries(memoryV2Tools({ ...s }).map((t) => [t.name, t]));
  assert.equal(tools.fact_history.risk, 'read'); assert.equal(tools.fact_assert.risk, 'write'); assert.equal(tools.search_everything.risk, 'read');
  const a = await tools.fact_assert.run({ entity: 'me', attribute: 'phone', value: 'A' });
  const b = await tools.fact_assert.run({ entity: 'me', attribute: 'phone', value: 'B' });
  assert.equal((await tools.fact_history.run({ entity: 'me', attribute: 'phone' })).result.length, 2);
  assert.equal((await tools.fact_history.run({ entity: 'me', as_of: '2000-01-01' })).result.length, 0);
  await applyMemoryUndo(b.undo, s);
  assert.equal((await s.facts.open('me', 'phone'))[0].value, 'A');
  const al = await tools.entity_alias.run({ name: 'Mum', alias: 'Mama', kind: 'person' });
  await applyMemoryUndo(al.undo, s);
  assert.equal((await s.entities.all()).length, 0);
  const cm = await tools.core_memory_set.run({ section: 'about-me', text: 'Student' });
  assert.equal(cm.undo.op, 'kv-set');
  await assert.rejects(tools.apply_review.run({ id: 'nope' }), /daily_review/);
  await s.memory.add({ text: 'dup' }); await s.memory.add({ text: 'dup' });
  const rev = await tools.daily_review.run({});
  const ap = await tools.apply_review.run({ id: rev.result[0].id });
  await applyMemoryUndo(ap.undo, s);
  assert.equal((await s.memory.all()).length, 2);
  assert.equal(await applyMemoryUndo({ op: 'unknown' }, s), false);
});
