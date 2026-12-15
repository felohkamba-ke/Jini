// A small cron-expression reader. Five fields: minute hour day-of-month month day-of-week.
// Supports * , lists (1,15), ranges (1-5), steps (*/10, 1-30/5, 5/15), names (jan, mon) and @daily-style words.
// Time zones are a fixed offset in minutes (for example Nairobi is +180). There is no daylight-saving handling.
// Like classic cron, if both day-of-month and day-of-week are restricted, either one matching is enough.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const ALIASES = { '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *' };
const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTHS, offset: 1 },
  { name: 'day of week', min: 0, max: 7, names: DAYS, offset: 0 },
];

function value(token, f) {
  const t = token.toLowerCase();
  if (f.names) { const i = f.names.indexOf(t.slice(0, 3)); if (i >= 0 && t.length >= 3 && /^[a-z]+$/.test(t)) return i + f.offset; }
  if (!/^\d+$/.test(t)) throw new Error(`"${token}" is not a valid ${f.name}.`);
  const n = Number(t);
  if (n < f.min || n > f.max) throw new Error(`${f.name} must be between ${f.min} and ${f.max}, got ${n}.`);
  return n;
}

function parseField(text, f) {
  const set = new Set();
  for (const part of text.split(',')) {
    if (!part) throw new Error(`Empty item in the ${f.name} field.`);
    const [range, stepText, extra] = part.split('/');
    if (extra !== undefined) throw new Error(`Bad step in the ${f.name} field.`);
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) < 1) throw new Error(`Bad step "${stepText}" in the ${f.name} field.`);
      step = Number(stepText);
    }
    let lo, hi;
    if (range === '*') { lo = f.min; hi = f.name === 'day of week' ? 6 : f.max; }
    else if (range.includes('-')) { const [a, b, c] = range.split('-'); if (c !== undefined) throw new Error(`Bad range in the ${f.name} field.`); lo = value(a, f); hi = value(b, f); }
    else { lo = value(range, f); hi = stepText !== undefined ? (f.name === 'day of week' ? 6 : f.max) : lo; }
    if (lo > hi) throw new Error(`Range ${range} goes backwards in the ${f.name} field.`);
    for (let n = lo; n <= hi; n += step) set.add(f.name === 'day of week' && n === 7 ? 0 : n);
  }
  return set;
}

export function parseCron(expr) {
  const text = ALIASES[String(expr).trim().toLowerCase()] || String(expr).trim();
  const parts = text.split(/\s+/);
  if (parts.length !== 5) throw new Error('A cron expression needs 5 fields: minute hour day-of-month month day-of-week.');
  const [minute, hour, dom, month, dow] = parts.map((p, i) => parseField(p, FIELDS[i]));
  return {
    minute: [...minute].sort((a, b) => a - b), hour: [...hour].sort((a, b) => a - b),
    dom, month, dow,
    domAny: parts[2].startsWith('*'), dowAny: parts[4].startsWith('*'),
  };
}

function dayMatches(c, y, mo, d) {
  const dow = new Date(Date.UTC(y, mo, d)).getUTCDay();
  const dm = c.dom.has(d), wm = c.dow.has(dow);
  if (c.domAny && c.dowAny) return true;
  if (c.domAny) return wm;
  if (c.dowAny) return dm;
  return dm || wm;
}

// Does this instant match the expression (in the given fixed offset)?
export function matches(expr, when, tzOffsetMinutes = 0) {
  const c = typeof expr === 'string' ? parseCron(expr) : expr;
  const l = new Date(new Date(when).getTime() + tzOffsetMinutes * 60_000);
  return c.month.has(l.getUTCMonth() + 1) && dayMatches(c, l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate())
    && c.hour.includes(l.getUTCHours()) && c.minute.includes(l.getUTCMinutes());
}

// The first matching minute strictly after `from`. Returns a Date, or null if none within about 9 years.
export function nextRun(expr, from = new Date(), tzOffsetMinutes = 0) {
  const c = typeof expr === 'string' ? parseCron(expr) : expr;
  const off = tzOffsetMinutes * 60_000;
  const start = new Date(Math.floor(new Date(from).getTime() / 60_000) * 60_000 + 60_000 + off); // "local" clock held in UTC fields
  let y = start.getUTCFullYear(), mo = start.getUTCMonth(), d = start.getUTCDate();
  let first = true;
  for (let n = 0; n < 3300; n++) {
    if (c.month.has(mo + 1) && dayMatches(c, y, mo, d)) {
      for (const h of c.hour) {
        if (first && h < start.getUTCHours()) continue;
        for (const m of c.minute) {
          if (first && h === start.getUTCHours() && m < start.getUTCMinutes()) continue;
          return new Date(Date.UTC(y, mo, d, h, m) - off);
        }
      }
    }
    first = false;
    const next = new Date(Date.UTC(y, mo, d + 1));
    y = next.getUTCFullYear(); mo = next.getUTCMonth(); d = next.getUTCDate();
  }
  return null;
}
