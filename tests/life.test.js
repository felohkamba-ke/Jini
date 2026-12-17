import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/store.js';
import { parseWhen, parseClock, todayStr, addDays } from '../src/life/when.js';
import { Commitments } from '../src/life/commitments.js';
import { planDay, renderPlan } from '../src/life/planner.js';
import { Money } from '../src/life/money.js';
import { Habits } from '../src/life/habits.js';
import { Study, nextReview } from '../src/life/study.js';

const NOW = new Date(Date.UTC(2026, 11, 16, 21, 30)); // 22:30 in Nairobi (UTC+3), Wed 16 Dec -> local date is Thu 17 Dec 00:30
const TZ = 180;

test('local date uses the owner offset, not UTC', () => {
  assert.equal(todayStr(NOW, TZ), '2026-12-17');
  assert.equal(todayStr(NOW, 0), '2026-12-16');
});
test('plain-word dates, English and Swahili', () => {
  const p = (t) => parseWhen(t, NOW, TZ);
  assert.equal(p('tomorrow'), '2026-12-18');
  assert.equal(p('kesho'), '2026-12-18');
  assert.equal(p('leo'), '2026-12-17');
  assert.equal(p('in 3 days'), '2026-12-20');
  assert.equal(p('friday'), '2026-12-18');
  assert.equal(p('ijumaa'), '2026-12-18');
  assert.equal(p('next thursday'), '2026-12-24');
  assert.equal(p('5 jan'), '2027-01-05');
  assert.equal(p('2026-12-31'), '2026-12-31');
  assert.equal(p('2026-02-31'), null);
  assert.equal(p('whenever'), null);
});
test('clock parsing', () => {
  assert.equal(parseClock('09:30'), 570); assert.equal(parseClock('2pm'), 840); assert.equal(parseClock('12am'), 0); assert.equal(parseClock('25:00'), null); assert.equal(parseClock('later'), null);
});
test('commitments: nudges split late, today and soon', async () => {
  const c = new Commitments(new MemoryStore(), { now: () => NOW, tz: () => TZ });
  await c.add({ text: 'send CV', who: 'Amina', due: '2026-12-15' });
  await c.add({ text: 'return book', who: 'Brian', due: '2026-12-17' });
  await c.add({ text: 'pay back lift', direction: 'they-owe', who: 'Chege', due: '2026-12-19' });
  await c.add({ text: 'someday', who: 'X' });
  const n = await c.nudges();
  assert.equal(n.overdue.length, 1); assert.equal(n.today.length, 1); assert.equal(n.soon.length, 1);
  const first = (await c.open())[0]; await c.setStatus(first.id, 'done');
  assert.equal((await c.nudges()).overdue.length, 0);
  await assert.rejects(c.add({ text: 'x', direction: 'sideways' }), /i-owe/);
});
test('planner keeps fixed events, fits work, reports what does not fit', () => {
  const p = planDay({ date: '2026-12-17', events: [{ title: 'Lecture', start: '09:00', end: '11:00' }, { title: 'Workshop', start: '15:00', end: '16:30' }],
    work: [{ title: 'Assignment', minutes: 120, priority: 'high' }, { title: 'Read chapter', minutes: 60, priority: 'normal' }, { title: 'Gym', minutes: 45, priority: 'low' }, { title: 'Huge', minutes: 600, priority: 'low' }] });
  const ev = p.blocks.filter((b) => b.kind === 'event');
  assert.deepEqual(ev.map((b) => [b.from, b.to]), [['09:00', '11:00'], ['15:00', '16:30']]);
  for (const a of p.blocks) for (const b of p.blocks) if (a !== b) assert.ok(a.end <= b.start || b.end <= a.start, `overlap ${a.title}/${b.title}`);
  assert.ok(p.blocks.every((b) => b.start >= 480 && b.end <= 1080));
  assert.ok(p.unscheduled.some((u) => u.title === 'Huge'));
  assert.ok(p.blocks.some((b) => /Assignment/.test(b.title)));
  assert.match(renderPlan(p), /Does not fit today/);
});
test('planner never schedules in the past when planning today', () => {
  const p = planDay({ date: 'd', nowMin: 14 * 60 + 3, work: [{ title: 'A', minutes: 30 }] });
  assert.ok(p.blocks.find((b) => b.title === 'A').start >= 14 * 60 + 5);
});
test('planner warns about bad or overlapping events', () => {
  const p = planDay({ date: 'd', events: [{ title: 'Bad', start: 'x', end: 'y' }, { title: 'A', start: '09:00', end: '10:00' }, { title: 'B', start: '09:30', end: '10:30' }] });
  assert.equal(p.warnings.length, 2);
});
test('money: whole minor units, summary, budgets, projection', async () => {
  const m = new Money(new MemoryStore(), { now: () => NOW, tz: () => TZ });
  await m.add({ kind: 'income', amount: 10000.1 });
  await m.add({ kind: 'expense', amount: 0.1, category: 'Food' });
  await m.add({ kind: 'expense', amount: 0.2, category: 'food' });
  await m.setBudget('food', 0.3);
  const s = await m.summary();
  assert.equal(s.spent, 0.3); // 0.1 + 0.2 is exactly 0.3 here
  assert.equal(s.budgets[0].state, 'over');
  assert.equal(s.income, 10000.1);
  assert.equal(s.currency, 'KES');
  assert.ok(s.projectedMonthSpend > 0);
  await assert.rejects(m.add({ kind: 'expense', amount: -5 }), /positive/);
  await assert.rejects(m.add({ kind: 'expense', amount: 5, note: 'card 4111111111111111' }), /do not store/);
  await assert.rejects(m.add({ kind: 'expense', amount: 5, note: 'my pin: 1234' }), /do not store/);
});
test('money: debts and part payments', async () => {
  const m = new Money(new MemoryStore(), { now: () => NOW, tz: () => TZ });
  const d = await m.addDebt({ who: 'Chege', amount: 500, direction: 'they-owe', due: '2026-12-01' });
  await m.addDebt({ who: 'Shop', amount: 200, direction: 'i-owe' });
  await m.pay(d.id, 200);
  const s = await m.debtSummary();
  assert.equal(s.theyOweTotal, 300); assert.equal(s.iOweTotal, 200); assert.equal(s.theyOwe[0].late, true);
  await m.pay(d.id);
  assert.equal((await m.debtSummary()).theyOwe.length, 0);
});
test('habits: streak, best, restart', async () => {
  let t = NOW; const h = new Habits(new MemoryStore(), { now: () => t, tz: () => TZ });
  const hab = await h.add('Read 20 pages');
  for (const d of ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-16']) await h.check('read', d);
  t = new Date(Date.UTC(2026, 11, 17, 6)); // local 09:00, 17 Dec
  let [s] = await h.status();
  assert.equal(s.current, 1); assert.equal(s.best, 3); assert.equal(s.doneToday, false);
  await h.check('read'); await h.check('read');
  [s] = await h.status();
  assert.equal(s.current, 2); assert.equal(s.doneToday, true);
  assert.equal((await h.check('read')).already, true);
  await assert.rejects(h.check('nothing like it'), /No such/);
  assert.ok(hab.id);
});
test('study: SM-2 intervals grow on success and reset on failure', async () => {
  let c = { ease: 2.5, interval: 0, reps: 0 };
  c = { ...c, ...nextReview(c, 5) }; assert.equal(c.interval, 1);
  c = { ...c, ...nextReview(c, 5) }; assert.equal(c.interval, 6);
  c = { ...c, ...nextReview(c, 4) }; assert.ok(c.interval >= 14);
  c = { ...c, ...nextReview(c, 1) }; assert.equal(c.interval, 1); assert.equal(c.reps, 0);
  assert.ok(c.ease >= 1.3);
  const s = new Study(new MemoryStore(), { now: () => NOW, tz: () => TZ });
  const card = await s.add({ front: 'What does ABS stand for?', back: 'Anti-lock braking system', deck: 'Brakes' });
  assert.equal((await s.due()).length, 1);
  const g = await s.grade(card.id, 5);
  assert.equal(g.after.due, addDays('2026-12-17', 1));
  assert.equal((await s.due()).length, 0);
  assert.deepEqual(await s.decks(), [{ deck: 'brakes', cards: 1, due: 0 }]);
});
