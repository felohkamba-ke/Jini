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
import { analyzeRisk } from './risk.js';
import { TrustLedger } from './trust.js';
import { DataLedger } from './ledger.js';
import { Quarantine } from './quarantine.js';
import { scan as guardianScan } from './guardian.js';
import { Facts } from './facts.js';
import { Entities } from './entities.js';
import { CoreMemory } from './coremem.js';
import { memoryV2Tools, applyMemoryUndo } from './memory-tools.js';
import { createLife } from './life/tools.js';
import { playbookFor } from './playbooks.js';
import { packTools } from './packs/index.js';
import { buildContext, universalSearch } from './context.js';
import { Lessons, lessonTools, detectCorrection } from './care/lessons.js';
import { checkHealth } from './care/health.js';
import { heal, undoHeal } from './care/heal.js';
import { selfTest } from './care/selftest.js';
import { analyseLog } from './care/improve.js';

export const DEFAULT_SETTINGS = {
  provider: 'offline', baseUrl: '', model: '', mode: 'ask', allow: [], rules: [],
  priceIn: 0, priceOut: 0, dailyCost: 0, dailyTokens: 0,
  search: { provider: 'wikipedia', url: '' },
  mcp: [], // [{ id, name, url, risk }]  (tokens live in secret:mcp:<id>)
  tzOffsetMin: null, // minutes from UTC for "today" and "tomorrow"; null means this device's own clock
  updateUrl: '', updateKey: '', // where new versions are announced, and the signing key to trust (optional)
};

export async function createEngine({ store, fetchImpl: rawFetch, askOwner, now = () => new Date(), settings = {}, onEvent = () => {} }) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const ledger = new DataLedger(store, now);
  const fetchImpl = rawFetch ? ledger.wrapFetch(rawFetch) : rawFetch;
  const trust = new TrustLedger(store, now);
  const quarantine = new Quarantine({ store, now });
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
  const knownHosts = { set: new Set(), at: 0 };
  const analyse = async (tool, args) => {
    if (now().getTime() - knownHosts.at > 30000) { knownHosts.set = await ledger.knownHosts(); knownHosts.at = now().getTime(); }
    return analyzeRisk(tool, args, { knownHosts: knownHosts.set, untrustedRecently: quarantine.recentlyUntrusted() });
  };
  const gate = new Gate({ mode: s.mode, allow: s.allow, askOwner, rules, countToday, now, analyse });
  const savedLock = await store.get('safety:locked');
  if (savedLock) gate.locked = savedLock;
  const facts = new Facts(store, now), entities = new Entities(store), coremem = new CoreMemory(store), lessons = new Lessons(store, now);
  const lifeKit = createLife({ store, tasks, now, tz: () => (Number.isFinite(s.tzOffsetMin) ? s.tzOffsetMin : -now().getTimezoneOffset()) });
  const packKit = packTools({ store, now });
  const toolbox = buildTools({
    memory, notes, tasks, fetchImpl, now, store,
    extra: [
      ...handsTools({ store, fetchImpl, searchConfig: () => engine.settings.search }),
      ...memoryV2Tools({ facts, entities, coremem, memory, notes, tasks, store, journal, now }),
      ...lessonTools(lessons),
      ...lifeKit.tools,
      ...packKit.tools,
    ],
  });
  toolbox.undoHandlers.push((u) => applyMemoryUndo(u, { facts, entities, memory, coremem }));
  toolbox.undoHandlers.push(lifeKit.undo, packKit.undo);
  const agent = new Agent({ model: new OfflineModel(), toolbox, gate, journal, memory, now, onEvent, redact, observe: (name, outcome) => outcome === 'blocked' ? null : trust.record(name, outcome),
    context: async (text) => { const c = await buildContext({ query: text, coremem, facts, entities, memory, notes, tasks, lessons, now }); const pb = playbookFor(text); return pb ? { ...c, text: [c.text, pb].filter(Boolean).join('\n\n') } : c; }, correcting: detectCorrection });
  const skills = new Skills(store);
  const scheduler = new Scheduler(store);
  const missions = new Missions({ store, agent, now, onEvent });

  const engine = {
    settings: s, life: lifeKit.life, research: packKit.research, facts, entities, coremem, lessons, ledger, trust, quarantine, store, memory, notes, tasks, journal, meter, gate, rules, toolbox, agent, skills, scheduler, missions, redact, mcpErrors: {},

    async setModel() {
      const apiKey = (await store.get('secret:apikey')) || '';
      const inner = createModel({ provider: engine.settings.provider, baseUrl: engine.settings.baseUrl, model: engine.settings.model, apiKey }, fetchImpl);
      agent.setModel(inner instanceof OfflineModel ? inner : new MeteredModel(inner, meter, engine.settings));
    },

    // Send one tiny message to check the AI connection. Never throws: returns plain words.
    async testModel() {
      if (engine.settings.provider === 'offline') return { ok: true, message: 'Offline mode needs no connection. Pick a provider above to use a real AI.' };
      try {
        const apiKey = (await store.get('secret:apikey')) || '';
        const m = createModel({ provider: engine.settings.provider, baseUrl: engine.settings.baseUrl, model: engine.settings.model, apiKey }, fetchImpl);
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 25000);
        try {
          const r = await m.chat({ messages: [{ role: 'user', content: 'Reply with the single word: ok' }], tools: [], signal: ctl.signal });
          if (!String(r.content || '').trim()) return { ok: false, message: 'The AI answered with nothing. Try another model name.' };
          return { ok: true, message: 'Connected. The AI answered.' };
        } finally { clearTimeout(t); }
      } catch (e) {
        return { ok: false, message: e?.name === 'AbortError' ? 'The AI took too long (25 seconds). Check the address and your internet.' : String(e.message || e) };
      }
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

    get locked() { return gate.locked; },

    // Self-care. Every one of these is safe: checks are read-only, heals are small and undoable, suggestions are only proposals.
    care: {
      health: () => checkHealth(engine, { now }),
      heal: (opts = {}) => heal(engine, { ...opts, now }),
      undoHeal: (id) => undoHeal(engine, id),
      selfTest: () => selfTest(),
      suggestions: () => analyseLog(engine),
    },
    search: (q) => universalSearch({ store, memory, notes, tasks, facts, entities, journal }, q),

    // Kill switch. One call: strict mode, forget all "always allow", stop missions, lock every tool until the owner unlocks.
    async panic(reason = 'Owner pressed the kill switch') {
      gate.setMode('strict');
      gate.allow.clear();
      engine.settings.mode = 'strict';
      engine.settings.allow = [];
      for (const m of await missions.list()) if (['running', 'approved', 'planned', 'awaiting-approval'].includes(m.status)) { try { await missions.cancel(m.id); } catch { /* already stopped */ } }
      gate.locked = { reason, since: now().toISOString() };
      await store.set('safety:locked', gate.locked);
      await journal.append('safety.locked', { reason }, 'owner');
      return gate.locked;
    },
    async unlock() {
      gate.locked = null;
      await store.delete('safety:locked');
      await journal.append('safety.unlocked', {}, 'owner');
    },

    // Guardian scan. On an alert it locks Jini (the owner lifts it).
    async guard({ autoLock = true } = {}) {
      const r = await guardianScan({ journal, ledger, meter, now });
      if (r.level === 'alert' && autoLock && !gate.locked) await engine.panic('Guardian: ' + r.findings.filter((f) => f.level === 'alert').map((f) => f.text).join(' '));
      return r;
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
