// Encrypted, portable backup of everything Jini knows.
// Passphrase -> PBKDF2 (SHA-256, 310k rounds) -> AES-256-GCM. One JSON file, no server.
// Keys under `secret:` (API keys) are never exported unless you ask for it.

import { b64encode, b64decode } from './util.js';

const ITERATIONS = 310_000;
const enc = new TextEncoder();
const dec = new TextDecoder();

async function deriveKey(passphrase, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function exportVault(store, passphrase, { includeSecrets = false, iterations = ITERATIONS } = {}) {
  if (!passphrase || passphrase.length < 8) {
    throw new Error('Choose a passphrase of at least 8 characters.');
  }
  const snap = await store.snapshot();
  if (!includeSecrets) {
    for (const k of Object.keys(snap)) if (k.startsWith('secret:')) delete snap[k];
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, iterations);
  const plain = enc.encode(JSON.stringify({ exportedAt: new Date().toISOString(), data: snap }));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  return {
    format: 'jini-vault',
    version: 1,
    kdf: { name: 'PBKDF2-SHA256', iterations, salt: b64encode(salt) },
    cipher: 'AES-256-GCM',
    iv: b64encode(iv),
    data: b64encode(ct),
  };
}

export async function importVault(store, vault, passphrase) {
  if (!vault || vault.format !== 'jini-vault' || vault.version !== 1) {
    throw new Error('This file is not a Jini vault.');
  }
  let payload;
  try {
    const key = await deriveKey(passphrase, b64decode(vault.kdf.salt), vault.kdf.iterations);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64decode(vault.iv) },
      key,
      b64decode(vault.data),
    );
    payload = JSON.parse(dec.decode(plain));
  } catch {
    throw new Error('Wrong passphrase, or the file was changed.');
  }
  // Keep this device's own secrets (API keys) when restoring.
  const current = await store.snapshot();
  const keep = Object.fromEntries(Object.entries(current).filter(([k]) => k.startsWith('secret:')));
  await store.restore({ ...payload.data, ...keep });
  return { restoredKeys: Object.keys(payload.data).length, exportedAt: payload.exportedAt };
}
