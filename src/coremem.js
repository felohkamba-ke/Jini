// Core memory: a small block that is ALWAYS in Jini's mind. It is bounded so it can never swamp the prompt.

import { makeRedactor } from './redact.js';

export const SECTIONS = { 'about-me': 'About me', preferences: 'How I like things', 'standing-instructions': 'Standing instructions' };
export const MAX_CHARS = 2000;
const KEY = 'coremem';

export class CoreMemory {
  constructor(store) { this.store = store; }
  async get() { return (await this.store.get(KEY)) || {}; }
  async set(section, text) {
    if (!SECTIONS[section]) throw new Error(`Section must be one of: ${Object.keys(SECTIONS).join(', ')}.`);
    const clean = String(text ?? '').trim();
    if (makeRedactor().text(clean) !== clean) throw new Error('That looks like a password or key. Keys belong in the vault, not in memory.');
    const cur = await this.get();
    const next = { ...cur, [section]: clean };
    if (!clean) delete next[section];
    const total = Object.values(next).join('').length;
    if (total > MAX_CHARS) throw new Error(`Core memory is limited to ${MAX_CHARS} characters (this would be ${total}). Shorten something first.`);
    await this.store.set(KEY, next);
    return { before: cur, after: next };
  }
  async restore(value) { await this.store.set(KEY, value); }
  async render() {
    const c = await this.get();
    const parts = Object.keys(SECTIONS).filter((k) => c[k]).map((k) => `${SECTIONS[k]}: ${c[k]}`);
    return parts.length ? 'Always remember:\n' + parts.join('\n') : '';
  }
}
