// Jini Core: the always-on part. Same engine as the phone app, running on a computer you control.
// It runs missions and routines in the background and waits for your approval on your phone.
// No dependencies. Every API call needs your token.

import http from 'node:http';
import { timingSafeEqual, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { createEngine } from '../src/engine.js';
import { dueRoutines } from '../src/scheduler.js';
import { runSkill } from '../src/skills.js';
import { Notifier } from './notifier.js';
import { suggestSkills } from '../src/learn.js';
import { ApprovalHub } from './approvals.js';
import { Webhooks } from './webhooks.js';
import { Triggers } from './triggers.js';
import { Telegram } from './telegram.js';
import { Router } from './router.js';
import { WhatsApp } from './whatsapp.js';
import { Digest } from './digest.js';
import { DiskCache } from './updater.js';
import { Updater, MemoryCache } from '../src/care/update.js';
import { createDeviceServer } from './device-server.js';
import { applyExtras, DEFAULT_CONFIG } from './extras.js';
import { extraApi } from './api-extra.js';
import { randomBytes as rb } from 'node:crypto';
import { tmpdir } from 'node:os';
import { readdir, stat, mkdtemp } from 'node:fs/promises';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };
const APP_FILES = new Set(['index.html', 'app.js', 'style.css', 'sw.js', 'manifest.webmanifest']);
const APPROVAL_TIMEOUT_MS = 10 * 60_000;
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export async function createCore({ store, token, appDir = null, origin = '', fetchImpl, now = () => new Date(), routineEveryMs = 30_000, notifier = null, home = null, deps = {}, startTelegram = true }) {
  if (!token || token.length < 24) throw new Error('The access token must be at least 24 characters.');
  const hub = new ApprovalHub({ now });
  const approvals = hub;     // kept under the old name for callers that used it
  const runs = new Map();    // id -> { status, text, events, error }
  const fails = new Map();   // ip -> [timestamps]
  let note = notifier;
  let router = null;
  let whatsapp = null;

  const askOwner = ({ tool, args, reason, risk }) => hub.request({ tool, args, reason, risk });
  hub.on((type, a) => {
    if (type !== 'request') return;
    if (router && !router.shouldNotify({ essential: a.tool.risk === 'external' })) return;
    note?.send('Jini needs approval', `${a.tool.name} (${a.tool.risk}). Open Jini to allow or deny.`, { priority: a.tool.risk === 'external' ? 4 : 3 });
  });

  const engine = await createEngine({ store, fetchImpl, askOwner, now, settings: (await store.get('settings')) || {} });
  await engine.connectMcp();
  if (!note) note = new Notifier({ url: engine.settings.notifyUrl || '', fetchImpl });

  // ----- Power tools, settings and helpers -----
  const pkgVersion = JSON.parse(await readFile(join(new URL('..', import.meta.url).pathname, 'package.json'), 'utf8')).version;
  const getConfig = async () => ({ ...DEFAULT_CONFIG, ...((await store.get('core-config')) || {}) });
  let deviceToken = await store.get('secret:device-token');
  if (!deviceToken) { deviceToken = rb(24).toString('base64url'); await store.set('secret:device-token', deviceToken); }
  const deviceServer = createDeviceServer({ token: deviceToken });
  const trashDir = home ? join(home, 'trash') : join(await mkdtemp(join(tmpdir(), 'jini-core-')), 'trash');
  let extras = null;
  let config = await getConfig();
  const setConfig = async (next) => { await store.set('core-config', next); config = next; await rewire(); };
  async function rewire() {
    if (extras) await extras.closeBrowser();
    extras = await applyExtras({ engine, store, fetchImpl, config, deviceTransport: deviceServer.transport, trashDir, deps });
    extras.deviceConnected = () => deviceServer.connected();
    router = new Router({ engine, hub, allow: { telegram: (config.telegram?.ownerIds || []).map(String), whatsapp: (config.whatsapp?.ownerNumbers || []).map((n) => String(n).replace(/\D/g, '')) }, quiet: config.quiet, now });
    const oldWa = whatsapp; oldWa?.close();
    whatsapp = (fetchImpl && config.whatsapp?.phoneNumberId && (config.whatsapp.ownerNumbers || []).length)
      ? new WhatsApp({ fetchImpl, getToken: async () => store.get('secret:whatsapp-token'), getAppSecret: async () => store.get('secret:whatsapp-appsecret'), getVerifyToken: async () => store.get('secret:whatsapp-verify'),
        phoneNumberId: config.whatsapp.phoneNumberId, ownerNumbers: config.whatsapp.ownerNumbers, hub, now, onText: async (m) => (await router.handle(m)).reply })
      : null;
    if (whatsapp && oldWa) { whatsapp.lastInbound = oldWa.lastInbound; whatsapp.seen = oldWa.seen; }
    webhooks.hooks = config.hooks || {};
  }
  const hookAction = async (ev) => {
    const a = ev.action || { type: 'notify' };
    if (engine.locked) return;
    if (a.type === 'routine' && a.skill) { const sk = await engine.skills.find(a.skill); if (sk) await runSkill(sk, engine.agent); }
    else { const r = await engine.quarantine.read(ev.raw, { source: `webhook:${ev.hook}`, question: 'What happened, in one or two plain sentences?' }); note?.send(`Jini hook: ${ev.hook}`, r.summary.slice(0, 200)); }
    await triggers.onWebhook(ev.hook, ev.payload);
  };
  const webhooks = new Webhooks({ hooks: config.hooks || {}, now, onEvent: hookAction });
  const triggers = new Triggers({
    store, engine, now,
    readDir: async (dir) => { const out = []; for (const n of await readdir(dir)) { try { const st = await stat(join(dir, n)); if (st.isFile()) out.push({ name: n, mtime: st.mtimeMs, size: st.size }); } catch { /* vanished */ } } return out; },
    fire: async (t, payload) => {
      if (t.skill) { const sk = await engine.skills.find(t.skill); if (sk) return void (await runSkill(sk, engine.agent)); }
      if (t.mission) { const m = await engine.missions.create(String(t.mission), {}); note?.send('Jini drafted a mission', `${m.goal.slice(0, 100)} - waiting for your approval.`); return; }
      note?.send('Jini trigger', `${t.type} trigger fired${payload?.changed ? ': ' + payload.changed.slice(0, 3).join(', ') : ''}.`);
    },
  });
  const updaterHome = home ? new DiskCache(home) : new MemoryCache();
  const updater = new Updater({ store, cache: updaterHome, currentVersion: pkgVersion, now, journal: engine.journal });
  async function lockAll(reason) { hub.denyAll('lock'); await engine.panic(reason); note?.send('Jini is locked', reason.slice(0, 150), { priority: 5 }); }
  await rewire();
  try { await updater.bootCheck({ selfTest: () => engine.care.selfTest(), health: () => engine.care.health() }); } catch { /* an update check must never stop Core from starting */ }
  const extraHandler = extraApi({ engine, hub, store, getConfig: async () => config, setConfig, getExtras: () => extras, updater, triggers, fetchImpl, pkgVersion, lockAll, deviceToken: () => deviceToken });

  let telegram = null;
  async function startChannels() {
    const tgToken = await store.get('secret:telegram');
    if (startTelegram && tgToken && (config.telegram?.ownerIds || []).length && fetchImpl) {
      telegram = new Telegram({ fetchImpl, getToken: async () => store.get('secret:telegram'), ownerIds: config.telegram.ownerIds, hub, now, onText: async (m) => (await router.handle(m)).reply });
      telegram.start();
    }
  }

  const persist = () => store.set('settings', engine.exportSettings());
  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  const readBody = (req) => new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => { n += c.length; if (n > 1_000_000) { reject(Object.assign(new Error('Request too large.'), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('Body must be JSON.'), { code: 400 })); } });
  });

  function startRun(text, history = []) {
    const id = randomBytes(6).toString('hex');
    const run = { id, status: 'running', text: '', events: [] };
    runs.set(id, run);
    if (runs.size > 50) runs.delete(runs.keys().next().value);
    engine.agent.run(text, { history: history.slice(-16), onText: (t) => { run.text += t; } })
      .then((r) => { run.status = r.error ? 'error' : 'done'; run.result = r; })
      .catch((e) => { run.status = 'error'; run.error = String(e.message || e); })
      ;
    return run;
  }

  // Missions run in the background and tell your phone when they need you.
  function startMission(id, resuming) {
    const go = resuming ? engine.missions.resume(id) : engine.missions.run(id);
    go.then((m) => note?.send(m.status === 'done' ? 'Jini finished a mission' : 'Jini paused a mission', m.status === 'done' ? m.goal.slice(0, 100) : (m.pauseReason || 'Waiting for you.').slice(0, 150)))
      .catch((e) => note?.send('Jini mission problem', String(e.message).slice(0, 150)));
  }

  async function api(req, res, url) {
    const m = (re) => url.pathname.match(re);
    const method = req.method;
    let x;
    if (method === 'GET' && url.pathname === '/api/state') {
      const missions = await engine.missions.list();
      return json(res, 200, {
        mode: engine.gate.mode, provider: engine.settings.provider, model: engine.settings.model,
        pending: hub.size, locked: engine.locked, usage: await engine.meter.today(), notify: note.enabled,
        missions: missions.map((q) => ({ id: q.id, goal: q.goal, status: q.status, pauseReason: q.pauseReason })),
        mcp: engine.settings.mcp.map((s) => ({ id: s.id, name: s.name, ok: !engine.mcpErrors[s.id], error: engine.mcpErrors[s.id] })),
      });
    }
    if (method === 'POST' && url.pathname === '/api/chat') {
      const b = await readBody(req);
      if (!String(b.text || '').trim()) return json(res, 400, { error: 'Send some text.' });
      return json(res, 202, { runId: startRun(String(b.text), Array.isArray(b.history) ? b.history : []).id });
    }
    if ((x = m(/^\/api\/runs\/([a-f0-9]+)$/)) && method === 'GET') {
      const run = runs.get(x[1]);
      return run ? json(res, 200, { status: run.status, text: run.result?.text ?? run.text, error: run.error }) : json(res, 404, { error: 'No such run.' });
    }
    if (method === 'GET' && url.pathname === '/api/approvals') {
      return json(res, 200, hub.pending().map(({ id, tool, args, reason, summary, created, expiresAt }) => ({ id, tool, args, reason, summary, created, expiresAt })));
    }
    if ((x = m(/^\/api\/approvals\/([a-f0-9]+)$/)) && method === 'POST') {
      const { decision } = await readBody(req);
      if (!['once', 'always', 'deny'].includes(decision)) return json(res, 400, { error: 'Decision must be once, always or deny.' });
      const r = hub.answer(x[1], decision, { channel: 'app', authenticated: true });
      if (!r.ok) return json(res, 404, { error: 'That request is no longer waiting.' });
      if (r.decision === 'always') await persist();
      return json(res, 200, { ok: true, decision: r.decision });
    }
    if (method === 'GET' && url.pathname === '/api/log') {
      const n = Math.min(Number(url.searchParams.get('limit')) || 50, 500);
      return json(res, 200, await engine.journal.tail(n));
    }
    if (method === 'GET' && url.pathname === '/api/log/verify') return json(res, 200, await engine.journal.verify());
    if (method === 'POST' && url.pathname === '/api/undo') {
      const { seq } = await readBody(req);
      try { return json(res, 200, await engine.agent.undo(Number(seq))); } catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (method === 'GET' && url.pathname === '/api/suggestions') {
      return json(res, 200, suggestSkills(await engine.journal.tail(5000), { existing: await engine.skills.all() }));
    }
    if (method === 'GET' && url.pathname === '/api/missions') return json(res, 200, await engine.missions.list());
    if (method === 'POST' && url.pathname === '/api/missions') {
      const b = await readBody(req);
      try { return json(res, 201, await engine.missions.create(b.goal, { profile: b.profile, maxSteps: b.maxSteps, maxModelCalls: b.maxModelCalls, deadlineMinutes: b.deadlineMinutes, manualText: b.manualText })); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    if ((x = m(/^\/api\/missions\/([^/]+)\/(approve|run|resume|cancel)$/)) && method === 'POST') {
      try {
        if (x[2] === 'approve') return json(res, 200, await engine.missions.approve(x[1]));
        if (x[2] === 'cancel') return json(res, 200, await engine.missions.cancel(x[1]));
        const mm = await engine.missions.get(x[1]);
        if (!mm) return json(res, 404, { error: 'No such mission.' });
        if (!(mm.status === 'approved' || (x[2] === 'resume' && mm.status === 'paused'))) return json(res, 400, { error: `This mission is ${mm.status}.` });
        startMission(x[1], x[2] === 'resume');
        return json(res, 202, { started: true });
      } catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (method === 'GET' && url.pathname === '/api/settings') {
      const { search, ...rest } = engine.exportSettings();
      return json(res, 200, { ...rest, search, hasKey: !!(await store.get('secret:apikey')) });
    }
    if (method === 'PUT' && url.pathname === '/api/settings') {
      const b = await readBody(req);
      const patch = {};
      for (const k of ['provider', 'baseUrl', 'model', 'mode', 'rules', 'priceIn', 'priceOut', 'dailyCost', 'dailyTokens', 'search', 'notifyUrl']) if (k in b) patch[k] = b[k];
      try {
        await engine.applySettings(patch);
        if (typeof b.apiKey === 'string' && b.apiKey.trim()) { await store.set('secret:apikey', b.apiKey.trim()); await engine.setModel(); }
        if ('notifyUrl' in patch) note.url = patch.notifyUrl;
        await persist();
        return json(res, 200, { ok: true });
      } catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (url.pathname === '/api/vault') {
      if (method === 'GET') {
        const v = await store.get('vault:blob');
        return v ? json(res, 200, v) : json(res, 404, { error: 'No vault saved here yet.' });
      }
      if (method === 'PUT') {
        const b = await readBody(req);
        if (b.format !== 'jini-vault' || typeof b.data !== 'string') return json(res, 400, { error: 'That is not a Jini vault file.' });
        const cur = await store.get('vault:blob');
        if (cur && req.headers['if-match'] !== String(cur.rev)) return json(res, 409, { error: 'Another device saved a newer vault. Download it first.', rev: cur.rev });
        const next = { ...b, rev: (cur?.rev || 0) + 1 };
        await store.set('vault:blob', next);
        return json(res, 200, { rev: next.rev });
      }
    }
    const handled = await extraHandler(req, res, url, { json, readBody });
    if (handled !== false) return;
    return json(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const cors = origin ? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, content-type, if-match', 'access-control-allow-methods': 'GET, POST, PUT, OPTIONS', vary: 'Origin' } : {};
    for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);
    res.setHeader('x-content-type-options', 'nosniff');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    try {
      if (url.pathname === '/health') return json(res, 200, { ok: true });
      if (url.pathname === '/whatsapp' && req.method === 'GET') {
        if (!whatsapp) return json(res, 404, { error: 'Not set up.' });
        const r = await whatsapp.verify(Object.fromEntries(url.searchParams));
        res.writeHead(r.status, { 'content-type': 'text/plain' }); return res.end(r.body);
      }
      if (url.pathname === '/whatsapp' && req.method === 'POST') {
        if (!whatsapp) return json(res, 404, { error: 'Not set up.' });
        const chunks = []; let n = 0;
        for await (const c of req) { n += c.length; if (n > 270_000) return json(res, 413, { error: 'Too large.' }); chunks.push(c); }
        const r = await whatsapp.receive(Object.fromEntries(Object.entries(req.headers)), Buffer.concat(chunks).toString('utf8'));
        res.writeHead(r.status); return res.end();
      }
      if (req.method === 'POST' && url.pathname.startsWith('/hook/')) {
        const chunks = []; let n = 0;
        for await (const c of req) { n += c.length; if (n > 70_000) return json(res, 413, { error: 'Too large.' }); chunks.push(c); }
        const r = await webhooks.handle(url.pathname.slice(6), Object.fromEntries(Object.entries(req.headers)), Buffer.concat(chunks).toString('utf8'));
        return json(res, r.status, r.ok ? { ok: true } : { error: r.error });
      }
      if (url.pathname.startsWith('/api/')) {
        const ip = req.socket.remoteAddress || '?';
        const recent = (fails.get(ip) || []).filter((t) => Date.now() - t < 60_000);
        if (recent.length >= 5) return json(res, 429, { error: 'Too many wrong tokens. Wait a minute.' });
        const given = (req.headers.authorization || '').replace(/^Bearer /, '');
        if (!given || !same(given, token)) { fails.set(ip, [...recent, Date.now()]); return json(res, 401, { error: 'Wrong or missing token.' }); }
        return await api(req, res, url);
      }
      if (appDir && req.method === 'GET') {
        const rel = url.pathname === '/' ? 'index.html' : normalize(url.pathname).replace(/^[/\\]+/, '');
        if (!(APP_FILES.has(rel) || rel.startsWith('src/') || rel.startsWith('assets/')) || rel.includes('..')) return json(res, 404, { error: 'Not found.' });
        try {
          const data = await readFile(join(appDir, rel));
          res.writeHead(200, { 'content-type': MIME[extname(rel)] || 'application/octet-stream' });
          return res.end(data);
        } catch { return json(res, 404, { error: 'Not found.' }); }
      }
      return json(res, 404, { error: 'Not found.' });
    } catch (e) {
      return json(res, e.code === 413 || e.code === 400 ? e.code : 500, { error: e.code === 413 || e.code === 400 ? e.message : 'Something went wrong inside Jini Core.' });
    }
  });

  deviceServer.attach(server);

  const digest = new Digest({
    store, engine, now, getConfig: async () => config.digest, push: { send: (t, m) => note?.send(t, m) || false },
    quiet: () => !!router && !router.shouldNotify({}),
    sinks: () => [
      ...(telegram ? [...telegram.owners].map((id) => ({ send: async (t) => !!(await telegram.send(id, t)) })) : []),
      ...(whatsapp ? [...whatsapp.owners].map((id) => ({ send: async (t) => !!(await whatsapp.send(id, t)) })) : []),
    ],
  });
  // Routines: run due skills in the background. A denied or failed step is recorded and sent to your phone.
  let busy = false, lastGuard = 0;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await triggers.tick().catch(() => {});
      await digest.tick().catch(() => {});
      if (now().getTime() - lastGuard > 60_000) {
        lastGuard = now().getTime();
        const g = await engine.guard({ autoLock: true }).catch(() => null);
        if (engine.locked) { hub.denyAll('lock'); if (g?.level === 'alert') note?.send('Jini locked itself', g.findings.map((f) => f.text).join(' ').slice(0, 180), { priority: 5 }); }
      }
      for (const r of dueRoutines(await engine.scheduler.all(), now())) {
        const skill = await engine.skills.find(r.skill);
        await engine.scheduler.markRun(r.id, now());
        if (!skill) continue;
        await engine.journal.append('routine.run', { routine: r.id, skill: skill.name }, 'policy');
        const out = await runSkill(skill, engine.agent);
        if (out.some((o) => !o.ok)) note.send('Jini routine stopped', `/${skill.name} did not finish.`);
      }
    } finally { busy = false; }
  }, routineEveryMs);
  timer.unref?.();

  return {
    engine, server, approvals, hub, digest, whatsapp: () => whatsapp, runs, triggers, updater, deviceServer, router: () => router,
    listen: (port, host = '127.0.0.1') => new Promise((r) => server.listen(port, host, () => { startChannels().catch(() => {}); r(server.address()); })),
    async close() { clearInterval(timer); telegram?.stop(); hub.denyAll('close'); deviceServer.close(); await extras?.closeBrowser();  server.closeAllConnections?.(); await new Promise((r) => server.close(r)); store.flush?.(); },
  };
}
