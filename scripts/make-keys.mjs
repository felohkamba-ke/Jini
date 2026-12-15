// Makes an Ed25519 signing key pair for Jini releases. Writes the PRIVATE key to the path you give (keep it offline).
// Prints only the PUBLIC key, which you pin in Jini's settings.
import { writeFile } from 'node:fs/promises';
const out = process.argv[2];
if (!out) { console.error('Usage: node scripts/make-keys.mjs <private-key-file>'); process.exit(1); }
const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
await writeFile(out, hex(await crypto.subtle.exportKey('pkcs8', privateKey)), { mode: 0o600 });
console.log('Public key (pin this in Jini):', hex(await crypto.subtle.exportKey('raw', publicKey)));
