// Builds exactly the context a question needs, no more (context minimisation), with ids so Jini can cite its sources.
// Also: one search box across everything Jini knows.

import { rank } from './search.js';

const live = (m, now) => !m.expires || new Date(m.expires) > now;
const lc = (s) => String(s).toLowerCase();

export async function buildContext({ query, coremem, facts, entities, memory, notes, tasks, lessons, budgetChars = 3000, now = () => new Date() }) {
  const used = [];
  const blocks = [];
  let left = budgetChars;
  const push = (title, lines) => {
    const kept = [];
    for (const l of lines) { if (l.text.length + 2 > left) break; left -= l.text.length + 2; kept.push(l.text); if (l.id) used.push(l.id); }
    if (kept.length) blocks.push(title ? `${title}\n${kept.map((k) => '- ' + k).join('\n')}` : kept.join('\n'));
  };

  const core = coremem ? await coremem.render() : '';
  if (core && core.length < left) { blocks.push(core); left -= core.length; }

  if (entities && facts) {
    const q = lc(query);
    const hits = (await entities.all()).filter((e) => [e.name, ...(e.aliases || [])].some((n) => n.length > 1 && new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(q)));
    const lines = [];
    for (const e of hits.slice(0, 4)) {
      const open = (await facts.all()).filter((f) => !f.validTo && !f.proposed && !f.retracted && lc(f.entity) === lc(e.name));
      lines.push({ id: e.id, text: `[${e.id}] ${e.name}${e.aliases?.length ? ` (also ${e.aliases.join(', ')})` : ''}${open.length ? ': ' + open.map((f) => `${f.attribute} = ${f.value}`).join('; ') : ''}` });
    }
    push('People and things mentioned:', lines);
  }
  if (facts) {
    const open = (await facts.all()).filter((f) => !f.validTo && !f.proposed && !f.retracted);
    push('Facts:', rank(open, query, (f) => `${f.entity} ${f.attribute} ${f.value}`, 5).map((f) => ({ id: f.id, text: `[${f.id}] ${f.entity}: ${f.attribute} = ${f.value}${f.source === 'inferred' ? ' (a guess)' : ''}` })));
  }
  if (memory) push('Memories:', rank((await memory.all()).filter((m) => live(m, now())), query, (m) => m.text + ' ' + (m.tags || []).join(' '), 6).map((m) => ({ id: m.id, text: `[${m.id}] ${m.text}` })));
  if (tasks) push('Open tasks:', rank((await tasks.all()).filter((t) => t.status !== 'done'), query, (t) => t.title, 3).map((t) => ({ id: t.id, text: `[${t.id}] ${t.title}${t.due ? ' (due ' + t.due + ')' : ''}` })));
  if (notes) push('Notes:', rank(await notes.all(), query, (n) => `${n.title} ${n.body}`, 3).map((n) => ({ id: n.id, text: `[${n.id}] ${n.title}` })));
  if (lessons) push('', (await lessons.relevant(query, 3)).map((l) => ({ id: l.id, text: lessons.promptBlock([l]).split('\n').slice(-1)[0].replace(/^- /, 'Lesson: ') })));
  return { text: blocks.join('\n\n'), used, budgetLeft: left };
}

export async function universalSearch({ store, memory, notes, tasks, facts, entities, journal }, query, { perSource = 4, limit = 15 } = {}) {
  const groups = [];
  const add = (source, items, textOf, labelOf) => groups.push(rank(items, query, textOf, perSource).map((x) => ({ source, id: x.id || x.key, text: labelOf(x) })));
  if (memory) add('memory', await memory.all(), (m) => m.text, (m) => m.text);
  if (notes) add('note', await notes.all(), (n) => `${n.title} ${n.body}`, (n) => n.title);
  if (tasks) add('task', await tasks.all(), (t) => t.title, (t) => `${t.title}${t.status === 'done' ? ' (done)' : ''}`);
  if (facts) add('fact', (await facts.all()).filter((f) => !f.retracted), (f) => `${f.entity} ${f.attribute} ${f.value}`, (f) => `${f.entity}: ${f.attribute} = ${f.value}${f.validTo ? ' (was)' : ''}`);
  if (entities) add('entity', await entities.all(), (e) => [e.name, ...(e.aliases || [])].join(' '), (e) => e.name);
  if (store) {
    const files = [];
    for (const k of await store.keys('file:')) { const v = await store.get(k); files.push({ key: k.slice(5), text: typeof v === 'string' ? v : v?.content ?? '' }); }
    add('file', files, (f) => `${f.key} ${f.text}`, (f) => f.key);
  }
  if (journal) {
    const msgs = (await journal.find((e) => e.kind === 'user.msg' || e.kind === 'assistant.msg')).map((e) => ({ key: `log#${e.seq}`, text: e.data.text }));
    add('chat', msgs.slice(-500), (m) => m.text, (m) => m.text.slice(0, 120));
  }
  const out = [];
  for (let i = 0; i < perSource; i++) for (const g of groups) if (g[i]) out.push(g[i]);
  return out.slice(0, limit);
}
