// The extra HTTP endpoints for care, safety, trust, search, updates, triggers, voice, phone control and settings.
// Every one needs the Core token (server.js checks that before calling this).

import { DEFAULT_CONFIG } from './extras.js';
import { syncServe } from '../src/sync.js';
import { checkForUpdate, downloadAndVerify, Updater } from '../src/care/update.js';

export function extraApi({ engine, hub, store, getConfig, setConfig, getExtras, updater, triggers, fetchImpl, pkgVersion, lockAll, deviceToken }) {
  return async function handle(req, res, url, { json, readBody }) {
    const p = url.pathname, method = req.method;
    let x;

    // ----- Sync with the phone app (your notebooks only; see src/sync.js) -----
    if (p === '/api/sync' && method === 'POST') {
      if (engine.locked) return json(res, 423, { error: 'Jini is locked. Unlock it first.' });
      const b = await readBody(req);
      try {
        const out = await syncServe(store, { changes: b.changes, since: b.since }, { now: engine.now || (() => new Date()) });
        await engine.journal.append('sync', { received: (b.changes || []).length, sent: out.changes.length, ...out.applied }, 'owner');
        return json(res, 200, out);
      } catch (e) { return json(res, 400, { error: e.message }); }
    }

    // ----- Care -----
    if (p === '/api/care/health' && method === 'GET') return json(res, 200, await engine.care.health());
    if (p === '/api/care/heal' && method === 'POST') { const b = await readBody(req); return json(res, 200, await engine.care.heal({ only: Array.isArray(b.only) ? b.only : null })); }
    if (p === '/api/care/heal/undo' && method === 'POST') { const b = await readBody(req); try { return json(res, 200, await engine.care.undoHeal(String(b.id))); } catch (e) { return json(res, 400, { error: e.message }); } }
    if (p === '/api/care/selftest' && method === 'POST') return json(res, 200, await engine.care.selfTest());
    if (p === '/api/care/suggestions' && method === 'GET') return json(res, 200, await engine.care.suggestions());

    // ----- Safety -----
    if (p === '/api/safety' && method === 'GET') return json(res, 200, { locked: engine.locked, mode: engine.gate.mode });
    if (p === '/api/safety/lock' && method === 'POST') { const b = await readBody(req); await lockAll(String(b.reason || 'Owner pressed the kill switch').slice(0, 200)); return json(res, 200, { locked: engine.locked }); }
    if (p === '/api/safety/unlock' && method === 'POST') { await engine.unlock(); return json(res, 200, { locked: null }); }
    if (p === '/api/safety/guard' && method === 'GET') { const r = await engine.guard({ autoLock: false }); return json(res, 200, r); }
    if (p === '/api/trust' && method === 'GET') return json(res, 200, { tools: await engine.trust.all(), suggestions: await engine.trust.suggestions(engine.toolbox, engine.gate.allowedTools()) });
    if (p === '/api/trust/accept' && method === 'POST') {
      const b = await readBody(req);
      const tool = engine.toolbox.get(String(b.tool));
      if (!tool) return json(res, 404, { error: 'No such tool.' });
      const e = await engine.trust.eligible(tool);
      if (!e.ok) return json(res, 400, { error: e.why });
      engine.gate.allow.add(tool.name);
      await store.set('settings', engine.exportSettings());
      return json(res, 200, { ok: true });
    }
    if (p === '/api/trust/revoke' && method === 'POST') { const b = await readBody(req); await engine.trust.demote(String(b.tool), engine.gate); await store.set('settings', engine.exportSettings()); return json(res, 200, { ok: true }); }
    if (p === '/api/ledger' && method === 'GET') return json(res, 200, { month: engine.ledger.month(), hosts: await engine.ledger.summary() });

    // ----- Memory and search -----
    if (p === '/api/search' && method === 'GET') return json(res, 200, await engine.search(url.searchParams.get('q') || ''));
    if (p === '/api/lessons' && method === 'GET') return json(res, 200, await engine.lessons.all());
    if (p === '/api/lessons/forget' && method === 'POST') { const b = await readBody(req); await engine.lessons.remove(String(b.id)); return json(res, 200, { ok: true }); }
    if (p === '/api/facts' && method === 'GET') return json(res, 200, (await engine.facts.all()).filter((f) => !f.retracted));
    if (p === '/api/core-memory' && method === 'GET') return json(res, 200, await engine.coremem.get());

    // ----- Updates (the owner always decides) -----
    if (p === '/api/update' && method === 'GET') return json(res, 200, { version: pkgVersion, ...(await updater.state()) });
    if (p === '/api/update/check' && method === 'POST') {
      const cfg = (await getConfig()).update;
      if (!cfg.releaseUrl) return json(res, 400, { error: 'Add the update address in Settings first.' });
      const r = await checkForUpdate({ fetchImpl, currentVersion: pkgVersion, releaseUrl: cfg.releaseUrl });
      return json(res, 200, { available: r.available, version: r.manifest?.version, notes: r.manifest?.notes, error: r.error });
    }
    if (p === '/api/update/stage' && method === 'POST') {
      const cfg = (await getConfig()).update;
      try {
        const r = await checkForUpdate({ fetchImpl, currentVersion: pkgVersion, releaseUrl: cfg.releaseUrl });
        if (!r.available) return json(res, 400, { error: r.error || 'You already have the newest version.' });
        const files = await downloadAndVerify({ fetchImpl, baseUrl: cfg.releaseUrl.replace(/release\.json$/, ''), manifest: r.manifest });
        return json(res, 200, await updater.stage(r.manifest, files, { publicKeyHex: cfg.publicKey || null }));
      } catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (p === '/api/update/activate' && method === 'POST') { try { return json(res, 200, await updater.activate({ confirmedByOwner: true })); } catch (e) { return json(res, 400, { error: e.message }); } }
    if (p === '/api/update/rollback' && method === 'POST') { try { return json(res, 200, await updater.rollback('Owner asked')); } catch (e) { return json(res, 400, { error: e.message }); } }

    // ----- Triggers -----
    if (p === '/api/triggers' && method === 'GET') return json(res, 200, await triggers.all());
    if (p === '/api/triggers' && method === 'POST') { const b = await readBody(req); try { return json(res, 201, await triggers.add({ type: b.type, cron: b.cron, tzOffset: b.tzOffset, dir: b.dir, kind: b.kind, hookId: b.hookId, skill: b.skill, mission: b.mission, maxPerDay: b.maxPerDay })); } catch (e) { return json(res, 400, { error: e.message }); } }
    if ((x = p.match(/^\/api\/triggers\/([^/]+)$/)) && method === 'DELETE') { await triggers.remove(x[1]); return json(res, 200, { ok: true }); }

    // ----- Voice -----
    if (p === '/api/voice' && method === 'GET') return json(res, 200, getExtras().voice.available());
    if (p === '/api/voice/transcribe' && method === 'POST') { const b = await readBody(req); try { return json(res, 200, { text: await getExtras().voice.transcribe(Buffer.from(String(b.wavBase64 || ''), 'base64'), { language: b.language }) }); } catch (e) { return json(res, 400, { error: e.message }); } }
    if (p === '/api/voice/speak' && method === 'POST') { const b = await readBody(req); try { return json(res, 200, { wavBase64: (await getExtras().voice.speak(String(b.text || ''))).toString('base64') }); } catch (e) { return json(res, 400, { error: e.message }); } }

    // ----- Phone control -----
    if (p === '/api/device' && method === 'GET') { const cfg = await getConfig(); return json(res, 200, { enabled: !!cfg.device?.enabled, connected: getExtras().deviceConnected() }); }
    if (p === '/api/device/token' && method === 'GET') return json(res, 200, { token: deviceToken(), path: '/device' });
    if (p === '/api/device/enable' && method === 'POST') { const b = await readBody(req); const cfg = await getConfig(); await setConfig({ ...cfg, device: { ...cfg.device, enabled: !!b.enabled } }); return json(res, 200, { enabled: !!b.enabled }); }

    // ----- Core settings (folders, sites, hooks, Telegram, voice, calls, updates) -----
    if (p === '/api/config' && method === 'GET') {
      const cfg = await getConfig();
      return json(res, 200, { ...cfg, hooks: Object.fromEntries(Object.entries(cfg.hooks).map(([id, h]) => [id, { action: h.action, hasSecret: !!h.secret }])), hasTelegramToken: !!(await store.get('secret:telegram')), hasTwilioToken: !!(await store.get('secret:twilio')), hasWhatsAppToken: !!(await store.get('secret:whatsapp-token')), hasWhatsAppSecret: !!(await store.get('secret:whatsapp-appsecret')) });
    }
    if (p === '/api/config' && method === 'PUT') {
      const b = await readBody(req);
      const cur = await getConfig();
      const next = { ...cur };
      for (const k of Object.keys(DEFAULT_CONFIG)) if (k in b && k !== 'hooks') next[k] = b[k];
      if (b.hooks) next.hooks = Object.fromEntries(Object.entries(b.hooks).map(([id, h]) => [id, { action: h.action || { type: 'notify' }, secret: h.secret || cur.hooks[id]?.secret || '' }]));
      for (const [id, h] of Object.entries(next.hooks)) if (!/^[a-z0-9-]{1,40}$/.test(id) || (h.secret || '').length < 16) return json(res, 400, { error: 'Hook ids use letters, numbers and dashes. Each needs a secret of at least 16 characters.' });
      if (typeof b.telegramToken === 'string' && b.telegramToken.trim()) await store.set('secret:telegram', b.telegramToken.trim());
      if (b.whatsapp) next.whatsapp = { ownerNumbers: (b.whatsapp.ownerNumbers || []).map((n) => String(n).replace(/\D/g, '')).filter(Boolean).slice(0, 5), phoneNumberId: String(b.whatsapp.phoneNumberId || '').replace(/\D/g, '') };
      for (const [k, key] of [['whatsappToken', 'secret:whatsapp-token'], ['whatsappAppSecret', 'secret:whatsapp-appsecret'], ['whatsappVerify', 'secret:whatsapp-verify']]) if (typeof b[k] === 'string' && b[k].trim()) await store.set(key, b[k].trim());
      if (typeof b.twilioToken === 'string' && b.twilioToken.trim()) await store.set('secret:twilio', b.twilioToken.trim());
      try { await setConfig(next); } catch (e) { return json(res, 400, { error: e.message }); }
      return json(res, 200, { ok: true });
    }
    return false;
  };
}
