// Earned trust. Jini never grants itself more freedom. It only SUGGESTS "always allow" after a long clean record,
// and one bad event takes the suggestion away again. External actions can never earn it.

export const CLEAN_NEEDED = 10;

export class TrustLedger {
  constructor(store, now = () => new Date()) { this.store = store; this.now = now; }
  key(name) { return `trust:${name}`; }
  async get(name) {
    return (await this.store.get(this.key(name))) || { name, approvals: 0, streak: 0, denials: 0, errors: 0, undos: 0, violations: 0 };
  }
  async record(name, outcome) {
    const t = await this.get(name);
    if (outcome === 'approved') { t.approvals++; t.streak++; }
    else if (outcome === 'denied') { t.denials++; }
    else if (outcome === 'error') { t.errors++; t.streak = 0; }
    else if (outcome === 'undone') { t.undos++; t.streak = 0; }
    else if (outcome === 'violation') { t.violations++; t.streak = 0; }
    t.updated = this.now().toISOString();
    await this.store.set(this.key(name), t);
    return t;
  }
  async eligible(tool) {
    if (tool.risk === 'external') return { ok: false, why: 'Actions that leave this device always ask.' };
    const t = await this.get(tool.name);
    if (t.violations) return { ok: false, why: 'It broke a rule before.' };
    if (t.streak < CLEAN_NEEDED) return { ok: false, why: `${t.streak} of ${CLEAN_NEEDED} clean approvals so far.` };
    return { ok: true, why: `${t.streak} clean approvals in a row.` };
  }
  async suggestions(toolbox, alreadyAllowed = []) {
    const out = [];
    for (const t of toolbox.list ? toolbox.list() : []) {
      if (alreadyAllowed.includes(t.name)) continue;
      const e = await this.eligible(t);
      if (e.ok) out.push({ tool: t.name, why: e.why });
    }
    return out;
  }
  async demote(name, gate) { gate?.allow?.delete(name); return this.record(name, 'violation'); }
  async all() { return Promise.all((await this.store.keys('trust:')).map((k) => this.store.get(k))); }
}
