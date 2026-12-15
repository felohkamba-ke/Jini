// Jini checks its own health and says what is wrong in plain words.
// Every check is read-only. A check may name a safe "fix" that heal.js knows how to do.

import { RuleSet } from '../rules.js';
import { makeRedactor } from '../redact.js';

const check = (id, label, status, detail, fix) => ({ id, label, status, detail, ...(fix ? { fix } : {}) });

export async function checkHealth(engine, { now = () => new Date() } = {}) {
  const checks = [];
  const run = async (id, label, fn) => {
    try { checks.push(await fn()); } catch (e) { checks.push(check(id, label, 'fail', `The check itself failed: ${String(e.message || e)}`)); }
  };

  await run('log', 'The Log is intact', async () => {
    const v = await engine.journal.verify();
    return v.ok ? check('log', 'The Log is intact', 'ok', `${v.count} entries, chain unbroken.`)
      : check('log', 'The Log is intact', 'fail', `Broken at entry ${v.at}: ${v.reason}. Jini will not repair it; export and inspect it.`);
  });

  await run('store', 'Storage reads and writes', async () => {
    await engine.store.set('care:probe', { t: 1 });
    const back = await engine.store.get('care:probe');
    await engine.store.delete('care:probe');
    return back?.t === 1 ? check('store', 'Storage reads and writes', 'ok', 'Round trip worked.') : check('store', 'Storage reads and writes', 'fail', 'Wrote a value but could not read it back.');
  });

  await run('exports', 'Saved settings hold no secrets', async () => {
    const json = JSON.stringify(engine.exportSettings());
    const leaked = json.includes('secret:') || makeRedactor().text(json) !== json;
    return leaked ? check('exports', 'Saved settings hold no secrets', 'fail', 'Settings export contains something that looks like a key.')
      : check('exports', 'Saved settings hold no secrets', 'ok', 'Clean.');
  });

  await run('allow-external', 'No external action is "always allowed"', async () => {
    const bad = engine.gate.allowedTools().filter((n) => engine.toolbox.get(n)?.risk === 'external');
    return bad.length ? check('allow-external', 'No external action is "always allowed"', 'fail', `These can send data out without asking: ${bad.join(', ')}.`, 'drop-external-always')
      : check('allow-external', 'No external action is "always allowed"', 'ok', 'Good.');
  });

  await run('rules', 'Your rules are valid', async () => {
    new RuleSet(engine.rules.toJSON());
    return check('rules', 'Your rules are valid', 'ok', `${engine.rules.toJSON().length} rules.`);
  });

  await run('mode', 'Approval mode matches your protection', async () => {
    const n = engine.rules.toJSON().length;
    return engine.gate.mode === 'trusted' && n === 0
      ? check('mode', 'Approval mode matches your protection', 'warn', 'Trusted mode with no rules at all. Add a rule or use Ask mode.', 'mode-to-ask')
      : check('mode', 'Approval mode matches your protection', 'ok', `Mode: ${engine.gate.mode}.`);
  });

  await run('missions', 'No mission is stuck', async () => {
    const stuck = (await engine.missions.list()).filter((m) => m.status === 'running' && now() - new Date(m.updated || m.created || 0) > 6 * 3600e3);
    return stuck.length ? check('missions', 'No mission is stuck', 'warn', `${stuck.length} mission(s) say "running" for over 6 hours.`, 'pause-stuck-missions')
      : check('missions', 'No mission is stuck', 'ok', 'Fine.');
  });

  await run('expired', 'No expired memories piling up', async () => {
    const old = (await engine.memory.all()).filter((m) => m.expires && new Date(m.expires) <= now());
    return old.length ? check('expired', 'No expired memories piling up', 'warn', `${old.length} expired memories still stored.`, 'purge-expired-memory')
      : check('expired', 'No expired memories piling up', 'ok', 'Fine.');
  });

  await run('model', 'The AI is set up', async () => {
    const s = engine.settings;
    if (s.provider === 'offline') return check('model', 'The AI is set up', 'warn', 'Using the built-in offline helper. Connect an AI in Settings for the full Jini.');
    const key = await engine.store.get('secret:apikey');
    return key || /localhost|127\.0\.0\.1/.test(s.baseUrl || '') ? check('model', 'The AI is set up', 'ok', `${s.provider} ${s.model || ''}`.trim())
      : check('model', 'The AI is set up', 'fail', 'An AI provider is chosen but no key is saved.');
  });

  await run('spend', 'A spending limit exists', async () => {
    const s = engine.settings;
    return s.provider !== 'offline' && !s.dailyCost && !s.dailyTokens
      ? check('spend', 'A spending limit exists', 'warn', 'No daily limit is set. A bug could run up a bill.')
      : check('spend', 'A spending limit exists', 'ok', 'Fine.');
  });

  await run('size', 'Storage is not bloated', async () => {
    const n = (await engine.store.keys('')).length;
    return n > 5000 ? check('size', 'Storage is not bloated', 'warn', `${n} stored items. Consider exporting and cleaning up.`) : check('size', 'Storage is not bloated', 'ok', `${n} items.`);
  });

  await run('lock', 'Jini is not locked', async () =>
    engine.locked ? check('lock', 'Jini is not locked', 'warn', `Locked: ${engine.locked.reason}`) : check('lock', 'Jini is not locked', 'ok', 'Unlocked.'));

  await run('trust', 'No tool has broken a rule', async () => {
    const bad = (await engine.trust.all()).filter((t) => t.violations);
    return bad.length ? check('trust', 'No tool has broken a rule', 'warn', `Violations: ${bad.map((t) => t.name).join(', ')}.`) : check('trust', 'No tool has broken a rule', 'ok', 'Clean.');
  });

  const fails = checks.filter((c) => c.status === 'fail').length;
  const warns = checks.filter((c) => c.status === 'warn').length;
  const score = Math.max(0, 100 - fails * 25 - warns * 8);
  return { ok: fails === 0, score, checks, summary: fails ? `${fails} problem(s) need you.` : warns ? `${warns} thing(s) could be better.` : 'Everything looks healthy.' };
}
