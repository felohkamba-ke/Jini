// Offline keyword search over your own notes and memories.
// Plain TF-IDF with a small bonus for word-start matches. No network, no model.

const tokenize = (s) => String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

const grams = (w) => {
  const p = `  ${w} `;
  const out = new Set();
  for (let i = 0; i + 3 <= p.length; i++) out.add(p.slice(i, i + 3));
  return out;
};
function similar(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 0;
  const A = grams(a), B = grams(b);
  let hit = 0;
  for (const g of A) if (B.has(g)) hit++;
  return hit / (A.size + B.size - hit);
}

// Edit distance that counts a swapped pair of letters ("brkae" -> "brake") as one mistake.
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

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
        } else if (w.length >= 4) {
          // Typos: "brkae" still finds "brake".
          let best = 0;
          for (const t of new Set(toks)) if (t.length >= 4) best = Math.max(best, similar(w, t));
          if (best >= 0.4) score += 0.25 * best * idf;
          else if ([...new Set(toks)].some((t) => t.length >= 4 && editDistance(w, t, w.length >= 7 ? 2 : 1) <= (w.length >= 7 ? 2 : 1))) score += 0.2 * idf;
        }
      }
      return { item, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.item);
}
