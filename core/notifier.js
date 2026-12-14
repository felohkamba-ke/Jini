// Sends a short push message to your phone through an ntfy-compatible address.
// Messages never contain your data: only "Jini needs approval" style text.
// Use a long, hard-to-guess topic name, because anyone who knows the address can read it.

export class Notifier {
  constructor({ url = '', fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
    Object.assign(this, { url, fetchImpl });
  }

  get enabled() { return /^https?:\/\//.test(this.url); }

  async send(title, message, { priority = 3 } = {}) {
    if (!this.enabled) return false;
    try {
      const res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: { Title: title.slice(0, 80), Priority: String(priority), Tags: 'jini' },
        body: String(message).slice(0, 300),
      });
      return res.ok;
    } catch { return false; }
  }
}
