// Sync between your devices (the phone app and Jini Core). Per record, the newest edit wins; a delete is remembered so it spreads.
// Only your own notebooks travel: memories, notes, tasks, promises, money notes, habits, cards, events, sources, decisions, facts, people.
// Never travels: secrets, settings, the Log (each device keeps its own hash-chained Log), files, rules.
// Needs devices with roughly correct clocks. A change dated in the future is treated as "now".

export const SYNC_COLLECTIONS = ['memory', 'notes', 'tasks', 'commit', 'txn', 'debt', 'habit', 'card', 'event', 'source', 'adr', 'fact', 'entity'];
const KEY = new RegExp(`^(${SYNC_COLLECTIONS.join('|')}):[A-Za-z0-9_-]{1,64}$`);
export const MAX_CHANGES = 3000;
const MAX_ITEM = 20_000;
export const OVERLAP_MS = 10 * 60_000;

const timeOf = (x) => (x && (x.updated || x.created || x.at)) || '';

// Everything on this device that changed after `since` (an ISO time; empty means everything).
export async function changesSince(store, since = '') {
  const out = [];
  for (const c of SYNC_COLLECTIONS) {
    for (const key of await store.keys(c + ':')) {
      if (!KEY.test(key)) continue;
      const item = await store.get(key);
      if (item && item.id === key.slice(c.length + 1) && timeOf(item) > since) out.push({ key, item });
    }
  }
  for (const tk of await store.keys('tomb:')) {
    const t = await store.get(tk);
    if (t && KEY.test(String(t.key)) && t.at > since) out.push({ key: t.key, deleted: true, at: t.at });
  }
  out.sort((a, b) => timeOf(a.item || a).localeCompare(timeOf(b.item || b)));
  return { changes: out.slice(0, MAX_CHANGES), truncated: out.length > MAX_CHANGES };
}

// Apply changes that arrived from another device. Returns what happened; refuses anything outside the allowed notebooks.
export async function applyChanges(store, changes, { now = () => new Date() } = {}) {
  const r = { applied: 0, deleted: 0, kept: 0, rejected: 0 };
  if (!Array.isArray(changes) || changes.length > MAX_CHANGES) throw new Error('Too many changes at once.');
  const ceiling = new Date(now().getTime() + 5 * 60_000).toISOString();
  for (const ch of changes) {
    try {
      if (!ch || typeof ch.key !== 'string' || !KEY.test(ch.key)) { r.rejected++; continue; }
      const local = await store.get(ch.key);
      const tomb = await store.get(`tomb:${ch.key}`);
      const localAt = [timeOf(local), tomb?.at || ''].sort().at(-1);
      if (ch.deleted) {
        const at = String(ch.at || ''); if (!/^\d{4}-\d{2}-\d{2}T/.test(at)) { r.rejected++; continue; }
        const when = at > ceiling ? ceiling : at;
        if (when > timeOf(local) && when > (tomb?.at || '')) { await store.delete(ch.key); await store.set(`tomb:${ch.key}`, { key: ch.key, at: when }); r.deleted++; } else r.kept++;
        continue;
      }
      const item = ch.item;
      if (!item || typeof item !== 'object' || Array.isArray(item) || item.id !== ch.key.slice(ch.key.indexOf(':') + 1) || JSON.stringify(item).length > MAX_ITEM) { r.rejected++; continue; }
      const at = timeOf(item); if (!/^\d{4}-\d{2}-\d{2}T/.test(at)) { r.rejected++; continue; }
      const when = at > ceiling ? ceiling : at;
      if (when > localAt) { await store.set(ch.key, { ...item, updated: when }); if (tomb) await store.delete(`tomb:${ch.key}`); r.applied++; } else r.kept++;
    } catch { r.rejected++; }
  }
  return r;
}

// One full round from the device side: send my changes, take theirs. `call(changes, since)` talks to the other side.
export async function syncRound(store, call, { now = () => new Date() } = {}) {
  const cur = (await store.get('sync:cursor')) || { pushed: '', pulled: '' };
  const back = (iso) => (iso ? new Date(new Date(iso).getTime() - OVERLAP_MS).toISOString() : '');
  const mine = await changesSince(store, back(cur.pushed));
  const reply = await call({ changes: mine.changes, since: back(cur.pulled) });
  const got = await applyChanges(store, reply.changes || [], { now });
  const t = now().toISOString();
  if (!mine.truncated && !reply.truncated) await store.set('sync:cursor', { pushed: t, pulled: reply.serverTime || t });
  return { sent: mine.changes.length, received: (reply.changes || []).length, ...got, more: !!(mine.truncated || reply.truncated) };
}

// The other side (Core): apply what the device sent, then hand back what changed since the device last asked.
export async function syncServe(store, { changes, since }, { now = () => new Date() } = {}) {
  const applied = await applyChanges(store, changes || [], { now });
  const mine = await changesSince(store, typeof since === 'string' ? since : '');
  return { changes: mine.changes, truncated: mine.truncated, serverTime: now().toISOString(), applied };
}
