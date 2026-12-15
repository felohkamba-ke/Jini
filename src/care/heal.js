// Self-healing: only SAFE, REVERSIBLE fixes.
//  - Before any fix, the keys it may touch are copied to care:snapshot:<id> (last 10 kept).
//  - Secrets (secret:*) and the journal chain are never snapshotted, changed or restored here.
//  - A broken chain is REPORTED by checkHealth and refused here.
// Browser-safe: no node: imports.

import { RuleSet } from '../rules.js';
import { MODES } from '../gate.js';
import { checkHealth, usageKeyDate, OLD_USAGE_DAYS } from './health.js';

export const SNAPSHOT_PREFIX = 'care:snapshot:';
export const MAX_SNAPSHOTS = 10;
// Fix ids that must never run, however they are asked for.
export const NEVER_HEAL = new Set(['journal-chain', 'repair-journal', 'rewrite-journal', 'secrets-not-exported', 'edit-secrets']);

export const isForbiddenKey = (k) => k === 'journal' || k.startsWith('secret:') || k.startsWith(SNAPSHOT_PREFIX);

const fixer = (keys, run) => Object.assign(run, { keys });
const keysWhere = async (engine, prefix, pred) => {
  const out = [];
  for (const k of await engine.store.keys(prefix)) if (pred(await engine.store.get(k), k)) out.push(k);
  return out;
};

export const FIXERS = {
  // Memories whose "expires" date has passed. Hidden already; this frees the space.
  'purge-expired-memory': fixer(
    (engine, { now }) => keysWhere(engine, 'memory:', (m) => m && m.expires && new Date(m.expires) <= now()),
    async (engine, { now }) => {
      const keys = await keysWhere(engine, 'memory:', (m) => m && m.expires && new Date(m.expires) <= now());
      for (const k of keys) await engine.store.delete(k);
      return { changed: keys.length, detail: `Removed ${keys.length} expired memory item(s).` };
    },
  ),

  // "Always allow" must never hold a tool that leaves the device.
  'remove-external-allow': Object.assign(
    fixer(async () => ['settings'], async (engine) => {
      const isExt = (n) => engine.toolbox?.get(n)?.risk === 'external';
      const live = engine.gate.allowedTools().filter(isExt);
      for (const n of live) engine.gate.allow.delete(n);
      const saved = await engine.store.get('settings');
      let savedCount = 0;
      if (saved && Array.isArray(saved.allow)) {
        const kept = saved.allow.filter((n) => !isExt(n));
        savedCount = saved.allow.length - kept.length;
        if (savedCount) await engine.store.set('settings', { ...saved, allow: kept });
      }
      if (Array.isArray(engine.settings.allow)) engine.settings.allow = engine.settings.allow.filter((n) => !isExt(n));
      const n = new Set([...live]).size + savedCount;
      return { changed: n, detail: n ? 'Removed outside actions from the "always allow" list. They will ask every time.' : 'Nothing to remove.' };
    }),
    { live: true },
  ),

  // A mission stuck on "running" is set to "paused". You decide whether to resume it.
  'reset-stuck-missions': fixer(
    (engine) => keysWhere(engine, 'mission:', (m) => m && m.status === 'running' && !engine.missions?.active?.has(m.id)),
    async (engine, { now }) => {
      const keys = await keysWhere(engine, 'mission:', (m) => m && m.status === 'running' && !engine.missions?.active?.has(m.id));
      for (const k of keys) {
        const m = await engine.store.get(k);
        await engine.store.set(k, { ...m, status: 'paused', pauseReason: 'Jini found this stuck on "running" and paused it. Resume when you are ready.', updated: now().toISOString() });
      }
      return { changed: keys.length, detail: `Paused ${keys.length} stuck mission(s).` };
    },
  ),

  // Caches only hold things that can be rebuilt from the real data.
  'rebuild-caches': fixer(
    async (engine) => [...(await engine.store.keys('cache:')), ...(await engine.store.keys('index:'))],
    async (engine) => {
      const keys = [...(await engine.store.keys('cache:')), ...(await engine.store.keys('index:'))];
      for (const k of keys) await engine.store.delete(k);
      return { changed: keys.length, detail: `Cleared ${keys.length} cache item(s). They rebuild by themselves.` };
    },
  ),

  // Old daily usage records move into one small archive per month. Nothing is lost.
  'trim-logs': fixer(
    async (engine, { now }) => {
      const limit = now().getTime() - OLD_USAGE_DAYS * 86_400_000;
      const old = (await engine.store.keys('usage:')).filter((k) => usageKeyDate(k)?.getTime() < limit);
      const archives = new Set(old.map((k) => `care:archive:usage:${k.slice(6, 13)}`));
      return [...old, ...archives];
    },
    async (engine, { now }) => {
      const limit = now().getTime() - OLD_USAGE_DAYS * 86_400_000;
      const old = (await engine.store.keys('usage:')).filter((k) => usageKeyDate(k)?.getTime() < limit);
      const months = new Map();
      for (const k of old) {
        const ak = `care:archive:usage:${k.slice(6, 13)}`;
        if (!months.has(ak)) months.set(ak, (await engine.store.get(ak)) || { days: {} });
        months.get(ak).days[k.slice(6)] = await engine.store.get(k);
      }
      for (const [ak, v] of months) await engine.store.set(ak, v);
      for (const k of old) await engine.store.delete(k);
      return { changed: old.length, detail: `Moved ${old.length} old usage record(s) into ${months.size} archive item(s).` };
    },
  ),

  // Go back to the last settings that were saved while everything was healthy.
  'restore-settings': Object.assign(
    fixer(async () => ['settings'], async (engine) => {
      const lkg = await engine.store.get('care:lkg-settings');
      if (!lkg || typeof lkg !== 'object') return { changed: 0, detail: 'There is no earlier good copy of your settings.' };
      if (lkg.mode !== undefined && !MODES[lkg.mode]) return { changed: 0, detail: 'The earlier copy is also not usable.' };
      const rules = new RuleSet(lkg.rules || []); // throws if the old copy is bad too
      const allow = (Array.isArray(lkg.allow) ? lkg.allow : []).filter((n) => engine.toolbox?.get(n)?.risk !== 'external');
      const clean = { ...lkg, allow };
      await engine.store.set('settings', clean);
      Object.assign(engine.settings, clean);
      engine.gate.allow = new Set(allow);
      if (clean.mode) engine.gate.setMode(clean.mode);
      engine.rules.rules = rules.rules;
      await engine.setModel?.();
      return { changed: 1, detail: 'Settings put back to the last known good copy.' };
    }),
    { live: true },
  ),
};

// Call after a good moment (settings saved while checkHealth said ok) so there is something to go back to.
// Never includes secrets: exportSettings() leaves keys out.
export async function saveKnownGood(engine) {
  const snap = engine.exportSettings ? engine.exportSettings() : engine.settings;
  await engine.store.set('care:lkg-settings', structuredClone(snap));
  return true;
}

const liveState = (engine) => ({
  allow: engine.gate.allowedTools(),
  mode: engine.gate.mode,
  rules: structuredClone(engine.rules.toJSON()),
  settings: structuredClone(engine.settings),
});

async function pruneSnapshots(store) {
  const keys = await store.keys(SNAPSHOT_PREFIX);
  if (keys.length <= MAX_SNAPSHOTS) return;
  const all = [];
  for (const k of keys) all.push([k, (await store.get(k))?.ts || '']);
  all.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[0] < b[0] ? -1 : 1));
  for (const [k] of all.slice(0, all.length - MAX_SNAPSHOTS)) await store.delete(k);
}

// heal(engine, { only?: [fixIds], fixers?, now? })
//  -> { snapshotId, results: [{ id, status: 'fixed'|'nothing'|'failed'|'refused', detail }] }
export async function heal(engine, { only, fixers = FIXERS, now = () => new Date() } = {}) {
  const ids = only ? [...new Set(only)] : [...new Set((await checkHealth(engine, { now, record: false })).checks.filter((c) => c.status !== 'ok' && c.fix).map((c) => c.fix))];
  const results = [];
  const runnable = [];
  const keySet = new Set();
  for (const id of ids) {
    if (NEVER_HEAL.has(id)) { results.push({ id, status: 'refused', detail: 'This is never fixed automatically (secrets and the Log chain are off limits).' }); continue; }
    const fx = Object.hasOwn(fixers, id) ? fixers[id] : null;
    if (!fx) { results.push({ id, status: 'refused', detail: 'There is no safe automatic fix with this name.' }); continue; }
    let keys;
    try { keys = fx.keys ? await fx.keys(engine, { now }) : []; } catch (e) { results.push({ id, status: 'failed', detail: `Could not work out what it would change: ${e.message}` }); continue; }
    const forbidden = keys.filter(isForbiddenKey);
    if (forbidden.length) { results.push({ id, status: 'refused', detail: 'This fix would touch secrets or the Log chain, so it was refused.' }); continue; }
    keys.forEach((k) => keySet.add(k));
    runnable.push([id, fx]);
  }

  let snapshotId = null;
  if (runnable.length) {
    const stamp = now().getTime().toString(36).padStart(9, '0');
    snapshotId = `${stamp}-${Math.random().toString(16).slice(2, 8)}`;
    const values = {};
    const missing = [];
    for (const k of keySet) { const v = await engine.store.get(k); if (v === undefined) missing.push(k); else values[k] = v; }
    const snap = { id: snapshotId, ts: now().toISOString(), fixes: runnable.map(([id]) => id), values, missing, ...(runnable.some(([, f]) => f.live) ? { live: liveState(engine) } : {}) };
    await engine.store.set(SNAPSHOT_PREFIX + snapshotId, snap);
    await pruneSnapshots(engine.store);
  }

  for (const [id, fx] of runnable) {
    try {
      const r = await fx(engine, { now });
      results.push({ id, status: r.changed ? 'fixed' : 'nothing', detail: r.detail });
    } catch (e) {
      results.push({ id, status: 'failed', detail: String(e.message || e) });
    }
  }
  await engine.journal.append('care.heal', { snapshot: snapshotId, results: results.map(({ id, status, detail }) => ({ id, status, detail })) }, 'care');
  return { snapshotId, results };
}

export async function listSnapshots(engine) {
  const out = [];
  for (const k of await engine.store.keys(SNAPSHOT_PREFIX)) {
    const s = await engine.store.get(k);
    if (s) out.push({ id: s.id, ts: s.ts, fixes: s.fixes, undone: !!s.undone });
  }
  return out.sort((a, b) => (a.ts < b.ts ? 1 : -1));
}

export async function undoHeal(engine, snapshotId) {
  const key = SNAPSHOT_PREFIX + snapshotId;
  const snap = await engine.store.get(key);
  if (!snap) throw new Error('That repair snapshot no longer exists.');
  if (snap.undone) throw new Error('That repair was already undone.');
  const all = [...Object.keys(snap.values || {}), ...(snap.missing || [])];
  if (all.some(isForbiddenKey)) throw new Error('This snapshot touches secrets or the Log, so it will not be restored.');
  for (const [k, v] of Object.entries(snap.values || {})) await engine.store.set(k, v);
  for (const k of snap.missing || []) await engine.store.delete(k);
  if (snap.live) {
    engine.gate.allow = new Set(snap.live.allow);
    if (MODES[snap.live.mode]) engine.gate.setMode(snap.live.mode);
    engine.rules.rules = structuredClone(snap.live.rules);
    Object.assign(engine.settings, structuredClone(snap.live.settings));
    await engine.setModel?.();
  }
  await engine.store.set(key, { ...snap, undone: true });
  await engine.journal.append('care.heal.undo', { snapshot: snapshotId, restored: Object.keys(snap.values || {}).length, removed: (snap.missing || []).length }, 'owner');
  return { restored: Object.keys(snap.values || {}).length, removed: (snap.missing || []).length };
}
