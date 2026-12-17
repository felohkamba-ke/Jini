// A research notebook: keep each claim with where it came from, then turn it into a cited brief that is honest about weak spots.

import { Collection } from '../store.js';
import { uid, clip } from '../util.js';

export class Research {
  constructor(store, now = () => new Date()) { this.coll = new Collection(store, 'source', () => uid('s')); this.now = now; }
  async add({ topic, claim, url = '', title = '', quote = '', confidence = 'medium', accessed }) {
    if (!String(topic || '').trim() || !String(claim || '').trim()) throw new Error('A source note needs a topic and a claim.');
    if (url && !/^https?:\/\/[^\s]+$/i.test(url)) throw new Error('url must start with http:// or https://');
    if (!['low', 'medium', 'high'].includes(confidence)) throw new Error('confidence is low, medium or high.');
    return this.coll.add({ topic: clip(String(topic).toLowerCase(), 80), claim: clip(claim, 500), url, title: clip(title, 200), quote: clip(quote, 400), confidence, accessed: accessed || this.now().toISOString().slice(0, 10) });
  }
  async forTopic(topic) { const t = String(topic).toLowerCase(); return (await this.coll.all()).filter((s) => s.topic.includes(t) || t.includes(s.topic)); }
  async topics() { const by = {}; for (const s of await this.coll.all()) by[s.topic] = (by[s.topic] || 0) + 1; return Object.entries(by).map(([topic, notes]) => ({ topic, notes })); }

  // Cited brief: claims numbered, a bibliography, and an honest list of weak spots.
  async brief(topic) {
    const notes = await this.forTopic(topic); if (!notes.length) throw new Error('No notes on that topic yet. Add some with source_add.');
    const hosts = new Set(notes.map((n) => { try { return new URL(n.url).hostname; } catch { return n.url || n.id; } }));
    const lines = [`Research brief: ${topic}`, '', 'Findings'];
    notes.forEach((n, i) => lines.push(`${i + 1}. ${n.claim}${n.confidence === 'low' ? ' (weak evidence)' : ''} [${i + 1}]`));
    lines.push('', 'Sources');
    notes.forEach((n, i) => lines.push(`[${i + 1}] ${n.title || n.url || 'untitled'}${n.url ? ' - ' + n.url : ''} (read ${n.accessed})`));
    const weak = [];
    if (notes.length < 3) weak.push('Fewer than 3 notes: this is a thin base.');
    if (hosts.size < 2) weak.push('Everything comes from one place. Look for an independent second source.');
    const low = notes.filter((n) => n.confidence === 'low').length; if (low) weak.push(`${low} claim${low > 1 ? 's are' : ' is'} marked low confidence.`);
    const nourl = notes.filter((n) => !n.url).length; if (nourl) weak.push(`${nourl} note${nourl > 1 ? 's have' : ' has'} no link, so a reader cannot check ${nourl > 1 ? 'them' : 'it'}.`);
    const old = notes.filter((n) => (this.now() - new Date(n.accessed)) / 86400000 > 365).length; if (old) weak.push(`${old} note${old > 1 ? 's were' : ' was'} read over a year ago. Check they still hold.`);
    lines.push('', weak.length ? 'Weak spots' : 'Weak spots: none found by these checks.', ...weak.map((w) => '- ' + w));
    return { text: lines.join('\n'), notes: notes.length, weakSpots: weak };
  }
}
export function citation(n, style = 'apa') {
  const year = (n.accessed || '').slice(0, 4), host = (() => { try { return new URL(n.url).hostname.replace(/^www\./, ''); } catch { return ''; } })();
  if (style === 'harvard') return `${host || 'Unknown'} (${year}) ${n.title || n.claim.slice(0, 60)}. Available at: ${n.url || 'n/a'} (Accessed: ${n.accessed}).`;
  return `${host || 'Unknown'}. (${year}). ${n.title || n.claim.slice(0, 60)}. ${n.url || ''}`.trim();
}
