#!/usr/bin/env node
// Start Jini Core:   node core/main.js
// Settings by environment: JINI_HOME (data folder), JINI_PORT, JINI_HOST, JINI_ORIGIN (allowed web page).
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { FileStore } from './file-store.js';
import { createCore } from './server.js';

const home = process.env.JINI_HOME || join(homedir(), '.jini');
mkdirSync(home, { recursive: true, mode: 0o700 });
const tokenPath = join(home, 'token');
let token, fresh = false;
if (existsSync(tokenPath)) token = readFileSync(tokenPath, 'utf8').trim();
else { token = randomBytes(24).toString('base64url'); writeFileSync(tokenPath, token + '\n', { mode: 0o600 }); fresh = true; }

const port = Number(process.env.JINI_PORT) || 8787;
const host = process.env.JINI_HOST || '127.0.0.1';
const core = await createCore({
  store: new FileStore(join(home, 'data.json')), token,
  appDir: join(dirname(fileURLToPath(import.meta.url)), '..'),
  origin: process.env.JINI_ORIGIN || '', home, fetchImpl: globalThis.fetch,
});
const addr = await core.listen(port, host);
console.log(`Jini Core is running at http://${host}:${addr.port}`);
console.log(fresh ? `Your access token was created and saved in ${tokenPath}. Open that file to copy it. It is not shown again here.` : `Your access token is in ${tokenPath}.`);
if (host !== '127.0.0.1' && host !== 'localhost') console.log('Warning: this address is reachable by other devices over plain HTTP. Put it behind HTTPS or a private network such as Tailscale.');
process.on('SIGINT', async () => { await core.close(); process.exit(0); });
