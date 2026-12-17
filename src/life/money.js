// Money: income, spending, budgets and who owes whom. All amounts are stored as whole minor units (cents) so nothing drifts.
// Jini never stores account, card or mobile-money PIN numbers: notes that look like them are refused.

import { Collection } from '../store.js';
import { uid, clip } from '../util.js';
import { todayStr } from './when.js';

const toMinor = (x) => { const n = Number(x); if (!Number.isFinite(n) || n <= 0 || n > 1e12) throw new Error('Amount must be a positive number.'); return Math.round(n * 100); };
export const fromMinor = (m) => Math.round(m) / 100;
const SENSITIVE = /\b\d{12,19}\b|\b(?:pin|cvv|password)\b\s*[:=]?\s*\S+/i;
const guardNote = (s) => { if (SENSITIVE.test(String(s || ''))) throw new Error('That looks like an account number, card number or PIN. I do not store those. Leave it out.'); return clip(s || '', 200); };

export class Money {
  constructor(store, { now = () => new Date(), tz = () => 0 } = {}) {
    this.store = store; this.now = now; this.tz = tz;
    this.txns = new Collection(store, 'txn', () => uid('t'));
    this.debts = new Collection(store, 'debt', () => uid('d'));
  }
  today() { return todayStr(this.now(), this.tz()); }
  async currency() { return (await this.store.get('money:currency')) || 'KES'; }
  async setCurrency(c) { if (!/^[A-Z]{3}$/.test(c)) throw new Error('Currency is a 3-letter code like KES or USD.'); const before = await this.currency(); await this.store.set('money:currency', c); return before; }

  async add({ kind, amount, category = 'other', note = '', date }) {
    if (!['income', 'expense'].includes(kind)) throw new Error('kind is income or expense.');
    return this.txns.add({ kind, minor: toMinor(amount), category: clip(String(category).toLowerCase(), 30) || 'other', note: guardNote(note), date: date || this.today() });
  }
  async budgets() { return (await this.store.get('money:budgets')) || {}; }
  async setBudget(category, amount) {
    const b = await this.budgets(); const before = b[category] ?? null;
    if (amount === 0 || amount === null) delete b[category]; else b[category] = toMinor(amount);
    await this.store.set('money:budgets', b); return before;
  }

  // month: 'YYYY-MM'
  async summary(month = this.today().slice(0, 7)) {
    const all = (await this.txns.all()).filter((t) => t.date.startsWith(month));
    const income = all.filter((t) => t.kind === 'income').reduce((n, t) => n + t.minor, 0);
    const spent = all.filter((t) => t.kind === 'expense').reduce((n, t) => n + t.minor, 0);
    const byCat = {};
    for (const t of all.filter((x) => x.kind === 'expense')) byCat[t.category] = (byCat[t.category] || 0) + t.minor;
    const budgets = await this.budgets();
    const status = Object.entries(budgets).map(([category, limit]) => {
      const used = byCat[category] || 0; const pct = Math.round((used / limit) * 100);
      return { category, limit: fromMinor(limit), spent: fromMinor(used), percent: pct, state: pct >= 100 ? 'over' : pct >= 80 ? 'close' : 'ok' };
    });
    const day = Number(this.today().slice(8, 10));
    const daysInMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
    const isNow = month === this.today().slice(0, 7);
    const perDay = isNow && day > 0 ? spent / day : null;
    return {
      month, currency: await this.currency(), income: fromMinor(income), spent: fromMinor(spent), left: fromMinor(income - spent),
      byCategory: Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([c, v]) => ({ category: c, amount: fromMinor(v), share: spent ? Math.round((v / spent) * 100) : 0 })),
      budgets: status, projectedMonthSpend: perDay !== null ? fromMinor(perDay * daysInMonth) : null,
    };
  }

  async addDebt({ who, amount, direction, due = null, note = '' }) {
    if (!String(who || '').trim()) throw new Error('Who?');
    if (!['i-owe', 'they-owe'].includes(direction)) throw new Error('direction is i-owe or they-owe.');
    return this.debts.add({ who: clip(who, 80), minor: toMinor(amount), paidMinor: 0, direction, due, note: guardNote(note), status: 'open' });
  }
  async pay(id, amount) {
    const d = await this.debts.get(id); if (!d) throw new Error('No such debt.');
    const add = amount === undefined ? d.minor - d.paidMinor : toMinor(amount);
    const paid = Math.min(d.minor, d.paidMinor + add);
    await this.debts.put({ ...d, paidMinor: paid, status: paid >= d.minor ? 'settled' : 'open' });
    return d;
  }
  async debtSummary() {
    const open = (await this.debts.all()).filter((d) => d.status === 'open');
    const left = (d) => d.minor - d.paidMinor;
    const iOwe = open.filter((d) => d.direction === 'i-owe'), theyOwe = open.filter((d) => d.direction === 'they-owe');
    const row = (d) => ({ id: d.id, who: d.who, left: fromMinor(left(d)), due: d.due, late: !!d.due && d.due < this.today() });
    return { currency: await this.currency(), iOwe: iOwe.map(row), theyOwe: theyOwe.map(row), iOweTotal: fromMinor(iOwe.reduce((n, d) => n + left(d), 0)), theyOweTotal: fromMinor(theyOwe.reduce((n, d) => n + left(d), 0)) };
  }
  async lastN(n = 10) { return (await this.txns.all()).sort((a, b) => b.date.localeCompare(a.date) || b.created.localeCompare(a.created)).slice(0, n).map((t) => ({ id: t.id, date: t.date, kind: t.kind, amount: fromMinor(t.minor), category: t.category, note: t.note })); }
}
