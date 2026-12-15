// Inbound webhooks. A message is only believed if its signature matches, it is fresh, and it was never seen before.
// Whatever the payload says is DATA: it is handed over wrapped and never treated as an instruction.

import { createHmac, timingSafeEqual } from 'node:crypto';

export const MAX_BODY = 64 * 1024;
export const TOLERANCE_S = 300;

export const sign = (secret, ts, nonce, body) => createHmac('sha256', secret).update(`${ts}.${nonce}.${body}`).digest('hex');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

export class Webhooks {
  // hooks: { id: { secret, action: { type: 'notify'|'routine'|'mission'|'ask', ... } } }
  constructor({ hooks = {}, now = () => new Date(), onEvent = async () => {} }) {
    Object.assign(this, { hooks, now, onEvent });
    this.seen = new Map(); // nonce -> expiry ms
  }

  async handle(id, headers, rawBody) {
    const hook = this.hooks[id];
    if (!hook) return { status: 404, error: 'Unknown hook.' };
    if (typeof rawBody !== 'string' || rawBody.length > MAX_BODY) return { status: 413, error: 'Too large.' };
    const ts = Number(headers['x-jini-timestamp']), nonce = String(headers['x-jini-nonce'] || ''), sig = String(headers['x-jini-signature'] || '');
    if (!Number.isFinite(ts) || !nonce || nonce.length > 100 || !sig) return { status: 400, error: 'Missing signature headers.' };
    const nowS = this.now().getTime() / 1000;
    if (Math.abs(nowS - ts) > TOLERANCE_S) return { status: 401, error: 'Stale message.' };
    if (!same(sig, sign(hook.secret, ts, nonce, rawBody))) return { status: 401, error: 'Bad signature.' };
    for (const [n, exp] of this.seen) if (exp < nowS) this.seen.delete(n);
    if (this.seen.has(nonce)) return { status: 409, error: 'Already received.' };
    this.seen.set(nonce, nowS + TOLERANCE_S * 2);
    const payload = `<untrusted source="webhook:${id}">\n${rawBody}\n</untrusted>`;
    await this.onEvent({ hook: id, action: hook.action, payload, raw: rawBody });
    return { status: 202, ok: true };
  }
}
