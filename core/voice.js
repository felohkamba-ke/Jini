// Jini voice (server side). Speech-to-text and text-to-speech through LOCAL programs.
// Default is fully local: nothing is sent to Google or any cloud speech service.
// Cloud speech is used only if the owner sets an explicit https address in config.cloud.
//
// runCommand(file, args, { timeoutMs, input }) -> Promise<{ code, stdout, stderr, notFound?, timedOut? }>
// It is injected so tests can use a fake. The real one (nodeRunCommand) never uses a shell.

import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';

export class VoiceError extends Error {
  constructor(message, code = 'voice') {
    super(message);
    this.name = 'VoiceError';
    this.code = code;
  }
}

const MAX_WAV_BYTES = 25 * 1024 * 1024;
const isWav = (b) => b.length >= 44 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE';

export function nodeRunCommand(file, args = [], { timeoutMs = 60_000, input } = {}) {
  return new Promise((resolve) => {
    const child = execFile(file, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout, stderr });
      if (err.code === 'ENOENT') return resolve({ code: 127, stdout: '', stderr: 'not found', notFound: true });
      resolve({ code: typeof err.code === 'number' ? err.code : 1, stdout: stdout || '', stderr: stderr || String(err.message), timedOut: !!err.killed });
    });
    if (input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

const fill = (args, vars) => args.map((a) => String(a).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)));

function cleanTranscript(out) {
  return String(out)
    .split('\n')
    .map((l) => l.replace(/^\s*\[[^\]]*-->[^\]]*\]\s*/, '').trim())
    .filter((l) => l && !/^\[(BLANK_AUDIO|MUSIC|NOISE)\]$/i.test(l))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function createVoice({ runCommand = nodeRunCommand, config = {}, fetchImpl = null, tmpRoot = tmpdir() } = {}) {
  const stt = config.stt || null; // { command, model, args?, language?, timeoutMs? }
  const tts = config.tts || null; // { command, model, args?, timeoutMs? }
  const cloud = config.cloud || null; // { sttUrl?, ttsUrl?, token? } explicit owner choice only
  const localStt = !!(stt && stt.command);
  const localTts = !!(tts && tts.command);
  const cloudOk = (u) => { try { return new URL(u).protocol === 'https:'; } catch { return false; } };
  const cloudStt = !localStt && !!(cloud && cloud.sttUrl && cloudOk(cloud.sttUrl) && fetchImpl);
  const cloudTts = !localTts && !!(cloud && cloud.ttsUrl && cloudOk(cloud.ttsUrl) && fetchImpl);

  async function withTemp(fn) {
    const dir = await mkdtemp(join(tmpRoot, 'jini-voice-')); // mkdtemp creates it private (0700)
    try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
  }

  function explain(name, what, r) {
    if (r.notFound) return new VoiceError(`The ${what} program "${name}" was not found. Check its path in the voice settings.`, 'not_found');
    if (r.timedOut) return new VoiceError(`The ${what} program took too long and was stopped.`, 'timeout');
    return new VoiceError(`The ${what} program failed (exit ${r.code}). ${String(r.stderr || '').slice(0, 200)}`.trim(), 'failed');
  }

  async function cloudCall(url, init, ms) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      const headers = { ...(init.headers || {}), ...(cloud.token ? { authorization: `Bearer ${cloud.token}` } : {}) };
      const res = await fetchImpl(url, { ...init, headers, signal: ctl.signal });
      if (!res.ok) throw new VoiceError(`The speech service answered with an error (${res.status}).`, 'failed');
      return res;
    } catch (e) {
      if (e instanceof VoiceError) throw e;
      throw new VoiceError(ctl.signal.aborted ? 'The speech service took too long.' : 'Could not reach the speech service.', ctl.signal.aborted ? 'timeout' : 'network');
    } finally { clearTimeout(t); }
  }

  return {
    available() {
      const s = localStt ? 'local' : cloudStt ? 'cloud' : null;
      const t = localTts ? 'local' : cloudTts ? 'cloud' : null;
      return {
        stt: { ready: !!s, engine: s },
        tts: { ready: !!t, engine: t },
        cloud: !!(cloudStt || cloudTts),
        summary: `Listening: ${s ? s + ' engine' : 'not set up'}. Speaking: ${t ? t + ' engine' : 'not set up'}.`,
      };
    },

    // wav: Buffer or Uint8Array of a WAV file. Returns { text, engine }.
    async transcribe(wav, { language } = {}) {
      const buf = Buffer.from(wav || []);
      if (!isWav(buf)) throw new VoiceError('That is not a WAV audio file.', 'bad_input');
      if (buf.length > MAX_WAV_BYTES) throw new VoiceError('That audio is too long. Keep it under 25 MB.', 'too_big');
      if (cloudStt) {
        const res = await cloudCall(cloud.sttUrl, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: buf }, cloud.timeoutMs || 30_000);
        const j = await res.json();
        return { text: String(j.text || '').trim(), engine: 'cloud' };
      }
      if (!localStt) throw new VoiceError('Listening is not set up. Add a speech-to-text program in the voice settings.', 'not_configured');
      return withTemp(async (dir) => {
        const input = join(dir, 'in.wav');
        await writeFile(input, buf, { mode: 0o600 });
        const args = fill(stt.args || ['-m', '{model}', '-f', '{input}', '-nt', '-np', '-l', '{language}'], { input, model: stt.model || '', language: language || stt.language || 'en' });
        const r = await runCommand(stt.command, args, { timeoutMs: stt.timeoutMs || 60_000 });
        if (r.code !== 0) throw explain(stt.command, 'speech-to-text', r);
        return { text: cleanTranscript(r.stdout), engine: 'local' };
      });
    },

    // Returns { wav: Buffer, engine }.
    async speak(text, { voice } = {}) {
      const say = String(text || '').trim();
      if (!say) throw new VoiceError('There is nothing to say.', 'bad_input');
      if (say.length > 2000) throw new VoiceError('That text is too long to speak. Keep it under 2000 characters.', 'too_big');
      if (cloudTts) {
        const res = await cloudCall(cloud.ttsUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: say, voice }) }, cloud.timeoutMs || 30_000);
        const wav = Buffer.from(await res.arrayBuffer());
        if (!isWav(wav)) throw new VoiceError('The speech service did not return WAV audio.', 'failed');
        return { wav, engine: 'cloud' };
      }
      if (!localTts) throw new VoiceError('Speaking is not set up. Add a text-to-speech program in the voice settings.', 'not_configured');
      return withTemp(async (dir) => {
        const output = join(dir, 'out.wav');
        const args = fill(tts.args || ['--model', '{model}', '--output_file', '{output}'], { output, model: voice || tts.model || '' });
        const r = await runCommand(tts.command, args, { timeoutMs: tts.timeoutMs || 30_000, input: say + '\n' });
        if (r.code !== 0) throw explain(tts.command, 'text-to-speech', r);
        let wav;
        try { wav = await readFile(output); } catch { throw new VoiceError('The text-to-speech program finished but made no audio.', 'failed'); }
        if (!isWav(wav)) throw new VoiceError('The text-to-speech program did not make a WAV file.', 'failed');
        return { wav, engine: 'local' };
      });
    },
  };
}
