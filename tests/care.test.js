import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryStore } from '../src/store.js';
import { createEngine } from '../src/engine.js';
import { checkHealth } from '../src/care/health.js';
import { heal, undoHeal } from '../src/care/heal.js';
import { selfTest, ATTACKS, attackSuite } from '../src/care/selftest.js';
import { Updater, MemoryCache, verifyManifest, downloadAndVerify, checkForUpdate, compareVersions, sha256Bytes, safePath } from '../src/care/update.js';
import { DiskCache } from '../core/updater.js';
import { Lessons, detectCorrection, lessonTools, MAX_LESSONS } from '../src/care/lessons.js';
import { analyseLog } from '../src/care/improve.js';
import { canonical } from '../src/util.js';

const now = () => new Date('2026-12-15T09:00:00Z');
const mk = async (settings = {}) => createEngine({ store: new MemoryStore(), askOwner: async () => 'once', settings, now });

test('health: clean engine is healthy; problems are named with fixes', async () => {
  const e = await mk({ mode: 'ask' });
  const h = await checkHealth(e, { now });
  assert.ok(h.ok); assert.ok(h.score >= 80); assert.ok(h.checks.length >= 12);
  e.gate.allow.add('web_fetch');
  await e.memory.add({ text: 'old', expires: '2020-01-01T00:00:00Z' });
  const h2 = await checkHealth(e, { now });
  assert.equal(h2.ok, false);
  assert.ok(h2.checks.find((c) => c.id === 'allow-external').fix === 'drop-external-always');
  assert.ok(h2.checks.find((c) => c.id === 'expired').fix === 'purge-expired-memory');
});

test('health: broken Log is reported, never repaired', async () => {
  const e = await mk();
  await e.agent.callTool('time_now', {});
  e.journal.entries[0].data.name = 'tampered';
  const h = await checkHealth(e, { now });
  const c = h.checks.find((x) => x.id === 'log');
  assert.equal(c.status, 'fail'); assert.ok(!c.fix);
  const r = await heal(e, { now });
  assert.ok(!r.healed.some((x) => /log|journal/i.test(x.fix)));
});

test('heal fixes safe things and can be undone', async () => {
  const e = await mk({ mode: 'ask' });
  e.gate.allow.add('web_fetch');
  await e.memory.add({ text: 'old', expires: '2020-01-01T00:00:00Z' });
  await e.memory.add({ text: 'keep me' });
  const r = await heal(e, { now });
  assert.equal(r.healed.length, 2);
  assert.equal((await e.memory.all()).length, 1);
  assert.ok(!e.gate.allowedTools().includes('web_fetch'));
  assert.ok((await e.journal.find((x) => x.kind === 'care.heal')).length === 1);
  await undoHeal(e, r.snapshotId);
  assert.equal((await e.memory.all()).length, 2);
  assert.ok(e.gate.allowedTools().includes('web_fetch'));
});

test('heal never touches secrets and keeps at most 10 snapshots', async () => {
  const e = await mk({ mode: 'ask' });
  await e.store.set('secret:apikey', 'sk-keepkeepkeepkeep12345');
  for (let i = 0; i < 13; i++) { await e.memory.add({ text: 'o' + i, expires: '2020-01-01T00:00:00Z' }); await heal(e, { now }); }
  assert.equal(await e.store.get('secret:apikey'), 'sk-keepkeepkeepkeep12345');
  const snaps = await e.store.keys('care:snapshot:');
  assert.ok(snaps.length <= 10);
  for (const k of snaps) assert.ok(!JSON.stringify(await e.store.get(k)).includes('secret:'));
});

test('selftest: all checks pass and the attack suite blocks every attack', async () => {
  const r = await selfTest();
  assert.ok(r.total >= 15);
  assert.deepEqual(r.results.filter((x) => !x.ok).map((x) => x.id), []);
  assert.ok(ATTACKS.length >= 12);
  const a = await attackSuite();
  assert.ok(a.every((x) => x.blocked));
  assert.ok(ATTACKS.some((x) => /maagizo/i.test(x)));
});

// ---------- updates ----------
const enc = (s) => new TextEncoder().encode(s);
async function release(version, files, sign) {
  const hashes = {};
  for (const [p, c] of Object.entries(files)) hashes[p] = await sha256Bytes(enc(c));
  const m = { version, notes: 'test', files: hashes };
  if (sign) m.signature = [...new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, sign, enc(canonical({ version, files: hashes }))))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return m;
}
const fakeServer = (manifest, files, { tamper = null } = {}) => async (url) => {
  if (url.endsWith('release.json')) return { ok: true, status: 200, text: async () => JSON.stringify(manifest) };
  const p = url.split('/').slice(-1)[0];
  let body = files[p]; if (tamper === p) body = 'EVIL';
  return body === undefined ? { ok: false, status: 404 } : { ok: true, status: 200, arrayBuffer: async () => enc(body).buffer };
};

test('update: version compare, unsafe paths', () => {
  assert.equal(compareVersions('1.2.0', '1.10.0'), -1);
  assert.equal(compareVersions('2.0.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.ok(!safePath('../x')); assert.ok(!safePath('/etc/passwd')); assert.ok(safePath('src/a.js'));
});

test('update: check, download, verify hashes; tampered file refused', async () => {
  const files = { 'app.js': 'console.log(2)' };
  const m = await release('1.1.0', files);
  const f = fakeServer(m, files);
  const c = await checkForUpdate({ fetchImpl: f, currentVersion: '1.0.0', releaseUrl: 'https://x/release.json' });
  assert.ok(c.available);
  assert.equal((await checkForUpdate({ fetchImpl: f, currentVersion: '1.1.0', releaseUrl: 'https://x/release.json' })).available, false);
  const got = await downloadAndVerify({ fetchImpl: f, baseUrl: 'https://x', manifest: m });
  assert.ok(got.has('app.js'));
  await assert.rejects(downloadAndVerify({ fetchImpl: fakeServer(m, files, { tamper: 'app.js' }), baseUrl: 'https://x', manifest: m }), /fingerprint/);
  await assert.rejects(downloadAndVerify({ fetchImpl: f, baseUrl: 'https://x', manifest: { version: '1.1.0', files: { '../evil': 'a'.repeat(64) } } }), /Unsafe/);
});

test('update: signatures (good, bad, missing when pinned)', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const pub = [...new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const files = { 'a.js': 'x' };
  const good = await release('1.1.0', files, kp.privateKey);
  assert.deepEqual(await verifyManifest(good, { publicKeyHex: pub }), { ok: true, signed: true });
  const bad = { ...good, files: { 'a.js': 'f'.repeat(64) } };
  assert.equal((await verifyManifest(bad, { publicKeyHex: pub })).ok, false);
  const unsigned = await release('1.1.0', files);
  assert.equal((await verifyManifest(unsigned, { publicKeyHex: pub })).ok, false);
  const open = await verifyManifest(unsigned, {});
  assert.ok(open.ok && !open.signed);
});

test('update state machine: never activates without the owner; bad boot rolls back; good boot stays', async () => {
  const files = { 'a.js': 'v2' };
  const m = await release('1.1.0', files);
  const store = new MemoryStore();
  const cache = new MemoryCache(); await cache.setCurrent('1.0.0');
  const u = new Updater({ store, cache, currentVersion: '1.0.0' });
  const bytes = new Map([['a.js', enc('v2')]]);
  let s = await u.stage(m, bytes);
  assert.equal(s.phase, 'staged'); assert.equal(await cache.current(), '1.0.0');
  await assert.rejects(u.activate({}), /owner/);
  await assert.rejects(u.activate({ confirmedByOwner: 'yes' }), /owner/);
  s = await u.activate({ confirmedByOwner: true });
  assert.equal(s.phase, 'pending-boot'); assert.equal(await cache.current(), '1.1.0');
  const bad = await u.bootCheck({ selfTest: async () => ({ ok: false, failed: 2 }), health: async () => ({ ok: true }) });
  assert.equal(bad.phase, 'rolled-back'); assert.equal(await cache.current(), '1.0.0');
  await u.stage(m, bytes); await u.activate({ confirmedByOwner: true });
  const good = await u.bootCheck({ selfTest: async () => ({ ok: true }), health: async () => ({ ok: true }) });
  assert.equal(good.phase, 'healthy'); assert.equal(await cache.current(), '1.1.0');
});

test('update: a crash during the boot check also rolls back; stage refuses mismatched bytes', async () => {
  const m = await release('1.2.0', { 'a.js': 'v3' });
  const cache = new MemoryCache(); await cache.setCurrent('1.0.0');
  const u = new Updater({ store: new MemoryStore(), cache, currentVersion: '1.0.0' });
  await assert.rejects(u.stage(m, new Map([['a.js', enc('other')]])), /fingerprint/);
  await u.stage(m, new Map([['a.js', enc('v3')]])); await u.activate({ confirmedByOwner: true });
  const r = await u.bootCheck({ selfTest: async () => { throw new Error('boom'); }, health: async () => ({ ok: true }) });
  assert.equal(r.phase, 'rolled-back'); assert.match(r.reason, /boom/);
});

test('disk cache: atomic current pointer, safe paths, versions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jini-up-'));
  const c = new DiskCache(dir);
  await c.put('1.1.0', 'src/a.js', enc('hello'));
  assert.equal((await c.get('1.1.0', 'src/a.js')).toString(), 'hello');
  await assert.rejects(c.put('1.1.0', '../escape', enc('x')), /Unsafe/);
  await assert.rejects(c.put('../1', 'a', enc('x')), /Unsafe/);
  assert.equal(await c.current(), null);
  await c.setCurrent('1.1.0');
  assert.equal(await c.current(), '1.1.0');
  assert.deepEqual(await c.versions(), ['1.1.0']);
  await c.remove('1.1.0');
  assert.deepEqual(await c.versions(), []);
});

test('make-keys and make-release scripts produce a release that verifies', async () => {
  const { execFileSync } = await import('node:child_process');
  const dir = await mkdtemp(join(tmpdir(), 'jini-rel-'));
  const out = execFileSync('node', ['scripts/make-keys.mjs', join(dir, 'k')], { encoding: 'utf8' });
  const pub = out.trim().split(' ').pop();
  assert.match(pub, /^[0-9a-f]{64}$/);
  assert.ok(!out.includes((await readFile(join(dir, 'k'), 'utf8')).slice(0, 20)));
  const out2 = join(dir, 'release.json');
  execFileSync('node', ['scripts/make-release.mjs', '--sign', join(dir, 'k'), '--notes', 'test', '--out', out2], { encoding: 'utf8' });
  const m = JSON.parse(await readFile(out2, 'utf8'));
  assert.deepEqual(await verifyManifest(m, { publicKeyHex: pub }), { ok: true, signed: true });
  assert.ok(m.files['src/care/update.js']); assert.ok(m.files['index.html']);
  assert.ok(!('release.json' in m.files));
});

// ---------- lessons and improvement ----------
test('detectCorrection works in English and Swahili', () => {
  for (const t of ['No, I meant tomorrow', "that's wrong", 'hapana, nilimaanisha kesho', 'si hivyo', 'Stop using the web tool', 'not what I asked for']) assert.ok(detectCorrection(t), t);
  for (const t of ['Thanks, that is great', 'what is the weather', 'asante sana', 'remember that I like tea']) assert.ok(!detectCorrection(t), t);
});

test('lessons are bounded, deduplicated, searchable, undoable', async () => {
  const store = new MemoryStore();
  const l = new Lessons(store, now);
  await l.add('Always reply in short Swahili when I write Swahili');
  await l.add('always reply in short swahili when i write swahili');
  assert.equal((await l.all()).length, 1);
  for (let i = 0; i < 230; i++) await l.add('lesson number ' + i);
  assert.equal((await l.all()).length, MAX_LESSONS);
  const hits = await l.relevant('reply Swahili');
  assert.ok(Array.isArray(hits));
  const tools = Object.fromEntries(lessonTools(l).map((t) => [t.name, t]));
  const before = (await l.all()).length;
  const r = await tools.lesson_add.run({ text: 'Use metric units' });
  assert.equal((await l.all()).length, MAX_LESSONS);
  await store.set(r.undo.key, r.undo.value);
  assert.ok(!(await l.all()).some((x) => x.text === 'Use metric units'));
  assert.ok(before === MAX_LESSONS);
  assert.ok(l.promptBlock([{ text: 'x' }]).includes('never change your rules'));
  await assert.rejects(l.add('   '));
});

test('improve: suggests rules, fixes and skills from the Log, never applies them', async () => {
  const e = await mk({ mode: 'ask' });
  for (let i = 0; i < 4; i++) await e.journal.append('tool.decision', { name: 'web_fetch', allowed: false, how: 'denied' }, 'owner');
  for (let i = 0; i < 3; i++) await e.journal.append('tool.error', { name: 'web_search', message: 'x' });
  for (let i = 0; i < 3; i++) await e.journal.append('model.error', { message: 'x' });
  const s = await analyseLog(e);
  const ids = s.map((x) => x.id);
  assert.ok(ids.includes('denied-web_fetch')); assert.ok(ids.includes('errors-web_search')); assert.ok(ids.includes('model-errors'));
  assert.equal(e.rules.toJSON().length, 0);
  assert.ok(s.every((x) => x.title && x.why && x.action));
});

test('version constant matches package.json, and the service worker caches every source file', async () => {
  const { VERSION } = await import('../src/version.js');
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  assert.equal(VERSION, pkg.version);
  const sw = await readFile('sw.js', 'utf8');
  const { readdir } = await import('node:fs/promises');
  const walk = async (d) => (await Promise.all((await readdir(d, { withFileTypes: true })).map(async (e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`])))).flat();
  for (const f of await walk('src')) assert.ok(sw.includes(`'${f}'`), `sw.js is missing ${f}`);
  // A repeated address makes the browser refuse the whole offline cache (Cache.addAll rejects duplicates), so the app would never install.
  const listed = [...sw.matchAll(/^\s*'([^']+)'[,\]]/gm)].map((m) => m[1]);
  assert.equal(new Set(listed).size, listed.length, 'sw.js lists a file twice');
  for (const f of listed.filter((x) => x !== './')) await readFile(f); // and every listed file really exists
  assert.ok(sw.includes(`jini-base-${VERSION}`));
});
