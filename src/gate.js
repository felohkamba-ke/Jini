// The approval gate. Nothing the agent proposes runs until this says yes.
//
// Risk levels
//   read      looks at your own data
//   write     changes your own data (always reversible from the Log)
//   external  sends something off this device
//
// Rule that never bends: external actions ask every single time, in every mode,
// and "always allow" can never be saved for them.

export const MODES = {
  strict: 'Ask before every action',
  ask: 'Ask before changes and anything that leaves this device',
  trusted: 'Run reads and local changes; ask before anything that leaves this device',
};

export class Gate {
  constructor({ mode = 'ask', allow = [], askOwner = null, rules = null, countToday = async () => 0, now = () => new Date(), analyse = null } = {}) {
    if (!MODES[mode]) throw new Error(`Unknown approval mode "${mode}".`);
    Object.assign(this, { rules, countToday, now, analyse });
    this.locked = null; // { reason, since } while the kill switch is on
    this.mode = mode;
    this.allow = new Set(allow);
    this.askOwner = askOwner; // async ({tool, args}) => 'once' | 'always' | 'deny'
  }

  setMode(mode) {
    if (!MODES[mode]) throw new Error(`Unknown approval mode "${mode}".`);
    this.mode = mode;
  }

  allowedTools() {
    return [...this.allow];
  }

  needsAsk(tool) {
    if (tool.risk === 'external') return true;
    if (this.mode === 'strict') return true;
    if (this.allow.has(tool.name)) return false;
    if (this.mode === 'trusted') return false;
    return tool.risk !== 'read';
  }

  async check(tool, args) {
    if (this.locked) return { allowed: false, how: 'locked', reason: `Jini is locked: ${this.locked.reason}` };
    const verdict = this.rules
      ? await this.rules.evaluate({ tool, args, now: this.now(), countToday: this.countToday })
      : { action: 'allow' };
    if (verdict.action === 'deny') return { allowed: false, how: 'rule', reason: verdict.reason };
    let forced = verdict.action === 'ask';
    let reason = verdict.reason;
    // The risk analyser can only add questions, never remove them.
    let risk = null;
    if (this.analyse) {
      try { risk = await this.analyse(tool, args); } catch { risk = null; }
      if (risk && risk.level === 'high' && !forced) { forced = true; reason = reason || risk.reasons.join(' '); }
    }
    if (!forced && !this.needsAsk(tool)) return { allowed: true, how: 'auto', risk };
    if (typeof this.askOwner !== 'function') return { allowed: false, how: 'no-owner' };
    const answer = await this.askOwner({ tool, args, reason, risk });
    if (answer === 'always' && tool.risk !== 'external' && !forced) {
      this.allow.add(tool.name);
      return { allowed: true, how: 'always', risk };
    }
    if (answer === 'once' || answer === 'always') return { allowed: true, how: 'once', risk };
    return { allowed: false, how: 'denied' };
  }
}
