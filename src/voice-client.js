// The parts of voice that run on the phone or in the browser: WAV encoding, knowing when you stopped talking,
// understanding yes/no in English and Swahili, and spoken approval that treats anything unclear as NO.

export function encodeWav(samples, sampleRate = 16000) {
  const pcm = samples instanceof Int16Array ? samples : Int16Array.from(samples, (x) => Math.max(-1, Math.min(1, x)) * (x < 0 ? 0x8000 : 0x7fff));
  const buf = new ArrayBuffer(44 + pcm.length * 2), v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  pcm.forEach((s, i) => v.setInt16(44 + i * 2, s, true));
  return new Uint8Array(buf);
}

export function decodeWav(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== 'RIFF' || String.fromCharCode(...bytes.subarray(8, 12)) !== 'WAVE') throw new Error('Not a WAV file.');
  const sampleRate = v.getUint32(24, true);
  const n = v.getUint32(40, true) / 2;
  const samples = new Int16Array(n);
  for (let i = 0; i < n; i++) samples[i] = v.getInt16(44 + i * 2, true);
  return { sampleRate, samples };
}

// Energy-based voice activity detection. Feed frames; it tells you when speech starts and when it has ended.
export class Vad {
  constructor({ threshold = 0.02, startFrames = 3, endFrames = 15 } = {}) { Object.assign(this, { threshold, startFrames, endFrames }); this.reset(); }
  reset() { this.speaking = false; this.loud = 0; this.quiet = 0; }
  energy(frame) { let s = 0; for (const x of frame) { const f = x / (frame instanceof Int16Array ? 32768 : 1); s += f * f; } return Math.sqrt(s / (frame.length || 1)); }
  push(frame) {
    const loud = this.energy(frame) >= this.threshold;
    if (!this.speaking) { this.loud = loud ? this.loud + 1 : 0; if (this.loud >= this.startFrames) { this.speaking = true; this.quiet = 0; return 'start'; } return null; }
    this.quiet = loud ? 0 : this.quiet + 1;
    if (this.quiet >= this.endFrames) { this.reset(); return 'end'; }
    return null;
  }
}

const YES = ['yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'allow', 'approve', 'approved', 'go ahead', 'do it', 'ndiyo', 'ndio', 'sawa', 'ruhusu', 'endelea', 'ndiyo sawa'];
const NO = ['no', 'nope', 'nah', 'deny', 'stop', 'cancel', 'dont', 'do not', 'never', 'not', 'hapana', 'la', 'usifanye', 'acha', 'sitaki', 'siyo', 'sio', 'si'];
const norm = (t) => ` ${String(t || '').toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()} `;
export function parseYesNo(text) {
  const t = norm(text);
  if (t.trim().length === 0 || t.length > 80) return 'unclear';
  const has = (list) => list.some((w) => t.includes(` ${w} `));
  const y = has(YES), n = has(NO);
  if (y && n && /(^| )(not|dont|never|sio|si|siyo)( |$)/.test(t)) return 'no'; // "do not do it", "sio sawa": leaning to NO is the safe side
  return y && !n ? 'yes' : n && !y ? 'no' : 'unclear';
}
export const isConfirm = (text) => /^\s*(confirm|confirmed|thibitisha)[.!]?\s*$/i.test(String(text || ''));

// speak(text) and listen() are supplied by the app. listen() resolves with recognised text, or null on silence.
export class SpokenApproval {
  constructor({ speak, listen }) { Object.assign(this, { speak, listen }); }
  async ask({ summary, risk = 'write' }) {
    await this.speak(`Jini wants to: ${summary}. Say yes to allow once, or no.`);
    const first = parseYesNo(await this.listen());
    if (first !== 'yes') return 'deny'; // "no", silence and anything unclear are all NO
    if (risk === 'external') {
      await this.speak('This sends something off your device. To be sure, say the word confirm.');
      return isConfirm(await this.listen()) ? 'once' : 'deny';
    }
    return 'once'; // never "always" by voice
  }
}
