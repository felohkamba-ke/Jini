// Jini voice (browser-safe). WAV encoding, a simple voice-activity detector, yes/no parsing
// in English and Swahili, and spoken approval. No dependencies, no network.

// ---------- WAV ----------
function toInt16(samples) {
  if (samples instanceof Int16Array) return samples;
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

// samples: Float32Array (-1..1) or Int16Array, mono. Returns a Uint8Array holding a 16-bit PCM WAV file.
export function encodeWav(samples, sampleRate = 16000) {
  const pcm = toInt16(samples);
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, pcm[i], true);
  return new Uint8Array(buf);
}

export function decodeWav(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const tag = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (u8.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file.');
  let o = 12, rate = 0, channels = 1, bits = 16;
  while (o + 8 <= u8.length) {
    const id = tag(o), size = v.getUint32(o + 4, true);
    if (id === 'fmt ') { channels = v.getUint16(o + 10, true); rate = v.getUint32(o + 12, true); bits = v.getUint16(o + 22, true); }
    if (id === 'data') {
      if (bits !== 16) throw new Error('Only 16-bit WAV is supported.');
      const n = Math.min(size, u8.length - o - 8) >> 1;
      const samples = new Int16Array(n);
      for (let i = 0; i < n; i++) samples[i] = v.getInt16(o + 8 + i * 2, true);
      return { sampleRate: rate, channels, samples };
    }
    o += 8 + size + (size & 1);
  }
  throw new Error('WAV file has no audio data.');
}

// ---------- Voice activity detection ----------
export function rms(frame) {
  if (!frame.length) return 0;
  let s = 0;
  for (let i = 0; i < frame.length; i++) s += frame[i] * frame[i];
  return Math.sqrt(s / frame.length);
}

// Energy based. push(frame) returns 'start' when speech begins, 'stop' when it ends, else null.
// Starts after `startFrames` loud frames in a row. Stops after `stopFrames` quiet frames in a row
// (quiet = below stopThreshold, a little lower than the start threshold so it does not flutter).
export class VAD {
  constructor({ threshold = 0.02, stopThreshold = threshold * 0.6, startFrames = 2, stopFrames = 12, maxFrames = Infinity } = {}) {
    Object.assign(this, { threshold, stopThreshold, startFrames, stopFrames, maxFrames });
    this.reset();
  }
  reset() { this.speaking = false; this.loud = 0; this.quiet = 0; this.length = 0; }
  push(frame) {
    const e = rms(frame);
    if (!this.speaking) {
      this.loud = e >= this.threshold ? this.loud + 1 : 0;
      if (this.loud >= this.startFrames) { this.speaking = true; this.quiet = 0; this.length = 0; return 'start'; }
      return null;
    }
    this.length++;
    this.quiet = e < this.stopThreshold ? this.quiet + 1 : 0;
    if (this.quiet >= this.stopFrames || this.length >= this.maxFrames) { this.speaking = false; this.loud = 0; return 'stop'; }
    return null;
  }
}

// ---------- Yes / no (English + Swahili). Anything unclear is "unclear". ----------
const YES = new Set(['yes', 'yeah', 'yep', 'yup', 'ok', 'okay', 'sure', 'approve', 'approved', 'ndiyo', 'ndio', 'sawa', 'naam']);
const NO = new Set(['no', 'nope', 'nah', 'deny', 'denied', 'cancel', 'stop', 'never', 'hapana', 'la', 'usifanye', 'siyo', 'sitaki', 'acha', "don't", 'dont']);
const HEDGE = new Set(['maybe', 'perhaps', 'unsure', 'wait', 'hold', 'but', 'however', 'what', 'who', 'why', 'which', 'labda', 'sijui', 'subiri', 'lakini', 'ila', 'nini', 'nani', 'always', 'daima']);
const NEGATE = new Set(['not', 'sio']);

function tokens(text) {
  return String(text || '').toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9'\s]/g, ' ').split(/\s+/).filter(Boolean);
}

// Returns 'yes' | 'no' | 'unclear'. Only a short, clean answer counts as yes.
export function parseYesNo(text) {
  const t = tokens(text);
  if (!t.length || t.length > 8) return 'unclear';
  const joined = t.join(' ');
  if (/\b(not sure|no problem|hakuna)\b/.test(joined)) return 'unclear';
  if (t.some((w) => HEDGE.has(w))) return 'unclear';
  const yes = t.some((w) => YES.has(w)) || /\b(go ahead|do it)\b/.test(joined);
  let no = t.some((w) => NO.has(w)) || /\bdo not\b/.test(joined);
  const neg = t.some((w) => NEGATE.has(w)) && !/\bdo not\b/.test(joined);
  if (yes && (no || neg)) return 'unclear';
  if (neg && !no) return 'unclear';
  if (yes) return 'yes';
  if (no) return 'no';
  return 'unclear';
}

// The exact word, alone. "confirm" or "thibitisha".
export function isConfirm(text) {
  const t = tokens(text);
  return t.length === 1 && (t[0] === 'confirm' || t[0] === 'thibitisha');
}

// ---------- Spoken approval ----------
const SAY = {
  en: {
    wants: (s) => `Jini wants to ${s}.`,
    yesno: 'Say yes to allow it, or no to stop.',
    restate: (s) => `This one goes outside your device: ${s}.`,
    confirm: 'To go ahead, say the word confirm. Anything else cancels.',
    no: 'Okay, I will not do it.',
    unclear: 'I did not clearly hear yes, so I will not do it.',
  },
  sw: {
    wants: (s) => `Jini inataka kufanya hivi: ${s}.`,
    yesno: 'Sema ndiyo kuruhusu, au hapana kusimamisha.',
    restate: (s) => `Hii inatoka nje ya kifaa chako: ${s}.`,
    confirm: 'Ili kuendelea, sema neno thibitisha. Kitu kingine chochote kinaghairi.',
    no: 'Sawa, sitafanya.',
    unclear: 'Sikusikia ndiyo wazi, kwa hiyo sitafanya.',
  },
};

export function describeApproval(tool, args = {}) {
  if (typeof tool.summarize === 'function') { try { return String(tool.summarize(args)).slice(0, 300); } catch { /* fall through */ } }
  const bits = Object.entries(args || {}).filter(([, v]) => typeof v === 'string' || typeof v === 'number').slice(0, 3).map(([k, v]) => `${k} ${String(v).slice(0, 80)}`);
  return `${String(tool.name || 'an action').replace(/_/g, ' ')}${bits.length ? ': ' + bits.join(', ') : ''}`;
}

// speak(text) -> Promise; listen() -> Promise<string|null> (what the owner said).
// ask() returns 'once' or 'deny'. It can never return 'always'. Ambiguity, silence and errors all deny.
export class SpokenApproval {
  constructor({ speak, listen, lang = 'en' }) {
    if (typeof speak !== 'function' || typeof listen !== 'function') throw new Error('SpokenApproval needs speak() and listen().');
    this.speak = speak; this.listen = listen; this.lang = SAY[lang] ? lang : 'en';
    this.last = null;
    this.askOwner = (ctx) => this.ask(ctx); // plugs straight into Gate({ askOwner })
  }

  async #hear() { try { return await this.listen(); } catch { return null; } }
  async #say(t) { try { await this.speak(t); return true; } catch { return false; } }

  async ask({ tool, args }) {
    const T = SAY[this.lang];
    const summary = describeApproval(tool, args);
    const done = (decision, why) => { this.last = { decision, why }; return decision; };
    if (!(await this.#say(`${T.wants(summary)} ${T.yesno}`))) return done('deny', 'cannot-speak');
    const verdict = parseYesNo(await this.#hear());
    if (verdict !== 'yes') {
      await this.#say(verdict === 'no' ? T.no : T.unclear);
      return done('deny', verdict);
    }
    if (tool.risk === 'read' || tool.risk === 'write') return done('once', 'yes');
    // external (or unknown risk): restate, then the exact word
    if (!(await this.#say(`${T.restate(summary)} ${T.confirm}`))) return done('deny', 'cannot-speak');
    if (!isConfirm(await this.#hear())) {
      await this.#say(T.unclear);
      return done('deny', 'no-confirm');
    }
    return done('once', 'confirmed');
  }
}
