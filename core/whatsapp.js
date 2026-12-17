// WhatsApp channel (WhatsApp Business Cloud API). Talks to the owner only.
// Safety rules, same as Telegram plus the ones WhatsApp needs:
//  - every incoming message must carry a valid X-Hub-Signature-256 (HMAC-SHA256 with the app secret), or it is dropped
//  - only the owner's number is answered; anyone else is counted and ignored
//  - the same message id is never handled twice (WhatsApp retries)
//  - WhatsApp only allows free replies for 24 hours after the owner last wrote, so Jini never tries outside that window
//  - an approval answered from WhatsApp can only be "allow once" or "deny" (never "always")
// The access token and app secret are read from the vault at the moment of use and never logged.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { clip } from '../src/util.js';

export const MAX_BODY = 256 * 1024;
const WINDOW_MS = 24 * 3600_000;
const digits = (s) => String(s || '').replace(/\D/g, '');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

export const signBody = (secret, raw) => 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');

export class WhatsApp {
  constructor({ fetchImpl, getToken, getAppSecret, getVerifyToken, phoneNumberId, ownerNumbers = [], hub, onText, now = () => new Date(), perMinute = 20, apiVersion = 'v21.0' }) {
    Object.assign(this, { fetchImpl, getToken, getAppSecret, getVerifyToken, phoneNumberId, hub, onText, now, perMinute, apiVersion });
    this.owners = new Set(ownerNumbers.map(digits).filter(Boolean));
    this.lastInbound = new Map(); // owner number -> ms of their last message
    this.seen = new Map();        // message id -> ms
    this.strangers = 0;
    this.sent = [];
    this.pendingWork = new Set();
    this.closed = false;
    hub?.on((type, a) => { if (type === 'request' && !this.closed) this.announce(a).catch(() => {}); });
  }

  close() { this.closed = true; }

  // Meta calls GET once when you save the webhook, to prove the address is yours.
  async verify(query) {
    const expected = await this.getVerifyToken();
    if (expected && query['hub.mode'] === 'subscribe' && same(query['hub.verify_token'] || '', expected)) return { status: 200, body: String(query['hub.challenge'] || '') };
    return { status: 403, body: 'Forbidden' };
  }

  // Returns quickly (WhatsApp wants an answer within seconds); the real work continues in the background.
  async receive(headers, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_BODY) return { status: 413 };
    const secret = await this.getAppSecret();
    if (!secret) return { status: 503 };
    if (!same(String(headers['x-hub-signature-256'] || ''), signBody(secret, raw))) return { status: 401 };
    let data; try { data = JSON.parse(raw); } catch { return { status: 400 }; }
    const work = this.process(data).catch(() => {}).finally(() => this.pendingWork.delete(work));
    this.pendingWork.add(work);
    return { status: 200, done: work };
  }
  idle() { return Promise.all([...this.pendingWork]); }

  async process(data) {
    const nowMs = this.now().getTime();
    for (const [id, t] of this.seen) if (nowMs - t > 3600_000) this.seen.delete(id);
    for (const entry of data.entry || []) for (const ch of entry.changes || []) {
      const v = ch.value || {};
      if (v.metadata?.phone_number_id && this.phoneNumberId && String(v.metadata.phone_number_id) !== String(this.phoneNumberId)) continue;
      for (const m of v.messages || []) {
        if (!m.id || this.seen.has(m.id)) continue;
        this.seen.set(m.id, nowMs);
        const from = digits(m.from);
        if (!this.owners.has(from)) { this.strangers++; continue; }
        this.lastInbound.set(from, nowMs);
        if (m.type === 'interactive' && m.interactive?.button_reply) {
          const hit = /^a:([a-f0-9]+):(once|deny)$/.exec(m.interactive.button_reply.id || '');
          if (!hit) continue;
          const r = this.hub.answer(hit[1], hit[2], { channel: 'whatsapp', authenticated: true });
          await this.send(from, r.ok ? (hit[2] === 'deny' ? 'Denied.' : 'Allowed once.') : r.reason);
          continue;
        }
        if (m.type !== 'text' || !m.text?.body) { await this.send(from, 'I can read text messages here. Please type it.'); continue; }
        const reply = await this.onText({ channel: 'whatsapp', sender: from, text: m.text.body });
        if (reply) await this.send(from, reply);
      }
    }
  }

  allowedToSend() {
    const t = this.now().getTime();
    this.sent = this.sent.filter((x) => t - x < 60000);
    if (this.sent.length >= this.perMinute) return false;
    this.sent.push(t); return true;
  }
  windowOpen(to) { const t = this.lastInbound.get(digits(to)); return !!t && this.now().getTime() - t < WINDOW_MS; }

  async post(payload) {
    const token = await this.getToken();
    if (!token) throw new Error('No WhatsApp token saved.');
    const res = await this.fetchImpl(`https://graph.facebook.com/${this.apiVersion}/${this.phoneNumberId}/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`WhatsApp said: ${String(j.error?.message || res.status).slice(0, 100)}`);
    return j;
  }

  async send(to, text) {
    to = digits(to);
    if (!this.owners.has(to) || !this.windowOpen(to) || !this.allowedToSend()) return null;
    return this.post({ to, type: 'text', text: { body: clip(text, 3800) } });
  }

  async announce(a) {
    for (const to of this.owners) {
      if (!this.windowOpen(to) || !this.allowedToSend()) continue; // outside the 24h window the app, Telegram or the phone notification will carry it
      await this.post({ to, type: 'interactive', interactive: { type: 'button', body: { text: clip(`Jini needs your OK:\n${a.summary}`, 1000) },
        action: { buttons: [{ type: 'reply', reply: { id: `a:${a.id}:once`, title: 'Allow once' } }, { type: 'reply', reply: { id: `a:${a.id}:deny`, title: 'Deny' } }] } } });
      this.hub.offered(a.id, 'whatsapp');
    }
  }
}
