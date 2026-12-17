// The day planner. No guessing and no model needed: it places fixed events first, then fits the most important work
// into the free time that is left, with breaks, and says plainly what does not fit.

import { fmtClock, parseClock } from './when.js';

const PRIORITY = { high: 3, normal: 2, low: 1 };

// events: [{ title, start:'09:00', end:'10:00' }]
// work:   [{ id, title, minutes, priority, due, kind, overdue }]
export function planDay({ date, events = [], work = [], dayStart = '08:00', dayEnd = '18:00', breakMin = 10, maxBlock = 90, nowMin = null, lunch = { start: '13:00', end: '14:00' } }) {
  const start = parseClock(dayStart) ?? 480, end = parseClock(dayEnd) ?? 1080;
  const warnings = [];
  const fixed = [];
  for (const e of events) {
    const s = parseClock(e.start), f = parseClock(e.end);
    if (s === null || f === null || f <= s) { warnings.push(`Skipped "${e.title}": its time is not valid.`); continue; }
    fixed.push({ start: s, end: f, title: e.title, kind: 'event' });
  }
  if (lunch) { const s = parseClock(lunch.start), f = parseClock(lunch.end); if (s !== null && f !== null && f > s) fixed.push({ start: s, end: f, title: 'Lunch', kind: 'break' }); }
  fixed.sort((a, b) => a.start - b.start);
  for (let i = 1; i < fixed.length; i++) if (fixed[i].kind === 'event' && fixed[i - 1].kind === 'event' && fixed[i].start < fixed[i - 1].end) warnings.push(`"${fixed[i - 1].title}" and "${fixed[i].title}" overlap.`);

  // free windows between fixed blocks (and not in the past when planning today)
  const from = nowMin !== null ? Math.max(start, Math.ceil(nowMin / 5) * 5) : start;
  let free = []; let cur = from;
  for (const f of fixed) { if (f.end <= cur) continue; if (f.start > cur) free.push([cur, Math.min(f.start, end)]); cur = Math.max(cur, f.end); if (cur >= end) break; }
  if (cur < end) free.push([cur, end]);
  free = free.filter(([a, b]) => b - a >= 15);

  const order = [...work].sort((a, b) => (b.overdue ? 1 : 0) - (a.overdue ? 1 : 0) || (PRIORITY[b.priority] || 2) - (PRIORITY[a.priority] || 2) || (a.due || '9999').localeCompare(b.due || '9999') || (a.minutes || 30) - (b.minutes || 30));
  const blocks = [...fixed]; const unscheduled = [];
  for (const w of order) {
    let need = Math.max(5, Math.round(w.minutes || 30)); let part = 0; const parts = [];
    while (need > 0) {
      const win = free.find(([a, b]) => b - a >= Math.min(need, 25));
      if (!win) break;
      const len = Math.min(need, maxBlock, win[1] - win[0]);
      parts.push({ start: win[0], end: win[0] + len });
      win[0] += len + (len >= 25 ? breakMin : 0); // a short rest after real work
      if (win[1] - win[0] < 15) free = free.filter((x) => x !== win);
      need -= len; part++;
    }
    if (need > 0 || !parts.length) { unscheduled.push({ ...w, left: need > 0 ? need : w.minutes }); }
    for (const p of parts) blocks.push({ ...p, title: w.title + (parts.length > 1 ? ` (part ${parts.indexOf(p) + 1}/${parts.length})` : ''), kind: w.kind || 'task', id: w.id });
  }
  blocks.sort((a, b) => a.start - b.start);
  const planned = blocks.filter((b) => b.kind !== 'event' && b.kind !== 'break').reduce((n, b) => n + b.end - b.start, 0);
  const freeLeft = free.reduce((n, [a, b]) => n + b - a, 0);
  if (unscheduled.length) warnings.push(`${unscheduled.length} item${unscheduled.length > 1 ? 's do' : ' does'} not fit today. Move something or start earlier.`);
  return {
    date, blocks: blocks.map((b) => ({ ...b, from: fmtClock(b.start), to: fmtClock(b.end) })), unscheduled, warnings,
    plannedMinutes: planned, freeMinutes: freeLeft,
  };
}

export function renderPlan(p) {
  const lines = [`Plan for ${p.date}`];
  for (const b of p.blocks) lines.push(`${b.from}-${b.to}  ${b.title}${b.kind === 'event' ? ' (fixed)' : ''}`);
  if (!p.blocks.length) lines.push('Nothing planned. A free day.');
  if (p.unscheduled.length) lines.push('', 'Does not fit today:', ...p.unscheduled.map((u) => `- ${u.title} (${u.left || u.minutes} min)`));
  if (p.warnings.length) lines.push('', ...p.warnings.map((w) => 'Note: ' + w));
  lines.push('', `${Math.round(p.plannedMinutes / 6) / 10} h of work planned, ${Math.round(p.freeMinutes / 6) / 10} h still free.`);
  return lines.join('\n');
}
