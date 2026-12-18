import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenAICompatible, friendlyModelError } from '../src/models.js';

const ok = (content) => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) });
const bad = (status, extra = {}) => ({ ok: false, status, headers: { get: (k) => extra[k] }, text: async () => '{"error":{"message":"busy"}}' });
const ask = (m) => m.chat({ messages: [{ role: 'user', content: 'hi' }], tools: [] });

test('retries a busy service and then succeeds', async () => {
  let n = 0; const waits = [];
  const m = new OpenAICompatible({ baseUrl: 'https://x.test', model: 'm', sleep: async (ms) => waits.push(ms), fetchImpl: async () => (++n < 3 ? bad(503) : ok('done')) });
  assert.equal((await ask(m)).content, 'done');
  assert.equal(n, 3); assert.equal(waits.length, 2);
});

test('honours Retry-After but never waits more than 8 seconds', async () => {
  let n = 0; const waits = [];
  const m = new OpenAICompatible({ baseUrl: 'https://x.test', model: 'm', sleep: async (ms) => waits.push(ms), fetchImpl: async () => (++n < 2 ? bad(429, { 'retry-after': '120' }) : ok('x')) });
  await ask(m);
  assert.deepEqual(waits, [8000]);
});

test('does not retry a bad key', async () => {
  let n = 0;
  const m = new OpenAICompatible({ baseUrl: 'https://x.test', model: 'm', sleep: async () => {}, fetchImpl: async () => (n++, bad(401)) });
  await assert.rejects(ask(m), /refused the key/);
  assert.equal(n, 1);
});

test('gives up after three tries with a plain message', async () => {
  let n = 0;
  const m = new OpenAICompatible({ baseUrl: 'https://x.test', model: 'm', sleep: async () => {}, fetchImpl: async () => (n++, bad(429)) });
  await assert.rejects(ask(m), /too fast/);
  assert.equal(n, 3);
});

test('network failure becomes a plain message', async () => {
  const m = new OpenAICompatible({ baseUrl: 'https://x.test', model: 'm', sleep: async () => {}, fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(ask(m), /Could not reach the AI service/);
});

test('friendly messages for common codes', () => {
  assert.match(friendlyModelError(404, ''), /model name/);
  assert.match(friendlyModelError(402, ''), /credit/);
  assert.match(friendlyModelError(500, ''), /on its side/);
});

import { createEngine } from '../src/engine.js';
import { MemoryStore } from '../src/store.js';
test('testModel: offline needs nothing, bad key and good key give plain words', async () => {
  const mk = (settings, fetchImpl) => createEngine({ store: new MemoryStore(), askOwner: async () => 'once', settings, fetchImpl });
  const off = await mk({});
  assert.equal((await off.testModel()).ok, true);
  const badKey = await mk({ provider: 'openai', model: 'm' }, async () => bad(401));
  const r1 = await badKey.testModel();
  assert.equal(r1.ok, false); assert.match(r1.message, /refused the key/);
  const good = await mk({ provider: 'openai', model: 'm' }, async () => ok('ok'));
  const r2 = await good.testModel();
  assert.equal(r2.ok, true); assert.match(r2.message, /Connected/);
});
