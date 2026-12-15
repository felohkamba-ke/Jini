// Safe healing. Only small, reversible fixes. Every heal takes a snapshot first so it can be undone.
// Jini never "heals" secrets or the Log chain: a broken Log is reported, never rewritten.

import { uid } from '../util.js';

const FORBIDDEN = (k) => k.startsWith('secret:') || k === 'journal' || k.startsWith('journal') || k.startsWith('care:snapshot:');
const MAX_SNAPSHOTS = 10;

export const FIXERS = {
  'purge-expired-memory': {
    title: 'Remove expired memories',
    keys: async (e) => (await e.store.keys('memory:')),
    async run(e, now) {
      let n = 0;
      for (const m of await e.memory.all()) if (m.expires && new Date(m.expires) <= now()) { await e.memory.remove(m.id); n++; }
      return `Removed ${n} expired memories.`;
    },
  },
  'drop-external-always': {
    title: 'Make external actions ask every time again',
    keys: async () => [],
    async run(e) {
      const bad = e.gate.allowedTools().filter((n) => e.toolbox.get(n)?.risk === 'external');
      bad.forEach((n) => e.gate.allow.delete(n));
      return `Removed "always allow" from: ${bad.join(', ') || 'nothing'}.`;
    },
  },
  'mode-to-ask': {
    title: 'Switch from Trusted to Ask mode',
    keys: async () => [],
    async run(e) { e.gate.setMode('ask'); e.settings.mode = 'ask'; return 'Mode is now Ask.'; },
  },
  'pause-stuck-missions': {
    title: 'Pause missions that look stuck',
    keys: async (e) => e.store.keys('mission:'),
    async run(e, now) {
      let n = 0;
      for (const m of await e.missions.list()) {
        if (m.status === 'running' && now() - new Date(m.updated || m.created || 0) > 6 * 3600e3) { await e.missions.save({ ...m, status: 'paused', pauseReason: 'Jini paused this because it looked stuck.' }); n++; }
      }
      return `Paused ${n} mission(s).`;
    },
  },
};

export async function heal(engine, { only = null, now = () => new Date(), health = null } = {}) {
  const { checkHealth } = await import('./health.js');
  const report = health || (await checkHealth(engine, { now }));
  const wanted = [...new Set(report.checks.filter((c) => c.fix && (c.status === 'warn' || c.status === 'fail') && (!only || only.includes(c.fix))).map((c) => c.fix))];
  if (!wanted.length) return { healed: [], snapshotId: null };

  const kv = {};
  for (const id of wanted) for (const k of await FIXERS[id].keys(engine)) if (!FORBIDDEN(k)) kv[k] = (await engine.store.get(k)) ?? null;
  const snapshot = { id: uid('h'), ts: now().toISOString(), fixes: wanted, kv, gate: { mode: engine.gate.mode, allow: engine.gate.allowedTools() } };
  await engine.store.set(`care:snapshot:${snapshot.id}`, snapshot);
  const old = (await engine.store.keys('care:snapshot:')).sort();
  for (const k of old.slice(0, Math.max(0, old.length - MAX_SNAPSHOTS))) await engine.store.delete(k);

  const healed = [];
  for (const id of wanted) {
    try { healed.push({ fix: id, title: FIXERS[id].title, result: await FIXERS[id].run(engine, now) }); }
    catch (e) { healed.push({ fix: id, title: FIXERS[id].title, error: String(e.message || e) }); }
  }
  await engine.journal.append('care.heal', { snapshot: snapshot.id, healed }, 'jini');
  return { healed, snapshotId: snapshot.id };
}

export async function undoHeal(engine, snapshotId) {
  const snap = await engine.store.get(`care:snapshot:${snapshotId}`);
  if (!snap) throw new Error('That repair record no longer exists.');
  for (const [k, v] of Object.entries(snap.kv)) {
    if (FORBIDDEN(k)) continue;
    if (v === null) await engine.store.delete(k); else await engine.store.set(k, v);
  }
  engine.gate.setMode(snap.gate.mode);
  engine.settings.mode = snap.gate.mode;
  engine.gate.allow = new Set(snap.gate.allow);
  await engine.journal.append('care.heal-undone', { snapshot: snapshotId }, 'owner');
  return { restored: Object.keys(snap.kv).length };
}
