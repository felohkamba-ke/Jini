// Telegram channel. Talks to the owner only: any other chat is ignored and counted.
// Uses the Bot API over fetchImpl (long polling, so no public address is needed). The token never appears in logs.

import { clip } from '../src/util.js';

export class Telegram {
  constructor({ fetchImpl, getToken, ownerIds = [], hub, onText, now = () => new Date(), perMinute = 20 }) {
    Object.assign(this, { fetchImpl, getToken, hub, onText, now, perMinute });
    this.owners = new Set(ownerIds.map(String));
    this.offset = 0;
    this.strangers = 0;
    this.sent = [];
    this.running = false;
    hub?.on((type, a) => { if (type === 'request') this.announce(a).catch(() => {}); });
  }

  async api(method, body = {}) {
    const token = await this.getToken();
    if (!token) throw new Error('No Telegram token saved.');
    const res = await this.fetchImpl(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!data.ok) throw new Error(`Telegram said: ${String(data.description || 'error').slice(0, 100)}`);
    return data.result;
  }

  allowedToSend() {
    const t = this.now().getTime();
    this.sent = this.sent.filter((x) => t - x < 60000);
    if (this.sent.length >= this.perMinute) return false;
    this.sent.push(t); return true;
  }

  async send(chatId, text, buttons = null) {
    if (!this.allowedToSend()) return null;
    return this.api('sendMessage', { chat_id: chatId, text: clip(text, 3500), ...(buttons ? { reply_markup: { inline_keyboard: [buttons] } } : {}) });
  }

  async announce(a) {
    for (const id of this.owners) {
      await this.send(id, `Jini needs your OK:\n${a.summary}`, [
        { text: 'Allow once', callback_data: `a:${a.id}:once` },
        { text: 'Deny', callback_data: `a:${a.id}:deny` },
      ]);
      this.hub.offered(a.id, 'telegram');
    }
  }

  async handleUpdate(u) {
    if (u.update_id >= this.offset) this.offset = u.update_id + 1;
    const cb = u.callback_query;
    const from = String(cb ? cb.from?.id : u.message?.chat?.id ?? '');
    if (!this.owners.has(from) || (u.message && u.message.chat?.type !== 'private')) { this.strangers++; return { ignored: true }; }
    if (cb) {
      const m = /^a:([a-f0-9]+):(once|deny)$/.exec(cb.data || '');
      if (!m) return { ignored: true };
      const r = this.hub.answer(m[1], m[2], { channel: 'telegram', authenticated: true });
      await this.api('answerCallbackQuery', { callback_query_id: cb.id, text: r.ok ? (m[2] === 'deny' ? 'Denied' : 'Allowed once') : r.reason }).catch(() => {});
      return { approval: r };
    }
    const text = u.message?.text;
    if (!text) return { ignored: true };
    const reply = await this.onText({ channel: 'telegram', sender: from, text });
    if (reply) await this.send(from, reply);
    return { replied: !!reply };
  }

  async poll(timeout = 0) {
    const updates = await this.api('getUpdates', { offset: this.offset, timeout, allowed_updates: ['message', 'callback_query'] });
    for (const u of updates) { try { await this.handleUpdate(u); } catch { /* one bad update must not stop the rest */ } }
    return updates.length;
  }

  start(everyMs = 2000) {
    if (this.running) return;
    this.running = true;
    const loop = async () => { while (this.running) { try { await this.poll(20); } catch { await new Promise((r) => setTimeout(r, everyMs)); } } };
    loop();
  }
  stop() { this.running = false; }
}
