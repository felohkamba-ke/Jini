import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore, Collection } from '../src/store.js';
import { Journal } from '../src/journal.js';
import { exportVault, importVault } from '../src/vault.js';
import { calc } from '../src/calc.js';
import { rank } from '../src/search.js';
import { Gate } from '../src/gate.js';
import { dueRoutines } from '../src/scheduler.js';
import { checkFetchUrl } from '../src/tools.js';

test('journal: chain verifies, and any edit is caught', async () => {
  const store = new MemoryStore();
  const j = new Journal(store);
  await j.append('a', { n: 1 });
  await j.append('b', { n: 2 });
  await j.append('c', { n: 3 });
  assert.deepEqual((await j.verify()).ok, true);

  const entries = await store.get('journal');
  entries[1].data.n = 999;
  await store.set('journal', entries);
  const j2 = new Journal(store);
  const bad = await j2.verify();
  assert.equal(bad.ok, false);
  assert.equal(bad.at, 1);
  assert.match(bad.reason, /changed/);
});

test('journal: deleting an entry breaks the chain', async () => {
  const store = new MemoryStore();
  const j = new Journal(store);
  for (let i = 0; i < 4; i++) await j.append('x', { i });
  const entries = await store.get('journal');
  entries.splice(1, 1);
  await store.set('journal', entries);
  const bad = await new Journal(store).verify();
  assert.equal(bad.ok, false);
});

test('journal: parallel appends keep one straight chain', async () => {
  const j = new Journal(new MemoryStore());
  await Promise.all(Array.from({ length: 20 }, (_, i) => j.append('p', { i })));
  const v = await j.verify();
  assert.equal(v.ok, true);
  assert.equal(v.count, 20);
});

test('vault: round trip, wrong passphrase, tampering, secrets stay out', async () => {
  const a = new MemoryStore();
  await a.set('memory:m1', { id: 'm1', text: 'Mombasa is home' });
  await a.set('secret:apikey', 'sk-should-not-leave');
  const vault = await exportVault(a, 'correct horse battery', { iterations: 1000 });
  assert.equal(JSON.stringify(vault).includes('Mombasa'), false);
  assert.equal(JSON.stringify(vault).includes('sk-should'), false);

  const b = new MemoryStore();
  await b.set('secret:apikey', 'device-own-key');
  await importVault(b, vault, 'correct horse battery');
  assert.equal((await b.get('memory:m1')).text, 'Mombasa is home');
  assert.equal(await b.get('secret:apikey'), 'device-own-key');

  await assert.rejects(importVault(new MemoryStore(), vault, 'wrong passphrase!'), /Wrong passphrase/);
  const tampered = { ...vault, data: vault.data.slice(0, -4) + 'AAAA' };
  await assert.rejects(importVault(new MemoryStore(), tampered, 'correct horse battery'), /Wrong passphrase|changed/);
  await assert.rejects(exportVault(a, 'short'), /at least 8/);
});

test('calc: precedence, powers, functions', () => {
  assert.equal(calc('2 + 3 * 4'), 14);
  assert.equal(calc('(2 + 3) * 4'), 20);
  assert.equal(calc('2 ^ 3 ^ 2'), 512);
  assert.equal(calc('-2 ^ 2'), -4);
  assert.equal(calc('sqrt(16) + abs(-3)'), 7);
  assert.equal(calc('1,200 / 4'), 300);
  assert.equal(calc('10 % 4'), 2);
  assert.ok(Math.abs(calc('2 * pi') - 6.283185307) < 1e-6);
});

test('calc: refuses code and nonsense', () => {
  for (const bad of ['process.exit()', 'constructor', '2 +', '1 / 0', '(1', 'alert(1)', '2 3', '__proto__', '']) {
    assert.throws(() => calc(bad), undefined, bad);
  }
  assert.throws(() => calc('1+'.repeat(150) + '1'), /too long/);
});

test('search: ranks the better match first and finds word starts', () => {
  const items = [
    { id: 1, t: 'Buy maize flour at the market' },
    { id: 2, t: 'Mombasa trip planning, book the ferry' },
    { id: 3, t: 'Ferry schedule for Likoni' },
  ];
  const hits = rank(items, 'ferry mombasa', (x) => x.t);
  assert.equal(hits[0].id, 2);
  assert.equal(rank(items, 'mark', (x) => x.t)[0].id, 1);
  assert.deepEqual(rank(items, 'zzz', (x) => x.t), []);
});

test('gate: modes and the external rule', async () => {
  const read = { name: 'r', risk: 'read' };
  const write = { name: 'w', risk: 'write' };
  const ext = { name: 'e', risk: 'external' };
  const asks = [];
  const make = (mode, answer) => new Gate({ mode, askOwner: async ({ tool }) => (asks.push(tool.name), answer) });

  let g = make('ask', 'once');
  assert.equal((await g.check(read, {})).how, 'auto');
  assert.equal((await g.check(write, {})).how, 'once');

  g = make('trusted', 'once');
  assert.equal((await g.check(write, {})).how, 'auto');
  asks.length = 0;
  assert.equal((await g.check(ext, {})).how, 'once');
  assert.deepEqual(asks, ['e']);

  g = make('strict', 'once');
  asks.length = 0;
  await g.check(read, {});
  assert.deepEqual(asks, ['r']);

  g = make('ask', 'always');
  assert.equal((await g.check(write, {})).how, 'always');
  asks.length = 0;
  assert.equal((await g.check(write, {})).how, 'auto');
  assert.equal(asks.length, 0);

  g = make('trusted', 'always');
  await g.check(ext, {});
  asks.length = 0;
  await g.check(ext, {});
  assert.deepEqual(asks, ['e'], 'external asks again even after "always"');
  assert.equal(g.allow.has('e'), false);

  g = make('ask', 'deny');
  assert.equal((await g.check(write, {})).allowed, false);
  assert.equal((await new Gate({ mode: 'ask' }).check(write, {})).how, 'no-owner');
  assert.throws(() => new Gate({ mode: 'nope' }), /Unknown/);
});

test('scheduler: every-N and daily-at', () => {
  const now = new Date(2026, 11, 13, 8, 0, 0);
  const iso = (d) => d.toISOString();
  const r = (o) => ({ id: 'x', skill: 's', ...o });
  assert.equal(dueRoutines([r({ everyMinutes: 30 })], now).length, 1);
  assert.equal(dueRoutines([r({ everyMinutes: 30, lastRun: iso(new Date(2026, 11, 13, 7, 50)) })], now).length, 0);
  assert.equal(dueRoutines([r({ everyMinutes: 30, lastRun: iso(new Date(2026, 11, 13, 7, 20)) })], now).length, 1);
  assert.equal(dueRoutines([r({ at: '07:30' })], now).length, 1);
  assert.equal(dueRoutines([r({ at: '07:30', lastRun: iso(new Date(2026, 11, 13, 7, 31)) })], now).length, 0);
  assert.equal(dueRoutines([r({ at: '09:00' })], now).length, 0);
  assert.equal(dueRoutines([r({ at: '07:30', enabled: false })], now).length, 0);
});

test('web fetch: only public https', () => {
  assert.ok(checkFetchUrl('https://example.com/a'));
  for (const bad of ['http://example.com', 'https://localhost/x', 'https://127.0.0.1', 'https://192.168.1.5/admin',
    'https://10.0.0.2', 'https://172.20.1.1', 'https://printer.local', 'file:///etc/passwd', 'not a url', 'https://[::1]/']) {
    assert.throws(() => checkFetchUrl(bad), undefined, bad);
  }
});

test('collection: add, update, remove, newest first', async () => {
  let n = 0;
  const c = new Collection(new MemoryStore(), 'things', () => 't' + ++n);
  const a = await c.add({ v: 1 });
  await new Promise((r) => setTimeout(r, 5));
  const b = await c.add({ v: 2 });
  assert.equal((await c.all())[0].id, b.id);
  await c.update(a.id, { v: 9 });
  assert.equal((await c.get(a.id)).v, 9);
  await c.remove(a.id);
  assert.equal((await c.all()).length, 1);
});
