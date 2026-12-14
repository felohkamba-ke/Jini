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
  constructor({ mode = 'ask', allow = [], askOwner = null, rules = null, countToday = async () => 0, now = () => new Date() } = {}) {
    if (!MODES[mode]) throw new Error(`Unknown approval mode "${mode}".`);
    Object.assign(this, { rules, countToday, now });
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
    const verdict = this.rules
      ? await this.rules.evaluate({ tool, args, now: this.now(), countToday: this.countToday })
      : { action: 'allow' };
    if (verdict.action === 'deny') return { allowed: false, how: 'rule', reason: verdict.reason };
    const forced = verdict.action === 'ask';
    if (!forced && !this.needsAsk(tool)) return { allowed: true, how: 'auto' };
    if (typeof this.askOwner !== 'function') return { allowed: false, how: 'no-owner' };
    const answer = await this.askOwner({ tool, args, reason: verdict.reason });
    if (answer === 'always' && tool.risk !== 'external' && !forced) {
      this.allow.add(tool.name);
      return { allowed: true, how: 'always' };
    }
    if (answer === 'once' || answer === 'always') return { allowed: true, how: 'once' };
    return { allowed: false, how: 'denied' };
  }
}
