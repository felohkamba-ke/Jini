// A private file workspace inside Jini's own storage. Jini can read and write here; it cannot touch
// the rest of your device. Every write and delete can be undone.

import { clip } from './util.js';
import { runCode } from './sandbox.js';
import { searchWeb } from './websearch.js';

const PREFIX = 'file:';
const MAX_FILE = 200_000;
const MAX_FILES = 500;
const str = (d) => ({ type: 'string', description: d });

export function cleanPath(p) {
  const path = String(p || '').trim().replace(/^\/+/, '');
  if (!path || path.length > 200) throw new Error('Give a file path of up to 200 characters.');
  if (path.split('/').some((s) => s === '..' || s === '.' || s === '')) throw new Error('Paths cannot contain "..", "." or empty parts.');
  if (!/^[\p{L}\p{N}._\- /]+$/u.test(path)) throw new Error('Use letters, numbers, spaces and . _ - / in file names.');
  return path;
}

export function handsTools({ store, searchConfig = () => ({}), fetchImpl, run = runCode }) {
  return [
    {
      name: 'file_write',
      description: 'Create or replace a text file in the Jini workspace.',
      risk: 'write',
      parameters: { type: 'object', properties: { path: str('For example notes/plan.md'), content: str('The full file text.') }, required: ['path', 'content'] },
      async run({ path, content }) {
        const p = cleanPath(path);
        if (content.length > MAX_FILE) throw new Error(`Files can be up to ${MAX_FILE} characters.`);
        const key = PREFIX + p;
        const old = await store.get(key);
        if (old === undefined && (await store.keys(PREFIX)).length >= MAX_FILES) throw new Error(`The workspace is full (${MAX_FILES} files).`);
        await store.set(key, { path: p, content, updated: new Date().toISOString() });
        return {
          result: { path: p, chars: content.length, replaced: old !== undefined },
          undo: old === undefined ? { op: 'kv-delete', key } : { op: 'kv-set', key, value: old },
        };
      },
    },
    {
      name: 'file_read',
      description: 'Read a text file from the Jini workspace.',
      risk: 'read',
      parameters: { type: 'object', properties: { path: str('The file path.') }, required: ['path'] },
      async run({ path }) {
        const f = await store.get(PREFIX + cleanPath(path));
        if (!f) throw new Error(`No file at ${path}.`);
        return { result: { path: f.path, content: clip(f.content, 12000), truncated: f.content.length > 12000 } };
      },
    },
    {
      name: 'file_list',
      description: 'List files in the Jini workspace, optionally under a folder.',
      risk: 'read',
      parameters: { type: 'object', properties: { folder: str('Folder prefix, like notes/') } },
      async run({ folder = '' }) {
        const keys = await store.keys(PREFIX + folder.replace(/^\/+/, ''));
        const files = await Promise.all(keys.map((k) => store.get(k)));
        return { result: files.filter(Boolean).map((f) => ({ path: f.path, chars: f.content.length, updated: f.updated })) };
      },
    },
    {
      name: 'file_delete',
      description: 'Delete a file from the Jini workspace.',
      risk: 'write',
      parameters: { type: 'object', properties: { path: str('The file path.') }, required: ['path'] },
      async run({ path }) {
        const key = PREFIX + cleanPath(path);
        const old = await store.get(key);
        if (!old) throw new Error(`No file at ${path}.`);
        await store.delete(key);
        return { result: { path: old.path }, undo: { op: 'kv-set', key, value: old } };
      },
    },
    {
      name: 'run_code',
      description: 'Run a short piece of JavaScript (maths, data shaping). Returns the last value and anything logged. No network, no files, 3 second limit, no async code.',
      risk: 'write',
      parameters: { type: 'object', properties: { code: str('JavaScript. The value of the last expression is returned.') }, required: ['code'] },
      async run({ code }) {
        const r = await run(code);
        return { result: { output: r.output, logs: r.logs } };
      },
    },
    {
      name: 'web_search',
      description: 'Search the web (Wikipedia by default, or the owner\'s SearXNG). Leaves this device, so the owner must approve each time.',
      risk: 'external',
      parameters: { type: 'object', properties: { query: str('What to search for.') }, required: ['query'] },
      async run({ query }) {
        const hits = await searchWeb({ ...searchConfig(), query, fetchImpl });
        return { result: { query, hits } };
      },
    },
  ];
}
