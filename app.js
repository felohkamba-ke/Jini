// Jini app: wires the engine (src/) to the screen. No framework, no build step.
import { MemoryStore, Collection } from './src/store.js';
import { IdbStore } from './src/idb-store.js';
import { Journal } from './src/journal.js';
import { Gate, MODES } from './src/gate.js';
import { buildTools } from './src/tools.js';
import { Agent } from './src/agent.js';
import { createModel, PROVIDERS, OFFLINE_HELP, OfflineModel } from './src/models.js';
import { Skills, runSkill } from './src/skills.js';
import { Scheduler, dueRoutines } from './src/scheduler.js';
import { exportVault, importVault } from './src/vault.js';
import { formatResult } from './src/format.js';
import { uid } from './src/util.js';

// ---------- small helpers ----------
const $ = (s, el = document) => el.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
const when = (iso) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const RISK_TEXT = {
  read: 'Looks at your data',
  write: 'Changes your data. You can undo it from the Log.',
  external: 'Sends something off this device',
};

// ---------- start up ----------
let store, storageNote = '';
try {
  store = new IdbStore();
  await store.get('settings');
} catch {
  store = new MemoryStore();
  storageNote = 'This browser would not let Jini save data, so everything is lost when you close the page.';
}
const memory = new Collection(store, 'memory', () => uid('m'));
const notes = new Collection(store, 'notes', () => uid('n'));
const tasks = new Collection(store, 'tasks', () => uid('t'));
const journal = new Journal(store);
const skills = new Skills(store);
const scheduler = new Scheduler(store);
const settings = { provider: 'offline', baseUrl: '', model: '', mode: 'ask', allow: [], ...(await store.get('settings')) };

const gate = new Gate({ mode: settings.mode, allow: settings.allow, askOwner });
const toolbox = buildTools({ memory, notes, tasks, fetchImpl: (...a) => fetch(...a) });
const agent = new Agent({ model: new OfflineModel(), toolbox, gate, journal, memory });
const saveSettings = () => store.set('settings', { ...settings, allow: gate.allowedTools(), mode: gate.mode });

async function applyModel() {
  const apiKey = (await store.get('secret:apikey')) || '';
  agent.setModel(createModel({ ...settings, apiKey }));
}
try { await applyModel(); } catch { agent.setModel(createModel({ provider: 'offline' })); }

// ---------- approval work order ----------
function askOwner({ tool, args }) {
  const dlg = $('#approve');
  $('#ap-risk').textContent = RISK_TEXT[tool.risk];
  $('#ap-risk').className = 'order-risk ' + tool.risk;
  $('#ap-title').textContent = tool.name.replace(/_/g, ' ');
  $('#ap-why').textContent = tool.description;
  const dl = $('#ap-args');
  dl.replaceChildren();
  for (const [k, v] of Object.entries(args || {})) dl.append(h('dt', {}, k), h('dd', {}, typeof v === 'string' ? v : JSON.stringify(v)));
  $('#ap-always').hidden = tool.risk === 'external';
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'once' || dlg.returnValue === 'always' ? dlg.returnValue : 'deny'), { once: true });
    dlg.returnValue = 'deny';
    dlg.showModal();
  });
}

// ---------- screens ----------
const main = $('#main');
let tab = 'talk';
const thread = []; // what is on screen in Talk
const history = []; // plain text turns sent to the model
let busy = false;

function show(next) {
  tab = next;
  for (const b of document.querySelectorAll('#tabs button')) {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  ({ talk: viewTalk, log: viewLog, things: viewThings, skills: viewSkills, settings: viewSettings })[tab]();
}
$('#tabs').addEventListener('click', (e) => e.target.dataset.tab && show(e.target.dataset.tab));

function jobCard({ seq, name, risk, args, state, undoable, onUndo }) {
  const stampText = { go: 'Done', no: 'Denied', undone: 'Undone', wait: 'Waiting for you' }[state] || state;
  return h('div', { class: `job ${risk || ''}` },
    h('div', { class: 'body' },
      h('div', { class: 'head' }, h('span', {}, seq != null ? `Action ${seq}` : 'Action'), h('span', { class: `stamp ${state === 'go' ? 'go' : state === 'no' ? 'no' : 'undone'}` }, stampText)),
      h('div', { class: 'what' }, name.replace(/_/g, ' '), args && Object.keys(args).length ? ': ' + Object.values(args).map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(', ') : ''),
      undoable ? h('div', { class: 'row' }, h('button', { class: 'btn small quiet', type: 'button', onclick: onUndo }, 'Undo')) : null));
}

function viewTalk() {
  main.replaceChildren();
  if (storageNote) main.append(h('p', { class: 'note' }, storageNote));
  const box = h('div', { class: 'thread', 'aria-live': 'polite' });
  if (!thread.length) {
    box.append(h('div', { class: 'said' }, settings.provider === 'offline'
      ? OFFLINE_HELP
      : 'Hi. Ask me anything, or tell me to remember, note or plan something. I ask before I change anything.'));
  }
  for (const t of thread) box.append(t.el);
  const input = h('input', { id: 'msg', type: 'text', placeholder: 'Type here', autocomplete: 'off', 'aria-label': 'Message' });
  const send = h('button', { class: 'btn', type: 'submit' }, 'Send');
  const form = h('form', { class: 'composer', onsubmit: async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || busy) return;
    input.value = '';
    await converse(text, box, send);
  } }, input, send);
  main.append(box, form);
  if (tab === 'talk') scrollTo(0, document.body.scrollHeight), main.scrollTo(0, main.scrollHeight);
}

function push(box, el, cls) {
  const bubble = el instanceof Node ? el : h('div', { class: `said ${cls || ''}`.trim() }, el);
  thread.push({ el: bubble });
  box.append(bubble);
  main.scrollTo(0, main.scrollHeight);
  return bubble;
}

async function converse(text, box, sendBtn) {
  busy = true; sendBtn.disabled = true;
  push(box, text, 'me');
  const live = new Map();
  agent.onEvent = (ev) => {
    if (ev.type === 'proposed') {
      const card = jobCard({ seq: ev.seq, name: ev.name, risk: ev.risk, args: ev.args, state: 'wait' });
      live.set(ev.seq, { card, ev });
      push(box, card);
    } else if (ev.type === 'denied') {
      const l = [...live.values()].find((x) => x.ev.seq === ev.seq);
      if (l) l.card.replaceWith(l.card = jobCard({ ...l.ev, state: 'no' }));
    } else if (ev.type === 'result') {
      const l = [...live.values()].reverse().find((x) => x.ev.name === ev.name && !x.done);
      if (l) {
        l.done = true;
        const next = jobCard({ ...l.ev, seq: ev.seq, state: 'go', undoable: ev.undoable, onUndo: () => undoSeq(ev.seq, () => l.card.replaceWith(l.card = jobCard({ ...l.ev, seq: ev.seq, state: 'undone' }))) });
        l.card.replaceWith(next); l.card = next;
      }
    }
  };
  try {
    if (text.startsWith('/') && /^\/[a-z0-9-]+$/i.test(text.split(/\s/)[0])) {
      const skill = await skills.find(text.split(/\s/)[0]);
      if (skill) {
        const out = await runSkill(skill, agent);
        push(box, out.map((r) => (r.ok ? formatResult(r.tool, r.data) : r.denied ? `Not allowed: ${r.tool}` : `Problem: ${r.data?.error}`)).join('\n\n'), '');
        return;
      }
    }
    const res = await agent.run(text, { history: history.slice(-16) });
    history.push({ role: 'user', content: text }, { role: 'assistant', content: res.text });
    push(box, res.text, res.error ? 'err' : '');
  } catch (e) {
    push(box, String(e.message || e), 'err');
  } finally {
    busy = false; sendBtn.disabled = false;
    agent.onEvent = () => {};
  }
}

async function undoSeq(seq, done) {
  try { await agent.undo(seq); done?.(); } catch (e) { alert(e.message); }
  if (tab === 'log') viewLog();
}

// ---------- Log ----------
const KIND_TEXT = {
  'user.msg': 'You said', 'assistant.msg': 'Jini answered', 'tool.proposed': 'Jini proposed', 'tool.decision': 'Decision',
  'tool.result': 'Done', 'tool.error': 'Failed', 'tool.rejected': 'Rejected', 'tool.undo': 'Undone', 'model.error': 'Model problem',
  'context.used': 'Memories used', 'owner.edit': 'You edited',
};
function summary(e) {
  const d = e.data;
  switch (e.kind) {
    case 'user.msg': case 'assistant.msg': return d.text;
    case 'tool.proposed': return `${d.name} ${JSON.stringify(d.args)} (${RISK_TEXT[d.risk]?.toLowerCase()}) from ${d.source}`;
    case 'tool.decision': return `${d.name}: ${d.allowed ? 'allowed' : 'denied'} (${d.how})`;
    case 'tool.result': return `${d.name} ${d.undo ? 'finished, can be undone' : 'finished'}`;
    case 'tool.error': case 'model.error': return d.message;
    case 'tool.rejected': return `${d.name}: ${d.reason}`;
    case 'tool.undo': return `${d.name} was undone`;
    case 'context.used': return `Used memories ${d.memoryIds.join(', ')}`;
    default: return JSON.stringify(d);
  }
}
async function viewLog() {
  const entries = (await journal.tail(80)).reverse();
  const undone = new Set((await journal.find((e) => e.kind === 'tool.undo')).map((e) => e.data.ref));
  main.replaceChildren(
    h('h2', {}, 'Log'),
    h('p', { class: 'muted' }, 'Everything Jini proposed, what you decided, and what happened. Each line is chained to the one before, so a change to history shows up.'),
    ...(entries.length ? entries.map((e) => {
      const risk = e.kind === 'tool.proposed' ? e.data.risk : '';
      return h('div', { class: `job ${risk}` }, h('div', { class: 'body' },
        h('div', { class: 'head' }, h('span', {}, KIND_TEXT[e.kind] || e.kind), h('span', {}, `#${e.seq} ${when(e.ts)}`)),
        h('div', { class: 'what' }, summary(e)),
        e.kind === 'tool.result' && e.data.undo ? h('div', { class: 'row' },
          undone.has(e.seq) ? h('span', { class: 'stamp undone' }, 'Undone') : h('button', { class: 'btn small quiet', type: 'button', onclick: () => undoSeq(e.seq) }, 'Undo')) : null));
    }) : [h('p', {}, 'Nothing here yet. Talk to Jini and every action will appear.')]));
}

$('#seal').addEventListener('click', async () => {
  const r = await journal.verify();
  const el = $('#seal');
  el.className = 'seal ' + (r.ok ? 'ok' : 'bad');
  el.textContent = r.ok ? `Log intact (${r.count})` : `Log changed at #${r.at}`;
  el.title = r.ok ? '' : r.reason;
});

// ---------- Things ----------
let thingsTab = 'tasks';
async function viewThings() {
  const sources = { tasks, notes, memory };
  const items = await sources[thingsTab].all();
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Kind' }, ...[['tasks', 'Tasks'], ['notes', 'Notes'], ['memory', 'Memory']].map(([k, label]) =>
    h('button', { type: 'button', 'aria-pressed': String(thingsTab === k), onclick: () => { thingsTab = k; viewThings(); } }, label)));
  const input = h('input', { type: 'text', placeholder: { tasks: 'New task', notes: 'New note', memory: 'Something to remember' }[thingsTab], 'aria-label': 'Add' });
  const add = h('form', { class: 'inline', onsubmit: async (e) => {
    e.preventDefault();
    const v = input.value.trim();
    if (!v) return;
    const rec = await sources[thingsTab].add(thingsTab === 'tasks' ? { title: v, status: 'open' } : thingsTab === 'notes' ? { title: v.slice(0, 48), body: v } : { text: v });
    await journal.append('owner.edit', { action: 'add', collection: thingsTab, id: rec.id }, 'owner');
    viewThings();
  } }, input, h('button', { class: 'btn', type: 'submit' }, 'Add'));
  const label = (x) => (thingsTab === 'tasks' ? x.title : thingsTab === 'notes' ? `${x.title}${x.body && x.body !== x.title ? ' - ' + x.body : ''}` : `[${x.id}] ${x.text}`);
  main.replaceChildren(h('h2', {}, 'Things'), seg, add, h('ul', { class: 'list' },
    ...(items.length ? items.map((x) => h('li', {}, h('span', { class: 't' + (x.status === 'done' ? ' done' : '') }, label(x)),
      h('span', { class: 'row' },
        thingsTab === 'tasks' ? h('button', { class: 'btn small quiet', type: 'button', onclick: async () => { await tasks.update(x.id, { status: x.status === 'done' ? 'open' : 'done' }); await journal.append('owner.edit', { action: 'toggle', collection: 'tasks', id: x.id }, 'owner'); viewThings(); } }, x.status === 'done' ? 'Reopen' : 'Done') : null,
        h('button', { class: 'btn small danger', type: 'button', onclick: async () => { await sources[thingsTab].remove(x.id); await journal.append('owner.edit', { action: 'delete', collection: thingsTab, id: x.id }, 'owner'); viewThings(); } }, 'Delete')))) : [h('li', {}, h('span', { class: 'muted' }, 'Empty. Add one above, or ask Jini in Talk.'))])));
}

// ---------- Skills and routines ----------
async function viewSkills() {
  const all = await skills.all();
  const routines = await scheduler.all();
  const sel = h('select', { id: 'r-skill', 'aria-label': 'Skill' }, ...all.map((s) => h('option', { value: s.name }, s.name)));
  const kind = h('select', { id: 'r-kind', 'aria-label': 'How often' }, h('option', { value: 'every' }, 'Every N minutes'), h('option', { value: 'at' }, 'Daily at a time'));
  const val = h('input', { id: 'r-val', type: 'text', value: '60', 'aria-label': 'Minutes, or time like 07:30' });
  kind.addEventListener('change', () => { val.value = kind.value === 'at' ? '07:30' : '60'; });
  main.replaceChildren(
    h('h2', {}, 'Skills'),
    h('p', { class: 'muted' }, 'A skill is a short list of actions. It uses the same approval and Log as everything else. Type its name in Talk, like /morning-brief.'),
    ...all.map((s) => h('div', { class: 'card' }, h('strong', {}, '/' + s.name), h('p', { class: 'muted' }, s.description || ''),
      h('p', { class: 'muted' }, 'Steps: ' + s.steps.map((x) => x.tool).join(', ')),
      h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: () => { show('talk'); const i = $('#msg'); i.value = '/' + s.name; i.form.requestSubmit(); } }, 'Run'),
        s.builtIn === false || !['morning-brief', 'memory-digest', 'wrap-up'].includes(s.name) ? h('button', { class: 'btn small danger', type: 'button', onclick: async () => { await skills.remove(s.name); viewSkills(); } }, 'Delete') : null))),
    h('h2', {}, 'Routines'),
    h('p', { class: 'note' }, 'Routines only run while Jini is open on your screen. A web page cannot work in the background.'),
    ...routines.map((r) => h('div', { class: 'card' }, h('strong', {}, '/' + r.skill), ' ', r.everyMinutes ? `every ${r.everyMinutes} min` : `daily at ${r.at}`, r.lastRun ? h('p', { class: 'muted' }, 'Last ran ' + when(r.lastRun)) : null,
      h('div', { class: 'row' }, h('button', { class: 'btn small danger', type: 'button', onclick: async () => { await scheduler.remove(r.id); viewSkills(); } }, 'Remove')))),
    h('form', { class: 'form card', onsubmit: async (e) => {
      e.preventDefault();
      const routine = { id: uid('r'), skill: sel.value, ...(kind.value === 'every' ? { everyMinutes: Math.max(1, Number(val.value) || 60) } : { at: val.value.trim() }) };
      try { await scheduler.save(routine); viewSkills(); } catch (err) { alert(err.message); }
    } }, h('label', {}, 'Run this skill', sel), h('label', {}, 'How often', kind), h('label', {}, 'Minutes, or time (07:30)', val), h('button', { class: 'btn', type: 'submit' }, 'Add routine')));
}

let ticking = false;
setInterval(async () => {
  if (ticking || busy || $('#approve').open) return;
  ticking = true;
  try {
    for (const r of dueRoutines(await scheduler.all())) {
      const skill = await skills.find(r.skill);
      await scheduler.markRun(r.id);
      if (skill) { await journal.append('routine.run', { routine: r.id, skill: skill.name }, 'policy'); await runSkill(skill, agent); }
    }
  } finally { ticking = false; }
}, 30_000);

// ---------- Settings ----------
async function viewSettings() {
  const hasKey = !!(await store.get('secret:apikey'));
  const provider = h('select', { id: 's-provider' }, ...Object.entries(PROVIDERS).map(([k, v]) => h('option', { value: k, selected: k === settings.provider }, v.label)));
  const base = h('input', { id: 's-base', type: 'text', value: settings.baseUrl, placeholder: PROVIDERS[settings.provider]?.baseUrl || 'https://...', autocapitalize: 'off' });
  const model = h('input', { id: 's-model', type: 'text', value: settings.model, placeholder: 'for example llama3.1 or gpt-4o-mini', autocapitalize: 'off' });
  const key = h('input', { id: 's-key', type: 'password', placeholder: hasKey ? 'Saved on this device. Type to replace.' : 'Paste your key', autocomplete: 'off' });
  const mode = h('select', { id: 's-mode' }, ...Object.entries(MODES).map(([k, v]) => h('option', { value: k, selected: k === gate.mode }, v)));
  provider.addEventListener('change', () => { base.placeholder = PROVIDERS[provider.value]?.baseUrl || 'https://...'; });
  const msg = h('p', { class: 'muted', role: 'status' });
  const say = (t) => { msg.textContent = t; };

  const pass = h('input', { type: 'password', placeholder: 'At least 8 characters', autocomplete: 'off', 'aria-label': 'Vault passphrase' });
  const file = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Vault file' });

  main.replaceChildren(
    h('h2', {}, 'The AI'),
    h('form', { class: 'form', onsubmit: async (e) => {
      e.preventDefault();
      Object.assign(settings, { provider: provider.value, baseUrl: base.value.trim(), model: model.value.trim() });
      if (key.value.trim()) await store.set('secret:apikey', key.value.trim());
      try { await applyModel(); await saveSettings(); say('Saved. Your key stays on this device and is never in a vault file unless you choose.'); key.value = ''; } catch (err) { say(err.message); }
    } },
      h('label', {}, 'Provider', provider), h('label', {}, 'Address (only if different)', base), h('label', {}, 'Model name', model), h('label', {}, 'API key', key),
      h('button', { class: 'btn', type: 'submit' }, 'Save')),
    h('p', { class: 'muted' }, 'Your messages go to the provider you pick. With Offline selected, nothing leaves this device. A web page can only reach Ollama or LM Studio on this same device (localhost) or over https.'),
    h('h2', {}, 'When Jini asks first'),
    h('label', {}, 'Approval mode', mode),
    h('p', { class: 'muted' }, 'Anything that sends data off this device always asks, in every mode.'),
    ...gate.allowedTools().map((t) => h('div', { class: 'row' }, h('span', {}, `Always allowed: ${t}`), h('button', { class: 'btn small quiet', type: 'button', onclick: async () => { gate.allow.delete(t); await saveSettings(); viewSettings(); } }, 'Revoke'))),
    h('h2', {}, 'Your data'),
    h('p', { class: 'muted' }, 'A vault is one encrypted file with your memories, notes, tasks, skills and Log. Keep it somewhere safe. Only the passphrase opens it.'),
    h('div', { class: 'form' }, h('label', {}, 'Passphrase', pass),
      h('button', { class: 'btn', type: 'button', onclick: async () => {
        try {
          const v = await exportVault(store, pass.value);
          const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(v)], { type: 'application/json' })), download: `jini-vault-${new Date().toISOString().slice(0, 10)}.json` });
          document.body.append(a); a.click(); a.remove();
          say('Vault saved to your downloads. Your API key is not in it.');
        } catch (e) { say(e.message); }
      } }, 'Save a vault file'),
      h('label', {}, 'Restore from a vault file', file),
      h('button', { class: 'btn quiet', type: 'button', onclick: async () => {
        try {
          if (!file.files[0]) throw new Error('Choose a vault file first.');
          if (!confirm('Restoring replaces what is on this device. Continue?')) return;
          const r = await importVault(store, JSON.parse(await file.files[0].text()), pass.value);
          journal.reset();
          say(`Restored ${r.restoredKeys} items. Reloading.`);
          setTimeout(() => location.reload(), 600);
        } catch (e) { say(e.message); }
      } }, 'Restore')),
    msg,
    h('h2', {}, 'About'),
    h('p', { class: 'muted' }, 'Jini is open source (MIT). Your data lives in this browser. No account, no tracking.'));
  mode.addEventListener('change', async () => { gate.setMode(mode.value); await saveSettings(); say('Approval mode saved.'); });
}

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
show('talk');
