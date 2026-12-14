// Counts what the AI costs and stops at your daily limit.
// Prices are yours to set (per million tokens), because providers change them.

export const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);
const dayKey = (d) => `usage:${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export class Meter {
  constructor(store, now = () => new Date()) {
    this.store = store;
    this.now = now;
  }

  async today() {
    return (await this.store.get(dayKey(this.now()))) || { inTok: 0, outTok: 0, cost: 0, calls: 0 };
  }

  async record({ inTok = 0, outTok = 0, cost = 0 }) {
    const t = await this.today();
    const next = { inTok: t.inTok + inTok, outTok: t.outTok + outTok, cost: +(t.cost + cost).toFixed(6), calls: t.calls + 1 };
    await this.store.set(dayKey(this.now()), next);
    return next;
  }
}

// Wraps any model. Refuses the call if today's limit is already reached.
export class MeteredModel {
  constructor(inner, meter, { priceIn = 0, priceOut = 0, dailyCost = 0, dailyTokens = 0 } = {}) {
    Object.assign(this, { inner, meter, priceIn, priceOut, dailyCost, dailyTokens });
  }

  async chat(req) {
    const t = await this.meter.today();
    if (this.dailyCost > 0 && t.cost >= this.dailyCost) {
      throw new Error(`Daily spending limit reached (${t.cost.toFixed(4)} of ${this.dailyCost}). Raise it in Settings or wait until tomorrow.`);
    }
    if (this.dailyTokens > 0 && t.inTok + t.outTok >= this.dailyTokens) {
      throw new Error(`Daily token limit reached (${t.inTok + t.outTok} of ${this.dailyTokens}). Raise it in Settings or wait until tomorrow.`);
    }
    const reply = await this.inner.chat(req);
    const inTok = reply.usage?.inTok ?? estimateTokens(req.messages.map((m) => m.content || '').join('\n'));
    const outTok = reply.usage?.outTok ?? estimateTokens(reply.content + JSON.stringify(reply.toolCalls || []));
    const cost = (inTok * this.priceIn + outTok * this.priceOut) / 1e6;
    if (this.inner.constructor.name !== 'OfflineModel') await this.meter.record({ inTok, outTok, cost });
    return reply;
  }
}
