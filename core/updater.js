// Disk-backed cache for Jini Core updates: JINI_HOME/versions/<version>/..., with an atomic "current" pointer.
import { mkdir, writeFile, readFile, rm, readdir, rename } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { safePath } from '../src/care/update.js';

export class DiskCache {
  constructor(home) { this.root = join(home, 'versions'); }
  async put(version, path, bytes) {
    if (!/^\d+\.\d+\.\d+$/.test(version) || !safePath(path)) throw new Error('Unsafe update path.');
    const file = join(this.root, version, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes, { mode: 0o600 });
  }
  async remove(version) { if (/^\d+\.\d+\.\d+$/.test(version)) await rm(join(this.root, version), { recursive: true, force: true }); }
  async versions() { try { return (await readdir(this.root)).filter((d) => /^\d+\.\d+\.\d+$/.test(d)); } catch { return []; } }
  async current() { try { return (await readFile(join(this.root, 'current'), 'utf8')).trim() || null; } catch { return null; } }
  async setCurrent(v) {
    await mkdir(this.root, { recursive: true });
    const tmp = join(this.root, `current.${process.pid}.tmp`);
    await writeFile(tmp, v, { mode: 0o600 });
    await rename(tmp, join(this.root, 'current')); // atomic switch
  }
  async get(version, path) { try { return await readFile(join(this.root, version, path)); } catch { return undefined; } }
}
