import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore, Collection } from '../src/store.js';
import { Journal } from '../src/journal.js';
import { Gate } from '../src/gate.js';
import { RuleSet, validateRule } from '../src/rules.js';
import { makeRedactor } from '../src/redact.js';
import { Meter, MeteredModel, estimateTokens } from '../src/meter.js';
import { parseSSE } from '../src/sse.js';
import { OpenAICompatible, AnthropicModel, OfflineModel } from '../src/models.js';
import { buildTools } from '../src/tools.js';
import { Agent } from '../src/agent.js';
import { uid } from '../src/util.js';

const stream = (text, size = 7) => new ReadableStream({
  start(c) {
    const b = new TextEncoder().encode(text);
    for (let i = 0; i < b.length; i += size) c.enqueue(b.slice(i, i + size));
    c.close();
  },
});

test('sse: parses events split across chunks and CRLF', async () => {
  const out = [];
  for await (const e of parseSSE(stream('event: a\r\ndata: {"x":1}\r\n\r\ndata: one\ndata: two\n\ndata: [DONE]\n\n', 5))) out.push(e);
  assert.deepEqual(out, [{ event: 'a', data: '{"x":1}' }, { event: 'message', data: 'one\ntwo' }, { event: 'message', data: '[DONE]' }]);
});

test('openai streaming: text, tool call pieces and usage', async () => {
  const sse = [
    { choices: [{ delta: { content: 'Hel' } }] },
    { choices: [{ delta: { content: 'lo' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'cal', arguments: '{"expre' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'c', arguments: 'ssion":"1+1"}' } }] } }] },
    { choices: [], usage: { prompt_tokens: 11, completion_tokens: 5 } },
  ].map((j) => `data: ${JSON.stringify(j)}\n\n`).join('') + 'data: [DONE]\n\n';
  let sentBody;
  const fetchImpl = async (u, init) => { sentBody = JSON.parse(init.body); return { ok: true, status: 200, body: stream(sse) }; };
  const m = new OpenAICompatible({ baseUrl: 'https://x.test', model: 'm', fetchImpl });
  const seen = [];
  const r = await m.chat({ messages: [{ role: 'user', content: 'hi' }], tools: [], onText: (t) => seen.push(t) });
  assert.equal(sentBody.stream, true);
  assert.deepEqual(seen, ['Hel', 'lo']);
  assert.equal(r.content, 'Hello');
  assert.deepEqual(r.toolCalls, [{ id: 'c1', name: 'calc', args: { expression: '1+1' } }]);
  assert.deepEqual(r.usage, { inTok: 11, outTok: 5 });
});

test('anthropic streaming: text, tool_use json pieces and usage', async () => {
  const sse = [
    { type: 'message_start', message: { usage: { input_tokens: 20 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Sure ' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'thing' } },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu', name: 'time_now' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"a"' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: ':1}' } },
    { type: 'message_delta', usage: { output_tokens: 9 } },
  ].map((j) => `event: ${j.type}\ndata: ${JSON.stringify(j)}\n\n`).join('');
  const m = new AnthropicModel({ apiKey: 'k', model: 'm', fetchImpl: async () => ({ ok: true, status: 200, body: stream(sse, 11) }) });
  const seen = [];
  const r = await m.chat({ messages: [{ role: 'user', content: 'x' }], tools: [], onText: (t) => seen.push(t) });
  assert.equal(seen.join(''), 'Sure thing');
  assert.deepEqual(r.toolCalls, [{ id: 'tu', name: 'time_now', args: { a: 1 } }]);
  assert.deepEqual(r.usage, { inTok: 20, outTok: 9 });
});

test('streaming: a failed request gives a plain error', async () => {
  const m = new OpenAICompatible({ baseUrl: 'https://x.test', model: 'm', fetchImpl: async () => ({ ok: false, status: 401, text: async () => '{"error":{"message":"bad key"}}' }) });
  await assert.rejects(m.chat({ messages: [], tools: [], onText: () => {} }), /refused the key.*bad key/);
});

test('redact: known key shapes, labelled secrets and exact values', () => {
  const r = makeRedactor(['my-very-private-value']);
  const s = r.text('key sk-abcdefghijklmnopqrstuvwx, ghp_abcdefghijklmnopqrstuvwxyz1234, password=hunter2hunter2, Bearer abcdefghijklmnop1234, my-very-private-value, AKIAABCDEFGHIJKLMNOP');
  assert.doesNotMatch(s, /sk-abc|ghp_|hunter2|abcdefghijklmnop1234|my-very-private|AKIA/);
  assert.match(s, /password=\[hidden\]/);
  assert.equal(r.text('plain words stay'), 'plain words stay');
  assert.deepEqual(r({ a: ['token: abcdefgh12345'], n: 3 }), { a: ['token: [hidden]'], n: 3 });
});

test('journal: secrets never reach the Log', async () => {
  const j = new Journal(new MemoryStore(), { redact: makeRedactor() });
  const e = await j.append('user.msg', { text: 'use sk-abcdefghijklmnopqrstuvwx please' });
  assert.match(e.data.text, /\[hidden\]/);
  assert.equal((await j.verify()).ok, true);
});

test('rules: validation', () => {
  assert.match(validateRule({ type: 'nope' }), /type must be/);
  assert.match(validateRule({ type: 'limit', tool: 'x', perDay: -1 }), /whole number/);
  assert.match(validateRule({ type: 'quiet-hours', from: '25:00', to: '06:00' }), /times/);
  assert.equal(validateRule({ type: 'deny', tool: 'risk:external' }), null);
});

test('rules: deny, ask, limit, domains, words, quiet hours', async () => {
  const ext = { name: 'web_fetch', risk: 'external' };
  const wr = { name: 'remember', risk: 'write' };
  const rs = new RuleSet([
    { type: 'block-domain', domain: 'bad.com' },
    { type: 'deny-text', text: 'password', tools: ['remember'] },
    { type: 'limit', tool: 'remember', perDay: 2 },
    { type: 'quiet-hours', from: '22:00', to: '06:00' },
    { type: 'ask', tool: 'note_add' },
  ]);
  const day = new Date(2026, 11, 14, 12, 0);
  const night = new Date(2026, 11, 14, 23, 30);
  const early = new Date(2026, 11, 14, 5, 0);
  const ev = (tool, args, now = day, n = 0) => rs.evaluate({ tool, args, now, countToday: async () => n });
  assert.equal((await ev(ext, { url: 'https://sub.bad.com/x' })).action, 'deny');
  assert.equal((await ev(ext, { url: 'https://good.com' })).action, 'allow');
  assert.equal((await ev(ext, { url: 'https://good.com' }, night)).action, 'deny');
  assert.equal((await ev(ext, { url: 'https://good.com' }, early)).action, 'deny');
  assert.equal((await ev(wr, { text: 'my Password is x' })).action, 'deny');
  assert.equal((await ev(wr, { text: 'fine' }, day, 2)).action, 'deny');
  assert.equal((await ev(wr, { text: 'fine' }, day, 1)).action, 'allow');
  assert.equal((await ev({ name: 'note_add', risk: 'write' }, {})).action, 'ask');
  assert.throws(() => rs.add({ type: 'deny' }), /needs a tool/);
});

test('gate + rules: rules only make things stricter', async () => {
  const asked = [];
  const gate = new Gate({
    mode: 'trusted',
    rules: new RuleSet([{ type: 'deny', tool: 'forget', reason: 'No deleting.' }, { type: 'ask', tool: 'remember' }]),
    askOwner: async ({ tool, reason }) => (asked.push([tool.name, reason]), 'always'),
  });
  const d = await gate.check({ name: 'forget', risk: 'write' }, {});
  assert.deepEqual([d.allowed, d.how, d.reason], [false, 'rule', 'No deleting.']);
  const a = await gate.check({ name: 'remember', risk: 'write' }, {});
  assert.equal(a.allowed, true);
  assert.equal(asked.length, 1);
  assert.equal(gate.allow.has('remember'), false, '"always" cannot override a rule that forces a question');
  await gate.check({ name: 'remember', risk: 'write' }, {});
  assert.equal(asked.length, 2);
});

test('agent: rule-denied action is journaled with its reason and the model is told', async () => {
  const store = new MemoryStore();
  const memory = new Collection(store, 'memory', () => uid('m'));
  const journal = new Journal(store);
  const rules = new RuleSet([{ type: 'deny', tool: 'remember', reason: 'Rule: memory is frozen.' }]);
  const gate = new Gate({ mode: 'trusted', rules });
  const agent = new Agent({ model: new OfflineModel(), toolbox: buildTools({ memory, notes: memory, tasks: memory }), gate, journal, memory });
  const r = await agent.run('remember the sky is blue');
  assert.equal((await memory.all()).length, 0);
  assert.match(r.text, /did not|not allow|blocked|rule/i);
  const [d] = await journal.find((e) => e.kind === 'tool.decision');
  assert.equal(d.data.how, 'rule');
  assert.match(d.data.reason, /frozen/);
});

test('meter: records usage, enforces cost and token caps, ignores offline', async () => {
  let t = new Date(2026, 11, 14, 10);
  const meter = new Meter(new MemoryStore(), () => t);
  const inner = { async chat() { return { content: 'ok', toolCalls: [], usage: { inTok: 1000, outTok: 500 } }; } };
  const m = new MeteredModel(inner, meter, { priceIn: 2, priceOut: 10, dailyCost: 0.01 });
  await m.chat({ messages: [{ role: 'user', content: 'a' }] });
  const today = await meter.today();
  assert.deepEqual([today.inTok, today.outTok, today.calls], [1000, 500, 1]);
  assert.equal(today.cost, 0.007);
  await m.chat({ messages: [{ role: 'user', content: 'a' }] });
  await assert.rejects(m.chat({ messages: [] }), /spending limit reached/);
  t = new Date(2026, 11, 15, 9);
  assert.equal((await meter.today()).calls, 0, 'a new day starts fresh');
  await m.chat({ messages: [{ role: 'user', content: 'a' }] });

  const tok = new MeteredModel(inner, new Meter(new MemoryStore()), { dailyTokens: 1200 });
  await tok.chat({ messages: [] });
  await assert.rejects(tok.chat({ messages: [] }), /token limit reached/);

  const free = new Meter(new MemoryStore());
  await new MeteredModel(new OfflineModel(), free, { dailyTokens: 1 }).chat({ messages: [{ role: 'user', content: 'x' }] });
  assert.equal((await free.today()).calls, 0);
  assert.equal(estimateTokens('abcdefgh'), 2);
});
