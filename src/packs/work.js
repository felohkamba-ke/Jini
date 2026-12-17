// Work and writing helpers that run without a model: summarise, pull action items from notes, fill letter templates, measure readability.

const STOP = new Set('the a an and or but of to in on for with at by from is are was were be been it this that as not no we you they he she i our your their will would can could should may might have has had do does did so if then than there here also just very more most some any'.split(' '));
const sentences = (t) => String(t).replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g)?.map((s) => s.trim()).filter((s) => s.length > 2) || [];
const words = (t) => String(t).toLowerCase().match(/[a-z\u00C0-\u024F']+/g) || [];

export function extractiveSummary(text, n = 3) {
  const s = sentences(text); if (s.length <= n) return { sentences: s, note: 'The text is already short.' };
  const freq = new Map(); for (const w of words(text)) if (!STOP.has(w) && w.length > 2) freq.set(w, (freq.get(w) || 0) + 1);
  const max = Math.max(...freq.values());
  const scored = s.map((x, i) => ({ x, i, v: words(x).reduce((a, w) => a + (freq.get(w) || 0) / max, 0) / Math.sqrt(words(x).length || 1) + (i === 0 ? 0.3 : 0) }));
  return { sentences: scored.sort((a, b) => b.v - a.v).slice(0, n).sort((a, b) => a.i - b.i).map((o) => o.x), note: 'Picked the most central sentences. It does not rewrite.' };
}

export function extractActions(notes) {
  const out = [];
  for (const raw of String(notes).split('\n')) {
    const line = raw.replace(/^[\s\-*•\d.)]+/, '').trim(); if (!line) continue;
    const explicit = /^(action|todo|to do|task|follow[- ]?up|ai)\s*[:\-]\s*(.+)$/i.exec(line);
    const owner = /^([A-Z][a-z]+)\s+(will|to|should|must|needs to|is going to|shall)\s+(.+)$/.exec(line);
    const must = /^(?:we|i|let's)\s+(?:need to|must|should|will)\s+(.+)$/i.exec(line);
    const due = /\b(by|before|on)\s+((?:next\s+)?(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*|tomorrow|today|end of (?:the )?week|\d{1,2}\s+[A-Za-z]{3,9}|\d{4}-\d{2}-\d{2})/i.exec(line);
    if (explicit) out.push({ text: explicit[2], owner: null, due: due?.[2] || null });
    else if (owner) out.push({ text: owner[3].replace(/[.;]$/, ''), owner: owner[1], due: due?.[2] || null });
    else if (must) out.push({ text: must[1].replace(/[.;]$/, ''), owner: null, due: due?.[2] || null });
  }
  return out;
}

const TEMPLATES = {
  follow_up: { en: 'Hello {name},\n\nI am following up on {topic}. Could you let me know where things stand? If it helps, I can {offer}.\n\nThank you,\n{me}', sw: 'Habari {name},\n\nNafuatilia kuhusu {topic}. Tafadhali nijulishe hali ilivyo. Kama itasaidia, naweza {offer}.\n\nAsante,\n{me}' },
  request: { en: 'Dear {name},\n\nI am writing to ask for {topic}. I need it by {when}. Please tell me if you need anything from me.\n\nKind regards,\n{me}', sw: 'Mpendwa {name},\n\nNaandika kuomba {topic}. Ninahitaji ifikapo {when}. Tafadhali niambie kama unahitaji kitu kutoka kwangu.\n\nKwa heshima,\n{me}' },
  late_reply: { en: 'Hello {name},\n\nSorry for the late reply about {topic}. {offer}\n\nBest,\n{me}', sw: 'Habari {name},\n\nSamahani kwa kuchelewa kujibu kuhusu {topic}. {offer}\n\nAsante,\n{me}' },
  decline: { en: 'Hello {name},\n\nThank you for thinking of me for {topic}. I cannot take it on right now. {offer}\n\nBest wishes,\n{me}', sw: 'Habari {name},\n\nAsante kwa kunifikiria kuhusu {topic}. Siwezi kuifanya kwa sasa. {offer}\n\nKila la heri,\n{me}' },
  status_update: { en: 'Status: {topic}\n\nDone: {done}\nNext: {next}\nBlocked by: {blocked}\n\n{me}', sw: 'Hali: {topic}\n\nImekamilika: {done}\nInayofuata: {next}\nInayokwamisha: {blocked}\n\n{me}' },
  meeting_agenda: { en: 'Meeting: {topic}\nWhen: {when}\n\nAgenda:\n1. {a1}\n2. {a2}\n3. {a3}\n\nPlease come with: {offer}', sw: 'Mkutano: {topic}\nWakati: {when}\n\nAjenda:\n1. {a1}\n2. {a2}\n3. {a3}\n\nTafadhali kuja na: {offer}' },
};
export const templateNames = () => Object.keys(TEMPLATES);
export function fillTemplate({ template, language = 'en', fields = {} }) {
  const t = TEMPLATES[template]; if (!t) throw new Error(`Templates: ${templateNames().join(', ')}.`);
  const body = t[language === 'sw' ? 'sw' : 'en']; const missing = new Set();
  const text = body.replace(/\{(\w+)\}/g, (_, k) => { const v = fields[k]; if (v === undefined || v === '') { missing.add(k); return `[${k}]`; } return String(v); });
  return { text, missing: [...missing] };
}

export function readability(text) {
  const s = sentences(text), w = words(text);
  if (!w.length) throw new Error('Give some text.');
  const syl = (x) => Math.max(1, (x.toLowerCase().replace(/e$/, '').match(/[aeiouy]+/g) || []).length);
  const sylTotal = w.reduce((n, x) => n + syl(x), 0);
  const ease = 206.835 - 1.015 * (w.length / Math.max(1, s.length)) - 84.6 * (sylTotal / w.length);
  const long = s.filter((x) => words(x).length > 28).map((x) => x.slice(0, 80) + '...');
  return { words: w.length, sentences: s.length, avgWordsPerSentence: Math.round(w.length / Math.max(1, s.length) * 10) / 10, readingEase: Math.round(ease), level: ease >= 70 ? 'easy' : ease >= 50 ? 'fairly easy' : ease >= 30 ? 'hard' : 'very hard', minutesToRead: Math.max(1, Math.round(w.length / 230)), longSentences: long.slice(0, 5) };
}
