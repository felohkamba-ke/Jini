// Builds release.json: version, notes, a fingerprint (SHA-256) of every app file, and an optional signature.
// Usage: node scripts/make-release.mjs [--root <folder with the app files>] [--out <file>] [--sign <private-key-file>] [--notes "text"]
import { readFile, writeFile } from 'node:fs/promises';
import { canonical } from '../src/util.js';
import { sha256Bytes } from '../src/care/update.js';

const FILES = ['index.html', 'app.js', 'style.css', 'sw.js', 'manifest.webmanifest', 'assets/icon.svg'];
const { readdir } = await import('node:fs/promises');
const walk = async (d) => (await Promise.all((await readdir(d, { withFileTypes: true })).map(async (e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`])))).flat();
const args = process.argv.slice(2);
const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const root = opt('--root') || '.';
const srcFiles = await walk(`${root}/src`).then((l) => l.map((f) => f.slice(root.length + 1)));
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const files = {};
for (const f of [...FILES, ...srcFiles]) files[f] = await sha256Bytes(await readFile(`${root}/${f}`));
const manifest = { version: pkg.version, notes: opt('--notes') || '', files };
if (opt('--sign')) {
  const raw = (await readFile(opt('--sign'), 'utf8')).trim();
  const key = await crypto.subtle.importKey('pkcs8', new Uint8Array(raw.match(/../g).map((h) => parseInt(h, 16))), { name: 'Ed25519' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(canonical({ version: manifest.version, files })));
  manifest.signature = [...new Uint8Array(sig)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
await writeFile(opt('--out') || 'release.json', JSON.stringify(manifest, null, 2));
console.log(`release.json written for ${manifest.version} (${Object.keys(files).length} files, ${manifest.signature ? 'signed' : 'unsigned'})`);
