// Jini reads its own Log and suggests ways to work better. Suggestions are only proposals, in plain words.
// Nothing here ever changes anything by itself.

import { suggestSkills } from '../learn.js';

export async function analyseLog(engine) {
  const entries = await engine.journal.find(() => true);
  const out = [];
  const count = (pred) => entries.filter(pred).length;

  const denials = {};
  for (const e of entries) if (e.kind === 'tool.decision' && !e.data.allowed && e.data.how === 'denied') denials[e.data.name] = (denials[e.data.name] || 0) + 1;
  for (const [name, n] of Object.entries(denials)) if (n >= 3) out.push({ id: `denied-${name}`, title: `You keep saying no to "${name}"`, why: `You denied it ${n} times.`, evidence: { tool: name, denials: n }, action: `Add a rule to block "${name}" so Jini stops asking.` });

  const errors = {};
  for (const e of entries) if (e.kind === 'tool.error') errors[e.data.name] = (errors[e.data.name] || 0) + 1;
  for (const [name, n] of Object.entries(errors)) if (n >= 3) out.push({ id: `errors-${name}`, title: `"${name}" often fails`, why: `It failed ${n} times.`, evidence: { tool: name, errors: n }, action: 'Check its settings or connection. If it is a connected app, reconnect it.' });

  const modelErrors = count((e) => e.kind === 'model.error');
  if (modelErrors >= 3) out.push({ id: 'model-errors', title: 'The AI connection is unreliable', why: `${modelErrors} times Jini could not reach the AI.`, evidence: { modelErrors }, action: 'Check the address and key in Settings, or choose another provider.' });

  const limitHits = count((e) => e.kind === 'assistant.msg' && e.data.limit);
  if (limitHits >= 2) out.push({ id: 'step-limit', title: 'Jini often runs out of steps', why: `It stopped early ${limitHits} times.`, evidence: { limitHits }, action: 'Break big jobs into a Mission with a plan.' });

  const used = new Set(entries.filter((e) => e.kind === 'tool.result').map((e) => e.data.name));
  const idle = engine.toolbox.list().filter((t) => !used.has(t.name) && /^(mcp:|.*__)/.test(t.name));
  if (idle.length >= 5 && entries.length > 200) out.push({ id: 'idle-tools', title: 'Many connected tools are never used', why: `${idle.length} tools have never been used.`, evidence: { count: idle.length }, action: 'Disconnect apps you do not use. Fewer tools means fewer risks.' });

  const askedAlways = entries.filter((e) => e.kind === 'tool.decision' && e.data.how === 'once').reduce((m, e) => ((m[e.data.name] = (m[e.data.name] || 0) + 1), m), {});
  for (const t of await engine.trust.suggestions(engine.toolbox, engine.gate.allowedTools())) if ((askedAlways[t.tool] || 0) >= 10) out.push({ id: `trust-${t.tool}`, title: `Stop asking about "${t.tool}"?`, why: `${t.why} You approved it each time.`, evidence: { tool: t.tool }, action: `You may choose "always allow" for ${t.tool}. Jini will not do it on its own.` });

  for (const s of suggestSkills(entries, { existing: await engine.skills.all?.() || [] })) out.push({ id: `skill-${s.steps?.map((x) => x.tool).join('-')}`, title: 'Save a repeated routine as a skill', why: `You asked for this ${s.count || 3}+ times.`, evidence: { steps: s.steps?.map((x) => x.tool) }, action: 'Save it as a skill in the Missions tab.' });

  return out;
}
