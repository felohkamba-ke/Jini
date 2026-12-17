import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/store.js';
import { createEngine } from '../src/engine.js';
import { Digest } from '../core/digest.js';

async function setup(cfg = { enabled: true, morningAt: '07:30', eveningAt: '18:00' }, quiet = false) {
  let t = Date.UTC(2026, 11, 17, 3, 0); // 06:00 Nairobi
  const store = new MemoryStore();
  const e = await createEngine({ store, now: () => new Date(t), askOwner: async () => 'once', settings: { mode: 'trusted', tzOffsetMin: 180 } });
  const private1 = [], pushed = [];
  const d = new Digest({ store, engine: e, now: () => new Date(t), getConfig: async () => cfg, quiet: () => quiet,
    sinks: () => [{ send: async (x) => (private1.push(x), true) }, { send: async () => { throw new Error('channel down'); } }],
    push: { send: async (title, msg) => (pushed.push({ title, msg }), true) } });
  return { e, d, private1, pushed, at: (h, m = 0) => { t = Date.UTC(2026, 11, 17, h - 3, m); } };
}

test('morning brief goes once a day, after the set time, and a broken channel does not stop the others', async () => {
  const { e, d, private1, pushed, at } = await setup();
  await e.life.commitments.add({ text: 'send CV', who: 'Amina', due: '2026-12-16' });
  assert.deepEqual(await d.tick(), []);              // 06:00, too early
  at(7, 45);
  assert.deepEqual(await d.tick(), ['morning']);
  assert.match(private1[0], /Good morning[\s\S]*send CV/);
  assert.deepEqual(await d.tick(), []);              // not twice
  assert.equal(private1.length, 1);
  assert.doesNotMatch(JSON.stringify(pushed), /Amina|send CV/);   // the push address never gets private words
  assert.match(pushed[0].msg, /1 late promise/);
});
test('evening check speaks only when something is still open', async () => {
  const a = await setup(); a.at(18, 5);
  const first = await a.d.tick(); assert.ok(first.includes('morning'));   // first tick of the day catches up the morning too
  assert.ok(!first.includes('evening'));                                  // nothing open, so it stays quiet
  const b = await setup(); b.at(18, 5);
  await b.e.life.habits.add('Read'); await b.e.life.study.add({ front: 'q', back: 'a' });
  const out = await b.d.tick(); assert.ok(out.includes('evening'));
  assert.match(b.private1.at(-1), /Habits not ticked: Read[\s\S]*1 study card/);
});
test('off by default, silent when locked or in quiet hours', async () => {
  const off = await setup({ enabled: false }); off.at(9); assert.deepEqual(await off.d.tick(), []);
  const lk = await setup(); lk.at(9); lk.e.gate.locked = { reason: 'x' }; assert.deepEqual(await lk.d.tick(), []); assert.equal(lk.private1.length, 0);
  const q = await setup(undefined, true); q.at(9); assert.deepEqual(await q.d.tick(), []);
  lk.e.gate.locked = null; assert.deepEqual(await lk.d.tick(), ['morning']);   // nothing was lost: it speaks when unlocked
});
