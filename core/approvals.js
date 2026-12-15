// ApprovalHub: the one place where "may Jini do this?" questions are created and answered.
// The phone app, Telegram, a spoken "yes" and an ntfy button can all answer the same request.
//
// Rules that never bend:
//   - The first valid answer wins. Later answers are ignored.
//   - Only the owner can answer. Each channel proves who is answering (isOwner check).
//   - A request that is not answered in time is DENIED.
//   - Anything that leaves this device (risk "external") can only be allowed once, never "always".
//
// No dependencies. Talks to nothing by itself: channels call answer(), and listen to events.

import { EventEmitter } from 'node:events';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { clip } from '../src/util.js';
import { makeRedactor } from '../src/redact.js';

export const DECISIONS = ['once', 'always', 'deny'];
export const DEFAULT_TTL_MS = 10 * 60_000;
const MAX_TTL_MS = 24 * 60 * 60_000;
const RISK_TEXT = { read: 'looks at your own data', write: 'changes your own data', external: 'sends something off this device' };

// Builds an owner check from a plain map, for example
//   ownerAllowList({ pwa: true, voice: true, telegram: ['123456789'] })
// `true` means "that channel already proved it is you" (for example the bearer token was checked).
export function ownerAllowList(map = {}) {
  return ({ channel, identity }) => {
    const rule = map[channel];
    if (rule === true) return typeof identity === 'string' ? identity.length > 0 : identity != null;
    if (Array.isArray(rule)) return identity != null && rule.map(String).includes(String(identity));
    return false;
  };
}

// Turns a spoken or typed reply into a decision. Anything unclear returns null (never guesses "yes").
export function parseSpokenDecision(text) {
  const t = String(text || '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (/\b(no|deny|denied|stop|cancel|reject|dont|don t|never)\b/.test(t)) return 'deny';
  if (/\balways\b/.test(t)) return 'always';
  if (/^(yes|yep|yeah|approve|approved|allow|allow once|ok|okay|go ahead|do it|approve once)$/.test(t)) return 'once';
  return null;
}

const sameToken = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

export class ApprovalHub extends EventEmitter {
  #pending = new Map(); // id -> { view, resolve, timer, tokens }
  #done = new Map();    // id -> { decision, how }   (bounded; lets late answers be told "already answered")

  constructor({ isOwner = () => false, ttlMs = DEFAULT_TTL_MS, now = () => new Date(), redact = makeRedactor(), isLocked = () => false } = {}) {
    super();
    Object.assign(this, { isOwner, ttlMs, now, redact, isLocked });
  }

  // Create a request. Returns { id, view, decision } where decision resolves to 'once' | 'always' | 'deny'.
  request({ tool, args = {}, reason = '', ttlMs = this.ttlMs, offeredOn = [] }) {
    const id = randomBytes(6).toString('hex');
    const created = this.now();
    const ttl = Math.max(1, Math.min(Number(ttlMs) || this.ttlMs, MAX_TTL_MS));
    const view = {
      id, status: 'pending',
      tool: { name: clip(String(tool?.name ?? 'unknown'), 60), risk: tool?.risk ?? 'write' },
      summary: this.#summary(tool, args, reason),
      reason: reason ? clip(this.redact.text(String(reason)), 200) : '',
      created: created.toISOString(), expires: new Date(created.getTime() + ttl).toISOString(),
      offeredOn: [...offeredOn],
    };
    if (this.isLocked()) {
      this.#remember(id, 'deny', 'locked');
      this.emit('answered', { id, decision: 'deny', how: 'locked', channel: null });
      return { id, view: { ...view, status: 'denied' }, decision: Promise.resolve('deny') };
    }
    let resolve;
    const decision = new Promise((r) => { resolve = r; });
    const timer = setTimeout(() => this.#expire(id), ttl);
    timer.unref?.();
    this.#pending.set(id, { view, resolve, timer, tokens: new Map() });
    this.emit('requested', { ...view });
    return { id, view: { ...view }, decision };
  }

  // Same shape as the Gate's askOwner, so `new Gate({ askOwner: hub.ask })` just works.
  ask = ({ tool, args, reason }) => this.request({ tool, args, reason }).decision;

  #summary(tool, args, reason) {
    const safe = this.redact(args && typeof args === 'object' ? args : { value: args });
    const parts = Object.entries(safe).slice(0, 8).map(([k, v]) => `${clip(k, 30)}: ${clip(typeof v === 'string' ? v : JSON.stringify(v), 120)}`);
    const details = parts.length ? ` Details: ${clip(parts.join('; '), 400)}.` : '';
    const why = reason ? ` You are asked because: ${clip(this.redact.text(String(reason)), 200)}` : '';
    const risk = RISK_TEXT[tool?.risk] || 'changes something';
    return `Jini wants to use "${clip(String(tool?.name ?? 'unknown'), 60)}", which ${risk}.${details}${why}`;
  }

  #remember(id, decision, how) {
    this.#done.set(id, { decision, how });
    if (this.#done.size > 200) this.#done.delete(this.#done.keys().next().value);
  }

  #finish(id, decision, how, channel = null) {
    const e = this.#pending.get(id);
    if (!e) return false;
    clearTimeout(e.timer);
    this.#pending.delete(id);
    this.#remember(id, decision, how);
    e.resolve(decision);
    this.emit('answered', { id, decision, how, channel });
    return true;
  }

  #expire(id) {
    if (this.#finish(id, 'deny', 'expired')) this.emit('expired', { id });
  }

  // Record that a request was shown on a channel (for the "offered on" list).
  markOffered(id, channel) {
    const e = this.#pending.get(id);
    if (!e || e.view.offeredOn.includes(channel)) return false;
    e.view.offeredOn.push(channel);
    this.emit('offered', { id, channel });
    return true;
  }

  // Try to answer. Returns { ok: true, decision } or { ok: false, reason }.
  // Reasons: unknown, already-answered, not-owner, bad-decision, expired, external-once-only.
  answer(id, decision, { channel = '', identity = null } = {}) {
    const reject = (reason) => { this.emit('rejected', { id, channel, reason }); return { ok: false, reason }; };
    const e = this.#pending.get(id);
    if (!e) return reject(this.#done.has(id) ? 'already-answered' : 'unknown');
    if (!this.isOwner({ channel, identity })) return reject('not-owner');
    if (!DECISIONS.includes(decision)) return reject('bad-decision');
    if (this.now() >= new Date(e.view.expires)) { this.#expire(id); return reject('expired'); }
    if (decision === 'always' && e.view.tool.risk === 'external') return reject('external-once-only');
    this.#finish(id, decision, 'owner', channel);
    return { ok: true, decision };
  }

  // For channels that cannot prove who you are by themselves (for example a button inside a push message).
  // The token is random, tied to one request and one channel, and works once.
  issueToken(id, channel = 'ntfy') {
    const e = this.#pending.get(id);
    if (!e) return null;
    const token = randomBytes(16).toString('base64url');
    e.tokens.set(channel, token);
    return token;
  }

  answerWithToken(id, token, decision, channel = 'ntfy') {
    const e = this.#pending.get(id);
    const expected = e?.tokens.get(channel);
    if (!e || !expected || !sameToken(expected, token || '')) {
      this.emit('rejected', { id, channel, reason: e ? 'bad-token' : (this.#done.has(id) ? 'already-answered' : 'unknown') });
      return { ok: false, reason: e ? 'bad-token' : (this.#done.has(id) ? 'already-answered' : 'unknown') };
    }
    e.tokens.delete(channel); // single use, even if the decision itself is refused below
    const saved = this.isOwner;
    this.isOwner = () => true; // the token is the proof of identity
    try { return this.answer(id, decision, { channel, identity: 'token' }); } finally { this.isOwner = saved; }
  }

  expireDue() {
    for (const [id, e] of [...this.#pending]) if (this.now() >= new Date(e.view.expires)) this.#expire(id);
  }

  // Deny everything waiting (kill switch, shutdown).
  denyAll(how = 'closed') {
    for (const id of [...this.#pending.keys()]) this.#finish(id, 'deny', how);
  }

  pending() { return [...this.#pending.values()].map((e) => ({ ...e.view, offeredOn: [...e.view.offeredOn] })); }
  get(id) { const e = this.#pending.get(id); return e ? { ...e.view } : null; }
  get size() { return this.#pending.size; }
  close() { this.denyAll('closed'); this.removeAllListeners(); }
}
