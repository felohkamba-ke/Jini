// Router: every channel (Telegram, the phone app, voice, webhooks) comes through here.
// It checks who is talking, handles commands, runs the agent for everything else, and respects quiet hours.

import { clip } from '../src/util.js';

const hhmm = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };

export class Router {
  constructor({ engine, hub, allow = {}, quiet = null, now = () => new Date(), run = null }) {
    Object.assign(this, { engine, hub, allow, quiet, now });
    this.run = run || ((text) => engine.agent.run(text).then((r) => r.text));
  }

  isOwner(channel, sender) { return (this.allow[channel] || []).map(String).includes(String(sender)); }

  inQuiet() {
    if (!this.quiet) return false;
    const d = this.now(), mins = d.getHours() * 60 + d.getMinutes();
    const a = hhmm(this.quiet.from), b = hhmm(this.quiet.to);
    return a <= b ? mins >= a && mins < b : mins >= a || mins < b;
  }

  // Should a message be pushed right now? Essential things (approvals for family calls, alerts, the lock) always go.
  shouldNotify({ essential = false } = {}) { return essential || !this.inQuiet(); }

  format(channel, text) { return channel === 'telegram' || channel === 'whatsapp' ? clip(text, 3500) : clip(text, 8000); }

  async handle({ channel, sender, text }) {
    if (!this.isOwner(channel, sender)) return { ignored: true };
    const t = String(text || '').trim();
    if (!t) return { ignored: true };
    if (t.startsWith('/')) return { reply: this.format(channel, await this.command(t, channel)) };
    if (this.engine.locked) return { reply: `Jini is locked (${this.engine.locked.reason}). Open the Jini app to unlock it.` };
    return { reply: this.format(channel, await this.run(t)) };
  }

  async command(t, channel) {
    const [cmd, arg] = t.split(/\s+/);
    switch (cmd.toLowerCase()) {
      case '/help': return 'Commands: /status, /pending, /approve <id>, /deny <id>, /lock. Anything else I treat as a request.';
      case '/status': {
        const h = await this.engine.guard({ autoLock: false });
        return `${this.engine.locked ? 'LOCKED. ' : ''}Mode: ${this.engine.gate.mode}. Waiting for you: ${this.hub.size}. Guardian: ${h.level}.`;
      }
      case '/pending': return this.hub.size ? this.hub.pending().map((p) => `${p.id}: ${p.summary}`).join('\n') : 'Nothing is waiting.';
      case '/approve': { const r = this.hub.answer(arg, 'once', { channel, authenticated: true }); return r.ok ? 'Allowed once.' : r.reason; }
      case '/deny': { const r = this.hub.answer(arg, 'deny', { channel, authenticated: true }); return r.ok ? 'Denied.' : r.reason; }
      case '/lock': this.hub.denyAll('lock'); await this.engine.panic(`Locked from ${channel}`); return 'Locked. Everything is stopped.';
      case '/unlock': return 'For your safety, unlocking only works from the Jini app, not from chat.';
      default: return 'Unknown command. Send /help.';
    }
  }
}
