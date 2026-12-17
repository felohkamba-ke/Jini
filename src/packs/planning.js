// Planning maths: critical path, weighted decisions, three-point estimates, date maths, time zones.

import { addDays, daysBetween, weekday, WEEKDAYS, isValidDate } from '../life/when.js';

export function criticalPath(tasks) {
  if (!Array.isArray(tasks) || !tasks.length) throw new Error('Give a list of tasks.');
  const by = new Map();
  for (const t of tasks) {
    const id = String(t.id ?? '').trim(); if (!id) throw new Error('Every task needs an id.');
    if (by.has(id)) throw new Error(`Task "${id}" appears twice.`);
    const days = Number(t.days); if (!Number.isFinite(days) || days < 0) throw new Error(`Task "${id}" needs days of zero or more.`);
    by.set(id, { id, name: t.name || id, days, after: (t.after || []).map(String) });
  }
  for (const t of by.values()) for (const d of t.after) if (!by.has(d)) throw new Error(`Task "${t.id}" waits for "${d}", which is not in the list.`);
  const order = []; const state = new Map();
  const visit = (id, path) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) throw new Error(`These tasks wait on each other in a circle: ${[...path, id].join(' -> ')}.`);
    state.set(id, 1); for (const d of by.get(id).after) visit(d, [...path, id]); state.set(id, 2); order.push(id);
  };
  for (const id of by.keys()) visit(id, []);
  for (const id of order) { const t = by.get(id); t.es = Math.max(0, ...t.after.map((d) => by.get(d).ef)); t.ef = t.es + t.days; }
  const total = Math.max(...[...by.values()].map((t) => t.ef));
  for (const id of [...order].reverse()) { const t = by.get(id); const next = [...by.values()].filter((n) => n.after.includes(id)); t.lf = next.length ? Math.min(...next.map((n) => n.ls)) : total; t.ls = t.lf - t.days; }
  const rows = order.map((id) => { const t = by.get(id); return { id, name: t.name, days: t.days, start: t.es, finish: t.ef, slack: t.ls - t.es, critical: t.ls - t.es === 0 }; });
  return { totalDays: total, criticalPath: rows.filter((x) => x.critical).map((x) => x.id), tasks: rows };
}

export function decisionMatrix({ criteria, options }) {
  if (!Array.isArray(criteria) || !criteria.length || !Array.isArray(options) || options.length < 2) throw new Error('Give at least one criterion and two options.');
  const wsum = criteria.reduce((n, c) => { const w = Number(c.weight); if (!Number.isFinite(w) || w <= 0) throw new Error(`Criterion "${c.name}" needs a weight above zero.`); return n + w; }, 0);
  const rows = options.map((o) => {
    let total = 0; const parts = {};
    for (const c of criteria) { const s = Number(o.scores?.[c.name]); if (!Number.isFinite(s) || s < 0 || s > 10) throw new Error(`Score for "${o.name}" on "${c.name}" must be 0 to 10.`); total += s * c.weight / wsum; parts[c.name] = s; }
    return { option: o.name, score: Math.round(total * 100) / 100, scores: parts };
  }).sort((a, b) => b.score - a.score);
  const margin = Math.round((rows[0].score - rows[1].score) * 100) / 100;
  // Which single criterion, if dropped, would change the winner? Shows how fragile the answer is.
  const fragile = criteria.filter((c) => {
    const rest = criteria.filter((x) => x !== c); if (!rest.length) return false; const ws = rest.reduce((n, x) => n + x.weight, 0);
    const sc = options.map((o) => ({ n: o.name, v: rest.reduce((n, x) => n + o.scores[x.name] * x.weight / ws, 0) })).sort((a, b) => b.v - a.v);
    return sc[0].n !== rows[0].option;
  }).map((c) => c.name);
  return { winner: rows[0].option, margin, ranking: rows, closeCall: margin < 0.5, winnerChangesIfDropped: fragile };
}

export function pert({ optimistic, likely, pessimistic }) {
  const [o, m, p] = [optimistic, likely, pessimistic].map(Number);
  if (![o, m, p].every(Number.isFinite) || o > m || m > p || o < 0) throw new Error('Use optimistic <= likely <= pessimistic, all zero or more.');
  const mean = (o + 4 * m + p) / 6, sd = (p - o) / 6;
  const q = (x) => Math.round(x * 100) / 100;
  return { expected: q(mean), stdDev: q(sd), range68: [q(mean - sd), q(mean + sd)], range95: [q(Math.max(o, mean - 2 * sd)), q(mean + 2 * sd)], advice: `Plan for about ${q(mean + sd)} to be safe; ${q(mean + 2 * sd)} if it must not slip.` };
}

export function businessDaysBetween(a, b) { let n = 0, d = a; const dir = a <= b ? 1 : -1; while (d !== b) { d = addDays(d, dir); const w = weekday(d); if (w !== 0 && w !== 6) n += dir; } return n; }
export function addBusinessDays(s, n) { let d = s, left = Math.abs(n); const dir = n < 0 ? -1 : 1; while (left) { d = addDays(d, dir); const w = weekday(d); if (w !== 0 && w !== 6) left--; } return d; }
export function dateMath({ op, from, to, days }) {
  const chk = (s) => { if (!isValidDate(s)) throw new Error(`"${s}" is not a date like 2026-12-31.`); return s; };
  switch (op) {
    case 'between': return { days: daysBetween(chk(from), chk(to)), businessDays: businessDaysBetween(from, to), weeks: Math.round(daysBetween(from, to) / 7 * 10) / 10 };
    case 'add': { const d = addDays(chk(from), Number(days)); return { date: d, weekday: WEEKDAYS[weekday(d)] }; }
    case 'add_business': { const d = addBusinessDays(chk(from), Number(days)); return { date: d, weekday: WEEKDAYS[weekday(d)] }; }
    case 'weekday': return { weekday: WEEKDAYS[weekday(chk(from))] };
    default: throw new Error('op is between, add, add_business or weekday.');
  }
}

function zoneOffsetMin(zone, ms) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms));
  const g = (t) => Number(parts.find((p) => p.type === t).value);
  return Math.round((Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - Math.floor(ms / 1000) * 1000) / 60000);
}
export function convertTime({ date, time, from, to }) {
  if (!isValidDate(date)) throw new Error('date must look like 2026-12-31.');
  const m = /^(\d{1,2}):(\d{2})$/.exec(time || ''); if (!m) throw new Error('time must look like 14:30.');
  const check = (z) => { try { new Intl.DateTimeFormat('en-US', { timeZone: z }); } catch { throw new Error(`Unknown time zone "${z}". Use names like Africa/Nairobi or Europe/London.`); } };
  check(from); check(to);
  const [y, mo, d] = date.split('-').map(Number);
  const naive = Date.UTC(y, mo - 1, d, Number(m[1]), Number(m[2]));
  let utc = naive - zoneOffsetMin(from, naive) * 60000; utc = naive - zoneOffsetMin(from, utc) * 60000; // second pass settles daylight-saving edges
  const out = new Intl.DateTimeFormat('en-CA', { timeZone: to, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(utc));
  const g = (t) => out.find((p) => p.type === t).value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour')}:${g('minute')}`, zone: to };
}
