// Keeps secrets out of the Log, model prompts and screens.
// Pattern-based (known key shapes, private keys, "password=..." lines) plus exact values you register.

const PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/g,
];
const LABELLED = /\b(api[_-]?key|secret|token|passw(?:or)?d|passwd)(["']?\s*[:=]\s*["']?)([^\s"',;]{8,})/gi;
const HIDDEN = '[hidden]';

export function makeRedactor(exactSecrets = []) {
  const exact = exactSecrets.filter((s) => typeof s === 'string' && s.length >= 8);
  const redactText = (text) => {
    let out = String(text);
    for (const s of exact) out = out.split(s).join(HIDDEN);
    for (const p of PATTERNS) out = out.replace(p, HIDDEN);
    return out.replace(LABELLED, (_, k, sep) => `${k}${sep}${HIDDEN}`);
  };
  const deep = (v) => {
    if (typeof v === 'string') return redactText(v);
    if (Array.isArray(v)) return v.map(deep);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)]));
    return v;
  };
  deep.text = redactText;
  return deep;
}
