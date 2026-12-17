// One place where approval requests live. The phone app, Telegram, spoken approval and push notifications
// can all answer the same request. The first valid answer wins. Silence means NO.

import { randomBytes } from 'node:crypto';
import { makeRedactor } from '../src/redact.js';
import { clip } from '../src/util.js';

export function plainSummary(tool, args, reason) {
  const red = makeRedactor();
  const a = clip(red.text(JSON.stringify(args ?? {})), 300);
  return `${tool.name} (${tool.risk}) ${a}${reason ? ' - ' + reason : ''}`;
}

export class ApprovalHub {
  constructor({ timeoutMs = 10 * 60_000, now = () => new Date() } = {}) {
    Object.assign(this, { timeoutMs, now });
    this.items = new Map();
    this.listeners = [];
  }
  on(fn) { this.listeners.push(fn); }
  emit(type, a) { for (const fn of this.listeners) { try { fn(type, a); } catch { /* a bad listener must not block approvals */ } } }

  request({ tool, args, reason, risk }) {
    return new Promise((resolve) => {
      const id = randomBytes(6).toString('hex');
      const a = {
        id, tool: { name: tool.name, risk: tool.risk, description: tool.description }, args, reason: reason || '', risk: risk || null,
        summary: plainSummary(tool, args, reason), created: this.now().toISOString(), expiresAt: new Date(this.now().getTime() + this.timeoutMs).toISOString(),
        offered: [], resolve,
      };
      a.timer = setTimeout(() => this.finish(a, 'deny', 'timeout'), this.timeoutMs);
      this.items.set(id, a);
      this.emit('request', a);
    });
  }

  finish(a, decision, how) {
    if (!this.items.has(a.id)) return false;
    clearTimeout(a.timer);
    this.items.delete(a.id);
    a.resolve(decision);
    this.emit('resolved', { ...a, decision, how });
    return true;
  }

  offered(id, channel) { this.items.get(id)?.offered.push(channel); }

  // channel: where the answer came from. authenticated: the channel proved it is the owner.
  answer(id, decision, { channel = 'unknown', authenticated = false } = {}) {
    const a = this.items.get(id);
    if (!a) return { ok: false, reason: 'That request is no longer waiting.' };
    if (!authenticated) return { ok: false, reason: 'Only the owner can answer.' };
    if (!['once', 'always', 'deny'].includes(decision)) return { ok: false, reason: 'Decision must be once, always or deny.' };
    let d = decision;
    if (d === 'always' && (a.tool.risk === 'external' || a.risk?.level === 'high' || channel === 'voice' || channel === 'telegram' || channel === 'whatsapp')) d = 'once';
    this.finish(a, d, channel);
    return { ok: true, decision: d, downgraded: d !== decision };
  }

  pending() {
    return [...this.items.values()].map(({ id, tool, args, reason, summary, created, expiresAt, offered }) => ({ id, tool, args, reason, summary, created, expiresAt, offered }));
  }
  get size() { return this.items.size; }
  denyAll(how = 'lock') { for (const a of [...this.items.values()]) this.finish(a, 'deny', how); }
}
