// Risk analyser. Separate from policy: it only says HOW risky an action looks and why, in plain words.
// The Gate uses the answer to decide whether to ask. It can only make Jini ask MORE, never less.

const DESTRUCTIVE = /\b(delete|remove|erase|wipe|drop|format|overwrite|reset|destroy|purge|forget)\b/i;
const MONEY = /\b(pay|payment|send money|transfer|buy|purchase|order|checkout|withdraw|deposit|invoice|mpesa|m-pesa|bitcoin|btc|wallet)\b/i;
const CODE_NET = /\b(fetch|XMLHttpRequest|WebSocket|require|import|eval|Function|process|child_process|spawn|exec)\b/;

export const RISK_LEVELS = ['low', 'medium', 'high'];

export function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

export function analyzeRisk(tool, args = {}, ctx = {}) {
  const reasons = [];
  let score = tool.risk === 'external' ? 60 : tool.risk === 'write' ? 25 : 5;
  if (tool.risk === 'external') reasons.push('It sends something off this device.');
  else if (tool.risk === 'write') reasons.push('It changes your data.');

  const text = JSON.stringify(args || {});
  const nm = String(tool.name).replace(/[_:.-]+/g, ' ');
  if (DESTRUCTIVE.test(nm) || DESTRUCTIVE.test(text.slice(0, 2000))) { score += 15; reasons.push('It looks like it deletes or overwrites something.'); }
  // Built-in notebook tools (no outside source) only RECORD money in Jini's own books, they never move any.
  const bookkeeping = tool.bookkeeping === true && !tool.source;
  if (!bookkeeping && (MONEY.test(nm) || MONEY.test(text.slice(0, 2000)))) { score += 35; reasons.push('It may involve money.'); }
  if (text.length > 20000) { score += 10; reasons.push('It carries a lot of data.'); }
  if (/^device_/.test(tool.name) || /^phone_/.test(tool.name)) { score += 30; reasons.push('It controls your phone screen.'); }
  if (/^call_|^sms_/.test(tool.name)) { score += 20; reasons.push('It contacts another person.'); }
  if (tool.name === 'run_code' && CODE_NET.test(String(args.code || ''))) { score += 25; reasons.push('The code tries to reach the network or run programs.'); }
  const items = ['ids', 'paths', 'items', 'files'].map((k) => (Array.isArray(args[k]) ? args[k].length : 0));
  if (Math.max(0, ...items) >= 10) { score += 15; reasons.push('It touches many items at once.'); }

  const url = args.url || args.endpoint;
  if (typeof url === 'string' && url) {
    const host = hostOf(url);
    if (!host) { score += 10; reasons.push('The address is not a normal web address.'); }
    else if (ctx.knownHosts && !ctx.knownHosts.has(host)) { score += 15; reasons.push(`Jini has not contacted ${host} before.`); }
    if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0)/.test(host)) { score += 25; reasons.push('The address is inside a private network.'); }
  }
  if (ctx.untrustedRecently) { score += 20; reasons.push('Jini just read text from an untrusted source.'); }

  score = Math.min(100, score);
  const level = score >= 60 ? 'high' : score >= 25 ? 'medium' : 'low';
  return { level, score, reasons };
}
