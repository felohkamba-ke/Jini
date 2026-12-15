// Small cron: "m h dom mon dow", with *, lists, ranges and steps. Names (mon, jan) work too.
// Times use a fixed offset from UTC in minutes (Nairobi is +180). No daylight saving, so no surprises.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function field(src, min, max, names = []) {
  const out = new Set();
  for (let part of src.toLowerCase().split(',')) {
    let step = 1;
    if (part.includes('/')) { const [p, s] = part.split('/'); step = Number(s); part = p; if (!Number.isInteger(step) || step < 1) throw new Error(`Bad step in "${src}".`); }
    const val = (t) => { const i = names.indexOf(t); if (i >= 0) return i + (names === MONTHS ? 1 : 0); const n = Number(t); if (!Number.isInteger(n)) throw new Error(`Bad value "${t}".`); return n; };
    let a, b;
    if (part === '*' || part === '') { a = min; b = max; }
    else if (part.includes('-')) { const [x, y] = part.split('-'); a = val(x); b = val(y); }
    else { a = val(part); b = src.includes('/') ? max : a; }
    if (a < min || b > max || a > b) throw new Error(`"${src}" is out of range (${min}-${max}).`);
    for (let i = a; i <= b; i += step) out.add(i);
  }
  return out;
}

export function parseCron(expr) {
  const f = String(expr).trim().split(/\s+/);
  if (f.length !== 5) throw new Error('A schedule needs 5 parts: minute hour day month weekday.');
  const dow = field(f[4].replace(/\b7\b/g, '0'), 0, 6, DAYS);
  return { min: field(f[0], 0, 59), hour: field(f[1], 0, 23), dom: field(f[2], 1, 31), mon: field(f[3], 1, 12, MONTHS), dow, domAny: f[2] === '*', dowAny: f[4] === '*' };
}

export function matches(c, date, offsetMin = 0) {
  const d = new Date(date.getTime() + offsetMin * 60000);
  if (!c.min.has(d.getUTCMinutes()) || !c.hour.has(d.getUTCHours()) || !c.mon.has(d.getUTCMonth() + 1)) return false;
  const domOk = c.dom.has(d.getUTCDate()), dowOk = c.dow.has(d.getUTCDay());
  return c.domAny && c.dowAny ? true : c.domAny ? dowOk : c.dowAny ? domOk : domOk || dowOk;
}

export function nextRun(expr, from, offsetMin = 0) {
  const c = typeof expr === 'string' ? parseCron(expr) : expr;
  const t = new Date(Math.floor(from.getTime() / 60000) * 60000 + 60000);
  for (let i = 0; i < 366 * 24 * 60; i++) {
    if (matches(c, t, offsetMin)) return t;
    t.setTime(t.getTime() + 60000);
  }
  return null;
}
