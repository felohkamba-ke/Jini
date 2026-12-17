import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WhatsApp, signBody } from '../core/whatsapp.js';
import { ApprovalHub } from '../core/approvals.js';

const SECRET = 'app-secret-for-tests-only';
function make(extra = {}) {
  let t = Date.UTC(2026, 0, 1, 10); const out = [];
  const hub = new ApprovalHub({ timeoutMs: 5000 });
  const texts = [];
  const wa = new WhatsApp({
    fetchImpl: async (url, init) => { out.push({ url, init, body: JSON.parse(init.body) }); return { ok: true, json: async () => ({ messages: [{ id: 'x' }] }) }; },
    getToken: async () => 'tok', getAppSecret: async () => SECRET, getVerifyToken: async () => 'verify-me', phoneNumberId: '555', ownerNumbers: ['+254 700 000001'], hub,
    onText: async (m) => { texts.push(m); return 'Hi ' + m.text; }, now: () => new Date(t), ...extra,
  });
  return { wa, out, hub, texts, advance: (ms) => { t += ms; } };
}
const msg = (id, from, body, type = 'text') => ({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '555' }, messages: [{ id, from, type, text: { body } }] } }] }] });
const post = async (wa, payload, secret = SECRET) => { const raw = JSON.stringify(payload); const r = await wa.receive({ 'x-hub-signature-256': signBody(secret, raw) }, raw); await r.done; return r; };

test('verification handshake needs the right token', async () => {
  const { wa } = make();
  assert.deepEqual(await wa.verify({ 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-me', 'hub.challenge': '123' }), { status: 200, body: '123' });
  assert.equal((await wa.verify({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '1' })).status, 403);
});
test('bad or missing signature is dropped before anything runs', async () => {
  const { wa, texts } = make();
  const raw = JSON.stringify(msg('m1', '254700000001', 'hello'));
  assert.equal((await wa.receive({ 'x-hub-signature-256': signBody('wrong', raw) }, raw)).status, 401);
  assert.equal((await wa.receive({}, raw)).status, 401);
  assert.equal(texts.length, 0);
});
test('owner message is answered; stranger is ignored and counted; duplicates ignored', async () => {
  const { wa, out, texts } = make();
  await post(wa, msg('m1', '254700000001', 'hello'));
  assert.equal(texts.length, 1);
  assert.equal(out.length, 1);
  assert.equal(out[0].body.text.body, 'Hi hello');
  assert.match(out[0].init.headers.authorization, /^Bearer /);
  await post(wa, msg('m1', '254700000001', 'hello'));   // retry from WhatsApp
  assert.equal(texts.length, 1);
  await post(wa, msg('m2', '254799999999', 'let me in'));
  assert.equal(texts.length, 1); assert.equal(wa.strangers, 1);
});
test('non-text from the owner gets a polite note, wrong phone id is skipped', async () => {
  const { wa, out } = make();
  await post(wa, msg('m3', '254700000001', '', 'image'));
  assert.match(out[0].body.text.body, /text/);
  const other = msg('m4', '254700000001', 'hi'); other.entry[0].changes[0].value.metadata.phone_number_id = '999';
  await post(wa, other);
  assert.equal(out.length, 1);
});
test('never sends outside the 24 hour window', async () => {
  const { wa, out, advance } = make();
  await post(wa, msg('m5', '254700000001', 'hi'));
  advance(25 * 3600_000);
  assert.equal(await wa.send('254700000001', 'late'), null);
  assert.equal(out.length, 1);
});
test('approval buttons: allow once works, always cannot happen', async () => {
  const { wa, hub, out } = make();
  await post(wa, msg('m6', '254700000001', 'hi'));
  const p = hub.request({ tool: { name: 'send_email', risk: 'external', description: 'x' }, args: { to: 'a@b.c' } });
  await new Promise((r) => setTimeout(r, 20));
  const card = out.find((o) => o.body.type === 'interactive');
  assert.ok(card, 'approval card sent');
  const id = card.body.interactive.action.buttons[0].reply.id;
  const reply = { entry: [{ changes: [{ value: { metadata: { phone_number_id: '555' }, messages: [{ id: 'm7', from: '254700000001', type: 'interactive', interactive: { button_reply: { id } } }] } }] }] };
  await post(wa, reply);
  assert.equal(await p, 'once');
  const p2 = hub.request({ tool: { name: 't', risk: 'write', description: 'x' }, args: {} });
  const a = hub.pending()[0];
  assert.equal(hub.answer(a.id, 'always', { channel: 'whatsapp', authenticated: true }).decision, 'once');
  assert.equal(await p2, 'once');
});
test('a stranger cannot press an approval button', async () => {
  const { wa, hub } = make();
  const p = hub.request({ tool: { name: 't', risk: 'write', description: 'x' }, args: {} });
  const id = hub.pending()[0].id;
  const evil = { entry: [{ changes: [{ value: { metadata: { phone_number_id: '555' }, messages: [{ id: 'z1', from: '254799999999', type: 'interactive', interactive: { button_reply: { id: `a:${id}:once` } } }] } }] }] };
  await post(wa, evil);
  assert.equal(hub.size, 1);
  hub.denyAll('test'); await p;
});
