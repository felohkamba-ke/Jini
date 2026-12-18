import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { readPdf } from '../src/pdf-read.js';

// Tiny PDF builder for tests (no outside files needed).
function build(objs, trailerExtra = '') {
  let out = '%PDF-1.5\n'; const enc = (s) => Buffer.from(s, 'latin1');
  const parts = [enc(out)];
  for (const [n, body] of objs) parts.push(Buffer.isBuffer(body) ? Buffer.concat([enc(`${n} 0 obj\n`), body, enc('\nendobj\n')]) : enc(`${n} 0 obj\n${body}\nendobj\n`));
  parts.push(enc(`trailer\n<< /Root 1 0 R ${trailerExtra} >>\n%%EOF`));
  return new Uint8Array(Buffer.concat(parts));
}
const stream = (dict, data, compress) => { const d = compress ? zlib.deflateSync(Buffer.from(data, 'latin1')) : Buffer.from(data, 'latin1'); return Buffer.concat([Buffer.from(`<< ${dict} ${compress ? '/Filter /FlateDecode ' : ''}/Length ${d.length} >>\nstream\n`), d, Buffer.from('\nendstream')]); };

const plain = (content, compress = true) => build([
  [1, '<< /Type /Catalog /Pages 2 0 R >>'],
  [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  [3, '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>'],
  [4, stream('', content, compress)],
  [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
]);

test('pdf: reads lines, escapes and spacing from a compressed page', async () => {
  const r = await readPdf(plain('BT /F1 12 Tf 72 700 Td (Brake report) Tj 0 -20 Td (Stopping \\(dry\\) at 60 km/h) Tj 0 -20 Td [(Hel) -300 (lo) 20 (World)] TJ ET'));
  assert.equal(r.pages, 1);
  assert.match(r.text, /Brake report\nStopping \(dry\) at 60 km\/h\nHel loWorld/);
});

test('pdf: works with uncompressed streams too', async () => {
  const r = await readPdf(plain('BT /F1 12 Tf 72 700 Td (Plain text) Tj ET', false));
  assert.match(r.text, /Plain text/);
});

test('pdf: two-byte fonts are decoded through their ToUnicode map', async () => {
  const cmap = '/CIDInit begin begincmap 2 beginbfchar <0001> <0048> <0002> <0069> endbfchar 1 beginbfrange <0003> <0004> <00E9> endbfrange endcmap';
  const pdf = build([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>'],
    [4, stream('', 'BT /F1 12 Tf <00010002> Tj <00030004> Tj ET', true)],
    [5, '<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /ToUnicode 6 0 R >>'],
    [6, stream('', cmap, true)],
  ]);
  const r = await readPdf(pdf);
  assert.match(r.text, /Hi\u00e9\u00ea/);
});

test('pdf: page order follows the page tree and pages are labelled', async () => {
  const pdf = build([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [4 0 R 3 0 R] /Count 2 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>'],
    [4, '<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>'],
    [5, stream('', 'BT (SECOND) Tj ET', true)],
    [6, stream('', 'BT (FIRST) Tj ET', true)],
  ]);
  const r = await readPdf(pdf);
  assert.ok(r.text.indexOf('FIRST') < r.text.indexOf('SECOND'));
  assert.match(r.text, /--- Page 2 ---/);
});

test('pdf: a page with only pictures says it is probably a scan', async () => {
  const r = await readPdf(plain('0 0 50 50 re f'));
  assert.match(r.note, /scan/);
});

test('pdf: encrypted and non-PDF files are refused in plain words', async () => {
  await assert.rejects(readPdf(build([[1, '<< /Type /Catalog /Pages 2 0 R >>']], '/Encrypt 9 0 R')), /password/);
  await assert.rejects(readPdf(new TextEncoder().encode('hello')), /does not look like a PDF/);
});

test('pdf: a decompression bomb is stopped', async () => {
  const bomb = zlib.deflateSync(Buffer.alloc(60_000_000));
  const pdf = build([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>'],
    [4, Buffer.concat([Buffer.from(`<< /Filter /FlateDecode /Length ${bomb.length} >>\nstream\n`), bomb, Buffer.from('\nendstream')])],
  ]);
  await assert.rejects(readPdf(pdf), /too large/);
});

test('pdf: garbage inside does not crash or hang', async () => {
  const junk = new Uint8Array(5000).map((_, i) => (i * 31 + 7) & 255);
  const bytes = new Uint8Array([...new TextEncoder().encode('%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Kids [ 3 0 R ] >> endobj\n3 0 obj << /Type /Page /Contents 4 0 R >> endobj\n4 0 obj << >> stream\n'), ...junk, ...new TextEncoder().encode('\nendstream endobj')]);
  const r = await readPdf(bytes).catch((e) => e);
  assert.ok(r instanceof Error || typeof r.text === 'string');
});
