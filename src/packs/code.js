// Small coding helpers that need no files: regex tester, JSON checker, diff, outline, hashes, encodings.

const guardRegex = (p) => { if (p.length > 300) throw new Error('That pattern is too long.'); if (/\([^)]*[+*][^)]*\)[+*{]/.test(p)) throw new Error('That pattern can freeze the computer (a repeat inside a repeat). Simplify it.'); };

export function regexTest({ pattern, flags = '', text }) {
  guardRegex(String(pattern)); const t = String(text ?? ''); if (t.length > 20_000) throw new Error('Test text is limited to 20,000 characters.');
  if (!/^[gimsuy]*$/.test(flags)) throw new Error('Flags can only be g i m s u y.');
  let re; try { re = new RegExp(pattern, flags.includes('g') ? flags : flags + 'g'); } catch (e) { throw new Error('Invalid pattern: ' + e.message); }
  const out = []; let m;
  while ((m = re.exec(t)) && out.length < 50) { out.push({ match: m[0], index: m.index, groups: m.slice(1), named: m.groups || undefined }); if (m[0] === '') re.lastIndex++; }
  return { count: out.length, matches: out };
}

// Finds WHERE JSON goes wrong (engines word their errors differently, and not all give a position).
function jsonErrorAt(t) {
  let i = 0; const fail = (msg) => { throw Object.assign(new Error(msg), { pos: i }); };
  const ws = () => { while (/\s/.test(t[i] || '')) i++; };
  const value = () => {
    ws(); const c = t[i];
    if (c === '{') { i++; ws(); if (t[i] === '}') { i++; return; } for (;;) { ws(); if (t[i] !== '"') fail('Expected a property name in quotes'); string(); ws(); if (t[i] !== ':') fail('Expected ":"'); i++; value(); ws(); if (t[i] === ',') { i++; continue; } if (t[i] === '}') { i++; return; } fail('Expected "," or "}"'); } }
    if (c === '[') { i++; ws(); if (t[i] === ']') { i++; return; } for (;;) { value(); ws(); if (t[i] === ',') { i++; continue; } if (t[i] === ']') { i++; return; } fail('Expected "," or "]"'); } }
    if (c === '"') return string();
    const m = /^(-?\d+(\.\d+)?([eE][+-]?\d+)?|true|false|null)/.exec(t.slice(i)); if (!m) fail(i >= t.length ? 'The text ends too early' : 'Unexpected character'); i += m[0].length;
  };
  const string = () => { i++; while (i < t.length && t[i] !== '"') { if (t[i] === '\\') i++; if (t[i] === '\n') fail('A string cannot span lines'); i++; } if (t[i] !== '"') fail('A string is not closed'); i++; };
  try { value(); ws(); if (i < t.length) fail('Extra text after the end'); } catch (e) { return { pos: e.pos ?? 0, msg: e.message }; }
  return null;
}

export function jsonCheck({ text, path }) {
  let v; try { v = JSON.parse(text); } catch (e) {
    const at = jsonErrorAt(String(text)); const before = String(text).slice(0, at?.pos ?? 0);
    return { valid: false, error: `${at?.msg || e.message.split('\n')[0]} (line ${before.split('\n').length}, column ${before.length - before.lastIndexOf('\n')})` };
  }
  const out = { valid: true, type: Array.isArray(v) ? 'array' : typeof v, pretty: JSON.stringify(v, null, 2).slice(0, 6000) };
  if (path) {
    let cur = v;
    for (const seg of String(path).match(/[^.[\]]+/g) || []) { if (cur === null || typeof cur !== 'object' || !(seg in cur)) { out.found = false; return out; } cur = cur[seg]; }
    out.found = true; out.value = cur;
  }
  return out;
}

export function textDiff(a, b) {
  const A = String(a).split('\n'), B = String(b).split('\n');
  if (A.length > 1500 || B.length > 1500) throw new Error('Diff is limited to 1,500 lines each.');
  const dp = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = []; let i = 0, j = 0, added = 0, removed = 0;
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && A[i] === B[j]) { i++; j++; }
    else if (j < B.length && (i === A.length || dp[i][j + 1] >= dp[i + 1][j])) { out.push(`+ ${B[j++]}`); added++; }
    else { out.push(`- ${A[i++]}`); removed++; }
  }
  return { added, removed, same: !added && !removed, diff: out.join('\n').slice(0, 8000) };
}

const OUT = [
  [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, 'function'],
  [/^\s*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/, 'class'],
  [/^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, 'function'],
  [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, 'function'], [/^\s*class\s+([A-Za-z_]\w*)/, 'class'],
  [/^\s*(?:public|private|protected|static|final|\s)*[\w<>\[\],\s]+\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:throws [\w, ]+)?\s*\{/, 'method'],
  [/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, 'function'], [/^\s*fn\s+([A-Za-z_]\w*)/, 'function'],
];
export function codeOutline(text) {
  const out = []; const lines = String(text).split('\n');
  const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'else']);
  lines.forEach((line, i) => { if (line.length > 300) return; for (const [re, kind] of OUT) { const m = re.exec(line); if (m && !KEYWORDS.has(m[1])) { out.push({ line: i + 1, kind, name: m[1] }); break; } } });
  return { lines: lines.length, items: out.slice(0, 200) };
}
export function findTodos(text) { const out = []; String(text).split('\n').forEach((l, i) => { const m = /\b(TODO|FIXME|HACK|XXX|BUG)\b[:\s]*(.*)/.exec(l); if (m) out.push({ line: i + 1, tag: m[1], text: m[2].trim().slice(0, 120) }); }); return out; }

export async function hashText(text, algo = 'SHA-256') {
  if (!['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512'].includes(algo)) throw new Error('algo is SHA-1, SHA-256, SHA-384 or SHA-512.');
  const d = await crypto.subtle.digest(algo, new TextEncoder().encode(String(text)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export function encodeText(text, mode) {
  const t = String(text);
  switch (mode) {
    case 'base64': return btoa(String.fromCharCode(...new TextEncoder().encode(t)));
    case 'base64-decode': { try { return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(t.trim()), (c) => c.charCodeAt(0))); } catch { throw new Error('That is not valid base64 text.'); } }
    case 'url': return encodeURIComponent(t);
    case 'url-decode': try { return decodeURIComponent(t); } catch { throw new Error('That is not valid URL encoding.'); }
    case 'hex': return [...new TextEncoder().encode(t)].map((b) => b.toString(16).padStart(2, '0')).join('');
    default: throw new Error('mode is base64, base64-decode, url, url-decode or hex.');
  }
}
