// Core memory: a small block that is always in the model's context.
// Three sections the owner edits: about-me, preferences, standing-instructions.
// Bounded on purpose (default 2000 characters rendered) so it can never crowd out the real question.
// Refuses anything that looks like a secret. The caller journals each edit (set() returns before/after).

import { makeRedactor } from './redact.js';
import { kvRestore } from './facts.js';

export const SECTIONS = ['about-me', 'preferences', 'standing-instructions'];
export const MAX_CHARS = 2000;
const TITLES = { 'about-me': 'About me', preferences: 'Preferences', 'standing-instructions': 'Standing instructions' };
const redact = makeRedactor();
const SPOKEN_SECRET = /\b(passw(?:or)?d|passcode|pin|secret|seed phrase|private key)\b\s+(is|was|=|:)\s*\S+/i;

export function looksSecret(text) {
  const t = String(text);
  return redact.text(t) !== t || SPOKEN_SECRET.test(t);
}

export class CoreMemory {
  constructor(store, { max = MAX_CHARS, key = 'coremem', now = () => new Date() } = {}) {
    Object.assign(this, { store, max, key, now });
  }

  async get() {
    const rec = (await this.store.get(this.key)) || {};
    return { sections: Object.fromEntries(SECTIONS.map((s) => [s, rec.sections?.[s] || ''])), updated: rec.updated || null };
  }

  // The text injected into every prompt. Empty sections are left out.
  async render() {
    return CoreMemory.renderSections((await this.get()).sections);
  }

  static renderSections(sections) {
    return SECTIONS.filter((s) => sections[s]).map((s) => `## ${TITLES[s]}\n${sections[s]}`).join('\n');
  }

  async stats() {
    const chars = (await this.render()).length;
    return { chars, max: this.max, free: this.max - chars };
  }

  // mode 'replace' swaps the section; 'append' adds a line. Too long or secret-shaped content is refused, never trimmed.
  async set(section, text, { mode = 'replace' } = {}) {
    if (!SECTIONS.includes(section)) throw new Error(`Sections are: ${SECTIONS.join(', ')}.`);
    const cur = await this.get();
    let clean = String(text ?? '').replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    if (looksSecret(clean)) throw new Error('That looks like a password, key or other secret. Core memory is shown to the model, so I will not store it.');
    if (mode === 'append') clean = [cur.sections[section], clean].filter(Boolean).join('\n');
    else if (mode !== 'replace') throw new Error('Mode must be replace or append.');
    const sections = { ...cur.sections, [section]: clean };
    const size = CoreMemory.renderSections(sections).length;
    if (size > this.max) throw new Error(`Core memory is limited to ${this.max} characters and this would make it ${size}. Shorten something first.`);
    const before = await this.store.get(this.key);
    const record = { sections, updated: this.now().toISOString() };
    await this.store.set(this.key, record);
    return { section, before: cur.sections[section], after: clean, chars: size, max: this.max, undo: kvRestore(this.key, before) };
  }
}
