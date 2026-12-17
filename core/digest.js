// The daily digest: Jini speaks first, once in the morning and once in the evening, only if there is something to say.
// Off until the owner turns it on. Private channels (Telegram, WhatsApp) get the real text; the push-notification address
// only ever gets counts, because that address is not private. Nothing is sent while locked or during quiet hours.

import { minutesNow, todayStr, parseClock } from '../src/life/when.js';

export const DEFAULT_DIGEST = { enabled: false, morningAt: '07:30', eveningAt: '18:00' };

export class Digest {
  constructor({ store, engine, now = () => new Date(), getConfig, sinks, push = null, quiet = () => false }) {
    Object.assign(this, { store, engine, now, getConfig, sinks, push, quiet });
  }

  async tick() {
    const cfg = { ...DEFAULT_DIGEST, ...((await this.getConfig()) || {}) };
    if (!cfg.enabled || this.engine.locked || this.quiet()) return [];
    const tz = this.engine.life.tz(), today = todayStr(this.now(), tz), mins = minutesNow(this.now(), tz);
    const sent = [];
    const morning = parseClock(cfg.morningAt), evening = parseClock(cfg.eveningAt);
    if (morning !== null && mins >= morning && (await this.store.get('digest:morning')) !== today) {
      await this.store.set('digest:morning', today);
      if (await this.morning()) sent.push('morning');
    }
    if (evening !== null && mins >= evening && (await this.store.get('digest:evening')) !== today) {
      await this.store.set('digest:evening', today);
      if (await this.evening()) sent.push('evening');
    }
    return sent;
  }

  async deliver(text, pushTitle, pushText) {
    let any = false;
    for (const s of this.sinks()) { try { if (await s.send(text)) any = true; } catch { /* one broken channel must not stop the others */ } }
    if (this.push) { try { if (await this.push.send(pushTitle, pushText)) any = true; } catch { /* same */ } }
    return any;
  }

  async morning() {
    const life = this.engine.life, n = await life.commitments.nudges(1);
    const late = n.overdue.length, today = n.today.length;
    return this.deliver(`Good morning.\n\n${await life.brief()}`, 'Jini: your day is ready', `${late ? late + ' late promise' + (late > 1 ? 's' : '') + ', ' : ''}${today} due today. Open Jini to see your plan.`);
  }

  // Short and only when it matters: promises due today or late, habits not ticked, cards waiting.
  async evening() {
    const life = this.engine.life, n = await life.commitments.nudges(0);
    const habits = (await life.habits.status()).filter((h) => !h.doneToday);
    const cards = (await life.study.due({ limit: 50 })).length;
    const lines = [];
    if (n.overdue.length || n.today.length) lines.push(`Promises still open: ${[...n.overdue, ...n.today].map((c) => `${c.who || 'someone'} (${c.text})`).join('; ')}`);
    if (habits.length) lines.push(`Habits not ticked: ${habits.map((h) => h.name + (h.current ? ` (streak ${h.current})` : '')).join(', ')}`);
    if (cards) lines.push(`${cards} study card${cards > 1 ? 's' : ''} waiting.`);
    if (!lines.length) return false;
    return this.deliver(`Evening check:\n${lines.map((l) => '- ' + l).join('\n')}`, 'Jini: evening check', `${lines.length} thing${lines.length > 1 ? 's' : ''} still open today.`);
  }
}
