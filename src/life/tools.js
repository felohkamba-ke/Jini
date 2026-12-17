// Tools for daily life: events, promises, planning, money, habits, study, and one "brief" that pulls it together.
// Same shape as every tool: name, risk, parameters, run -> { result, undo }. Undo ops are handled by lifeUndo().

import { Collection } from '../store.js';
import { uid, clip } from '../util.js';
import { Commitments } from './commitments.js';
import { Money } from './money.js';
import { Habits } from './habits.js';
import { Study } from './study.js';
import { planDay, renderPlan } from './planner.js';
import { parseWhen, parseClock, todayStr, minutesNow, addDays, daysBetween, localOffsetMin, WEEKDAYS, weekday } from './when.js';

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });

export function createLife({ store, tasks, now = () => new Date(), tz = null }) {
  const getTz = () => (typeof tz === 'function' ? tz() : tz ?? localOffsetMin(now()));
  const opts = { now, tz: getTz };
  const life = {
    commitments: new Commitments(store, opts), money: new Money(store, opts), habits: new Habits(store, opts), study: new Study(store, opts),
    events: new Collection(store, 'event', () => uid('e')), now, tz: getTz,
    async settings() { return { dayStart: '08:00', dayEnd: '18:00', breakMin: 10, lunch: { start: '13:00', end: '14:00' }, ...((await store.get('life:settings')) || {}) }; },
  };
  const colls = { commit: life.commitments.coll, txn: life.money.txns, debt: life.money.debts, habit: life.habits.coll, card: life.study.coll, event: life.events };

  async function workFor(date) {
    const today = todayStr(now(), getTz());
    const items = [];
    for (const t of await tasks.all()) {
      if (t.status === 'done') continue;
      const due = t.dueDate || parseWhen(t.due || '', now(), getTz());
      if (due && due > date) continue;                  // not needed yet
      items.push({ id: t.id, title: t.title, minutes: t.minutes || 30, priority: t.priority || (due && due <= date ? 'high' : 'normal'), due, overdue: !!due && due < today, kind: 'task' });
    }
    for (const c of await life.commitments.open()) {
      if (c.direction !== 'i-owe' || !c.due || c.due > date) continue;
      items.push({ id: c.id, title: `Keep promise${c.who ? ' to ' + c.who : ''}: ${c.text}`, minutes: 20, priority: 'high', due: c.due, overdue: c.due < today, kind: 'promise' });
    }
    return items;
  }
  life.planFor = async (date) => {
    const s = await life.settings();
    const events = (await life.events.all()).filter((e) => e.date === date);
    const today = todayStr(now(), getTz());
    return planDay({ date, events, work: await workFor(date), dayStart: s.dayStart, dayEnd: s.dayEnd, breakMin: s.breakMin, lunch: s.lunch, nowMin: date === today ? minutesNow(now(), getTz()) : null });
  };

  life.brief = async () => {
    const today = todayStr(now(), getTz());
    const lines = [`${WEEKDAYS[weekday(today)]} ${today}`];
    const plan = await life.planFor(today);
    const n = await life.commitments.nudges();
    const hab = (await life.habits.status()).filter((h) => !h.doneToday);
    const due = await life.study.due({ limit: 50 });
    const sum = await life.money.summary();
    const bad = sum.budgets.filter((b) => b.state !== 'ok');
    const debts = await life.money.debtSummary();
    const lateOwed = debts.theyOwe.filter((d) => d.late);
    const up = (await life.events.all()).filter((e) => e.date > today && daysBetween(today, e.date) <= 3).sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
    if (n.overdue.length) lines.push('', 'Late promises:', ...n.overdue.map((c) => '- ' + Commitments.line(c, today)));
    if (n.today.length) lines.push('', 'Due today:', ...n.today.map((c) => '- ' + Commitments.line(c, today)));
    lines.push('', renderPlan(plan));
    if (up.length) lines.push('', 'Coming up:', ...up.map((e) => `- ${e.date} ${e.start} ${e.title}`));
    if (n.soon.length) lines.push('', 'Due soon:', ...n.soon.map((c) => '- ' + Commitments.line(c, today)));
    if (hab.length) lines.push('', 'Habits not done yet: ' + hab.map((h) => `${h.name}${h.current ? ` (streak ${h.current})` : ''}`).join(', '));
    if (due.length) lines.push('', `${due.length} study card${due.length > 1 ? 's' : ''} ready to review.`);
    if (sum.income || sum.spent) lines.push('', `Money this month: in ${sum.income}, out ${sum.spent}, left ${sum.left} ${sum.currency}.`);
    if (bad.length) lines.push('', 'Budget: ' + bad.map((b) => `${b.category} ${b.percent}% used`).join(', '));
    if (lateOwed.length) lines.push('', 'People who owe you and are late: ' + lateOwed.map((d) => `${d.who} ${d.left} ${debts.currency}`).join(', '));
    return lines.join('\n');
  };

  const tools = [
    { name: 'life_brief', description: 'Your day in one view: plan, late promises, habits, study cards, budget, and money owed to you.', risk: 'read', parameters: { type: 'object', properties: {} },
      async run() { return { result: await life.brief() }; } },
    { name: 'plan_day', description: 'Build a realistic schedule for a day from fixed events, tasks and promises. Says what does not fit.', risk: 'read',
      parameters: { type: 'object', properties: { date: str('Day in plain words or YYYY-MM-DD. Default today.') } },
      async run({ date }) { const d = date ? parseWhen(date, now(), getTz()) : todayStr(now(), getTz()); if (!d) throw new Error('I could not understand that date.'); const p = await life.planFor(d); return { result: { text: renderPlan(p), plan: p } }; } },
    { name: 'plan_week', description: 'A short look at the next 7 days: events and how full each day is.', risk: 'read', parameters: { type: 'object', properties: {} },
      async run() {
        const t = todayStr(now(), getTz()); const out = [];
        for (let i = 0; i < 7; i++) { const d = addDays(t, i); const p = await life.planFor(d); out.push({ date: d, day: WEEKDAYS[weekday(d)], events: p.blocks.filter((b) => b.kind === 'event').length, plannedHours: Math.round(p.plannedMinutes / 6) / 10, unscheduled: p.unscheduled.length }); }
        return { result: out };
      } },
    { name: 'event_add', description: 'Add a fixed event (class, meeting, appointment) at a time.', risk: 'write',
      parameters: { type: 'object', properties: { title: str('What.'), date: str('Day in plain words or YYYY-MM-DD.'), start: str('Start, like 09:00 or 2pm.'), end: str('End, like 10:30 or 3pm.') }, required: ['title', 'date', 'start', 'end'] },
      async run({ title, date, start, end }) {
        const d = parseWhen(date, now(), getTz()); const s = parseClock(start), e = parseClock(end);
        if (!d) throw new Error('I could not understand that date.'); if (s === null || e === null || e <= s) throw new Error('Check the start and end times.');
        const pad = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
        const ev = await life.events.add({ title: clip(title, 120), date: d, start: pad(s), end: pad(e) });
        return { result: ev, undo: { op: 'life-remove', coll: 'event', id: ev.id } };
      } },
    { name: 'event_list', description: 'List upcoming events.', risk: 'read', parameters: { type: 'object', properties: { days: num('How many days ahead (default 7).') } },
      async run({ days = 7 }) { const t = todayStr(now(), getTz()); return { result: (await life.events.all()).filter((e) => e.date >= t && daysBetween(t, e.date) <= days).sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start)).map(({ id, title, date, start, end }) => ({ id, title, date, start, end })) }; } },
    { name: 'event_remove', description: 'Remove an event by id.', risk: 'write', parameters: { type: 'object', properties: { id: str('Event id.') }, required: ['id'] },
      async run({ id }) { const e = await life.events.get(id); if (!e) throw new Error('No such event.'); await life.events.remove(id); return { result: 'Removed.', undo: { op: 'life-restore', coll: 'event', item: e } }; } },
    { name: 'task_plan_info', description: 'Say how long a task takes and how important it is, so the planner can place it.', risk: 'write',
      parameters: { type: 'object', properties: { id: str('Task id.'), minutes: num('Minutes needed.'), priority: { type: 'string', enum: ['high', 'normal', 'low'] }, due: str('Due date in plain words or YYYY-MM-DD.') }, required: ['id'] },
      async run({ id, minutes, priority, due }) {
        const t = await tasks.get(id); if (!t) throw new Error('No such task.');
        const patch = {}; if (minutes) patch.minutes = Math.min(600, Math.max(5, Math.round(minutes))); if (priority) patch.priority = priority;
        if (due) { const d = parseWhen(due, now(), getTz()); if (!d) throw new Error('I could not understand that date.'); patch.dueDate = d; patch.due = due; }
        await tasks.put({ ...t, ...patch }); return { result: { id, ...patch }, undo: { op: 'restore', coll: 'tasks', item: t } };
      } },

    { name: 'promise_add', description: 'Record a promise: one you made (i-owe) or one someone made to you (they-owe).', risk: 'write',
      parameters: { type: 'object', properties: { text: str('What was promised.'), who: str('The other person.'), direction: { type: 'string', enum: ['i-owe', 'they-owe'] }, due: str('When, in plain words or YYYY-MM-DD (optional).') }, required: ['text'] },
      async run({ text, who = '', direction = 'i-owe', due }) {
        const d = due ? parseWhen(due, now(), getTz()) : null; if (due && !d) throw new Error('I could not understand that date.');
        const c = await life.commitments.add({ text, who, direction, due: d }); return { result: c, undo: { op: 'life-remove', coll: 'commit', id: c.id } };
      } },
    { name: 'promise_list', description: 'List open promises, late ones first. Optionally for one person.', risk: 'read', parameters: { type: 'object', properties: { who: str('Person (optional).') } },
      async run({ who }) { const today = life.commitments.today(); const list = who ? (await life.commitments.forPerson(who)).filter((c) => c.status === 'open') : await life.commitments.open(); return { result: list.map((c) => ({ id: c.id, text: Commitments.line(c, today) })) }; } },
    { name: 'promise_done', description: 'Mark a promise kept (done) or let it go (dropped).', risk: 'write',
      parameters: { type: 'object', properties: { id: str('Promise id.'), outcome: { type: 'string', enum: ['done', 'dropped'] } }, required: ['id'] },
      async run({ id, outcome = 'done' }) { const before = await life.commitments.setStatus(id, outcome); return { result: `Marked ${outcome}.`, undo: { op: 'life-restore', coll: 'commit', item: before } }; } },

    { name: 'money_add', bookkeeping: true, description: 'Record money in (income) or out (expense).', risk: 'write',
      parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['income', 'expense'] }, amount: num('Amount, positive.'), category: str('e.g. food, transport, fees, airtime.'), note: str('Short note. Never account numbers or PINs.'), date: str('Optional day.') }, required: ['kind', 'amount'] },
      async run({ kind, amount, category, note, date }) {
        const d = date ? parseWhen(date, now(), getTz()) : null; if (date && !d) throw new Error('I could not understand that date.');
        const t = await life.money.add({ kind, amount, category, note, date: d || undefined }); return { result: { id: t.id, kind, amount, category: t.category, date: t.date }, undo: { op: 'life-remove', coll: 'txn', id: t.id } };
      } },
    { name: 'money_summary', bookkeeping: true, description: 'This month (or a given YYYY-MM): income, spending, what is left, where it went, budgets, and a projection.', risk: 'read', parameters: { type: 'object', properties: { month: str('YYYY-MM (optional).') } },
      async run({ month }) { return { result: await life.money.summary(month) }; } },
    { name: 'money_recent', bookkeeping: true, description: 'The latest money entries.', risk: 'read', parameters: { type: 'object', properties: { n: num('How many (default 10).') } },
      async run({ n = 10 }) { return { result: await life.money.lastN(Math.min(50, n)) }; } },
    { name: 'budget_set', bookkeeping: true, description: 'Set a monthly limit for a category. Use 0 to remove it.', risk: 'write',
      parameters: { type: 'object', properties: { category: str('Category.'), amount: num('Monthly limit.') }, required: ['category', 'amount'] },
      async run({ category, amount }) { const c = String(category).toLowerCase(); const snapshot = { ...(await life.money.budgets()) }; await life.money.setBudget(c, amount); return { result: `Budget for ${c}: ${amount || 'removed'}.`, undo: { op: 'kv-set', key: 'money:budgets', value: snapshot } }; } },
    { name: 'debt_add', bookkeeping: true, description: 'Record money you owe someone (i-owe) or someone owes you (they-owe).', risk: 'write',
      parameters: { type: 'object', properties: { who: str('Person.'), amount: num('Amount.'), direction: { type: 'string', enum: ['i-owe', 'they-owe'] }, due: str('When (optional).'), note: str('Note (optional).') }, required: ['who', 'amount', 'direction'] },
      async run({ who, amount, direction, due, note }) { const d = due ? parseWhen(due, now(), getTz()) : null; if (due && !d) throw new Error('I could not understand that date.'); const x = await life.money.addDebt({ who, amount, direction, due: d, note }); return { result: { id: x.id, who, amount, direction, due: d }, undo: { op: 'life-remove', coll: 'debt', id: x.id } }; } },
    { name: 'debt_pay', bookkeeping: true, description: 'Record a payment on a debt (leave amount empty for the whole rest).', risk: 'write',
      parameters: { type: 'object', properties: { id: str('Debt id.'), amount: num('Amount paid (optional).') }, required: ['id'] },
      async run({ id, amount }) { const before = await life.money.pay(id, amount); return { result: 'Recorded.', undo: { op: 'life-restore', coll: 'debt', item: before } }; } },
    { name: 'debt_list', bookkeeping: true, description: 'Who owes whom, with totals.', risk: 'read', parameters: { type: 'object', properties: {} }, async run() { return { result: await life.money.debtSummary() }; } },

    { name: 'habit_add', description: 'Start tracking a habit.', risk: 'write', parameters: { type: 'object', properties: { name: str('Habit.'), per_week: num('Days per week you aim for (default 7).') }, required: ['name'] },
      async run({ name, per_week }) { const h = await life.habits.add(name, { perWeek: per_week }); return { result: { id: h.id, name: h.name }, undo: { op: 'life-remove', coll: 'habit', id: h.id } }; } },
    { name: 'habit_check', description: 'Tick a habit as done today.', risk: 'write', parameters: { type: 'object', properties: { name: str('Habit name or id.') }, required: ['name'] },
      async run({ name }) { const r = await life.habits.check(name); const st = Habits.stats(r.habit, life.habits.today()); return { result: r.already ? `Already ticked today. Streak ${st.current}.` : `Done. Streak ${st.current}, best ${st.best}.`, undo: r.already ? null : { op: 'life-restore', coll: 'habit', item: r.before } }; } },
    { name: 'habit_status', description: 'Streaks and this week for every habit.', risk: 'read', parameters: { type: 'object', properties: {} }, async run() { return { result: await life.habits.status() }; } },

    { name: 'card_add', description: 'Add a study card (question and answer).', risk: 'write', parameters: { type: 'object', properties: { front: str('Question.'), back: str('Answer.'), deck: str('Subject, e.g. engines.') }, required: ['front', 'back'] },
      async run({ front, back, deck }) { const c = await life.study.add({ front, back, deck }); return { result: { id: c.id, deck: c.deck }, undo: { op: 'life-remove', coll: 'card', id: c.id } }; } },
    { name: 'card_review', description: 'Cards due for review today. Show the question first; the answer is in "back".', risk: 'read', parameters: { type: 'object', properties: { deck: str('Subject (optional).'), limit: num('How many (default 5).') } },
      async run({ deck, limit = 5 }) { return { result: (await life.study.due({ deck, limit: Math.min(20, limit) })).map(({ id, front, back, deck: d }) => ({ id, deck: d, front, back })) }; } },
    { name: 'card_grade', description: 'Grade how well you knew a card: 0 blackout, 3 hard, 4 good, 5 easy.', risk: 'write', parameters: { type: 'object', properties: { id: str('Card id.'), quality: num('0 to 5.') }, required: ['id', 'quality'] },
      async run({ id, quality }) { const r = await life.study.grade(id, quality); return { result: `Next review ${r.after.due}.`, undo: { op: 'life-restore', coll: 'card', item: r.before } }; } },
    { name: 'study_decks', description: 'Your decks and how many cards are due.', risk: 'read', parameters: { type: 'object', properties: {} }, async run() { return { result: await life.study.decks() }; } },
  ];

  const undo = async (u) => {
    if (u.op === 'life-remove' && colls[u.coll]) { await colls[u.coll].remove(u.id); return true; }
    if (u.op === 'life-restore' && colls[u.coll]) { await colls[u.coll].put(u.item); return true; }
    return false;
  };
  return { life, tools, undo };
}
