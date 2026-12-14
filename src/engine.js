// Assembles every part of Jini into one working engine. The phone app and Jini Core both use this,
// so they behave identically: same rules, same approval gate, same Log, same limits.

import { Collection } from './store.js';
import { Journal } from './journal.js';
import { Gate, MODES } from './gate.js';
import { RuleSet } from './rules.js';
import { buildTools } from './tools.js';
import { handsTools } from './files.js';
import { Agent } from './agent.js';
import { createModel, OfflineModel } from './models.js';
import { Meter, MeteredModel } from './meter.js';
import { makeRedactor } from './redact.js';
import { Skills } from './skills.js';
import { Scheduler } from './scheduler.js';
import { Missions } from './missions.js';
import { McpClient, mcpTools } from './mcp.js';
import { uid } from './util.js';

export const DEFAULT_SETTINGS = {
  provider: 'offline', baseUrl: '', model: '', mode: 'ask', allow: [], rules: [],
  priceIn: 0, priceOut: 0, dailyCost: 0, dailyTokens: 0,
  search: { provider: 'wikipedia', url: '' },
  mcp: [], // [{ id, name, url, risk }]  (tokens live in secret:mcp:<id>)
};

export async function createEngine({ store, fetchImpl, askOwner, now = () => new Date(), settings = {}, onEvent = () => {} }) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const c = (n) => new Collection(store, n, () => uid(n[0]));
  const memory = c('memory'), notes = c('notes'), tasks = c('tasks');
  const secrets = async () => Promise.all((await store.keys('secret:')).map((k) => store.get(k)));
  const redact = makeRedactor(await secrets());
  const journal = new Journal(store, { redact });
  const meter = new Meter(store, now);

  const countToday = async (name) => {
    const day = now().toDateString();
    await journal.load();
    return journal.entries.filter((e) => e.kind === 'tool.result' && e.data.name === name && new Date(e.ts).toDateString() === day).length;
  };
  const rules = new RuleSet(s.rules);
  const gate = new Gate({ mode: s.mode, allow: s.allow, askOwner, rules, countToday, now });
  const toolbox = buildTools({
    memory, notes, tasks, fetchImpl, now, store,
    extra: handsTools({ store, fetchImpl, searchConfig: () => engine.settings.search }),
  });
  const agent = new Agent({ model: new OfflineModel(), toolbox, gate, journal, memory, now, onEvent, redact });
  const skills = new Skills(store);
  const scheduler = new Scheduler(store);
  const missions = new Missions({ store, agent, now, onEvent });

  const engine = {
    settings: s, store, memory, notes, tasks, journal, meter, gate, rules, toolbox, agent, skills, scheduler, missions, redact, mcpErrors: {},

    async setModel() {
      const apiKey = (await store.get('secret:apikey')) || '';
      const inner = createModel({ provider: engine.settings.provider, baseUrl: engine.settings.baseUrl, model: engine.settings.model, apiKey }, fetchImpl);
      agent.setModel(inner instanceof OfflineModel ? inner : new MeteredModel(inner, meter, engine.settings));
    },

    // Apply changed settings without a restart.
    // All or nothing: a bad value changes nothing (a rejected rule must never wipe your other rules).
    async applySettings(patch) {
      if ('mode' in patch && !MODES[patch.mode]) throw new Error(`Unknown approval mode "${patch.mode}".`);
      const checked = 'rules' in patch ? new RuleSet(patch.rules) : null; // throws on a bad rule
      const before = { ...engine.settings };
      try {
        Object.assign(engine.settings, patch);
        if (checked) rules.rules = checked.rules;
        if ('mode' in patch) gate.setMode(patch.mode);
        await engine.setModel();
      } catch (e) {
        Object.assign(engine.settings, before);
        throw e;
      }
      return engine.settings;
    },

    // What gets saved: settings plus the gate's "always allow" list and current rules. Never keys.
    exportSettings() {
      return { ...engine.settings, mode: gate.mode, allow: gate.allowedTools(), rules: rules.toJSON() };
    },

    // Connect (or reconnect) every MCP server the owner added.
    async connectMcp() {
      for (const srv of engine.settings.mcp) {
        toolbox.removeSource(`mcp:${srv.name}`);
        try {
          const token = (await store.get(`secret:mcp:${srv.id}`)) || '';
          const client = new McpClient({ url: srv.url, token, fetchImpl });
          const tools = mcpTools(client, srv.name, await client.listTools(), srv.risk || 'external');
          toolbox.add(tools);
          delete engine.mcpErrors[srv.id];
        } catch (e) {
          engine.mcpErrors[srv.id] = String(e.message || e);
        }
      }
    },
  };
  await engine.setModel();
  await missions.recover();
  return engine;
}
