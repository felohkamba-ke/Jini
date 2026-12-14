// Runs small pieces of JavaScript the owner has approved (maths, data shaping, quick scripts).
//
// Browser: a Web Worker with network and storage removed, killed after a time limit.
// Node (Jini Core): a separate locked process (no files, no new processes, no inherited secrets).
// Neither is perfect. Both show the owner the exact code and ask first. Async code is not supported.

const LIMITS = { timeoutMs: 3000, maxOut: 8000 };

function format(value) {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value, null, 2) ?? String(value); } catch { return String(value); }
}

export async function runCode(code, { timeoutMs = LIMITS.timeoutMs } = {}) {
  if (typeof code !== 'string' || !code.trim()) throw new Error('No code to run.');
  if (code.length > 20000) throw new Error('That code is too long (20,000 characters at most).');
  const out = typeof Worker !== 'undefined' ? await runInWorker(code, timeoutMs) : await runInChild(code, timeoutMs);
  return { ...out, output: format(out.value).slice(0, LIMITS.maxOut), logs: out.logs.join('\n').slice(0, LIMITS.maxOut) };
}

// ---- browser ---------------------------------------------------------------------------
const WORKER_SRC = `
const names = ['fetch','XMLHttpRequest','WebSocket','EventSource','importScripts','indexedDB','caches','BroadcastChannel','Worker','SharedWorker','navigator','postMessage'];
const post = self.postMessage.bind(self);
self.onmessage = (e) => {
  const logs = [];
  const fake = { log: (...a) => logs.push(a.map(String).join(' ')), error: (...a) => logs.push('error: ' + a.map(String).join(' ')), warn: (...a) => logs.push(a.map(String).join(' ')) };
  for (const n of names) { try { Object.defineProperty(self, n, { value: undefined, configurable: false }); } catch (_) {} }
  self.console = fake;
  try { const value = (0, eval)(e.data); post({ ok: true, value: typeof value === 'function' ? String(value) : value, logs }); }
  catch (err) { post({ ok: false, error: String(err && err.message || err), logs }); }
};`;

function runInWorker(code, timeoutMs) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
    const w = new Worker(url);
    const done = (fn, v) => { clearTimeout(timer); w.terminate(); URL.revokeObjectURL(url); fn(v); };
    const timer = setTimeout(() => done(reject, new Error(`The code ran longer than ${timeoutMs / 1000} seconds and was stopped.`)), timeoutMs);
    w.onmessage = (e) => (e.data.ok ? done(resolve, { value: e.data.value, logs: e.data.logs }) : done(reject, new Error(e.data.error)));
    w.onerror = (e) => done(reject, new Error(e.message || 'The code crashed.'));
    w.postMessage(code);
  });
}

// ---- node ------------------------------------------------------------------------------
const CHILD_SRC = `
const vm = require('vm');
const logs = [];
const ctx = vm.createContext({ console: { log: (...a) => logs.push(a.map(String).join(' ')), error: (...a) => logs.push('error: ' + a.map(String).join(' ')) } });
let res;
try {
  const value = vm.runInContext(process.env.JINI_CODE, ctx, { timeout: Number(process.env.JINI_TIMEOUT) });
  res = { ok: true, value: typeof value === 'function' ? String(value) : value, logs };
} catch (e) { res = { ok: false, error: String(e && e.message || e), logs }; }
process.stdout.write(JSON.stringify(res));`;

async function runInChild(code, timeoutMs) {
  const { spawn } = await import('node:child_process');
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--permission', '--max-old-space-size=64', '-e', CHILD_SRC], {
      env: { JINI_CODE: code, JINI_TIMEOUT: String(timeoutMs) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const kill = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`The code ran longer than ${timeoutMs / 1000} seconds and was stopped.`)); }, timeoutMs + 1500);
    p.stdout.on('data', (d) => { out += d; if (out.length > 200000) p.kill('SIGKILL'); });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', () => {
      clearTimeout(kill);
      try {
        const r = JSON.parse(out);
        if (!r.ok) return reject(new Error(/timed out/i.test(r.error) ? `The code ran longer than ${timeoutMs / 1000} seconds and was stopped.` : r.error));
        resolve({ value: r.value, logs: r.logs });
      } catch { reject(new Error(err.split('\n')[0] || 'The code crashed.')); }
    });
  });
}
