// Skills are named routines: a short list of tool calls Jini runs through the same
// approval gate and journal as everything else. No code is stored, only tool names and arguments.

export const BUILT_IN_SKILLS = [
  {
    name: 'morning-brief',
    description: 'The time, then your open tasks.',
    steps: [{ tool: 'time_now' }, { tool: 'task_list', args: { status: 'open' } }],
  },
  {
    name: 'my-day',
    description: 'Your whole day: plan, late promises, habits, study cards, budget, money owed to you.',
    steps: [{ tool: 'life_brief' }],
  },
  {
    name: 'memory-digest',
    description: 'Your ten most recent memories.',
    steps: [{ tool: 'recall', args: { query: '', limit: 10 } }],
  },
  {
    name: 'wrap-up',
    description: 'Tasks you finished and tasks still open.',
    steps: [
      { tool: 'task_list', args: { status: 'done' } },
      { tool: 'task_list', args: { status: 'open' } },
    ],
  },
];

export class Skills {
  constructor(store) {
    this.store = store;
  }

  async all() {
    const keys = await this.store.keys('skill:');
    const custom = (await Promise.all(keys.map((k) => this.store.get(k)))).filter(Boolean);
    const names = new Set(custom.map((s) => s.name));
    return [...BUILT_IN_SKILLS.filter((s) => !names.has(s.name)), ...custom];
  }

  async find(name) {
    const clean = String(name).replace(/^\//, '').toLowerCase();
    return (await this.all()).find((s) => s.name === clean);
  }

  async save(skill) {
    if (!/^[a-z0-9-]{2,40}$/.test(skill.name)) throw new Error('Skill names use a-z, 0-9 and dashes.');
    if (!Array.isArray(skill.steps) || !skill.steps.length) throw new Error('A skill needs at least one step.');
    await this.store.set(`skill:${skill.name}`, skill);
  }

  async remove(name) {
    await this.store.delete(`skill:${name}`);
  }
}

// Runs every step through agent.callTool so gate + journal always apply.
export async function runSkill(skill, agent) {
  const results = [];
  for (const step of skill.steps) {
    const r = await agent.callTool(step.tool, step.args || {}, { source: `skill:${skill.name}` });
    results.push({ tool: step.tool, ...r });
    if (r.denied) break;
  }
  return results;
}
