// Offline keyword search over your own notes and memories.
// Plain TF-IDF with a small bonus for word-start matches. No network, no model.

const tokenize = (s) => String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

export function rank(items, query, textOf, limit = 5) {
  const words = [...new Set(tokenize(query).filter((w) => w.length > 1))];
  if (!words.length) return [];
  const docs = items.map((item) => ({ item, toks: tokenize(textOf(item)) }));
  const N = docs.length || 1;
  const df = new Map(
    words.map((w) => [w, docs.filter((d) => d.toks.includes(w)).length]),
  );
  return docs
    .map(({ item, toks }) => {
      let score = 0;
      for (const w of words) {
        const tf = toks.filter((t) => t === w).length;
        const idf = Math.log(1 + N / (1 + df.get(w)));
        if (tf > 0) score += (1 + Math.log(tf)) * idf;
        else if (toks.some((t) => t.startsWith(w) || (t.length > 2 && w.startsWith(t)))) {
          score += 0.3 * idf;
        }
      }
      return { item, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.item);
}
