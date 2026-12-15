// The tools Jini can use. Each tool declares its risk so the gate can decide.
// A tool's run() returns { result, undo? }. If undo is present the Log shows an Undo button.

import { clip } from './util.js';
import { calc } from './calc.js';
import { rank } from './search.js';

const str = (description) => ({ type: 'string', description });

export function validateArgs(schema, args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return 'Arguments must be an object.';
  }
  for (const key of schema.required || []) {
    if (args[key] === undefined || args[key] === '') return `Missing "${key}".`;
  }
  for (const [key, spec] of Object.entries(schema.properties || {})) {
    const v = args[key];
    if (v === undefined) continue;
    if (spec.type === 'string' && typeof v !== 'string') return `"${key}" must be text.`;
    if (spec.type === 'number' && typeof v !== 'number') return `"${key}" must be a number.`;
    if (spec.type === 'array' && !Array.isArray(v)) return `"${key}" must be a list.`;
    if (spec.enum && !spec.enum.includes(v)) return `"${key}" must be one of: ${spec.enum.join(', ')}.`;
  }
  return null;
}

const PRIVATE_HOST =
  /^(localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:)/i;

export function checkFetchUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('That is not a valid web address.');
  }
  if (u.protocol !== 'https:') throw new Error('Only https:// addresses are allowed.');
  if (PRIVATE_HOST.test(u.hostname)) throw new Error('Addresses on your own network are blocked.');
  return u;
}

export class Toolbox {
  constructor(tools, collections, store = null) {
    this.tools = new Map(tools.map((t) => [t.name, t]));
    this.collections = collections;
    this.store = store;
    this.undoHandlers = [];
  }

  add(tools) {
    for (const t of tools) if (!this.tools.has(t.name) || this.tools.get(t.name).source) this.tools.set(t.name, t);
  }

  removeSource(source) {
    for (const [k, t] of this.tools) if (t.source === source) this.tools.delete(k);
  }

  get(name) {
    return this.tools.get(name);
  }

  list() {
    return [...this.tools.values()];
  }

  // The shape model APIs expect.
  schemas() {
    return this.list().map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));
  }

  async applyUndo(undo) {
    for (const h of this.undoHandlers) if (await h(undo)) return;
    if (undo.op === 'kv-set') return this.store.set(undo.key, undo.value);
    if (undo.op === 'kv-delete') return this.store.delete(undo.key);
    const coll = this.collections[undo.coll];
    if (!coll) throw new Error('Cannot undo: unknown collection.');
    if (undo.op === 'remove') await coll.remove(undo.id);
    else if (undo.op === 'restore') await coll.put(undo.item);
    else if (undo.op === 'update') await coll.update(undo.id, undo.patch);
    else throw new Error('Cannot undo: unknown operation.');
  }
}

export function buildTools({ memory, notes, tasks, fetchImpl, now = () => new Date(), store = null, extra = [] }) {
  const doFetch = fetchImpl || ((...a) => globalThis.fetch(...a));

  const tools = [
    {
      name: 'remember',
      description: 'Save a lasting fact about the owner or their world.',
      risk: 'write',
      parameters: {
        type: 'object',
        properties: {
          text: str('The fact, as a clear sentence.'),
          tags: { type: 'array', items: { type: 'string' } },
          expires_in_days: { type: 'number', description: 'Forget automatically after this many days (for temporary facts).' },
        },
        required: ['text'],
      },
      async run({ text, tags = [], expires_in_days }) {
        const expires = expires_in_days > 0 ? new Date(now().getTime() + expires_in_days * 86_400_000).toISOString() : null;
        const item = await memory.add({ text: clip(text, 2000), tags: tags.map(String).slice(0, 8), source: 'jini', ...(expires ? { expires } : {}) });
        return { result: { id: item.id, text: item.text, ...(expires ? { expires } : {}) }, undo: { op: 'remove', coll: 'memory', id: item.id } };
      },
    },
    {
      name: 'correct_memory',
      description: 'Fix a memory that is wrong or out of date. The old wording is kept in its history.',
      risk: 'write',
      parameters: { type: 'object', properties: { id: str('The memory id.'), text: str('The corrected fact.') }, required: ['id', 'text'] },
      async run({ id, text }) {
        const old = await memory.get(id);
        if (!old) throw new Error(`No memory with id ${id}.`);
        const history = [...(old.history || []), { text: old.text, changed: now().toISOString() }].slice(-5);
        const item = await memory.update(id, { text: clip(text, 2000), history });
        return { result: { id, text: item.text, was: old.text }, undo: { op: 'restore', coll: 'memory', item: old } };
      },
    },
    {
      name: 'recall',
      description: 'Search saved memories. An empty query returns the most recent ones.',
      risk: 'read',
      parameters: { type: 'object', properties: { query: str('What to look for.'), limit: { type: 'number' } } },
      async run({ query = '', limit = 5 }) {
        const all = (await memory.all()).filter((m) => !m.expires || new Date(m.expires) > now());
        const n = Math.min(Math.max(1, limit), 20);
        const hits = query.trim() ? rank(all, query, (m) => m.text + ' ' + (m.tags || []).join(' '), n) : all.slice(0, n);
        return { result: hits.map(({ id, text, tags, created, expires }) => ({ id, text, tags, created, ...(expires ? { expires } : {}) })) };
      },
    },
    {
      name: 'forget',
      description: 'Delete one memory by its id.',
      risk: 'write',
      parameters: { type: 'object', properties: { id: str('The memory id, like m1a2b3c.') }, required: ['id'] },
      async run({ id }) {
        const item = await memory.get(id);
        if (!item) throw new Error(`No memory with id ${id}.`);
        await memory.remove(id);
        return { result: { id, text: item.text }, undo: { op: 'restore', coll: 'memory', item } };
      },
    },
    {
      name: 'note_add',
      description: 'Save a note with a title and body.',
      risk: 'write',
      parameters: {
        type: 'object',
        properties: { title: str('Short title.'), body: str('The note text.') },
        required: ['title'],
      },
      async run({ title, body = '' }) {
        const item = await notes.add({ title: clip(title, 120), body: clip(body, 20000) });
        return { result: { id: item.id, title: item.title }, undo: { op: 'remove', coll: 'notes', id: item.id } };
      },
    },
    {
      name: 'note_search',
      description: 'Search saved notes by words in the title or body.',
      risk: 'read',
      parameters: { type: 'object', properties: { query: str('Words to look for.') }, required: ['query'] },
      async run({ query }) {
        const all = await notes.all();
        const hits = rank(all, query, (n) => n.title + ' ' + n.body, 5);
        return { result: hits.map(({ id, title, body }) => ({ id, title, preview: clip(body, 200) })) };
      },
    },
    {
      name: 'task_add',
      description: 'Add a task to the to-do list.',
      risk: 'write',
      parameters: {
        type: 'object',
        properties: { title: str('What needs doing.'), due: str('When, in plain words. Optional.') },
        required: ['title'],
      },
      async run({ title, due = '' }) {
        const item = await tasks.add({ title: clip(title, 200), due: clip(due, 60), status: 'open' });
        return { result: { id: item.id, title: item.title, due: item.due }, undo: { op: 'remove', coll: 'tasks', id: item.id } };
      },
    },
    {
      name: 'task_list',
      description: 'List tasks. status is open, done or all.',
      risk: 'read',
      parameters: { type: 'object', properties: { status: { type: 'string', enum: ['open', 'done', 'all'] } } },
      async run({ status = 'open' }) {
        const all = await tasks.all();
        const hits = all.filter((t) => status === 'all' || t.status === status);
        return { result: hits.map(({ id, title, due, status: s }) => ({ id, title, due, status: s })) };
      },
    },
    {
      name: 'task_done',
      description: 'Mark a task done, by id or by words from its title.',
      risk: 'write',
      parameters: { type: 'object', properties: { id: str('Task id.'), title: str('Words from the title.') } },
      async run({ id, title }) {
        if (!id && !title) throw new Error('Give a task id or some words from its title.');
        let item = id ? await tasks.get(id) : undefined;
        if (!item && title) {
          const open = (await tasks.all()).filter((t) => t.status === 'open');
          item = rank(open, title, (t) => t.title, 1)[0];
        }
        if (!item) throw new Error('No matching open task.');
        const done = await tasks.update(item.id, { status: 'done', completed: new Date().toISOString() });
        return {
          result: { id: done.id, title: done.title },
          undo: { op: 'update', coll: 'tasks', id: done.id, patch: { status: 'open', completed: null } },
        };
      },
    },
    {
      name: 'time_now',
      description: 'The current local date and time.',
      risk: 'read',
      parameters: { type: 'object', properties: {} },
      async run() {
        const d = now();
        const local = new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'short' }).format(d);
        return { result: { iso: d.toISOString(), local } };
      },
    },
    {
      name: 'calc',
      description: 'Do arithmetic: + - * / % ^ ( ) sqrt abs round floor ceil pi.',
      risk: 'read',
      parameters: { type: 'object', properties: { expression: str('For example (12.5 * 4) / 3.') }, required: ['expression'] },
      async run({ expression }) {
        return { result: { expression, value: calc(expression) } };
      },
    },
    {
      name: 'web_fetch',
      description: 'Read one public web page (https only). Leaves this device, so the owner must approve each time.',
      risk: 'external',
      parameters: { type: 'object', properties: { url: str('Full https:// address.') }, required: ['url'] },
      async run({ url }) {
        const u = checkFetchUrl(url);
        const res = await doFetch(u.href, { redirect: 'follow', headers: { accept: 'text/html,text/plain,application/json' } });
        const type = res.headers?.get?.('content-type') || '';
        let text = await res.text();
        if (type.includes('html')) {
          text = text
            .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        }
        return { result: { url: u.href, status: res.status, text: clip(text, 12000) } };
      },
    },
  ];

  return new Toolbox([...tools, ...extra], { memory, notes, tasks }, store);
}
