// Architecture helpers: back-of-envelope capacity, availability maths, and a threat-model question list.

const r = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const pos = (o, ...ks) => { for (const k of ks) if (!Number.isFinite(Number(o[k])) || Number(o[k]) <= 0) throw new Error(`${k} must be a positive number.`); };

export function capacity({ dailyUsers, requestsPerUserPerDay, peakFactor = 3, avgPayloadKb = 10, writeShare = 0.1, bytesPerWrite = 1000, years = 1, rpsPerServer = 200 }) {
  pos({ dailyUsers, requestsPerUserPerDay, peakFactor, avgPayloadKb, bytesPerWrite, years, rpsPerServer }, 'dailyUsers', 'requestsPerUserPerDay', 'peakFactor', 'avgPayloadKb', 'bytesPerWrite', 'years', 'rpsPerServer');
  const perDay = dailyUsers * requestsPerUserPerDay, avg = perDay / 86400, peak = avg * peakFactor;
  const storageGb = perDay * writeShare * bytesPerWrite * 365 * years / 1e9;
  return {
    requestsPerDay: Math.round(perDay), avgRps: r(avg), peakRps: r(peak), peakBandwidthMbps: r(peak * avgPayloadKb * 8 / 1000),
    storageGb: r(storageGb), storageTb: r(storageGb / 1000, 3), serversNeeded: Math.ceil(peak / rpsPerServer) + 1,
    working: `${perDay} requests/day / 86,400 s = ${r(avg)} per second on average; x ${peakFactor} for busy hours = ${r(peak)}. Servers = peak / ${rpsPerServer} per server, rounded up, plus one spare.`,
    caution: 'Rough estimate. Measure a real server before you trust the servers number.',
  };
}

const NINES = { 90: 'one nine', 99: 'two nines', 99.9: 'three nines', 99.99: 'four nines', 99.999: 'five nines' };
export function downtime(availabilityPercent) {
  const a = Number(availabilityPercent); if (!(a > 0 && a < 100)) throw new Error('Availability must be between 0 and 100 (like 99.9).');
  const down = (1 - a / 100);
  const f = (min) => min >= 120 ? `${r(min / 60, 1)} hours` : `${r(min, 1)} minutes`;
  return { availability: a, name: NINES[a] || null, perYear: f(down * 525600), perMonth: f(down * 43800), perWeek: f(down * 10080) };
}
export function combine({ components, mode }) {
  if (!Array.isArray(components) || components.length < 2) throw new Error('Give at least two component availabilities.');
  const c = components.map((x) => { const n = Number(x); if (!(n > 0 && n < 100)) throw new Error('Each availability must be between 0 and 100.'); return n / 100; });
  if (mode === 'serial') return { mode, availability: r(c.reduce((n, x) => n * x, 1) * 100, 5), note: 'Everything must work, so the chain is weaker than its weakest link.' };
  if (mode === 'parallel') return { mode, availability: r((1 - c.reduce((n, x) => n * (1 - x), 1)) * 100, 5), note: 'Any one working is enough (assumes failures are independent, which is often not true).' };
  throw new Error('mode is serial or parallel.');
}

const STRIDE = {
  S: 'Spoofing: can someone pretend to be a user or service here? How is identity proved?',
  T: 'Tampering: can data be changed in transit or at rest without detection?',
  R: 'Repudiation: could someone deny an action? Is there a trustworthy log?',
  I: 'Information disclosure: what private data is here, and who could read it?',
  D: 'Denial of service: what happens under floods, huge inputs, or a dead dependency?',
  E: 'Elevation of privilege: can a normal user reach admin-only actions?',
};
const HINTS = [
  [/db|database|sql|store|storage|bucket/i, ['Is data encrypted at rest, and who holds the keys?', 'Are backups protected and tested?', 'Are queries built with parameters, never string joining?']],
  [/api|server|backend|endpoint/i, ['Is every endpoint checked for who is calling AND what they may do?', 'Are request sizes and rates limited?', 'Do error messages leak internals?']],
  [/login|auth|account|password|session/i, ['Are passwords hashed with a slow hash? Is there rate limiting and lockout?', 'Do sessions expire and can they be revoked?']],
  [/upload|file/i, ['Are file types, sizes and names checked? Are files served from a separate origin?']],
  [/queue|worker|job|webhook/i, ['Are messages signed or authenticated? What if one is replayed or arrives twice?']],
  [/browser|web|app|frontend|mobile|phone/i, ['What can untrusted content on the page do? Are secrets kept out of the client?']],
  [/llm|model|agent|ai/i, ['Can text from outside (web pages, files, messages) steer the model into actions? Which actions need human approval?']],
];
export function threatModel({ components, data = [] }) {
  if (!Array.isArray(components) || !components.length) throw new Error('List at least one component.');
  return components.map((c) => ({ component: c, questions: Object.values(STRIDE), specific: [...new Set(HINTS.filter(([re]) => re.test(c)).flatMap(([, q]) => q))] }))
    .concat(data.length ? [{ component: 'Data: ' + data.join(', '), questions: ['Who may see each kind of data? How long is it kept? What happens if it leaks?'], specific: [] }] : []);
}
