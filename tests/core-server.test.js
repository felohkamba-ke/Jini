import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryStore } from '../src/store.js';
import { FileStore } from '../core/file-store.js';
import { createCore } from '../core/server.js';
import { Notifier } from '../core/notifier.js';

const TOKEN = 'test-token-0123456789abcdef-long';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const cores = [];
after(() => Promise.all(cores.map((c) => c.close().catch(() => {}))));

async function boot(opts = {}) {
  const sent = [];
  const notifier = new Notifier({ url: 'https://ntfy.test/secret-topic', fetchImpl: async (u, i) => (sent.push({ u, ...i }), { ok: true }) });
  const core = await createCore({ store: new MemoryStore(), token: TOKEN, appDir: root, notifier, routineEveryMs: 40, ...opts });
  cores.push(core);
  const { port } = await core.listen(0);
  const call = async (method, path, body, token = TOKEN, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, json, text, headers: res.headers };
  };
  const until = async (fn, ms = 4000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 20)); } };
  return { core, call, sent, until };
}

test('core: token required, wrong tokens are rate limited, health is open', async () => {
  const { core, call } = await boot();
  assert.equal((await call('GET', '/health', undefined, null)).status, 200);
  assert.equal((await call('GET', '/api/state', undefined, null)).status, 401);
  assert.equal((await call('GET', '/api/state', undefined, 'nope')).status, 401);
  for (let i = 0; i < 4; i++) await call('GET', '/api/state', undefined, 'bad' + i);
  assert.equal((await call('GET', '/api/state')).status, 429, 'even the right token waits after 5 wrong ones');
  await core.close();
  await assert.rejects(createCore({ store: new MemoryStore(), token: 'short' }), /at least 24/);
});

test('core: chat waits for approval on the phone, allow runs it, deny blocks it, notification has no private data', async () => {
  const { core, call, sent, until } = await boot();
  const { json: { runId } } = await call('POST', '/api/chat', { text: 'remember my sister Amina lives in Kisumu' });
  const pending = await until(async () => { const r = await call('GET', '/api/approvals'); return r.json.length ? r.json : null; });
  assert.equal(pending[0].tool.name, 'remember');
  assert.equal((await call('GET', `/api/runs/${runId}`)).json.status, 'running');
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0].body, /Amina|Kisumu/);
  assert.equal(sent[0].headers.Title, 'Jini needs approval');
  assert.equal((await call('POST', `/api/approvals/${pending[0].id}`, { decision: 'maybe' })).status, 400);
  assert.equal((await call('POST', `/api/approvals/${pending[0].id}`, { decision: 'once' })).status, 200);
  const done = await until(async () => { const r = (await call('GET', `/api/runs/${runId}`)).json; return r.status !== 'running' ? r : null; });
  assert.match(done.text, /Saved to memory/);
  assert.equal((await call('POST', `/api/approvals/${pending[0].id}`, { decision: 'once' })).status, 404);

  const { json: { runId: r2 } } = await call('POST', '/api/chat', { text: 'task: buy tyres' });
  const p2 = await until(async () => { const r = await call('GET', '/api/approvals'); return r.json.length ? r.json : null; });
  await call('POST', `/api/approvals/${p2[0].id}`, { decision: 'deny' });
  const d2 = await until(async () => { const r = (await call('GET', `/api/runs/${r2}`)).json; return r.status !== 'running' ? r : null; });
  assert.match(d2.text, /did not allow/);
  assert.equal((await core.engine.tasks.all()).length, 0);

  assert.equal((await call('GET', '/api/log/verify')).json.ok, true);
  const log = (await call('GET', '/api/log?limit=100')).json;
  const result = log.find((e) => e.kind === 'tool.result');
  assert.equal((await call('POST', '/api/undo', { seq: result.seq })).status, 200);
  assert.equal((await call('POST', '/api/undo', { seq: result.seq })).status, 400);
  assert.equal((await core.engine.memory.all()).length, 0);
  assert.equal((await call('POST', '/api/chat', { text: '  ' })).status, 400);
  await core.close();
});

test('core: settings never return the key, bad rules are refused, rules apply at once', async () => {
  const { core, call } = await boot();
  const put = await call('PUT', '/api/settings', { mode: 'trusted', apiKey: 'sk-supersecretkeyvalue123456', rules: [{ type: 'deny', tool: 'remember', reason: 'No memories today.' }] });
  assert.equal(put.status, 200);
  const got = await call('GET', '/api/settings');
  assert.equal(got.json.hasKey, true);
  assert.doesNotMatch(got.text, /supersecret/);
  assert.equal((await call('PUT', '/api/settings', { rules: [{ type: 'bogus' }] })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { mode: 'wild' })).status, 400);
  const kept = (await call('GET', '/api/settings')).json;
  assert.equal(kept.rules.length, 1, 'a rejected change leaves the existing rules alone');
  assert.equal(kept.mode, 'trusted');
  const { json: { runId } } = await call('POST', '/api/chat', { text: 'remember the sky is blue' });
  const r = await (async () => { for (;;) { const x = (await call('GET', `/api/runs/${runId}`)).json; if (x.status !== 'running') return x; await new Promise((s) => setTimeout(s, 20)); } })();
  assert.match(r.text, /blocked|rule|did not/i);
  assert.equal((await core.engine.memory.all()).length, 0);
  const log = JSON.stringify((await call('GET', '/api/log?limit=200')).json);
  assert.doesNotMatch(log, /supersecret/);
  await core.close();
});

test('core: missions run in the background, pause at checkpoints, tell the phone', async () => {
  const { core, call, sent, until } = await boot();
  await call('PUT', '/api/settings', { mode: 'trusted' });
  const created = await call('POST', '/api/missions', { goal: 'Week setup', manualText: '1. task_add {"title":"Service car"}\n2. task_list {"status":"open"}' });
  assert.equal(created.status, 201);
  const id = created.json.id;
  assert.equal((await call('POST', `/api/missions/${id}/run`)).status, 400, 'must approve first');
  await call('POST', `/api/missions/${id}/approve`);
  assert.equal((await call('POST', `/api/missions/${id}/run`)).status, 202);
  const m = await until(async () => { const r = (await call('GET', '/api/missions')).json[0]; return r.status === 'done' ? r : null; });
  assert.equal(m.review.verdict, 'ok');
  assert.equal((await core.engine.tasks.all()).length, 1);
  assert.ok(sent.some((s) => s.headers.Title === 'Jini finished a mission'));
  assert.equal((await call('POST', '/api/missions', { goal: 'x', manualText: '1. nope_tool' })).status, 400);
  const st = (await call('GET', '/api/state')).json;
  assert.equal(st.missions[0].status, 'done');
  await core.close();
});

test('core: routines run on their own while no one is watching', async () => {
  const { core, until } = await boot();
  await core.engine.applySettings({ mode: 'trusted' });
  await core.engine.scheduler.save({ id: 'r1', skill: 'morning-brief', everyMinutes: 1 });
  await until(async () => (await core.engine.journal.find((e) => e.kind === 'routine.run')).length > 0);
  await until(async () => (await core.engine.journal.find((e) => e.kind === 'tool.result')).length >= 2);
  await core.close();
});

test('core: vault sync refuses to overwrite a newer copy', async () => {
  const { core, call } = await boot();
  assert.equal((await call('GET', '/api/vault')).status, 404);
  const blob = { format: 'jini-vault', version: 1, data: 'AAAA' };
  assert.equal((await call('PUT', '/api/vault', { nope: 1 })).status, 400);
  assert.equal((await call('PUT', '/api/vault', blob)).json.rev, 1);
  assert.equal((await call('PUT', '/api/vault', blob)).status, 409);
  assert.equal((await call('PUT', '/api/vault', blob, TOKEN, { 'if-match': '1' })).json.rev, 2);
  assert.equal((await call('GET', '/api/vault')).json.rev, 2);
  await core.close();
});

test('core: serves only the app files, never data or source outside the app', async () => {
  const { core, call } = await boot();
  assert.equal((await call('GET', '/', undefined, null)).status, 200);
  assert.match((await call('GET', '/app.js', undefined, null)).text, /Jini/);
  assert.equal((await call('GET', '/src/engine.js', undefined, null)).status, 200);
  for (const p of ['/core/server.js', '/package.json', '/../etc/passwd', '/.git/config', '/%2e%2e/package.json', '/tests/core.test.js', '/data.json']) {
    assert.equal((await call('GET', p, undefined, null)).status, 404, p);
  }
  await core.close();
});

test('core: CORS only for the configured page', async () => {
  const { core, call } = await boot({ origin: 'https://felohkamba-ke.github.io' });
  const r = await call('OPTIONS', '/api/state', undefined, null);
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://felohkamba-ke.github.io');
  await core.close();
  const b = await boot();
  assert.equal((await b.call('GET', '/health', undefined, null)).headers.get('access-control-allow-origin'), null);
  await b.core.close();
});

test('file store: survives restart, writes atomically, owner-only file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jini-'));
  try {
    const s = new FileStore(join(dir, 'sub', 'data.json'));
    await s.set('a', { n: 1 });
    await s.set('b', [1, 2]);
    await s.delete('b');
    s.flush();
    const s2 = new FileStore(join(dir, 'sub', 'data.json'));
    assert.deepEqual(await s2.get('a'), { n: 1 });
    assert.equal(await s2.get('b'), undefined);
    assert.deepEqual(await s2.keys('a'), ['a']);
    const { statSync, writeFileSync } = await import('node:fs');
    assert.equal(statSync(join(dir, 'sub', 'data.json')).mode & 0o077, 0, 'no access for other users');
    writeFileSync(join(dir, 'bad.json'), '{oops');
    assert.throws(() => new FileStore(join(dir, 'bad.json')), /may be damaged/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

import { CoreClient } from '../src/core-client.js';

test('core client: talks to a real Core, approves from the "phone", syncs a vault', async () => {
  const { core, until } = await boot();
  const { port } = core.server.address();
  const phone = new CoreClient({ url: `http://127.0.0.1:${port}/`, token: TOKEN });
  assert.equal((await phone.state()).provider, 'offline');
  await phone.call('PUT', '/api/settings', { mode: 'ask' });
  await phone.call('POST', '/api/chat', { text: 'task: wash the car' });
  const [req] = await until(async () => { const a = await phone.approvals(); return a.length ? a : null; });
  await phone.decide(req.id, 'once');
  await until(async () => (await core.engine.tasks.all()).length === 1);
  const vault = { format: 'jini-vault', version: 1, data: 'QUJD' };
  assert.equal((await phone.pushVault(vault)).rev, 1);
  assert.equal((await phone.pushVault(vault)).rev, 2, 'push reads the current revision first');
  assert.equal((await phone.pullVault()).data, 'QUJD');
  await assert.rejects(new CoreClient({ url: `http://127.0.0.1:${port}`, token: 'wrong' }).state(), /did not accept that token/);
  await assert.rejects(new CoreClient({ url: 'http://127.0.0.1:1', token: 'x' }).state(), /Could not reach Core/);
  assert.throws(() => new CoreClient({ url: 'nope', token: 'x' }), /valid Core address/);
  assert.throws(() => new CoreClient({ url: 'ftp://x', token: 'x' }), /http/);
  assert.throws(() => new CoreClient({ url: 'http://x', token: '' }), /token/);
});
