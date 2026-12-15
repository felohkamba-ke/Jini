// Safe self-update. Jini can find, download and check a new version by itself, but it NEVER switches to it silently.
//   idle -> staged (downloaded and verified) -> pending-boot (owner said yes) -> healthy | rolled-back
// A new version must pass Jini's own self-test and health check on first start, or it is rolled back automatically.
// The previous version is always kept.

import { canonical } from '../util.js';

export function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (h) => new Uint8Array((h.match(/../g) || []).map((x) => parseInt(x, 16)));
const toBytes = (x) => (typeof x === 'string' ? new TextEncoder().encode(x) : x);

export async function sha256Bytes(bytes) {
  return hex(await crypto.subtle.digest('SHA-256', toBytes(bytes)));
}

export const safePath = (p) => typeof p === 'string' && p.length > 0 && p.length < 200 && !p.startsWith('/') && !p.split('/').some((s) => s === '..' || s === '') && !/[\\\0]/.test(p);

export async function checkForUpdate({ fetchImpl, currentVersion, releaseUrl }) {
  const res = await fetchImpl(releaseUrl, { headers: { accept: 'application/json' } });
  if (!res.ok) return { available: false, error: `Could not reach the update address (status ${res.status}).` };
  let manifest;
  try { manifest = JSON.parse(await res.text()); } catch { return { available: false, error: 'The update notice was not valid.' }; }
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version || '') || typeof manifest.files !== 'object') return { available: false, error: 'The update notice was malformed.' };
  return { available: compareVersions(manifest.version, currentVersion) > 0, manifest };
}

export async function verifyManifest(manifest, { publicKeyHex = null } = {}) {
  for (const p of Object.keys(manifest.files || {})) if (!safePath(p)) return { ok: false, signed: false, reason: `Unsafe file path in update: ${p}` };
  if (!publicKeyHex) return { ok: true, signed: false, reason: 'Not signed. Hashes are checked, but nobody vouches for the source.' };
  if (!manifest.signature) return { ok: false, signed: false, reason: 'A signing key is pinned but this update is not signed.' };
  try {
    const key = await crypto.subtle.importKey('raw', unhex(publicKeyHex), { name: 'Ed25519' }, false, ['verify']);
    const ok = await crypto.subtle.verify({ name: 'Ed25519' }, key, unhex(manifest.signature), new TextEncoder().encode(canonical({ version: manifest.version, files: manifest.files })));
    return ok ? { ok: true, signed: true } : { ok: false, signed: true, reason: 'The signature does not match.' };
  } catch (e) { return { ok: false, signed: true, reason: `Signature check failed: ${e.message}` }; }
}

export async function downloadAndVerify({ fetchImpl, baseUrl, manifest }) {
  const files = new Map();
  for (const [path, want] of Object.entries(manifest.files)) {
    if (!safePath(path)) throw new Error(`Unsafe file path in update: ${path}`);
    const res = await fetchImpl(baseUrl.replace(/\/$/, '') + '/' + path);
    if (!res.ok) throw new Error(`Could not download ${path}.`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if ((await sha256Bytes(bytes)) !== want) throw new Error(`${path} does not match its fingerprint. Update refused.`);
    files.set(path, bytes);
  }
  return files;
}

// cache: { put(version, path, bytes), remove(version), versions() -> [..], current() -> v|null, setCurrent(v) }
export class Updater {
  constructor({ store, cache, currentVersion, now = () => new Date(), journal = null }) { Object.assign(this, { store, cache, currentVersion, now, journal }); }
  async state() { return (await this.store.get('care:update')) || { phase: 'idle', current: this.currentVersion, previous: null, staged: null }; }
  async save(s) { await this.store.set('care:update', s); return s; }
  async log(kind, data) { try { await this.journal?.append(kind, data, 'jini'); } catch { /* best effort */ } }

  async stage(manifest, files, { publicKeyHex = null } = {}) {
    const v = await verifyManifest(manifest, { publicKeyHex });
    if (!v.ok) throw new Error(v.reason);
    for (const [p, bytes] of files) if ((await sha256Bytes(bytes)) !== manifest.files[p]) throw new Error(`${p} does not match its fingerprint.`);
    for (const [p, bytes] of files) await this.cache.put(manifest.version, p, bytes);
    const s = await this.state();
    await this.log('care.update-staged', { version: manifest.version, signed: v.signed });
    return this.save({ ...s, phase: 'staged', staged: { version: manifest.version, signed: v.signed, notes: manifest.notes || '' } });
  }

  // Only the owner calls this. Nothing in Jini calls it on its own.
  async activate({ confirmedByOwner }) {
    if (confirmedByOwner !== true) throw new Error('Only the owner can switch versions.');
    const s = await this.state();
    if (s.phase !== 'staged') throw new Error('There is no downloaded update to switch to.');
    const previous = (await this.cache.current()) || s.current;
    await this.cache.setCurrent(s.staged.version);
    await this.log('care.update-activated', { version: s.staged.version, previous });
    return this.save({ ...s, phase: 'pending-boot', previous, current: s.staged.version });
  }

  // Runs on first start of a new version. A failing check rolls back by itself.
  async bootCheck({ selfTest, health }) {
    const s = await this.state();
    if (s.phase !== 'pending-boot') return { phase: s.phase };
    let ok = false, why = '';
    try {
      const t = await selfTest(); const h = await health();
      ok = t.ok && h.ok; why = !t.ok ? `${t.failed} self-test(s) failed.` : !h.ok ? 'Health check failed.' : '';
    } catch (e) { why = String(e.message || e); }
    if (ok) { await this.log('care.update-healthy', { version: s.current }); return { phase: 'healthy', ...(await this.save({ ...s, phase: 'healthy' })) }; }
    return this.rollback(why || 'The new version did not pass its checks.');
  }

  async rollback(reason = 'Owner asked') {
    const s = await this.state();
    if (!s.previous) throw new Error('There is no earlier version to go back to.');
    await this.cache.setCurrent(s.previous);
    await this.log('care.update-rolled-back', { from: s.current, to: s.previous, reason });
    return this.save({ ...s, phase: 'rolled-back', current: s.previous, reason });
  }

  async cleanup(keep = 2) {
    const s = await this.state();
    const vs = (await this.cache.versions()).sort(compareVersions);
    for (const v of vs.slice(0, Math.max(0, vs.length - keep))) if (v !== s.current && v !== s.previous) await this.cache.remove(v);
  }
}

// In-memory cache (tests and the browser fallback).
export class MemoryCache {
  constructor() { this.v = new Map(); this.cur = null; }
  async put(version, path, bytes) { if (!this.v.has(version)) this.v.set(version, new Map()); this.v.get(version).set(path, bytes); }
  async remove(version) { this.v.delete(version); }
  async versions() { return [...this.v.keys()]; }
  async current() { return this.cur; }
  async setCurrent(v) { this.cur = v; }
  async get(version, path) { return this.v.get(version)?.get(path); }
}
