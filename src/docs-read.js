// Reading and making ordinary documents without any library: CSV, ZIP, Word (.docx) and Excel (.xlsx).
// Browser-safe (uses only standard web APIs). Readers return plain text/rows. Nothing here executes anything inside a file.

const enc = new TextEncoder(), dec = new TextDecoder();

// ---------- CSV ----------
export function parseCsv(text, delimiter = ',') {
  const rows = []; let row = [], cur = '', q = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === delimiter) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
export function toCsv(rows, delimiter = ',') {
  const cell = (v) => { const t = v == null ? '' : String(v); return /["\n\r]|^\s|\s$/.test(t) || t.includes(delimiter) ? `"${t.replace(/"/g, '""')}"` : t; };
  return rows.map((r) => r.map(cell).join(delimiter)).join('\n') + '\n';
}

// ---------- ZIP ----------
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const MAX_ENTRY = 50_000_000, MAX_ENTRIES = 2000;
export async function readZip(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('This is not a valid zip-based file.');
  const count = v.getUint16(eocd + 10, true);
  if (count > MAX_ENTRIES) throw new Error('This archive has too many files.');
  let p = v.getUint32(eocd + 16, true);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('The zip index is damaged.');
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true), usize = v.getUint32(p + 24, true);
    const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true), off = v.getUint32(p + 42, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (usize > MAX_ENTRY) throw new Error('A file inside is too large.');
    if (name.endsWith('/') || name.includes('..') || name.startsWith('/')) continue;
    const lh = off + 30 + v.getUint16(off + 26, true) + v.getUint16(off + 28, true);
    const raw = b.subarray(lh, lh + csize);
    files.set(name, method === 0 ? raw : method === 8 ? await inflateRaw(raw) : (() => { throw new Error('Unsupported compression in this file.'); })());
  }
  return files;
}

export function writeZip(entries) {
  const parts = [], central = []; let offset = 0;
  const u16 = (n) => [n & 255, (n >> 8) & 255], u32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
  for (const [name, data] of entries) {
    const nb = enc.encode(name), d = typeof data === 'string' ? enc.encode(data) : data, crc = crc32(d);
    const local = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(d.length), ...u32(d.length), ...u16(nb.length), ...u16(0), ...nb]);
    parts.push(local, d);
    central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(d.length), ...u32(d.length), ...u16(nb.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...nb]));
    offset += local.length + d.length;
  }
  const csize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(central.length), ...u16(central.length), ...u32(csize), ...u32(offset), ...u16(0)]);
  const all = [...parts, ...central, end], out = new Uint8Array(all.reduce((s, x) => s + x.length, 0));
  let o = 0; for (const x of all) { out.set(x, o); o += x.length; }
  return out;
}

// ---------- XML helpers ----------
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
const xml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const text = (b) => dec.decode(b);

// ---------- DOCX ----------
export async function readDocx(input) {
  const f = await readZip(input);
  const doc = f.get('word/document.xml');
  if (!doc) throw new Error('This does not look like a Word document.');
  const x = text(doc);
  const para = (p) => unxml([...p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)].map((m) => (m[0] === '<w:tab/>' ? '\t' : m[0] === '<w:br/>' ? '\n' : m[1])).join(''));
  const out = [];
  const body = x.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, (tbl) => { const rows = [...tbl.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map((r) => [...r[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((c) => [...c[0].matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((p) => para(p[0])).join(' ')).join('\t')); return `<w:p>@@TABLE:${rows.join('\u0001')}</w:p>`; });
  for (const m of body.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    if (m[0].startsWith('<w:p>@@TABLE:')) out.push(...m[0].slice(13, -6).split('\u0001'));
    else out.push(para(m[0]));
  }
  return { paragraphs: out, text: out.join('\n').trim() };
}

export function makeDocx(paragraphs) {
  const body = paragraphs.map((p) => {
    const o = typeof p === 'string' ? { text: p } : p;
    const rpr = o.bold || o.heading ? '<w:rPr><w:b/>' + (o.heading ? '<w:sz w:val="32"/>' : '') + '</w:rPr>' : '';
    return `<w:p><w:r>${rpr}<w:t xml:space="preserve">${xml(o.text)}</w:t></w:r></w:p>`;
  }).join('');
  return writeZip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`],
  ]);
}

// ---------- XLSX ----------
const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/[0-9]/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

export async function readXlsx(input) {
  const f = await readZip(input);
  const shared = f.has('xl/sharedStrings.xml') ? [...text(f.get('xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => unxml([...m[1].matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((t) => t[1]).join(''))) : [];
  const wb = f.get('xl/workbook.xml'); if (!wb) throw new Error('This does not look like an Excel file.');
  const names = [...text(wb).matchAll(/<sheet [^>]*name="([^"]*)"/g)].map((m) => unxml(m[1]));
  const sheetFiles = [...f.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a, b) => parseInt(a.match(/\d+/)[0]) - parseInt(b.match(/\d+/)[0]));
  const sheets = [];
  sheetFiles.forEach((file, si) => {
    const rows = [];
    for (const r of text(f.get(file)).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const row = [];
      for (const c of r[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = /r="([A-Z]+\d+)"/.exec(c[1])?.[1]; const type = /t="(\w+)"/.exec(c[1])?.[1];
        const inner = c[2] || ''; const v = /<v>([^<]*)<\/v>/.exec(inner)?.[1];
        let val = '';
        if (type === 's') val = shared[+v] ?? ''; else if (type === 'inlineStr') val = unxml([...inner.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((t) => t[1]).join('')); else if (v !== undefined) val = type === 'str' || type === 'b' || type === 'e' ? unxml(v) : Number(v);
        row[ref ? colIndex(ref) : row.length] = val;
      }
      rows.push(Array.from(row, (x) => x ?? ''));
    }
    sheets.push({ name: names[si] || `Sheet${si + 1}`, rows });
  });
  return sheets;
}

export function makeXlsx(rows, sheetName = 'Sheet1') {
  const data = rows.map((r, ri) => `<row r="${ri + 1}">` + r.map((v, ci) => {
    const ref = colName(ci) + (ri + 1);
    if (v === '' || v == null) return '';
    return typeof v === 'number' && Number.isFinite(v) ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
  }).join('') + '</row>').join('');
  return writeZip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xml(sheetName).slice(0, 31)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
    ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${data}</sheetData></worksheet>`],
  ]);
}

// Column summaries for a table (first row = headers).
export function summariseTable(rows) {
  if (!rows.length) return { rows: 0, columns: [] };
  const [head, ...body] = rows;
  return {
    rows: body.length,
    columns: head.map((h, i) => {
      const vals = body.map((r) => r[i]).filter((v) => v !== '' && v != null);
      const nums = vals.map((v) => (typeof v === 'number' ? v : Number(String(v).replace(/,/g, '')))).filter((n) => Number.isFinite(n));
      const base = { name: String(h), filled: vals.length, empty: body.length - vals.length };
      if (nums.length && nums.length >= vals.length * 0.8) return { ...base, type: 'number', min: Math.min(...nums), max: Math.max(...nums), sum: +nums.reduce((a, b) => a + b, 0).toFixed(6), mean: +(nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(6) };
      const counts = {}; for (const v of vals) counts[v] = (counts[v] || 0) + 1;
      return { ...base, type: 'text', distinct: Object.keys(counts).length, top: Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([value, count]) => ({ value, count })) };
    }),
  };
}
