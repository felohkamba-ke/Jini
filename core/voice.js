// Local voice. Speech to text and text to speech run through programs ON this machine (for example whisper.cpp and piper).
// Nothing is sent to Google or any cloud. Audio goes through a private temp folder that is always deleted afterwards.

import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';

export function defaultRunCommand(cmd, args, { timeoutMs = 60000, input = null } = {}) {
  return new Promise((resolve) => {
    const p = execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 20_000_000, encoding: 'buffer' }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr: stderr?.toString('utf8') || '', timedOut: !!err?.killed }));
    if (input) p.stdin.end(input);
  });
}

const SAFE_CMD = /^[\w./-]+$/;
const fill = (args, vars) => args.map((a) => a.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? '')));

export function createVoice({ runCommand = defaultRunCommand, config = {}, timeoutMs = 60000 } = {}) {
  const stt = config.stt?.cmd && SAFE_CMD.test(config.stt.cmd) ? config.stt : null;
  const tts = config.tts?.cmd && SAFE_CMD.test(config.tts.cmd) ? config.tts : null;

  async function withTemp(fn) {
    const dir = await mkdtemp(join(tmpdir(), 'jini-voice-'));
    try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
  }

  return {
    available: () => ({ stt: !!stt, tts: !!tts, cloud: false }),

    // wav: Uint8Array/Buffer of a WAV file. Returns plain text.
    async transcribe(wav, { language = 'auto' } = {}) {
      if (!stt) throw new Error('Speech to text is not set up. Install a local program such as whisper.cpp and add it in Settings.');
      if (!wav?.length || wav.length > 50_000_000) throw new Error('The recording is empty or too long.');
      return withTemp(async (dir) => {
        const input = join(dir, 'in.wav');
        await writeFile(input, wav, { mode: 0o600 });
        const r = await runCommand(stt.cmd, fill(stt.args || ['{input}'], { input, model: stt.model || '', language }), { timeoutMs });
        if (r.timedOut) throw new Error('Speech to text took too long and was stopped.');
        if (r.code !== 0) throw new Error('Speech to text failed. Check the program path in Settings.');
        return Buffer.from(r.stdout).toString('utf8').replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
      });
    },

    // Returns a WAV buffer.
    async speak(text) {
      if (!tts) throw new Error('Text to speech is not set up. Install a local program such as piper and add it in Settings.');
      const clean = String(text || '').slice(0, 3000);
      if (!clean.trim()) throw new Error('There is nothing to say.');
      return withTemp(async (dir) => {
        const output = join(dir, 'out.wav');
        const usesFile = (tts.args || []).some((a) => a.includes('{output}'));
        const r = await runCommand(tts.cmd, fill(tts.args || ['--output_file', '{output}'], { output, voice: tts.voice || '', model: tts.model || '' }), { timeoutMs, input: clean });
        if (r.timedOut) throw new Error('Text to speech took too long and was stopped.');
        if (r.code !== 0) throw new Error('Text to speech failed. Check the program path in Settings.');
        return usesFile || !r.stdout?.length ? await readFile(output).catch(() => { throw new Error('Text to speech made no sound.'); }) : Buffer.from(r.stdout);
      });
    },
  };
}
