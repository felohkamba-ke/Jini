// Rules you write yourself. They run before the approval gate and can only make Jini stricter:
// a rule can block an action or force a question, never skip a question.
//
// Rule shapes (all plain data, so they are saved in your vault):
//   { type: 'deny',        tool: 'web_fetch' | 'risk:external' | '*', reason? }
//   { type: 'ask',         tool: ... }                         always ask, even if "always allowed"
//   { type: 'limit',       tool: ..., perDay: 20 }             stop after N runs today
//   { type: 'block-domain', domain: 'example.com' }            any web address in the arguments
//   { type: 'deny-text',   text: 'password', tools?: [...] }   arguments mention this word
//   { type: 'quiet-hours', from: '22:00', to: '06:00' }        no external actions in this window

const TYPES = ['deny', 'ask', 'limit', 'block-domain', 'deny-text', 'quiet-hours'];
const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateRule(r) {
  if (!r || typeof r !== 'object') return 'A rule must be an object.';
  if (!TYPES.includes(r.type)) return `Rule type must be one of: ${TYPES.join(', ')}.`;
  if (['deny', 'ask', 'limit'].includes(r.type) && !r.tool) return 'This rule needs a tool name (or *, or risk:external).';
  if (r.type === 'limit' && !(Number.isInteger(r.perDay) && r.perDay >= 0)) return 'A limit needs perDay as a whole number.';
  if (r.type === 'block-domain' && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(r.domain || '')) return 'Give a domain like example.com.';
  if (r.type === 'deny-text' && !(r.text || '').trim()) return 'Give the word or phrase to block.';
  if (r.type === 'quiet-hours' && !(hhmm.test(r.from || '') && hhmm.test(r.to || ''))) return 'Use times like 22:00 and 06:00.';
  return null;
}

const matches = (sel, tool) => sel === '*' || sel === tool.name || (sel.startsWith('risk:') && sel.slice(5) === tool.risk);

function urlsIn(value, out = []) {
  if (typeof value === 'string') {
    for (const m of value.match(/https?:\/\/[^\s"'<>]+/gi) || []) {
      try { out.push(new URL(m).hostname.toLowerCase()); } catch { /* ignore */ }
    }
  } else if (Array.isArray(value)) value.forEach((v) => urlsIn(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => urlsIn(v, out));
  return out;
}

function inWindow(now, from, to) {
  const mins = now.getHours() * 60 + now.getMinutes();
  const [fh, fm] = from.split(':').map(Number);
  const [th, tm] = to.split(':').map(Number);
  const a = fh * 60 + fm, b = th * 60 + tm;
  return a <= b ? mins >= a && mins < b : mins >= a || mins < b;
}

export class RuleSet {
  constructor(rules = []) {
    this.rules = [];
    for (const r of rules) this.add(r);
  }

  add(rule) {
    const problem = validateRule(rule);
    if (problem) throw new Error(problem);
    this.rules.push({ id: rule.id || Math.random().toString(36).slice(2, 8), ...rule });
  }

  remove(id) {
    this.rules = this.rules.filter((r) => r.id !== id);
  }

  toJSON() {
    return this.rules;
  }

  // -> { action: 'allow' | 'ask' | 'deny', reason? }
  async evaluate({ tool, args = {}, now = new Date(), countToday = async () => 0 }) {
    let ask = null;
    const argText = JSON.stringify(args).toLowerCase();
    for (const r of this.rules) {
      switch (r.type) {
        case 'deny':
          if (matches(r.tool, tool)) return { action: 'deny', reason: r.reason || `Rule: ${tool.name} is blocked.` };
          break;
        case 'ask':
          if (matches(r.tool, tool)) ask ??= { action: 'ask', reason: `Rule: always ask before ${tool.name}.` };
          break;
        case 'limit':
          if (matches(r.tool, tool) && (await countToday(tool.name)) >= r.perDay) {
            return { action: 'deny', reason: `Rule: daily limit of ${r.perDay} for ${tool.name} reached.` };
          }
          break;
        case 'block-domain': {
          const d = r.domain.toLowerCase();
          if (urlsIn(args).some((h) => h === d || h.endsWith('.' + d))) return { action: 'deny', reason: `Rule: ${r.domain} is blocked.` };
          break;
        }
        case 'deny-text':
          if ((!r.tools || r.tools.some((t) => matches(t, tool))) && argText.includes(r.text.toLowerCase())) {
            return { action: 'deny', reason: `Rule: "${r.text}" is not allowed in actions.` };
          }
          break;
        case 'quiet-hours':
          if (tool.risk === 'external' && inWindow(now, r.from, r.to)) {
            return { action: 'deny', reason: `Rule: no outside actions between ${r.from} and ${r.to}.` };
          }
          break;
      }
    }
    return ask || { action: 'allow' };
  }
}
