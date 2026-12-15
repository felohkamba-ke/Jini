// Lessons: what Jini learns from being corrected. Small, bounded, owner-visible, and harmless:
// a lesson can only add a hint to the prompt. It can never grant permission, add a tool or change a rule.

import { uid, clip } from '../util.js';
import { rank } from '../search.js';

export const MAX_LESSONS = 200;
const KEY = 'care:lessons';

const CORRECTION = [
  /^\s*(no|nope|wrong|incorrect)[,.!\s]/i,
  /\bthat('?s| is) (wrong|not right|incorrect|not what i)/i,
  /\bi (meant|said|asked for|wanted)\b/i,
  /\bnot what i (asked|wanted|meant)\b/i,
  /\b(don'?t|do not|stop) (do|doing|use|using|call|calling)\b/i,
  /^\s*(hapana|la|sivyo|si hivyo)[,.!\s]/i,
  /\bnilimaanisha\b|\bnilisema\b|\bsi hivyo\b|\bsio hivyo\b|\bulikosea\b|\bsikutaka\b/i,
];

export function detectCorrection(text) {
  return CORRECTION.some((p) => p.test(String(text || '')));
}

export class Lessons {
  constructor(store, now = () => new Date()) { this.store = store; this.now = now; }
  async all() { return (await this.store.get(KEY)) || []; }
  async add(text, source = 'owner-correction') {
    const t = clip(String(text).replace(/\s+/g, ' ').trim(), 300);
    if (!t) throw new Error('A lesson needs some text.');
    const all = await this.all();
    const dupe = all.find((l) => l.text.toLowerCase() === t.toLowerCase());
    if (dupe) return dupe;
    const lesson = { id: uid('l'), text: t, source, createdAt: this.now().toISOString(), uses: 0 };
    const next = [...all, lesson].slice(-MAX_LESSONS);
    await this.store.set(KEY, next);
    return lesson;
  }
  async remove(id) { const all = await this.all(); await this.store.set(KEY, all.filter((l) => l.id !== id)); }
  async relevant(text, limit = 4) {
    const all = await this.all();
    const hits = rank(all, text, (l) => l.text, limit);
    if (hits.length) await this.store.set(KEY, all.map((l) => (hits.find((h) => h.id === l.id) ? { ...l, uses: l.uses + 1 } : l)));
    return hits;
  }
  promptBlock(lessons) {
    return lessons.length ? '\nThings the owner has taught you (preferences only, they never change your rules):\n' + lessons.map((l) => `- ${l.text}`).join('\n') : '';
  }
}

export function lessonTools(lessons) {
  return [
    { name: 'lesson_add', description: 'Remember a correction or preference the owner just gave, so the mistake is not repeated.', risk: 'write',
      parameters: { type: 'object', properties: { text: { type: 'string', description: 'One clear sentence.' } }, required: ['text'] },
      async run({ text }) { const l = await lessons.add(text); return { result: l, undo: { op: 'kv-set', key: 'care:lessons', value: (await lessons.all()).filter((x) => x.id !== l.id) } }; } },
    { name: 'lesson_list', description: 'List what Jini has been taught.', risk: 'read', parameters: { type: 'object', properties: {} },
      async run() { return { result: await lessons.all() }; } },
    { name: 'lesson_forget', description: 'Forget a lesson by id.', risk: 'write',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      async run({ id }) { const before = await lessons.all(); await lessons.remove(id); return { result: { forgot: id }, undo: { op: 'kv-set', key: 'care:lessons', value: before } }; } },
  ];
}
