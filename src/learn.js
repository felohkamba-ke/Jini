// Spots things you keep asking Jini to do and offers to save them as skills.
// Pure function over the Log, so it can be tested and nothing leaves the device.

const key = (s) => JSON.stringify([s.tool, s.args]);

// Groups successful tool calls by the user message that started them.
export function runsFromLog(entries) {
  const runs = [];
  let cur = null;
  const proposed = new Map();
  for (const e of entries) {
    if (e.kind === 'user.msg') { cur = []; runs.push(cur); }
    else if (e.kind === 'tool.proposed' && e.data.source === 'model') proposed.set(e.seq, e.data);
    else if (e.kind === 'tool.result' && cur) {
      const p = proposed.get(e.data.ref);
      if (p) cur.push({ tool: p.name, args: p.args || {}, risk: p.risk });
    }
  }
  return runs.filter((r) => r.length);
}

export function suggestSkills(entries, { minRepeat = 3, maxLen = 4, existing = [] } = {}) {
  const runs = runsFromLog(entries);
  const known = existing.map((s) => s.steps.map((x) => key({ tool: x.tool, args: x.args || {} })).join('|'));
  const counts = new Map();
  for (const run of runs) {
    const seen = new Set();
    for (let len = 1; len <= Math.min(maxLen, run.length); len++) {
      for (let i = 0; i + len <= run.length; i++) {
        const seq = run.slice(i, i + len);
        if (seq.some((s) => s.risk === 'external')) continue;
        const k = seq.map(key).join('|');
        if (seen.has(k)) continue;
        seen.add(k);
        counts.set(k, { seq, n: (counts.get(k)?.n || 0) + 1 });
      }
    }
  }
  const found = [...counts.values()].filter((c) => c.n >= minRepeat);
  // Prefer longer sequences; drop shorter ones fully contained in a chosen longer one with the same count.
  found.sort((a, b) => b.seq.length - a.seq.length || b.n - a.n);
  const chosen = [];
  for (const c of found) {
    const k = c.seq.map(key).join('|');
    if (chosen.some((o) => o.n >= c.n && o.seq.map(key).join('|').includes(k))) continue;
    const steps = c.seq.map((s) => ({ tool: s.tool, ...(Object.keys(s.args).length ? { args: s.args } : {}) }));
    if (known.some((k) => k.includes(c.seq.map(key).join('|')))) continue;
    chosen.push({ ...c, steps });
  }
  return chosen.slice(0, 5).map((c) => ({
    name: ('auto-' + [...new Set(c.seq.map((s) => s.tool.replace(/_/g, '-')))].join('-')).slice(0, 40),
    description: `You asked for this ${c.n} times.`,
    steps: c.steps,
    count: c.n,
  }));
}
