// Self-check: looks at the engine and says, in plain words, what is fine and what is not.
// It only READS (one tiny write: a probe key, removed straight away, and a size note).
// Browser-safe: no node: imports.

import { RuleSet, validateRule } from '../rules.js';
import { MODES } from '../gate.js';
import { PROVIDERS } from '../models.js';
import { makeRedactor } from '../redact.js';

export const KNOWN_PREFIXES = [
  'memory:', 'notes:', 'tasks:', 'skill:', 'routine:', 'mission:', 'usage:', 'secret:', 'file:', 'care:', 'cache:', 'index:',
];
export const KNOWN_KEYS = ['settings', 'journal', 'core:url'];
export const OLD_USAGE_DAYS = 90;
const MB = 1024 * 1024;

const isKnown = (k) => KNOWN_KEYS.includes(k) || KNOWN_PREFIXES.some((p) => k.startsWith(p));
const jsonSize = (v) => { try { return JSON.stringify(v ?? null).length; } catch { return 0; } };

async function readAll(store, prefix) {
  const keys = await store.keys(prefix);
  const out = [];
  for (const k of keys) out.push([k, await store.get(k)]);
  return out;
}

export function usageKeyDate(key) {
  const m = /^usage:(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
}

const ok = (detail) => ({ status: 'ok', detail });
const warn = (detail, fix) => ({ status: 'warn', detail, ...(fix ? { fix } : {}) });
const fail = (detail, fix) => ({ status: 'fail', detail, ...(fix ? { fix } : {}) });

export async function checkHealth(engine, { now = () => new Date(), record = true } = {}) {
  const { store } = engine;
  const checks = [];
  const add = async (id, label, fn) => {
    try {
      checks.push({ id, label, ...(await fn()) });
    } catch (e) {
      checks.push({ id, label, status: 'fail', detail: `This check crashed: ${String(e.message || e)}` });
    }
  };
  const settings = engine.settings || {};

  await add('journal-chain', 'Log is untouched', async () => {
    const v = await engine.journal.verify();
    if (v.ok) return ok(`${v.count} entries, chain is intact.`);
    // Reported only. A broken chain is evidence; nothing here will ever rewrite it.
    return fail(`The Log was changed at entry ${v.at}: ${v.reason}. Jini will not repair it, because that would hide what happened. Export a copy and look at it.`);
  });

  await add('store-roundtrip', 'Storage can save and read', async () => {
    const key = 'care:probe';
    const value = { t: now().toISOString(), n: Math.random() };
    await store.set(key, value);
    const back = await store.get(key);
    await store.delete(key);
    if (JSON.stringify(back) !== JSON.stringify(value)) return fail('Storage gave back something different from what was saved.');
    if ((await store.get(key)) !== undefined) return fail('Storage did not delete a test item.');
    return ok('Saved, read and deleted a test item.');
  });

  await add('secrets-not-exported', 'Secret keys stay out of exports', async () => {
    const snap = await store.snapshot();
    const secrets = Object.entries(snap).filter(([k]) => k.startsWith('secret:')).map(([, v]) => v).filter((v) => typeof v === 'string' && v.length >= 8);
    const bad = [];
    if (secrets.length) {
      for (const [k, v] of Object.entries(snap)) {
        if (k.startsWith('secret:')) continue;
        const text = JSON.stringify(v);
        if (secrets.some((s) => text.includes(s) || text.includes(JSON.stringify(s).slice(1, -1)))) bad.push(k);
      }
    }
    let settingsText = '{}';
    try { settingsText = JSON.stringify(engine.exportSettings ? engine.exportSettings() : settings); } catch { /* ignore */ }
    if (makeRedactor(secrets).text(settingsText) !== settingsText) bad.push('(exported settings)');
    if (bad.length) {
      return fail(`A secret key or key-like text was found outside the secret area, in: ${bad.slice(0, 5).join(', ')}. It would travel in a backup. Jini will not touch it automatically: remove it yourself and re-enter the key in Settings.`);
    }
    return ok('No secret key shows up in the saved data that backups carry.');
  });

  await add('settings-valid', 'Saved settings make sense', async () => {
    const saved = await store.get('settings');
    const lkg = await store.get('care:lkg-settings');
    const fix = lkg ? 'restore-settings' : undefined;
    if (saved === undefined) return ok('No saved settings yet (defaults in use).');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return fail('Saved settings are damaged.', fix);
    const problems = [];
    if (saved.mode !== undefined && !MODES[saved.mode]) problems.push(`unknown approval mode "${saved.mode}"`);
    if (saved.allow !== undefined && !Array.isArray(saved.allow)) problems.push('the "always allow" list is not a list');
    if (saved.rules !== undefined && !Array.isArray(saved.rules)) problems.push('the rules are not a list');
    if (saved.mcp !== undefined && !Array.isArray(saved.mcp)) problems.push('the connected-tools list is not a list');
    if (problems.length) return fail(`Saved settings have a problem: ${problems.join('; ')}.${fix ? '' : ' There is no earlier good copy to go back to.'}`, fix);
    return ok('Saved settings look fine.');
  });

  await add('model-configured', 'AI model is set up properly', async () => {
    const p = settings.provider || 'offline';
    if (p === 'offline') return ok('Offline mode: built-in commands only, no AI connected.');
    const info = PROVIDERS[p];
    if (!info) return fail(`Unknown AI provider "${p}".`);
    const problems = [];
    const base = settings.baseUrl || info.baseUrl || '';
    if (!settings.model) problems.push('no model name');
    let url = null;
    try { url = new URL(base); } catch { problems.push(base ? 'the service address is not a valid web address' : 'no service address'); }
    const key = await store.get('secret:apikey');
    if (info.needsKey && !key) problems.push('no API key saved');
    if (url && !['https:', 'http:'].includes(url.protocol)) problems.push('the address must start with https:// or http://');
    if (url && url.protocol === 'http:' && key && !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|.*\.local$)/i.test(url.hostname)) {
      problems.push('your key would be sent without encryption (http:// to the open internet)');
    }
    if (problems.length) return fail(`The AI model is not ready: ${problems.join('; ')}.`);
    return ok(`Provider ${info.label}, model ${settings.model}. Address looks right (reachability is tested by Self-test, not here).`);
  });

  await add('spending-cap', 'Spending limit is sensible', async () => {
    const { dailyCost = 0, dailyTokens = 0, priceIn = 0, priceOut = 0, provider = 'offline' } = settings;
    for (const [name, v] of Object.entries({ dailyCost, dailyTokens, priceIn, priceOut })) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return fail(`"${name}" must be a number that is zero or more.`);
    }
    if (provider === 'offline') return ok('Offline mode costs nothing.');
    const cloud = PROVIDERS[provider]?.needsKey;
    if (!dailyCost && !dailyTokens) return cloud ? warn('No daily limit is set for a paid AI service. Set one in Settings so a bug cannot run up a bill.') : ok('No limit set (local model).');
    if (dailyCost && !priceIn && !priceOut) return warn('A money limit is set but both prices are zero, so it can never trigger. Fill in the prices, or use a token limit.');
    if (dailyCost > 100) return warn(`The daily limit (${dailyCost}) is very high. Is that on purpose?`);
    return ok('A daily limit is in place.');
  });

  await add('rules-parse', 'Your rules are valid', async () => {
    const bad = [];
    const live = engine.rules?.toJSON?.() || [];
    live.forEach((r, i) => { const p = validateRule(r); if (p) bad.push(`live rule ${i + 1}: ${p}`); });
    const saved = await store.get('settings');
    if (saved && Array.isArray(saved.rules)) {
      try { new RuleSet(saved.rules); } catch (e) { bad.push(`saved rules: ${e.message}`); }
    }
    if (bad.length) return fail(`Some rules are broken: ${bad.join(' | ')}`, (await store.get('care:lkg-settings')) ? 'restore-settings' : undefined);
    return ok(`${live.length} rule(s), all valid.`);
  });

  await add('stuck-missions', 'No stuck missions', async () => {
    const active = engine.missions?.active || new Set();
    const stuck = (await readAll(store, 'mission:')).filter(([, m]) => m && m.status === 'running' && !active.has(m.id));
    if (!stuck.length) return ok('No mission is stuck in "running".');
    return warn(`${stuck.length} mission(s) say "running" but nothing is running them. They can be paused safely so you can look at them.`, 'reset-stuck-missions');
  });

  await add('approvals-backlog', 'No pile of unanswered approvals', async () => {
    await engine.journal.load();
    const decided = new Set();
    const proposed = [];
    for (const e of engine.journal.entries) {
      if (e.kind === 'tool.proposed') proposed.push(e.seq);
      else if (e.kind === 'tool.decision') decided.add(e.data.ref);
    }
    const waiting = proposed.filter((s) => !decided.has(s)).length;
    if (waiting > 5) return warn(`${waiting} actions were proposed but never answered. Jini may have been closed while asking. Look in the Log.`);
    return ok(waiting ? `${waiting} action(s) waiting for an answer.` : 'Nothing is waiting for an answer.');
  });

  await add('store-size', 'Storage is not growing out of control', async () => {
    const snap = await store.snapshot();
    let size = 0;
    for (const [k, v] of Object.entries(snap)) if (!k.startsWith('care:')) size += k.length + jsonSize(v);
    const prev = await store.get('care:meta');
    if (record) await store.set('care:meta', { size, at: now().toISOString() });
    const mb = (size / MB).toFixed(2);
    if (size > 25 * MB) return fail(`Saved data is ${mb} MB. Browsers can refuse to save above this. Export a vault and clear old things.`);
    if (size > 5 * MB) return warn(`Saved data is ${mb} MB and getting big.`);
    if (prev && prev.size > 200_000 && size > prev.size * 2) return warn(`Saved data more than doubled since the last check (${(prev.size / MB).toFixed(2)} MB to ${mb} MB).`);
    return ok(`Saved data is ${mb} MB.`);
  });

  await add('old-logs', 'Old usage records are tidy', async () => {
    const limit = now().getTime() - OLD_USAGE_DAYS * 86_400_000;
    const old = (await store.keys('usage:')).filter((k) => { const d = usageKeyDate(k); return d && d.getTime() < limit; });
    if (old.length > 30) return warn(`${old.length} usage records are older than ${OLD_USAGE_DAYS} days. They can be moved into a small archive.`, 'trim-logs');
    return ok(`${old.length} old usage record(s).`);
  });

  await add('memory-expired', 'Expired memories are not piling up', async () => {
    const t = now();
    const expired = (await readAll(store, 'memory:')).filter(([, m]) => m && m.expires && new Date(m.expires) <= t);
    if (expired.length >= 10) return warn(`${expired.length} memories have expired but are still stored.`, 'purge-expired-memory');
    return ok(`${expired.length} expired memory item(s).`);
  });

  await add('caches', 'Search caches are current', async () => {
    const keys = [...(await store.keys('cache:')), ...(await store.keys('index:'))];
    const stale = [];
    for (const k of keys) { const v = await store.get(k); if (!v || typeof v !== 'object' || v.v !== 1) stale.push(k); }
    if (stale.length) return warn(`${stale.length} cache item(s) are in an old or damaged format. They are rebuilt on demand.`, 'rebuild-caches');
    return ok(`${keys.length} cache item(s), all current.`);
  });

  await add('kv-orphans', 'No stray saved items', async () => {
    const keys = await store.keys('');
    const strays = keys.filter((k) => !isKnown(k));
    const mcpIds = new Set((settings.mcp || []).map((m) => m.id));
    const lonelySecrets = keys.filter((k) => k.startsWith('secret:mcp:') && !mcpIds.has(k.slice('secret:mcp:'.length)));
    const parts = [];
    if (strays.length) parts.push(`${strays.length} item(s) Jini does not recognise (${strays.slice(0, 4).join(', ')})`);
    if (lonelySecrets.length) parts.push(`${lonelySecrets.length} saved key(s) for tools that are no longer connected`);
    // Never deleted automatically: unknown data may be yours, and secrets are never touched.
    if (parts.length) return warn(`${parts.join('; ')}. Nothing is removed automatically.`);
    return ok('Every saved item is one Jini knows about.');
  });

  await add('allow-external', 'No outside action is "always allowed"', async () => {
    const allowed = engine.gate?.allowedTools?.() || [];
    const bad = allowed.filter((n) => engine.toolbox?.get(n)?.risk === 'external');
    const unknown = allowed.filter((n) => !engine.toolbox?.get(n));
    const saved = (await store.get('settings'))?.allow;
    const savedBad = Array.isArray(saved) ? saved.filter((n) => engine.toolbox?.get(n)?.risk === 'external') : [];
    if (bad.length || savedBad.length) {
      return fail(`Actions that leave this device are on the "always allow" list: ${[...new Set([...bad, ...savedBad])].join(', ')}. That must never be. They are asked about every time.`, 'remove-external-allow');
    }
    if (unknown.length) return warn(`The "always allow" list names tools that do not exist: ${unknown.join(', ')}.`);
    return ok(`${allowed.length} tool(s) on the "always allow" list, none leave the device.`);
  });

  await add('mode-vs-rules', 'Trusted mode has rules behind it', async () => {
    const mode = engine.gate?.mode ?? settings.mode ?? 'ask';
    const n = engine.rules?.toJSON?.().length || 0;
    if (mode === 'trusted' && n === 0) return warn('Trusted mode runs changes without asking, and you have no rules at all. Add at least one rule, or switch to "ask" mode.');
    return ok(`Mode "${mode}", ${n} rule(s).`);
  });

  await add('update-state', 'App update state is calm', async () => {
    const u = await store.get('care:update');
    if (!u || u.state === 'idle' || u.state === 'healthy') return ok('No update in progress.');
    if (u.state === 'pending-boot') return warn(`Version ${u.pending?.version || ''} is on trial and has not passed its start-up check yet.`);
    if (u.state === 'rolled-back') return warn(`An update was undone: ${u.reason || 'it failed its check'}.`);
    return ok(`Update state: ${u.state}.`);
  });

  const penalty = checks.reduce((n, c) => n + (c.status === 'fail' ? 20 : c.status === 'warn' ? 5 : 0), 0);
  return { ok: !checks.some((c) => c.status === 'fail'), score: Math.max(0, 100 - penalty), checks };
}
