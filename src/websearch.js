// Web search through a source the owner picks. No key needed for Wikipedia.
// SearXNG is a self-hostable search engine; the owner gives the address of their own.

const strip = (html) => String(html || '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#039;/g, "'").replace(/\s+/g, ' ').trim();

export async function searchWeb({ provider = 'wikipedia', url = '', query, limit = 5, fetchImpl = (...a) => globalThis.fetch(...a) }) {
  if (!query?.trim()) throw new Error('Give something to search for.');
  const n = Math.min(Math.max(1, limit), 10);
  if (provider === 'wikipedia') {
    const u = `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=${n}&srsearch=${encodeURIComponent(query)}`;
    const res = await fetchImpl(u, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`Wikipedia said ${res.status}.`);
    const j = await res.json();
    return (j.query?.search || []).map((r) => ({
      title: r.title,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, '_'))}`,
      snippet: strip(r.snippet),
    }));
  }
  if (provider === 'searxng') {
    let base;
    try { base = new URL(url); } catch { throw new Error('Add your SearXNG address in Settings.'); }
    if (!/^https?:$/.test(base.protocol)) throw new Error('The SearXNG address must start with http:// or https://');
    base.pathname = base.pathname.replace(/\/+$/, '') + '/search';
    base.search = `?format=json&q=${encodeURIComponent(query)}`;
    const res = await fetchImpl(base.href, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`Search service said ${res.status}.`);
    const j = await res.json();
    return (j.results || []).slice(0, n).map((r) => ({ title: strip(r.title), url: r.url, snippet: strip(r.content) }));
  }
  throw new Error('Choose a search source in Settings.');
}
