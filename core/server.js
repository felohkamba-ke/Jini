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

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };
const APP_FILES = new Set(['index.html', 'app.js', 'style.css', 'sw.js', 'manifest.webmanifest']);
const APPROVAL_TIMEOUT_MS = 10 * 60_000;
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export async function createCore({ store, token, appDir = null, origin = '', fetchImpl, now = () => new Date(), routineEveryMs = 30_000, notifier = null }) {
  if (!token || token.length < 24) throw new Error('The access token must be at least 24 characters.');
  const approvals = new Map(); // id -> { tool, args, reason, resolve, timer, created }
  const runs = new Map();      // id -> { status, text, events, error }
  const fails = new Map();     // ip -> [timestamps]
  let note = notifier;

  const askOwner = ({ tool, args, reason }) => new Promise((resolve) => {
    const id = randomBytes(6).toString('hex');
    const timer = setTimeout(() => { approvals.delete(id); resolve('deny'); }, APPROVAL_TIMEOUT_MS);
    approvals.set(id, { id, tool: { name: tool.name, risk: tool.risk, description: tool.description }, args, reason, resolve, timer, created: now().toISOString() });
    note?.send('Jini needs approval', `${tool.name} (${tool.risk}). Open Jini to allow or deny.`, { priority: tool.risk === 'external' ? 4 : 3 });
  });

  const engine = await createEngine({ store, fetchImpl, askOwner, now, settings: (await store.get('settings')) || {} });
  await engine.connectMcp();
  if (!note) note = new Notifier({ url: engine.settings.notifyUrl || '', fetchImpl });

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
        pending: approvals.size, usage: await engine.meter.today(), notify: note.enabled,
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
      return json(res, 200, [...approvals.values()].map(({ id, tool, args, reason, created }) => ({ id, tool, args, reason, created })));
    }
    if ((x = m(/^\/api\/approvals\/([a-f0-9]+)$/)) && method === 'POST') {
      const a = approvals.get(x[1]);
      if (!a) return json(res, 404, { error: 'That request is no longer waiting.' });
      const { decision } = await readBody(req);
      if (!['once', 'always', 'deny'].includes(decision)) return json(res, 400, { error: 'Decision must be once, always or deny.' });
      clearTimeout(a.timer); approvals.delete(a.id); a.resolve(decision);
      if (decision === 'always') await persist();
      return json(res, 200, { ok: true });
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

  // Routines: run due skills in the background. A denied or failed step is recorded and sent to your phone.
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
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
    engine, server, approvals, runs,
    listen: (port, host = '127.0.0.1') => new Promise((r) => server.listen(port, host, () => r(server.address()))),
    async close() { clearInterval(timer); for (const a of approvals.values()) { clearTimeout(a.timer); a.resolve('deny'); } approvals.clear(); server.closeAllConnections?.(); await new Promise((r) => server.close(r)); store.flush?.(); },
  };
}
