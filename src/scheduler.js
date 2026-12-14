// Routines: run a skill every N minutes, or daily at a time.
// A web app can only run these while it is open; Jini says so in Settings.
// dueRoutines is a pure function so it can be tested without a clock.

export function dueRoutines(routines, now = new Date()) {
  return routines.filter((r) => {
    if (r.enabled === false) return false;
    const last = r.lastRun ? new Date(r.lastRun) : null;
    if (r.everyMinutes) {
      return !last || now - last >= r.everyMinutes * 60_000;
    }
    if (r.at) {
      const [h, m] = r.at.split(':').map(Number);
      const slot = new Date(now);
      slot.setHours(h, m, 0, 0);
      return now >= slot && (!last || last < slot);
    }
    return false;
  });
}

export class Scheduler {
  constructor(store) {
    this.store = store;
  }

  async all() {
    const keys = await this.store.keys('routine:');
    return (await Promise.all(keys.map((k) => this.store.get(k)))).filter(Boolean);
  }

  async save(routine) {
    if (!routine.skill) throw new Error('A routine needs a skill to run.');
    if (!routine.everyMinutes && !/^\d{2}:\d{2}$/.test(routine.at || '')) {
      throw new Error('Set either every N minutes or a daily time like 07:30.');
    }
    await this.store.set(`routine:${routine.id}`, routine);
  }

  async remove(id) {
    await this.store.delete(`routine:${id}`);
  }

  async markRun(id, when = new Date()) {
    const r = await this.store.get(`routine:${id}`);
    if (r) await this.store.set(`routine:${id}`, { ...r, lastRun: when.toISOString() });
  }
}
