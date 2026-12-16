import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { createVoice } from '../core/voice.js';
import { encodeWav, decodeWav, Vad, parseYesNo, isConfirm, SpokenApproval } from '../src/voice-client.js';
import { validateTwilioSignature, CallPolicy, CallSession, Twilio, phoneTools, twiml } from '../core/telephony.js';
import { DeviceBridge, SimDevice, DEFAULT_DENY } from '../src/device.js';
import { createDeviceServer, connectTestClient, encodeFrame, FrameParser } from '../core/device-server.js';

// ---------- voice ----------
test('parseYesNo: English, Swahili, ambiguity', () => {
  for (const t of ['yes', 'Yeah sure', 'ok', 'go ahead', 'ndiyo', 'sawa', 'Ndio, endelea']) assert.equal(parseYesNo(t), 'yes', t);
  for (const t of ['no', 'nope', "don't", 'do not do it', 'hapana', 'la', 'usifanye', 'stop', 'not okay', 'sio sawa']) assert.equal(parseYesNo(t), 'no', t);
  for (const t of ['', 'maybe', 'yes but no', 'what?', 'ndiyo hapana', 'hmm', 'x '.repeat(60)]) assert.equal(parseYesNo(t), 'unclear', t);
  assert.ok(isConfirm('Confirm.')); assert.ok(isConfirm('thibitisha')); assert.ok(!isConfirm('yes confirm please')); assert.ok(!isConfirm('no'));
});

test('SpokenApproval: unclear or silent means deny; external needs the word confirm; never always', async () => {
  const run = async (answers, risk) => { const said = []; const q = [...answers]; const sa = new SpokenApproval({ speak: async (t) => said.push(t), listen: async () => q.shift() ?? null }); return { r: await sa.ask({ summary: 'delete a note', risk }), said }; };
  assert.equal((await run(['yes'], 'write')).r, 'once');
  assert.equal((await run(['no'], 'write')).r, 'deny');
  assert.equal((await run(['mmm'], 'write')).r, 'deny');
  assert.equal((await run([], 'write')).r, 'deny');
  assert.equal((await run(['yes', 'confirm'], 'external')).r, 'once');
  assert.equal((await run(['yes', 'yes'], 'external')).r, 'deny');
  assert.equal((await run(['yes'], 'external')).r, 'deny');
  assert.equal((await run(['ndiyo', 'thibitisha'], 'external')).r, 'once');
  const ext = await run(['yes', 'confirm'], 'external');
  assert.ok(ext.said[1].includes('confirm'));
  assert.ok(!['always'].includes((await run(['always yes'], 'write')).r));
});

test('WAV round trip and VAD start/end', () => {
  const samples = Int16Array.from({ length: 160 }, (_, i) => Math.round(Math.sin(i / 5) * 12000));
  const wav = encodeWav(samples, 16000);
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF'); assert.equal(wav.length, 44 + 320);
  const back = decodeWav(wav);
  assert.equal(back.sampleRate, 16000); assert.deepEqual([...back.samples], [...samples]);
  assert.equal(encodeWav(Float32Array.from([0, 1, -1]), 8000).length, 50);
  assert.throws(() => decodeWav(new Uint8Array(60)), /Not a WAV/);
  const vad = new Vad({ startFrames: 2, endFrames: 3 });
  const loud = new Int16Array(160).fill(9000), quiet = new Int16Array(160).fill(10);
  const ev = []; for (const f of [quiet, quiet, loud, loud, loud, quiet, quiet, quiet, quiet]) { const e = vad.push(f); if (e) ev.push(e); }
  assert.deepEqual(ev, ['start', 'end']);
});

test('voice adapters: local commands, temp files deleted, errors clear, nothing configured -> clear message', async () => {
  const before = (await readdir(tmpdir())).filter((n) => n.startsWith('jini-voice-')).length;
  const calls = [];
  const runCommand = async (cmd, args, opts) => {
    calls.push({ cmd, args });
    if (cmd === 'whisper') { assert.ok((await readFile(args[0])).length > 0); return { code: 0, stdout: Buffer.from('[00:00] hello  jini\n') }; }
    if (cmd === 'piper') { await writeFile(args[1], Buffer.from('RIFFfake')); assert.equal(opts.input, 'say this'); return { code: 0, stdout: Buffer.alloc(0) }; }
    return { code: 1, stdout: Buffer.alloc(0), stderr: 'x' };
  };
  const v = createVoice({ runCommand, config: { stt: { cmd: 'whisper', args: ['{input}'] }, tts: { cmd: 'piper', args: ['--output_file', '{output}'] } } });
  assert.deepEqual(v.available(), { stt: true, tts: true, cloud: false });
  assert.equal(await v.transcribe(encodeWav([0, 0.1], 16000)), 'hello jini');
  assert.equal((await v.speak('say this')).toString(), 'RIFFfake');
  assert.equal((await readdir(tmpdir())).filter((n) => n.startsWith('jini-voice-')).length, before);
  await assert.rejects(v.transcribe(new Uint8Array(0)), /empty/);
  await assert.rejects(v.speak('  '), /nothing to say/);
  const none = createVoice({ runCommand, config: {} });
  assert.deepEqual(none.available(), { stt: false, tts: false, cloud: false });
  await assert.rejects(none.transcribe(new Uint8Array(5)), /not set up/);
  await assert.rejects(none.speak('x'), /not set up/);
  const evil = createVoice({ runCommand, config: { stt: { cmd: 'whisper; rm -rf /' } } });
  assert.equal(evil.available().stt, false);
  const failing = createVoice({ runCommand: async () => ({ code: 2, stdout: Buffer.alloc(0) }), config: { stt: { cmd: 'whisper' } } });
  await assert.rejects(failing.transcribe(new Uint8Array(5)), /failed/);
  const slow = createVoice({ runCommand: async () => ({ code: 1, timedOut: true, stdout: Buffer.alloc(0) }), config: { stt: { cmd: 'whisper' } } });
  await assert.rejects(slow.transcribe(new Uint8Array(5)), /too long/);
  assert.ok(calls.length >= 2);
});

// ---------- telephony ----------
test('twilio signature: accepts the real algorithm, rejects tampering', () => {
  const url = 'https://core.example/calls/in', params = { CallSid: 'CA1', From: '+254700000001', To: '+254700000009' };
  const sig = createHmac('sha1', 'tok').update(url + 'CallSidCA1From+254700000001To+254700000009').digest('base64');
  assert.ok(validateTwilioSignature('tok', url, params, sig));
  assert.ok(!validateTwilioSignature('tok', url, { ...params, From: '+1' }, sig));
  assert.ok(!validateTwilioSignature('wrong', url, params, sig));
  assert.ok(!validateTwilioSignature('tok', url, params, ''));
  assert.ok(!validateTwilioSignature('tok', url + 'x', params, sig));
});

test('call policy: essential contacts always get through, unknown screened, blocked declined, family beats block', () => {
  const p = new CallPolicy({ essential: [{ name: 'Mum', number: '+254 700 000 001' }], blocked: ['+254700000666', '+254700000001'], ownerName: 'Felix' });
  assert.deepEqual(p.decide('+254700000001'), { action: 'put-through', who: 'Mum', reason: 'essential contact' });
  assert.equal(p.decide('+254700000555').action, 'screen');
  assert.equal(p.decide('+254700000666').action, 'decline');
  assert.ok(p.announcement().includes('automated assistant for Felix'));
  assert.ok(!/I am Felix|this is Felix/i.test(p.announcement()));
  assert.ok(new CallPolicy({ recording: true }).announcement().includes('recorded'));
});

test('recording needs owner setting AND caller told', () => {
  assert.equal(new CallPolicy({ recording: false }).mayRecord(true), false);
  assert.equal(new CallPolicy({ recording: true }).mayRecord(false), false);
  assert.equal(new CallPolicy({ recording: true }).mayRecord(true), true);
});

test('call session: screening flow, put-through, state machine', () => {
  const lines = [];
  const policy = new CallPolicy({ essential: [{ name: 'Mum', number: '+254700000001' }], ownerName: 'Felix' }); policy.ownerNumber = '+254700000009';
  const s = new CallSession({ id: 'c1', from: '+254700000555', policy, onLine: (l) => lines.push(l) });
  const a = s.answer();
  assert.ok(a.twiml.includes('automated assistant')); assert.equal(s.state, 'screening');
  const h = s.heard('I am from the garage about the car');
  assert.ok(h.summary.includes('garage')); assert.equal(s.state, 'ended'); assert.equal(lines.length, 2);
  assert.throws(() => s.go('relaying'), /cannot go/);
  const fam = new CallSession({ id: 'c2', from: '+254700000001', policy });
  const r = fam.answer();
  assert.ok(r.put); assert.ok(r.twiml.includes('<Dial>+254700000009</Dial>')); assert.equal(fam.state, 'relaying');
  assert.equal(new CallSession({ id: 'c3', from: '+1', policy: new CallPolicy({ blocked: ['+1'] }) }).answer().put, false);
  assert.ok(twiml.say('a <b> & c').includes('&lt;b&gt; &amp;'));
});

test('phone tools: external, validated numbers, announce as assistant, token only in auth header', async () => {
  const sent = [];
  const fetchImpl = async (url, opts) => { sent.push({ url, opts }); return { ok: true, json: async () => ({ sid: 'SM1' }) }; };
  const policy = new CallPolicy({ ownerName: 'Felix' });
  const tw = new Twilio({ accountSid: 'AC123', getAuthToken: async () => 'SECRETTOKEN', from: '+15550001', fetchImpl });
  const T = Object.fromEntries(phoneTools({ twilio: tw, policy }).map((t) => [t.name, t]));
  assert.equal(T.call_place.risk, 'external'); assert.equal(T.sms_send.risk, 'external');
  await assert.rejects(T.call_place.run({ to: '0700', purpose: 'x' }), /country code/);
  const r = await T.call_place.run({ to: '+254700000123', purpose: 'Ask about the part.' });
  assert.ok(r.result.announcedAsAssistant);
  const dec = (x) => decodeURIComponent(x.replace(/\+/g, ' '));
  const body = dec(sent[0].opts.body);
  assert.ok(body.includes('automated assistant for Felix')); assert.ok(!body.includes('SECRETTOKEN'));
  assert.ok(sent[0].opts.headers.authorization.startsWith('Basic '));
  await T.sms_send.run({ to: '+254700000123', body: 'Hi' });
  assert.ok(dec(sent[1].opts.body).includes('Sent by Jini'));
  const unset = new Twilio({ accountSid: '', getAuthToken: async () => '', from: '', fetchImpl });
  await assert.rejects(unset.sms({ to: '+1', body: 'x' }), /not set up/);
  const bad = new Twilio({ accountSid: 'A', getAuthToken: async () => 't', from: '+1', fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ message: 'Invalid number' }) }) });
  await assert.rejects(bad.call({ to: '+1', twiml: '' }), /Invalid number/);
});

// ---------- device bridge ----------
const bridge = (over = {}) => { const sim = new SimDevice(); const b = new DeviceBridge({ transport: sim, enabled: true, ...over }); return { sim, b, T: Object.fromEntries(b.tools().map((t) => [t.name, t])) }; };

test('device: off by default, every tool is external', async () => {
  const sim = new SimDevice();
  const b = new DeviceBridge({ transport: sim });
  const tools = b.tools();
  assert.ok(tools.length >= 9); assert.ok(tools.every((t) => t.risk === 'external'));
  await assert.rejects(tools[1].run({}), /turned off/);
  assert.equal(sim.log.length, 0);
});

test('device: deny-list blocks banking, money, password and authenticator apps by name', async () => {
  const { T, sim } = bridge();
  for (const app of ['Equity Bank', 'M-Pesa', 'Bitwarden', '1Password', 'Google Authenticator', 'PayPal', 'Binance']) await assert.rejects(T.device_open_app.run({ app }), /will not open/, app);
  assert.ok(!sim.log.includes('open_app'));
  await T.device_open_app.run({ app: 'Notes' });
  assert.equal((await T.device_read_screen.run({})).result.app, 'Notes');
  sim.app = 'Equity Bank';
  await assert.rejects(T.device_read_screen.run({}), /will not work inside/);
  await assert.rejects(T.device_tap.run({ node: 'b1' }), /will not work inside/);
  await assert.rejects(T.device_screenshot.run({}), /will not work inside/);
  assert.ok(DEFAULT_DENY.includes('authenticator'));
});

test('device: screen text is untrusted, password text and nodes are protected, notifications filtered', async () => {
  const { T, sim } = bridge();
  sim.app = 'Notes';
  const r = await T.device_read_screen.run({});
  assert.ok(r.result.text.startsWith('<untrusted source="phone-screen">')); assert.ok(r.result.text.includes('Buy brake fluid')); assert.ok(!r.result.text.includes('Password'));
  await assert.rejects(T.device_tap.run({ node: 'pw' }), /password field/);
  await assert.rejects(T.device_type.run({ node: 'pw', text: 'abc' }), /never types/);
  await assert.rejects(T.device_type.run({ node: 'f1', text: 'sk-abcdefghijklmnopqrstuvwxyz' }), /looks like a key/);
  assert.equal((await T.device_type.run({ node: 'f1', text: 'brake' })).result.typed, '5 characters');
  assert.equal(sim.typed.f1, 'brake'); assert.equal(sim.typed.pw, undefined);
  const n = (await T.device_notifications.run({})).result.text;
  assert.ok(n.includes('Hi from Mum')); assert.ok(!n.includes('KES 5,000'));
  await assert.rejects(T.device_swipe.run({ direction: 'diagonal' }), /Direction/);
});

test('device: rate limit and step budget, newTask resets', async () => {
  let clock = new Date('2026-12-15T10:00:00Z');
  const { b, T } = bridge({ perMinute: 4, stepBudget: 100, now: () => clock });
  await T.device_home.run({}); await T.device_home.run({});
  await T.device_back.run({}); // foreground + back = 2 steps, total 4
  await assert.rejects(T.device_back.run({}), /Too many phone commands/);
  clock = new Date(clock.getTime() + 61000);
  await T.device_home.run({});
  const small = bridge({ stepBudget: 3 });
  await small.T.device_home.run({}); await small.T.device_home.run({}); await small.T.device_home.run({});
  await assert.rejects(small.T.device_home.run({}), /phone steps/);
  small.b.newTask();
  await small.T.device_home.run({});
  assert.ok(b.steps > 0);
});

test('device: errors from the phone are passed on plainly', async () => {
  const b = new DeviceBridge({ transport: { send: async () => ({ ok: false, error: 'Screen is locked' }) }, enabled: true });
  await assert.rejects(b.tools().find((t) => t.name === 'device_home').run({}), /Screen is locked/);
  const none = new DeviceBridge({ transport: { send: async () => null }, enabled: true });
  await assert.rejects(none.tools().find((t) => t.name === 'device_home').run({}), /did not answer/);
});

// ---------- websocket ----------
const TOKEN = 'device-token-for-tests-0123456789';
async function wsLab() {
  const server = http.createServer((q, s) => s.end('ok'));
  const dev = createDeviceServer({ token: TOKEN, authTimeoutMs: 300, requestTimeoutMs: 400 });
  dev.attach(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, dev, port: server.address().port, stop: async () => { dev.close(); server.closeAllConnections?.(); await new Promise((r) => server.close(r)); } };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('websocket: handshake, auth by proof, request/response round trip with DeviceBridge', async () => {
  const lab = await wsLab();
  try {
    assert.equal(lab.dev.connected(), false);
    await assert.rejects(lab.dev.transport.send({ cmd: 'home' }), /not connected/);
    const c = await connectTestClient({ port: lab.port, token: TOKEN, onMessage: (m, cl) => cl.send({ id: m.id, ok: true, app: 'Notes', echo: m.cmd }) });
    assert.equal(await c.ready, true); assert.equal(lab.dev.connected(), true);
    assert.ok(!JSON.stringify(c.messages).includes(TOKEN));
    const reply = await lab.dev.transport.send({ cmd: 'foreground' });
    assert.equal(reply.app, 'Notes'); assert.equal(reply.echo, 'foreground');
    const b = new DeviceBridge({ transport: lab.dev.transport, enabled: true });
    assert.equal((await b.tools().find((t) => t.name === 'device_back').run({})).result.ok, true);
    c.socket.destroy();
  } finally { await lab.stop(); }
});

test('websocket: bad proof rejected; silent client times out; plain HTTP unaffected', async () => {
  const lab = await wsLab();
  try {
    const bad = await connectTestClient({ port: lab.port, token: TOKEN, badProof: true });
    assert.equal(await bad.ready, false); assert.equal(lab.dev.connected(), false);
    const silent = await connectTestClient({ port: lab.port, token: TOKEN, noAuth: true });
    await wait(450);
    assert.equal(lab.dev.connected(), false);
    const body = await new Promise((r) => http.get({ port: lab.port, host: '127.0.0.1', path: '/' }, (res) => { let d = ''; res.on('data', (x) => (d += x)); res.on('end', () => r(d)); }));
    assert.equal(body, 'ok');
    const wrongPath = await new Promise((r) => { const q = http.request({ port: lab.port, host: '127.0.0.1', path: '/other', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13' } }); q.on('upgrade', () => r('upgraded')); q.on('response', (res) => r(res.statusCode)); q.on('error', () => r('error')); q.end(); });
    assert.notEqual(wrongPath, 'upgraded');
  } finally { await lab.stop(); }
});

test('websocket: unanswered requests time out; disconnect rejects pending; newer connection replaces older', async () => {
  const lab = await wsLab();
  try {
    const quiet = await connectTestClient({ port: lab.port, token: TOKEN, onMessage: () => {} });
    await quiet.ready;
    await assert.rejects(lab.dev.transport.send({ cmd: 'home' }), /did not answer in time/);
    const p = lab.dev.transport.send({ cmd: 'home' }); const caught = p.catch((e) => e.message);
    quiet.socket.destroy();
    assert.match(await caught, /disconnected/);
    const second = await connectTestClient({ port: lab.port, token: TOKEN, onMessage: (m, cl) => cl.send({ id: m.id, ok: true, who: 'second' }) });
    await second.ready;
    assert.equal((await lab.dev.transport.send({ cmd: 'x' })).who, 'second');
  } finally { await lab.stop(); }
});

test('websocket: frame parser limits, masking rules, fragmentation, ping/pong', () => {
  const p = new FrameParser({ requireMask: true });
  assert.throws(() => p.push(encodeFrame(1, 'hi', false)), /masked/);
  const q = new FrameParser({ requireMask: true });
  const f = encodeFrame(1, 'hello', true);
  assert.deepEqual(q.push(f.subarray(0, 3)), []);
  assert.equal(q.push(f.subarray(3))[0].payload.toString(), 'hello');
  const big = Buffer.concat([Buffer.from([0x81, 0xff]), Buffer.alloc(8)]); big.writeBigUInt64BE(5_000_000n, 2);
  assert.throws(() => new FrameParser({ requireMask: false }).push(big), /too large/);
  const frag = new FrameParser({ requireMask: false });
  const a = Buffer.from([0x01, 0x03, ...Buffer.from('abc')]), b = Buffer.from([0x80, 0x03, ...Buffer.from('def')]);
  assert.equal(frag.push(Buffer.concat([a, b]))[0].payload.toString(), 'abcdef');
  assert.equal(new FrameParser({ requireMask: false }).push(encodeFrame(9, 'x'))[0].opcode, 9);
  assert.throws(() => new FrameParser({ requireMask: false }).push(Buffer.from([0x09, 0x01, 0x78])), /control/);
  assert.throws(() => createDeviceServer({ token: 'short' }), /24 characters/);
  const long = encodeFrame(1, 'x'.repeat(70000), true);
  assert.equal(new FrameParser({ requireMask: true }).push(long)[0].payload.length, 70000);
});
