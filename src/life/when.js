// Dates and times in plain words. Everything here works on the owner's LOCAL calendar day (a fixed UTC offset in minutes),
// so "tomorrow" means tomorrow where the owner is. English and Swahili.

export const localOffsetMin = (now = new Date()) => -now.getTimezoneOffset();
export const pad = (n) => String(n).padStart(2, '0');

export function todayStr(now, tz) { const d = new Date(now.getTime() + tz * 60000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }
export function minutesNow(now, tz) { const d = new Date(now.getTime() + tz * 60000); return d.getUTCHours() * 60 + d.getUTCMinutes(); }
const toUTC = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
export function addDays(s, n) { const d = new Date(toUTC(s) + n * 86400000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }
export const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 86400000);
export const weekday = (s) => new Date(toUTC(s)).getUTCDay(); // 0 = Sunday
export const isValidDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s;
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const DAY_WORDS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, jumapili: 0, jumatatu: 1, jumanne: 2, jumatano: 3, alhamisi: 4, ijumaa: 5, jumamosi: 6 };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// Returns 'YYYY-MM-DD' or null when the words are not a date we understand.
export function parseWhen(text, now = new Date(), tz = 0) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return null;
  const today = todayStr(now, tz);
  let m;
  if ((m = t.match(/\b(\d{4}-\d{2}-\d{2})\b/))) return isValidDate(m[1]) ? m[1] : null;
  if (/\b(today|leo|tonight)\b/.test(t)) return today;
  if (/\b(day after tomorrow|kesho kutwa)\b/.test(t)) return addDays(today, 2);
  if (/\b(tomorrow|kesho)\b/.test(t)) return addDays(today, 1);
  if (/\b(yesterday|jana)\b/.test(t)) return addDays(today, -1);
  if ((m = t.match(/\bin (\d{1,3}) days?\b/))) return addDays(today, Number(m[1]));
  if ((m = t.match(/\bin (\d{1,2}) weeks?\b/))) return addDays(today, 7 * Number(m[1]));
  if (/\bnext week\b/.test(t)) return addDays(today, 7);
  if (/\bend of (the )?week\b/.test(t)) { const wd = weekday(today); return addDays(today, (5 - wd + 7) % 7); }
  if ((m = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:\s+(\d{4}))?\b/))) {
    const y = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
    let s = `${y}-${pad(MONTHS.indexOf(m[2]) + 1)}-${pad(Number(m[1]))}`;
    if (!isValidDate(s)) return null;
    if (!m[3] && s < today) s = `${y + 1}-${s.slice(5)}`;
    return isValidDate(s) ? s : null;
  }
  for (const [w, idx] of Object.entries(DAY_WORDS)) {
    if (new RegExp(`\\b${w}[a-z]*\\b`).test(t) && (w.length > 3 || /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/.test(t))) {
      const wd = weekday(today); let diff = (idx - wd + 7) % 7;
      if (diff === 0 && /\bnext\b/.test(t)) diff = 7;
      return addDays(today, diff);
    }
  }
  return null;
}

// '14:30', '2pm', '9 am', 'saa 3'? (keep to clock forms) -> minutes from midnight, or null.
export function parseClock(text) {
  const t = String(text ?? '').trim().toLowerCase();
  let m = t.match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/) || t.match(/^(\d{1,2})()\s*(am|pm)$/);
  if (!m) return null;
  let h = Number(m[1]); const min = Number(m[2] || 0);
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  return h < 24 && min < 60 ? h * 60 + min : null;
}
export const fmtClock = (mins) => `${pad(Math.floor(mins / 60) % 24)}:${pad(mins % 60)}`;
