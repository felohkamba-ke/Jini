import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryStore } from '../src/store.js';
import { createEngine } from '../src/engine.js';
import { createCore } from '../core/server.js';
import { fsTools } from '../core/fs-tools.js';
import { devTools } from '../core/dev-tools.js';
import { signBody } from '../core/whatsapp.js';

const NOW = new Date(Date.UTC(2026, 11, 17, 6, 0)); // 09:00 Thursday 17 Dec in Nairobi
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cores = [];
after(() => Promise.all(cores.map((c) => c.close().catch(() => {}))));

async function engine(extra = {}) {
  const e = await createEngine({ store: new MemoryStore(), now: () => NOW, askOwner: async () => 'once', settings: { mode: 'trusted', tzOffsetMin: 180, ...extra } });
  await e.setModel();
  return e;
}

test('life through the front door: offline commands work with no AI model', async () => {
  const e = await engine();
  assert.match((await e.agent.run('spent 500 on lunch')).text, /Recorded expense: 500/);
  assert.match((await e.agent.run('received 20000 from salary')).text, /Recorded income: 20000/);
  assert.match((await e.agent.run('my money')).text, /left 19500/);
  await e.agent.run('promise to Amina: send the CV by friday');
  assert.match((await e.agent.run('promises')).text, /Amina: send the CV \(due 2026-12-18\)/);
  await e.agent.run('task: write brakes report');
  const day = (await e.agent.run('my day')).text;
  assert.match(day, /Thursday 2026-12-17/); assert.match(day, /write brakes report/); assert.match(day, /\d\d:\d\d-\d\d:\d\d/);
  assert.match((await e.agent.run('convert 60 mph to km/h')).text, /96\.56/);
  assert.match((await e.agent.run('tyre 205/55R16')).text, /631\.9/);
  await e.agent.run('habit add Read 20 pages'); assert.match((await e.agent.run('habit done read')).text, /Streak 1/i);
});

test('undo works for life tools, and a bad request fails safely', async () => {
  const e = await engine();
  await e.agent.callTool('money_add', { kind: 'expense', amount: 300, category: 'fuel' }, { source: 'test' });
  assert.equal((await e.life.money.summary()).spent, 300);
  const [r] = await e.journal.find((x) => x.kind === 'tool.result' && x.data.name === 'money_add');
  await e.agent.undo(r.seq);
  assert.equal((await e.life.money.summary()).spent, 0);
  const bad = await e.agent.callTool('money_add', { kind: 'expense', amount: 5, note: 'card 4111111111111111' }, { source: 'test' });
  assert.equal(bad.ok, false); assert.match(bad.content, /do not store/);
  await e.agent.callTool('budget_set', { category: 'fuel', amount: 1000 }, { source: 'test' });
  const [b] = await e.journal.find((x) => x.kind === 'tool.result' && x.data.name === 'budget_set');
  await e.agent.undo(b.seq);
  assert.deepEqual(await e.life.money.budgets(), {});
  await e.agent.callTool('promise_add', { text: 'return book', who: 'Brian', due: 'tomorrow' }, { source: 'test' });
  const [c] = await e.journal.find((x) => x.kind === 'tool.result' && x.data.name === 'promise_add'); await e.agent.undo(c.seq);
  assert.equal((await e.life.commitments.open()).length, 0);
});

test('planner reads tasks and promises; event add and plan for a day', async () => {
  const e = await engine();
  const call = (n, a) => e.agent.callTool(n, a, { source: 'test' });
  await call('event_add', { title: 'Engines lecture', date: 'tomorrow', start: '9am', end: '11am' });
  const t = await e.tasks.add({ title: 'Brake lab write-up', status: 'open' });
  await call('task_plan_info', { id: t.id, minutes: 90, priority: 'high', due: 'tomorrow' });
  await call('promise_add', { text: 'send CV', who: 'Amina', due: 'tomorrow' });
  const p = (await call('plan_day', { date: 'tomorrow' })).data.plan;
  assert.ok(p.blocks.some((b) => b.title === 'Engines lecture' && b.from === '09:00'));
  assert.ok(p.blocks.some((b) => /Brake lab/.test(b.title)) && p.blocks.some((b) => /Keep promise to Amina/.test(b.title)));
  assert.equal((await call('plan_day', { date: 'whenever' })).ok, false);
  const wk = (await call('plan_week', {})).data; assert.equal(wk.length, 7); assert.equal(wk[1].events, 1);
});

test('money tools in ask mode still ask once and are not treated as real payments', async () => {
  const asked = [];
  const e = await createEngine({ store: new MemoryStore(), now: () => NOW, askOwner: async (q) => (asked.push(q), 'always'), settings: { mode: 'ask', tzOffsetMin: 180 } });
  await e.agent.callTool('money_add', { kind: 'expense', amount: 50, note: 'buy airtime' }, { source: 'test' });
  assert.equal(asked.length, 1);
  assert.notEqual(asked[0].risk?.level, 'high');
});

test('dev tools: project scan, search, outline inside a connected folder only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jini-dev-'));
  await mkdir(join(dir, 'app/src'), { recursive: true }); await mkdir(join(dir, 'app/node_modules/x'), { recursive: true });
  await writeFile(join(dir, 'app/README.md'), '# App'); await writeFile(join(dir, 'app/package.json'), '{}');
  await writeFile(join(dir, 'app/src/main.js'), 'export function start() {}\n// TODO: handle errors\nexport class Car {}\n');
  await writeFile(join(dir, 'app/node_modules/x/big.js'), 'function ignored() {}');
  await writeFile(join(dir, 'app/.env'), 'API_KEY=hunter2');
  const files = fsTools({ roots: { projects: dir }, trashDir: join(dir, '.trash') });
  const t = Object.fromEntries(devTools({ files }).map((x) => [x.name, x]));
  const scan = (await t.project_scan.run({ path: 'projects/app' })).result;
  assert.equal(scan.readme, true); assert.equal(scan.packageFile, true); assert.equal(scan.todos, 1); assert.equal(scan.languages[0].language, 'JavaScript');
  assert.ok(!scan.biggestFiles.some((f) => /node_modules/.test(f.path)));
  const hits = (await t.code_search.run({ path: 'projects/app', query: 'TODO' })).result;
  assert.match(hits, /untrusted/); assert.match(hits, /main\.js/); assert.doesNotMatch(hits, /hunter2/);
  const out = (await t.file_outline.run({ path: 'projects/app/src/main.js' })).result;
  assert.match(out, /"name": "start"/); assert.match(out, /"name": "Car"/);
  await assert.rejects(t.file_outline.run({ path: 'projects/app/.env' }), /secret/);
  await assert.rejects(t.project_scan.run({ path: 'projects/../..' }), /\.\./);
  await assert.rejects(t.project_scan.run({ path: '/etc' }), /inside one of your folders/);
});

test('WhatsApp end to end through Core: verify, signed message in, reply out, bad signature dropped', async () => {
  const sent = [];
  const fetchImpl = async (url, init) => { if (String(url).startsWith('https://graph.facebook.com')) { sent.push({ url: String(url), body: JSON.parse(init.body), auth: init.headers.authorization }); return { ok: true, json: async () => ({}) }; } return { ok: false, status: 404, json: async () => ({}), text: async () => '' }; };
  const TOKEN = 'test-token-0123456789abcdef-long';
  const core = await createCore({ store: new MemoryStore(), token: TOKEN, appDir: root, fetchImpl, now: () => NOW, routineEveryMs: 60000 });
  cores.push(core);
  const { port } = await core.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const api = (method, path, body) => fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  assert.equal((await fetch(`${base}/whatsapp?hub.mode=subscribe&hub.verify_token=x&hub.challenge=1`)).status, 404); // not set up yet
  const put = await api('PUT', '/api/config', { whatsapp: { ownerNumbers: ['+254 700 000001'], phoneNumberId: '555' }, whatsappToken: 'EAAG-fake-access-token', whatsappAppSecret: 'fake-app-secret-value', whatsappVerify: 'my-verify-word' });
  assert.equal(put.status, 200);
  const cfg = await (await api('GET', '/api/config')).json();
  assert.equal(cfg.hasWhatsAppToken, true); assert.ok(!JSON.stringify(cfg).includes('EAAG-fake'));
  assert.equal(await (await fetch(`${base}/whatsapp?hub.mode=subscribe&hub.verify_token=my-verify-word&hub.challenge=4242`)).text(), '4242');
  assert.equal((await fetch(`${base}/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1`)).status, 403);

  const payload = (id, from, body) => JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '555' }, messages: [{ id, from, type: 'text', text: { body } }] } }] }] });
  const post = (raw, sig) => fetch(`${base}/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', ...(sig ? { 'x-hub-signature-256': sig } : {}) }, body: raw });
  const good = payload('w1', '254700000001', 'what time is it');
  assert.equal((await post(good, signBody('wrong-secret', good))).status, 401);
  assert.equal((await post(good)).status, 401);
  assert.equal(sent.length, 0);
  assert.equal((await post(good, signBody('fake-app-secret-value', good))).status, 200);
  await core.whatsapp().idle();
  assert.equal(sent.length, 1); assert.match(sent[0].body.text.body, /It is .*2026/); assert.equal(sent[0].auth, 'Bearer EAAG-fake-access-token'); assert.match(sent[0].url, /\/555\/messages$/);
  const stranger = payload('w2', '254799999999', 'hello'); await post(stranger, signBody('fake-app-secret-value', stranger)); await core.whatsapp().idle();
  assert.equal(sent.length, 1);
  const lock = payload('w3', '254700000001', '/lock'); await post(lock, signBody('fake-app-secret-value', lock)); await core.whatsapp().idle();
  assert.match(sent[1].body.text.body, /Locked/); assert.ok(core.engine.locked);
  const unlock = payload('w4', '254700000001', '/unlock'); await post(unlock, signBody('fake-app-secret-value', unlock)); await core.whatsapp().idle();
  assert.match(sent[2].body.text.body, /only works from the Jini app/); assert.ok(core.engine.locked);
});

test('owner button presses skip the question but keep lock, Log and Undo; external tools still ask', async () => {
  const asked = [];
  const e = await createEngine({ store: new MemoryStore(), now: () => NOW, askOwner: async (q) => (asked.push(q), 'deny'), settings: { mode: 'strict', tzOffsetMin: 180 } });
  const r = await e.agent.callTool('money_add', { kind: 'expense', amount: 20, category: 'tea' }, { source: 'owner-ui', owner: true });
  assert.equal(r.ok, true); assert.equal(asked.length, 0);
  const [res] = await e.journal.find((x) => x.kind === 'tool.result' && x.data.name === 'money_add');
  await e.agent.undo(res.seq); assert.equal((await e.life.money.summary()).spent, 0);
  const model = await e.agent.callTool('money_add', { kind: 'expense', amount: 20 }, { source: 'model' });   // the model path still asks
  assert.equal(asked.length, 1); assert.notEqual(model.ok, true);
  e.gate.locked = { reason: 'test' };
  assert.notEqual((await e.agent.callTool('money_add', { kind: 'expense', amount: 1 }, { source: 'owner-ui', owner: true })).ok, true);
  e.gate.locked = null;
  const ext = await e.agent.callTool('web_fetch', { url: 'https://example.com' }, { source: 'owner-ui', owner: true });
  assert.equal(asked.length, 2); assert.notEqual(ext.ok, true);
});
