// Reading text from ordinary PDFs without any library. Browser-safe (standard web APIs only).
// Honest limits: it reads text-based PDFs. Scanned pages (pictures of text) have no text to read, encrypted
// PDFs are refused, and unusual fonts may come out garbled. Nothing in a PDF is ever executed.

const MAX_FILE = 40_000_000, MAX_STREAM = 20_000_000, MAX_PAGES = 300, MAX_TEXT = 400_000;

const latin1 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)); return s; };
const isWs = (c) => c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f' || c === '\0';
const isDelim = (c) => '()<>[]{}/%'.includes(c);

// ---------- a small PDF value parser ----------
// Values: {name}, {ref}, {str: bytes-as-string}, number, boolean, null, arrays, plain objects (dicts), {op} for operators.
function makeLexer(s) {
  const skip = (p) => { for (;;) { while (p < s.length && isWs(s[p])) p++; if (s[p] === '%') { while (p < s.length && s[p] !== '\n' && s[p] !== '\r') p++; } else return p; } };
  function literal(p) { // s[p] === '('
    let depth = 1, out = ''; p++;
    while (p < s.length && depth) {
      const c = s[p++];
      if (c === '\\') {
        const n = s[p++];
        if (n === 'n') out += '\n'; else if (n === 'r') out += '\r'; else if (n === 't') out += '\t'; else if (n === 'b') out += '\b'; else if (n === 'f') out += '\f';
        else if (n >= '0' && n <= '7') { let o = n; while (o.length < 3 && s[p] >= '0' && s[p] <= '7') o += s[p++]; out += String.fromCharCode(parseInt(o, 8) & 255); }
        else if (n === '\r') { if (s[p] === '\n') p++; } else if (n === '\n') { /* line continuation */ } else out += n;
      } else if (c === '(') { depth++; out += c; } else if (c === ')') { depth--; if (depth) out += c; } else out += c;
    }
    return [{ str: out }, p];
  }
  function value(p) {
    p = skip(p);
    const c = s[p];
    if (c === undefined) return [undefined, p];
    if (c === '<' && s[p + 1] === '<') {
      const d = {}; p += 2;
      for (;;) {
        p = skip(p);
        if (s[p] === '>' && s[p + 1] === '>') return [d, p + 2];
        if (p >= s.length) return [d, p];
        const [k, q] = value(p);
        if (!k || k.name === undefined) { p = q > p ? q : p + 1; continue; }
        const [v, r] = value(q); d[k.name] = v; p = r;
      }
    }
    if (c === '<') { const e = s.indexOf('>', p); let h = s.slice(p + 1, e < 0 ? s.length : e).replace(/\s+/g, ''); if (h.length % 2) h += '0'; let out = ''; for (let i = 0; i + 1 < h.length; i += 2) out += String.fromCharCode(parseInt(h.slice(i, i + 2), 16) || 0); return [{ str: out }, e < 0 ? s.length : e + 1]; }
    if (c === '(') return literal(p);
    if (c === '[') {
      const a = []; p++;
      for (;;) { p = skip(p); if (s[p] === ']' || p >= s.length) return [a, p + 1]; const [v, q] = value(p); if (v === undefined && q === p) return [a, p + 1]; a.push(v); p = q; }
    }
    if (c === '/') { let q = p + 1; while (q < s.length && !isWs(s[q]) && !isDelim(s[q])) q++; return [{ name: s.slice(p + 1, q).replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) }, q]; }
    if (c === ']' || c === '>' || c === ')' || c === '}' || c === '{') return [{ op: c }, p + 1];
    let q = p; while (q < s.length && !isWs(s[q]) && !isDelim(s[q])) q++;
    const tok = s.slice(p, q);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) {
      const n = Number(tok);
      if (/^\d+$/.test(tok)) { // maybe "12 0 R"
        const m = /^\s+(\d+)\s+R(?![A-Za-z0-9])/.exec(s.slice(q, q + 24));
        if (m) return [{ ref: n }, q + m[0].length];
      }
      return [n, q];
    }
    if (tok === 'true') return [true, q]; if (tok === 'false') return [false, q]; if (tok === 'null') return [null, q];
    return [{ op: tok }, Math.max(q, p + 1)];
  }
  return { value, skip };
}

async function inflate(bytes) {
  const rs = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  const reader = rs.getReader(); const parts = []; let total = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; total += value.length; if (total > MAX_STREAM) { await reader.cancel(); throw new Error('A part of this PDF is too large to open safely.'); } parts.push(value); }
  const out = new Uint8Array(total); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---------- object table ----------
async function loadObjects(bytes) {
  const s = latin1(bytes); const lex = makeLexer(s);
  const objs = new Map(); const re = /(\d+)\s+(\d+)\s+obj\b/g; let m;
  let encrypted = /\/Encrypt\s+\d+\s+\d+\s+R|\/Encrypt\s*<</.test(s.slice(-4096)) || /\/Encrypt\s/.test(s.slice(-4096));
  while ((m = re.exec(s))) {
    const num = Number(m[1]); let [dict, p] = lex.value(re.lastIndex);
    let raw = null;
    const after = lex.skip(p);
    if (dict && typeof dict === 'object' && !Array.isArray(dict) && s.startsWith('stream', after)) {
      let st = after + 6; if (s[st] === '\r') st++; if (s[st] === '\n') st++;
      let end = s.indexOf('endstream', st); if (end < 0) end = s.length;
      let e2 = end; if (s[e2 - 1] === '\n') e2--; if (s[e2 - 1] === '\r') e2--;
      raw = bytes.subarray(st, e2); re.lastIndex = end;
    }
    objs.set(num, { dict, raw });
  }
  const get = (v) => { let guard = 0; while (v && typeof v === 'object' && v.ref !== undefined && guard++ < 20) v = objs.get(v.ref)?.dict; return v; };
  const streamOf = async (o) => {
    if (!o?.raw) return null;
    let f = get(o.dict?.Filter); const list = Array.isArray(f) ? f.map(get) : f ? [f] : [];
    let data = o.raw;
    for (const x of list) {
      if (x?.name === 'FlateDecode' || x?.name === 'Fl') { try { data = await inflate(data); } catch (e) { if (/too large/.test(e.message)) throw e; return null; } }
      else return null; // other filters (images, scans) are not text we can read
    }
    return data;
  };
  // Modern PDFs pack many objects into compressed "object streams". Unpack them.
  for (const [, o] of [...objs]) {
    if (o.dict?.Type?.name !== 'ObjStm') continue;
    const data = await streamOf(o); if (!data) continue;
    const t = latin1(data); const n = get(o.dict.N), first = get(o.dict.First); const l2 = makeLexer(t);
    const heads = []; let p = 0;
    for (let i = 0; i < n; i++) { const [a, p1] = l2.value(p); const [b, p2] = l2.value(p1); heads.push([a, b]); p = p2; }
    for (const [num, off] of heads) { if (typeof num !== 'number') continue; const [d] = l2.value(first + off); if (!objs.has(num) || !objs.get(num).dict) objs.set(num, { dict: d, raw: null }); }
    if (heads.length) for (const [num, off] of heads) { const [d] = l2.value(first + off); objs.set(num, { dict: d, raw: null }); }
  }
  return { objs, get, streamOf, encrypted };
}

// ---------- fonts ----------
function parseCMap(text) {
  const map = new Map(); let twoByte = false;
  const hex = (h) => { let o = ''; for (let i = 0; i + 3 < h.length + 1; i += 4) o += String.fromCharCode(parseInt(h.slice(i, i + 4), 16)); return o; };
  for (const blk of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) { map.set(parseInt(m[1], 16), hex(m[2])); if (m[1].length > 2) twoByte = true; }
  for (const blk of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(m[1], 16), hi = Math.min(parseInt(m[2], 16), lo + 65535); if (m[1].length > 2) twoByte = true;
      if (m[4]) { const base = hex(m[4]); for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - lo))); }
      else { const items = [...m[5].matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => hex(x[1])); for (let c = lo; c <= hi && c - lo < items.length; c++) map.set(c, items[c - lo]); }
    }
  }
  return { map, twoByte };
}

async function fontInfo(pdf, ref) {
  const f = pdf.get(ref); if (!f) return { plain: true };
  const info = { type0: pdf.get(f.Subtype)?.name === 'Type0' };
  const tu = f.ToUnicode; const o = tu && pdf.objs.get(tu.ref);
  if (o) { const data = await pdf.streamOf(o); if (data) { const c = parseCMap(latin1(data)); info.cmap = c.map; info.twoByte = info.type0 || c.twoByte; } }
  if (info.type0 && !info.cmap) info.twoByte = true;
  return info;
}

// ---------- content streams -> text ----------
function textFromContent(content, fonts) {
  const lex = makeLexer(content); let p = 0; const stack = []; let out = ''; let font = { plain: true };
  let y = null, lineY = null, lastWasShow = false;
  const decode = (str) => {
    if (font.cmap) {
      let r = '';
      if (font.twoByte) for (let i = 0; i + 1 < str.length; i += 2) { const code = (str.charCodeAt(i) << 8) | str.charCodeAt(i + 1); r += font.cmap.get(code) ?? ''; }
      else for (let i = 0; i < str.length; i++) r += font.cmap.get(str.charCodeAt(i)) ?? str[i];
      return r;
    }
    if (font.twoByte) return ''; // two-byte font without a map: cannot be read
    return str;
  };
  const newline = () => { if (out && !out.endsWith('\n')) out += '\n'; lastWasShow = false; };
  const moveY = (ny) => { if (lineY !== null && Math.abs(ny - lineY) > 0.5) newline(); lineY = ny; };
  const show = (str) => { out += decode(str); lastWasShow = true; };
  let guard = 0;
  while (p < content.length && guard++ < 3_000_000) {
    const [v, q] = lex.value(p); if (q <= p) break; p = q;
    if (v === undefined) break;
    if (!(v && typeof v === 'object' && v.op !== undefined && !Array.isArray(v))) { stack.push(v); if (stack.length > 200) stack.shift(); continue; }
    const op = v.op; const a = stack;
    if (op === 'BI') { const e = content.indexOf('EI', p); if (e < 0) break; p = e + 2; a.length = 0; continue; }
    if (op === 'Tf') { const nm = a[a.length - 2]; font = (nm && fonts[nm.name]) || { plain: true }; }
    else if (op === 'Tj') { const s = a[a.length - 1]; if (s?.str !== undefined) show(s.str); }
    else if (op === "'" || op === '"') { newline(); const s = a[a.length - 1]; if (s?.str !== undefined) show(s.str); }
    else if (op === 'TJ') { const arr = a[a.length - 1]; if (Array.isArray(arr)) for (const it of arr) { if (it?.str !== undefined) show(it.str); else if (typeof it === 'number' && it < -250 && lastWasShow && !out.endsWith(' ') && !out.endsWith('\n')) out += ' '; } }
    else if (op === 'Td' || op === 'TD') { const ty = a[a.length - 1]; if (typeof ty === 'number') { y = (y ?? 0) + ty; if (Math.abs(ty) > 0.5) newline(); } }
    else if (op === 'Tm') { const ty = a[a.length - 1]; if (typeof ty === 'number') { y = ty; moveY(ty); } }
    else if (op === 'T*') newline();
    else if (op === 'ET') { if (out && !out.endsWith('\n') && !out.endsWith(' ')) out += lastWasShow ? '\n' : ''; lastWasShow = false; }
    a.length = 0;
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
}

// ---------- page order ----------
function pageList(pdf) {
  const { objs, get } = pdf; const pages = []; const seen = new Set();
  const root = [...objs.values()].map((o) => o.dict).find((d) => d && typeof d === 'object' && get(d.Type)?.name === 'Catalog');
  const walk = (ref, inherited) => {
    if (!ref || seen.has(ref.ref ?? ref) || pages.length >= MAX_PAGES) return; seen.add(ref.ref ?? ref);
    const d = get(ref); if (!d || typeof d !== 'object') return;
    const res = d.Resources ?? inherited;
    if (get(d.Type)?.name === 'Pages' || d.Kids) { for (const k of get(d.Kids) || []) walk(k, res); }
    else pages.push({ dict: d, res });
  };
  if (root?.Pages) walk(root.Pages, null);
  if (!pages.length) for (const [, o] of [...objs].sort((x, y) => x[0] - y[0])) if (o.dict && get(o.dict.Type)?.name === 'Page' && pages.length < MAX_PAGES) pages.push({ dict: o.dict, res: o.dict.Resources });
  return pages;
}

export async function readPdf(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length > MAX_FILE) throw new Error('This PDF is too big to open here (over 40 MB).');
  if (latin1(bytes.subarray(0, 1024)).indexOf('%PDF-') < 0) throw new Error('This does not look like a PDF file.');
  const pdf = await loadObjects(bytes);
  if (pdf.encrypted) throw new Error('This PDF is password-protected, so I cannot read it. Remove the password and try again.');
  const pages = pageList(pdf);
  if (!pages.length) throw new Error('I could not find any pages in this PDF.');
  const fontCache = new Map(); const texts = []; let total = 0;
  for (const pg of pages) {
    const res = pdf.get(pg.res) || {}; const fd = pdf.get(res.Font) || {}; const fonts = {};
    for (const [name, ref] of Object.entries(fd)) { const key = ref?.ref ?? name + JSON.stringify(ref).slice(0, 40); if (!fontCache.has(key)) fontCache.set(key, await fontInfo(pdf, ref)); fonts[name] = fontCache.get(key); }
    let cs = pdf.get(pg.dict.Contents); const list = Array.isArray(cs) ? pg.dict.Contents : cs ? [pg.dict.Contents] : [];
    let text = '';
    for (const c of list) { const o = c?.ref !== undefined ? pdf.objs.get(c.ref) : null; const data = await pdf.streamOf(o); if (data) text += textFromContent(latin1(data), fonts) + '\n'; }
    text = text.trim(); total += text.length; texts.push(text);
    if (total > MAX_TEXT) break;
  }
  let text = texts.map((t, i) => `--- Page ${i + 1} ---\n${t}`).join('\n\n');
  let truncated = false; if (text.length > MAX_TEXT) { text = text.slice(0, MAX_TEXT); truncated = true; }
  const blank = texts.filter((t) => t.length < 3).length;
  let note = '';
  if (!total) note = 'No readable text found. This is probably a scan (pictures of pages). I cannot read scans yet.';
  else if (blank > texts.length / 2) note = `${blank} of ${texts.length} pages had no text. They may be scans or pictures.`;
  else if (/[\uFFFD]/.test(text) || (text.match(/[^\x09\x0a\x20-\x7e\u00a0-\uffff]/g) || []).length > text.length * 0.1) note = 'Some text may be garbled because of unusual fonts.';
  return { pages: texts.length, totalPages: pages.length, text, truncated, note };
}
