import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore, Collection } from '../src/store.js';
import { syncRound, syncServe, applyChanges, changesSince } from '../src/sync.js';
import { createCore } from '../core/server.js';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const mk = (store, name) => new Collection(store, name, () => name[0] + Math.random().toString(36).slice(2, 10));
const pair = () => {
  const phone = new MemoryStore(), core = new MemoryStore(); let t = 0;
  const now = () => new Date(Date.now() + t);
  const round = () => syncRound(phone, async (body) => JSON.parse(JSON.stringify(await syncServe(core, body, { now }))), { now });
  return { phone, core, round, tick: (ms = 60_000) => { t += ms; } };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('two devices converge: new records travel both ways', async () => {
  const { phone, core, round } = pair();
  const a = await mk(phone, 'tasks').add({ title: 'from phone' });
  const b = await mk(core, 'commit').add({ text: 'from core' });
  const r = await round();
  assert.equal((await core.get(`tasks:${a.id}`)).title, 'from phone');
  assert.equal((await phone.get(`commit:${b.id}`)).text, 'from core');
  assert.ok(r.received >= 1 && r.sent >= 1);
});
test('newest edit wins, whichever device made it', async () => {
  const { phone, core, round } = pair();
  const t = mk(phone, 'tasks'); const item = await t.add({ title: 'v1' }); await round();
  await sleep(5); await mk(core, 'tasks').update(item.id, { title: 'edited on core' });
  await sleep(5); await t.update(item.id, { title: 'edited on phone later' });
  await round(); await round();
  assert.equal((await core.get(`tasks:${item.id}`)).title, 'edited on phone later');
  assert.equal((await phone.get(`tasks:${item.id}`)).title, 'edited on phone later');
});
test('a delete spreads, and a newer edit beats an older delete', async () => {
  const { phone, core, round } = pair();
  const t = mk(phone, 'notes'); const n = await t.add({ title: 'temp' }); const keep = await t.add({ title: 'keep' }); await round();
  await sleep(5); await t.remove(n.id); await round();
  assert.equal(await core.get(`notes:${n.id}`), undefined); assert.ok(await core.get(`notes:${keep.id}`));
  // resurrect on core with a newer edit (undo after delete)
  await sleep(5); await mk(core, 'notes').put({ ...n, title: 'back again' });
  await round(); await round();
  assert.equal((await phone.get(`notes:${n.id}`)).title, 'back again');
});
test('only the allowed notebooks travel: no secrets, settings, journal or rules', async () => {
  const { phone, core, round } = pair();
  await phone.set('secret:apikey', 'sk-private'); await phone.set('settings', { mode: 'trusted' }); await phone.set('journal:1', { x: 1 }); await phone.set('rules:all', []);
  await mk(phone, 'tasks').add({ title: 'ok' });
  await round();
  for (const k of ['secret:apikey', 'settings', 'journal:1', 'rules:all']) assert.equal(await core.get(k), undefined, k);
  assert.ok((await core.keys('tasks:')).length === 1);
  const r = await applyChanges(core, [{ key: 'secret:apikey', item: { id: 'apikey', created: '2026-12-17T10:00:00Z' } }, { key: 'tasks:../x', item: { id: '../x', created: '2026-12-17T10:00:00Z' } }, { key: 'tasks:ok', item: { id: 'WRONG', created: '2026-12-17T10:00:00Z' } }, { key: 'tasks:big', item: { id: 'big', created: '2026-12-17T10:00:00Z', pad: 'x'.repeat(30000) } }, { key: 'tasks:nodate', item: { id: 'nodate' } }, null, 'x']);
  assert.equal(r.rejected, 7); assert.equal(r.applied, 0);
  await assert.rejects(applyChanges(core, new Array(3001).fill({})), /Too many/);
});
test('a change dated far in the future cannot lock out later real edits', async () => {
  const { core } = pair(); const now = () => new Date('2026-12-17T10:00:00Z');
  await applyChanges(core, [{ key: 'tasks:t1', item: { id: 't1', title: 'time traveller', created: '2099-01-01T00:00:00Z', updated: '2099-01-01T00:00:00Z' } }], { now });
  const stored = await core.get('tasks:t1'); assert.ok(stored.updated <= '2026-12-17T10:05:01Z');
  const r = await applyChanges(core, [{ key: 'tasks:t1', item: { id: 't1', title: 'real edit', created: '2026-12-17T09:00:00Z', updated: '2026-12-17T10:06:00Z' } }], { now: () => new Date('2026-12-17T10:07:00Z') });
  assert.equal(r.applied, 1);
});
test('syncing twice changes nothing, and a stale device cannot overwrite newer data', async () => {
  const { phone, core, round } = pair();
  const t = mk(phone, 'txn'); const x = await t.add({ kind: 'expense', minor: 100 }); await round();
  const again = await round(); assert.equal(again.applied + again.deleted, 0);
  await sleep(5); await mk(core, 'txn').update(x.id, { minor: 999 });
  const stale = { key: `txn:${x.id}`, item: { ...x, minor: 5 } };           // an old copy arrives late
  assert.equal((await applyChanges(core, [stale])).kept, 1);
  assert.equal((await core.get(`txn:${x.id}`)).minor, 999);
});
test('legacy records without an update stamp still sync (their created time counts)', async () => {
  const { phone, core, round } = pair();
  await phone.set('habit:old1', { id: 'old1', created: '2026-01-01T00:00:00.000Z', name: 'Read' });
  await round(); assert.equal((await core.get('habit:old1')).name, 'Read');
});

const root = join(dirname(fileURLToPath(import.meta.url)), '..'); const cores = [];
after(() => Promise.all(cores.map((c) => c.close().catch(() => {}))));
test('Core endpoint: needs the token, refuses while locked, journals the sync', async () => {
  const TOKEN = 'test-token-0123456789abcdef-long';
  const core = await createCore({ store: new MemoryStore(), token: TOKEN, appDir: root, routineEveryMs: 60000 }); cores.push(core);
  const { port } = await core.listen(0); const url = `http://127.0.0.1:${port}/api/sync`;
  const body = JSON.stringify({ changes: [{ key: 'tasks:t9', item: { id: 't9', title: 'hello', created: new Date().toISOString() } }], since: '' });
  assert.equal((await fetch(url, { method: 'POST', body })).status, 401);
  const ok = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body }); assert.equal(ok.status, 200);
  assert.equal((await core.engine.tasks.all()).length, 1);
  assert.ok((await core.engine.journal.find((e) => e.kind === 'sync')).length === 1);
  await core.engine.panic('test');
  assert.equal((await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body })).status, 423);
});
