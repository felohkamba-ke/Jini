// Jini app: wires the engine (src/) to the screen. No framework, no build step.
import { MemoryStore } from './src/store.js';
import { IdbStore } from './src/idb-store.js';
import { createEngine } from './src/engine.js';
import { MODES } from './src/gate.js';
import { PROVIDERS, OFFLINE_HELP } from './src/models.js';
import { runSkill } from './src/skills.js';
import { dueRoutines } from './src/scheduler.js';
import { exportVault, importVault } from './src/vault.js';
import { syncRound } from './src/sync.js';
import { formatResult } from './src/format.js';
import { suggestSkills } from './src/learn.js';
import { PROFILES } from './src/profiles.js';
import { validateRule } from './src/rules.js';
import { CoreClient } from './src/core-client.js';
import { uid } from './src/util.js';
import { VERSION } from './src/version.js';
import { Updater } from './src/care/update.js';
import { checkForUpdate, downloadAndVerify } from './src/care/update.js';
import { CacheStorageCache, confirmHealthy } from './src/care/cache-store.js';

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
const field = (label, input, hint) => h('label', {}, label, input, hint ? h('span', { class: 'muted' }, hint) : null);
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

const engine = await createEngine({ store, fetchImpl: (...a) => fetch(...a), askOwner, settings: (await store.get('settings')) || {} });
const { journal, skills, scheduler, missions, memory, notes, tasks, gate, agent } = engine;
await engine.connectMcp();
const saveSettings = () => store.set('settings', engine.exportSettings());
// Safe self-update: a new version is only ever switched on by the owner, and rolled back if it fails its own checks.
const updater = new Updater({ store, cache: new CacheStorageCache(), currentVersion: VERSION, journal });
let bootNote = '';
if (typeof caches !== 'undefined') {
  try {
    // If the service worker already took us back, make the saved state say so (we are not running the version that was switched on).
    const st0 = await updater.state();
    if (st0.phase === 'pending-boot' && st0.current !== VERSION) await updater.rollback('The new version could not start.');
    const b = await updater.bootCheck({ selfTest: () => engine.care.selfTest(), health: () => engine.care.health() });
    if (b.phase === 'rolled-back') bootNote = 'The new version did not pass its own checks, so Jini went back to the one before. Nothing was lost.';
    else if (b.phase === 'healthy') bootNote = `Jini updated and passed its checks (version ${VERSION}).`;
    if (b.phase !== 'pending-boot' && b.phase !== 'rolled-back') confirmHealthy();
  } catch { /* an update check must never stop the app from starting */ }
}
const bell = () => { if ('vibrate' in navigator) navigator.vibrate?.(60); };

// ---------- approval work order ----------
function askOwner({ tool, args, reason }) {
  const dlg = $('#approve');
  $('#ap-risk').textContent = RISK_TEXT[tool.risk];
  $('#ap-risk').className = 'order-risk ' + tool.risk;
  $('#ap-title').textContent = tool.name.replace(/_/g, ' ');
  $('#ap-why').textContent = (reason ? reason + ' ' : '') + tool.description;
  const dl = $('#ap-args');
  dl.replaceChildren();
  for (const [k, v] of Object.entries(args || {})) dl.append(h('dt', {}, k), h('dd', {}, typeof v === 'string' ? v : JSON.stringify(v)));
  $('#ap-always').hidden = tool.risk === 'external' || !!reason;
  bell();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'once' || dlg.returnValue === 'always' ? dlg.returnValue : 'deny'), { once: true });
    dlg.returnValue = 'deny';
    dlg.showModal();
  });
}

// ---------- navigation ----------
const main = $('#main');
let tab = 'today';
const thread = [];
const history = [];
let busy = false;
window.__jiniBooted = false;
const views = () => ({ today: viewToday, talk: viewTalk, log: viewLog, things: viewThings, missions: viewMissions, care: viewCare, settings: viewSettings });

function show(next) {
  tab = next;
  for (const b of document.querySelectorAll('#tabs button')) {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  views()[tab]();
  main.scrollTo(0, 0);
}
$('#tabs').addEventListener('click', (e) => e.target.dataset.tab && show(e.target.dataset.tab));


// ---------- Today ----------
let cardShown = null;
const addDaysStr = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
async function lifeCall(name, args) {
  const r = await agent.callTool(name, args, { source: 'owner-ui', owner: true });
  if (r.ok === false || r.denied) alert(r.denied ? 'Okay, I did not do that.' : String(r.content || 'That did not work.').replace(/^<[^>]+>\s*|\s*<\/[^>]+>$/g, ''));
  return r;
}
function quickForm(title, fields, name, build, hint) {
  const inputs = fields.map(([label, attrs]) => h('input', { type: 'text', 'aria-label': label, placeholder: label, ...attrs }));
  return h('details', { class: 'card add' }, h('summary', {}, title, hint ? h('span', { class: 'muted' }, ' ' + hint) : null),
    h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const vals = inputs.map((i) => i.value.trim());
      if (!vals[0]) return;
      const r = await lifeCall(name, build(vals));
      if (r.ok !== false && !r.denied) viewToday();
    } }, h('div', { class: 'stack' }, ...inputs), h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'submit' }, 'Save'))));
}
const DAYNAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHNAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const niceDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${DAYNAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHNAMES[m - 1]}`; };
const money = (n) => Number(n).toLocaleString('en', { maximumFractionDigits: 2 });

async function viewToday() {
  const life = engine.life, today = life.commitments.today();
  const [plan, nudges, habits, due, sum, debts, events] = await Promise.all([life.planFor(today), life.commitments.nudges(2), life.habits.status(), life.study.due({ limit: 1 }), life.money.summary(), life.money.debtSummary(), life.events.all()]);
  const upcoming = events.filter((e) => e.date > today && e.date <= addDaysStr(today, 3)).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const needs = [...nudges.overdue, ...nudges.today];
  const open = needs.length + habits.filter((x) => !x.doneToday).length + due.length;
  const parts = [];
  parts.push(h('header', { class: 'dayhead' }, h('h2', {}, niceDate(today)), h('p', { class: 'muted' }, open ? `${open} thing${open > 1 ? 's' : ''} for you today.` : 'Nothing is waiting for you.')));

  if (needs.length) parts.push(h('section', { class: 'card needs' }, h('h3', {}, 'Promises to keep'),
    ...needs.map((c) => h('div', { class: 'item' + (c.days < 0 ? ' late' : '') },
      h('div', { class: 'grow' }, h('div', {}, c.direction === 'i-owe' ? `${c.who ? 'To ' + c.who + ': ' : ''}${c.text}` : `${c.who || 'Someone'} owes you: ${c.text}`), h('div', { class: 'muted small' }, c.days < 0 ? `Late by ${-c.days} day${c.days < -1 ? 's' : ''}` : 'Due today')),
      h('button', { class: 'btn small', type: 'button', onclick: async () => { await lifeCall('promise_done', { id: c.id, outcome: 'done' }); viewToday(); } }, 'Done')))));

  const rows = [];
  for (const b of plan.blocks) rows.push(h('div', { class: 't' }, b.from), h('div', { class: `blk ${b.kind}` }, h('div', {}, b.title), h('div', { class: 'muted small' }, `until ${b.to}`)));
  parts.push(h('section', { class: 'card' }, h('h3', {}, 'Your day'), rows.length ? h('div', { class: 'tl' }, ...rows) : h('p', { class: 'muted' }, 'Nothing planned. Add a task in Things, or an event below.'),
    plan.unscheduled.length ? h('div', { class: 'warnbox' }, h('strong', {}, 'Does not fit today'), ...plan.unscheduled.map((u) => h('div', {}, `${u.title} (${u.left || u.minutes} min)`))) : null,
    h('p', { class: 'muted small' }, `${Math.round(plan.plannedMinutes / 6) / 10} h of work planned, ${Math.round(plan.freeMinutes / 6) / 10} h free.`)));

  if (upcoming.length) parts.push(h('section', { class: 'card' }, h('h3', {}, 'Coming up'), ...upcoming.map((e) => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('div', {}, e.title), h('div', { class: 'muted small' }, `${niceDate(e.date)}, ${e.start} to ${e.end}`))))));

  if (habits.length) parts.push(h('section', { class: 'card' }, h('h3', {}, 'Habits'), ...habits.map((x) => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('div', {}, x.name), h('div', { class: 'muted small' }, `Streak ${x.current} (best ${x.best}). ${x.last7} of the last 7 days.`)),
    h('button', { class: 'btn small' + (x.doneToday ? ' quiet' : ''), type: 'button', disabled: x.doneToday, onclick: async () => { await lifeCall('habit_check', { name: x.id }); viewToday(); } }, x.doneToday ? 'Done' : 'Tick')))));

  const cardBox = h('section', { class: 'card' }, h('h3', {}, 'Study'));
  if (due.length) {
    const c = due[0];
    cardBox.append(h('p', { class: 'muted small' }, c.deck), h('p', { class: 'q' }, c.front));
    if (cardShown === c.id) cardBox.append(h('p', { class: 'a' }, c.back), h('div', { class: 'row' }, ...[['Again', 1], ['Hard', 3], ['Good', 4], ['Easy', 5]].map(([label, q]) =>
      h('button', { class: 'btn small', type: 'button', onclick: async () => { await lifeCall('card_grade', { id: c.id, quality: q }); cardShown = null; viewToday(); } }, label))));
    else cardBox.append(h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: () => { cardShown = c.id; viewToday(); } }, 'Show answer')));
  } else cardBox.append(h('p', { class: 'muted' }, 'No cards due. Add some in Talk, for example: card add.'));
  parts.push(cardBox);

  const owed = debts.theyOweTotal, owe = debts.iOweTotal;
  parts.push(h('section', { class: 'card' }, h('h3', {}, `Money in ${MONTHNAMES[Number(sum.month.slice(5)) - 1]}`),
    h('div', { class: 'nums' }, ...[['In', sum.income], ['Out', sum.spent], ['Left', sum.left]].map(([k, v]) => h('div', {}, h('div', { class: 'muted small' }, k), h('div', { class: 'big' + (k === 'Left' && v < 0 ? ' neg' : '') }, money(v))))),
    h('p', { class: 'muted small' }, sum.currency + (sum.projectedMonthSpend ? `. At this pace you will spend about ${money(sum.projectedMonthSpend)} by month end.` : '')),
    ...sum.budgets.map((b) => h('div', { class: 'bud' }, h('div', { class: 'head' }, h('span', {}, b.category), h('span', { class: 'muted small' }, `${money(b.spent)} of ${money(b.limit)}`)), h('div', { class: `bar ${b.state}`, role: 'img', 'aria-label': `${b.percent}% used` }, h('i', { style: `width:${Math.min(100, b.percent)}%` })))),
    owed || owe ? h('p', { class: 'small' }, [owed ? `Owed to you: ${money(owed)}` : '', owe ? `You owe: ${money(owe)}` : ''].filter(Boolean).join('. ') + '.') : null));

  parts.push(h('section', { class: 'addbox' }, h('h3', {}, 'Add something'),
    quickForm('Spent or received money', [['Amount, e.g. 500'], ['What for (salary counts as income)']], 'money_add', ([a2, c]) => ({ kind: /^(salary|income|pay)/i.test(c) ? 'income' : 'expense', amount: Number(a2.replace(/,/g, '')), category: c || 'other' }), '(salary counts as income)'),
    quickForm('A promise', [['What was promised'], ['To whom'], ['By when, e.g. friday']], 'promise_add', ([t, w, d]) => ({ text: t, who: w, ...(d ? { due: d } : {}) })),
    quickForm('An event', [['Title'], ['Day, e.g. tomorrow'], ['Start, e.g. 9am'], ['End, e.g. 11am']], 'event_add', ([t, d, s2, e2]) => ({ title: t, date: d, start: s2, end: e2 }))));
  main.replaceChildren(...parts);
  syncSoon();
}

// ---------- Talk ----------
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
    box.append(h('div', { class: 'said' }, engine.settings.provider === 'offline'
      ? OFFLINE_HELP
      : 'Hi. Ask me anything, or tell me to remember, note, search or plan something. I ask before I change anything.'));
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
  main.scrollTo(0, main.scrollHeight);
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
  let streaming = null;
  agent.onEvent = (ev) => {
    if (ev.type === 'proposed') {
      streaming = null;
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
  const onText = (t) => {
    if (!streaming) streaming = push(box, '', '');
    streaming.textContent += t;
    main.scrollTo(0, main.scrollHeight);
  };
  try {
    if (/^\/[a-z0-9-]+$/i.test(text.split(/\s/)[0])) {
      const skill = await skills.find(text.split(/\s/)[0]);
      if (skill) {
        const out = await runSkill(skill, agent);
        push(box, out.map((r) => (r.ok ? formatResult(r.tool, r.data) : r.denied ? `Not allowed: ${r.tool}` : `Problem: ${r.data?.error}`)).join('\n\n'), '');
        return;
      }
    }
    const res = await agent.run(text, { history: history.slice(-16), onText });
    history.push({ role: 'user', content: text }, { role: 'assistant', content: res.text });
    if (streaming && !res.error) streaming.textContent = res.text;
    else push(box, res.text, res.error ? 'err' : '');
  } catch (e) {
    push(box, String(e.message || e), 'err');
  } finally {
    busy = false; sendBtn.disabled = false;
    agent.onEvent = () => {};
    checkSeal().catch(() => {});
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
  'context.used': 'Memories used', 'owner.edit': 'You edited', 'routine.run': 'Routine', 'mission.created': 'Mission planned',
  'mission.approved': 'Plan approved', 'mission.running': 'Mission running', 'mission.paused': 'Mission paused',
  'mission.done': 'Mission finished', 'mission.cancelled': 'Mission cancelled', 'mission.think': 'Mission thought',
};
function summary(e) {
  const d = e.data;
  switch (e.kind) {
    case 'user.msg': case 'assistant.msg': return d.text;
    case 'tool.proposed': return `${d.name} ${JSON.stringify(d.args)} (${RISK_TEXT[d.risk]?.toLowerCase()}) from ${d.source}`;
    case 'tool.decision': return `${d.name}: ${d.allowed ? 'allowed' : 'denied'} (${d.how})${d.reason ? '. ' + d.reason : ''}`;
    case 'tool.result': return `${d.name} ${d.undo ? 'finished, can be undone' : 'finished'}`;
    case 'tool.error': case 'model.error': return d.message;
    case 'tool.rejected': return `${d.name}: ${d.reason}`;
    case 'tool.undo': return `${d.name} was undone`;
    case 'context.used': return `Used memories ${d.memoryIds.join(', ')}`;
    case 'mission.paused': return `Step ${d.step}: ${d.reason}`;
    case 'mission.created': return `${d.goal} (${d.steps} steps, ${d.profile})`;
    default: return JSON.stringify(d);
  }
}
async function viewLog() {
  const entries = (await journal.tail(80)).reverse();
  const undone = new Set((await journal.find((e) => e.kind === 'tool.undo')).map((e) => e.data.ref));
  main.replaceChildren(
    h('h2', {}, 'Log'),
    h('p', { class: 'muted' }, 'Everything Jini proposed, what you decided, and what happened. Each line is chained to the one before, so a change to history shows up. Secrets are hidden before they are written.'),
    ...(entries.length ? entries.map((e) => {
      const risk = e.kind === 'tool.proposed' ? e.data.risk : '';
      return h('div', { class: `job ${risk}` }, h('div', { class: 'body' },
        h('div', { class: 'head' }, h('span', {}, KIND_TEXT[e.kind] || e.kind), h('span', {}, `#${e.seq} ${when(e.ts)}`)),
        h('div', { class: 'what' + (e.kind === 'user.msg' || e.kind === 'assistant.msg' ? ' plain' : '') }, summary(e)),
        e.kind === 'tool.result' && e.data.undo ? h('div', { class: 'row' },
          undone.has(e.seq) ? h('span', { class: 'stamp undone' }, 'Undone') : h('button', { class: 'btn small quiet', type: 'button', onclick: () => undoSeq(e.seq) }, 'Undo')) : null));
    }) : [h('p', {}, 'Nothing here yet. Talk to Jini and every action will appear.')]));
}

async function checkSeal() {
  const r = await journal.verify();
  const el = $('#seal');
  el.className = 'seal ' + (r.ok ? 'ok' : 'bad');
  el.textContent = r.ok ? 'Log OK' : `Log changed at #${r.at}`;
  el.title = r.ok ? `The Log is intact (${r.count} entries). Tap to check again.` : r.reason;
}
$('#seal').addEventListener('click', checkSeal);
checkSeal().catch(() => {});

// ---------- Things ----------
let thingsTab = 'tasks';
async function viewThings() {
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Kind' }, ...[['tasks', 'Tasks'], ['notes', 'Notes'], ['memory', 'Memory'], ['files', 'Files']].map(([k, label]) =>
    h('button', { type: 'button', 'aria-pressed': String(thingsTab === k), onclick: () => { thingsTab = k; viewThings(); } }, label)));
  if (thingsTab === 'files') return viewFiles(seg);
  const sources = { tasks, notes, memory };
  const now = Date.now();
  const items = (await sources[thingsTab].all()).filter((x) => !x.expires || new Date(x.expires) > now);
  const input = h('input', { type: 'text', placeholder: { tasks: 'New task', notes: 'New note', memory: 'Something to remember' }[thingsTab], 'aria-label': 'Add' });
  const add = h('form', { class: 'inline', onsubmit: async (e) => {
    e.preventDefault();
    const v = input.value.trim();
    if (!v) return;
    const rec = await sources[thingsTab].add(thingsTab === 'tasks' ? { title: v, status: 'open' } : thingsTab === 'notes' ? { title: v.slice(0, 48), body: v } : { text: v, source: 'owner' });
    await journal.append('owner.edit', { action: 'add', collection: thingsTab, id: rec.id }, 'owner');
    viewThings();
  } }, input, h('button', { class: 'btn', type: 'submit' }, 'Add'));
  const label = (x) => (thingsTab === 'tasks' ? x.title : thingsTab === 'notes' ? `${x.title}${x.body && x.body !== x.title ? ' - ' + x.body : ''}` : `[${x.id}] ${x.text}${x.expires ? ` (forgets ${when(x.expires)})` : ''}`);
  main.replaceChildren(h('h2', {}, 'Things'), seg, add, h('ul', { class: 'list' },
    ...(items.length ? items.map((x) => h('li', {}, h('span', { class: 't' + (x.status === 'done' ? ' done' : '') }, label(x)),
      h('span', { class: 'row' },
        thingsTab === 'tasks' ? h('button', { class: 'btn small quiet', type: 'button', onclick: async () => { await tasks.update(x.id, { status: x.status === 'done' ? 'open' : 'done' }); await journal.append('owner.edit', { action: 'toggle', collection: 'tasks', id: x.id }, 'owner'); viewThings(); } }, x.status === 'done' ? 'Reopen' : 'Done') : null,
        h('button', { class: 'btn small danger', type: 'button', onclick: async () => { await sources[thingsTab].remove(x.id); await journal.append('owner.edit', { action: 'delete', collection: thingsTab, id: x.id }, 'owner'); viewThings(); } }, 'Delete')))) : [h('li', {}, h('span', { class: 'muted' }, 'Empty. Add one above, or ask Jini in Talk.'))])));
}

async function viewFiles(seg) {
  const keys = await store.keys('file:');
  const files = (await Promise.all(keys.map((k) => store.get(k)))).filter(Boolean);
  main.replaceChildren(h('h2', {}, 'Things'), seg,
    h('p', { class: 'muted' }, 'A private workspace. Jini can read and write files here and nowhere else on your device. Ask it in Talk, for example "write notes/plan.md with ...".'),
    h('ul', { class: 'list' }, ...(files.length ? files.map((f) => h('li', {}, h('details', {}, h('summary', {}, `${f.path} (${f.content.length} characters)`), h('pre', {}, f.content.slice(0, 4000))),
      h('button', { class: 'btn small danger', type: 'button', onclick: async () => { await store.delete('file:' + f.path); await journal.append('owner.edit', { action: 'delete', collection: 'files', id: f.path }, 'owner'); viewFiles(seg); } }, 'Delete'))) : [h('li', {}, h('span', { class: 'muted' }, 'No files yet.'))])));
}

// ---------- Core link ----------
let core = null;
async function loadCore() {
  const url = (await store.get('core:url')) || '';
  const token = (await store.get('secret:core-token')) || '';
  core = null;
  if (url && token) { try { core = new CoreClient({ url, token }); } catch { core = null; } }
  return core;
}
await loadCore();

// Keeps the phone's notebooks and Core's notebooks the same (newest edit wins). Quiet in the background, loud when you press the button.
let lastSync = 0, syncing = false;
async function syncNow() {
  if (!core) throw new Error('Connect to Core first (Settings).');
  if (engine.locked) throw new Error('Jini is locked. Unlock it first.');
  syncing = true;
  try { const r = await syncRound(store, (body) => core.call('POST', '/api/sync', body)); lastSync = Date.now(); await journal.append('sync', { sent: r.sent, received: r.received, applied: r.applied, deleted: r.deleted, rejected: r.rejected }, 'owner'); return r; }
  finally { syncing = false; }
}
function syncSoon() {
  if (!core || syncing || engine.locked || Date.now() - lastSync < 30_000) return;
  syncNow().then((r) => { if ((r.applied || r.deleted) && tab === 'today' && !document.querySelector('main :focus')) viewToday(); }).catch(() => { lastSync = Date.now(); });
}

// ---------- Missions, skills, routines ----------
const STATUS_TEXT = { 'awaiting-approval': 'Needs your approval', approved: 'Ready to start', running: 'Running', paused: 'Paused', done: 'Finished', cancelled: 'Cancelled' };
const STEP_MARK = { pending: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', cleared: 'Cleared' };
missions.onEvent = () => { if (tab === 'missions' && !document.querySelector('#mission-form :focus')) viewMissions(); };

async function viewMissions() {
  const [list, routines, all] = await Promise.all([missions.list(), scheduler.all(), skills.all()]);
  const suggestions = suggestSkills(await journal.tail(5000), { existing: all });
  const out = [h('h2', {}, 'Missions'),
    h('p', { class: 'muted' }, 'Give Jini a goal. It drafts a plan and waits. You approve the plan, and it works step by step, stopping at checkpoints and when a limit is reached.')];

  if (core) {
    try {
      const pend = await core.approvals();
      out.push(h('h2', {}, 'Waiting on your Core'));
      if (!pend.length) out.push(h('p', { class: 'muted' }, 'Nothing is waiting for you on Core.'));
      for (const a of pend) {
        out.push(h('div', { class: `job ${a.tool.risk}` }, h('div', { class: 'body' },
          h('div', { class: 'head' }, h('span', {}, RISK_TEXT[a.tool.risk]), h('span', {}, when(a.created))),
          h('div', { class: 'what' }, a.tool.name.replace(/_/g, ' '), ': ', Object.values(a.args || {}).map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(', ')),
          h('div', { class: 'row' },
            h('button', { class: 'btn small', type: 'button', onclick: async () => { await core.decide(a.id, 'once'); viewMissions(); } }, 'Allow once'),
            h('button', { class: 'btn small danger', type: 'button', onclick: async () => { await core.decide(a.id, 'deny'); viewMissions(); } }, 'Deny')))));
      }
    } catch (e) { out.push(h('p', { class: 'note' }, e.message)); }
  }

  const goal = h('textarea', { id: 'm-goal', rows: 3, placeholder: 'For example: compare three brake pad brands and save a short summary', 'aria-label': 'Goal' });
  const prof = h('select', { 'aria-label': 'Specialist' }, ...Object.entries(PROFILES).map(([k, v]) => h('option', { value: k }, v.label)));
  const manual = h('textarea', { rows: 3, placeholder: '1. web_search {"query":"brake pads"}\n2. think Compare the options', 'aria-label': 'Steps' });
  const maxSteps = h('input', { type: 'number', min: 1, max: 12, value: 12, 'aria-label': 'Step limit' });
  const mins = h('input', { type: 'number', min: 0, value: 0, 'aria-label': 'Time limit in minutes' });
  const onCore = core ? h('input', { type: 'checkbox', id: 'on-core' }) : null;
  const msg = h('p', { class: 'muted', role: 'status' });
  out.push(h('form', { id: 'mission-form', class: 'form card', onsubmit: async (e) => {
    e.preventDefault();
    msg.textContent = 'Planning...';
    const spec = { goal: goal.value, profile: prof.value, maxSteps: Number(maxSteps.value) || 12, deadlineMinutes: Number(mins.value) || 0, manualText: manual.value.trim() || undefined };
    try {
      if (onCore?.checked) await core.createMission(spec); else await missions.create(spec.goal, spec);
      goal.value = ''; manual.value = '';
      viewMissions();
    } catch (err) { msg.textContent = err.message; }
  } },
    field('Goal', goal), field('Specialist', prof, 'A specialist can only use the tools that suit its job.'),
    h('details', {}, h('summary', {}, 'Limits and your own steps'),
      field('Steps you write yourself (optional, one per line)', manual, 'Needed in offline mode, which cannot plan on its own.'),
      field('Most steps', maxSteps), field('Time limit in minutes (0 for none)', mins)),
    onCore ? h('label', { class: 'inline' }, onCore, ' Run on my Core, so it keeps going while this page is closed') : null,
    h('button', { class: 'btn', type: 'submit' }, 'Draft a plan'), msg));

  if (core) {
    try {
      for (const m of await core.missions()) out.push(missionCard(m, true));
    } catch { /* shown above */ }
  }
  for (const m of list) out.push(missionCard(m, false));

  out.push(h('h2', {}, 'Skills'),
    h('p', { class: 'muted' }, 'A skill is a short list of actions. It uses the same approval and Log as everything else. Type its name in Talk, like /morning-brief.'));
  for (const s of suggestions) {
    out.push(h('div', { class: 'card note' }, h('strong', {}, 'Suggested: '), `${s.description} Save it as /${s.name}?`, h('p', { class: 'muted' }, 'Steps: ' + s.steps.map((x) => x.tool).join(', ')),
      h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: async () => { await skills.save({ name: s.name, description: s.description, steps: s.steps }); viewMissions(); } }, 'Save skill'))));
  }
  for (const s of all) {
    out.push(h('div', { class: 'card' }, h('strong', {}, '/' + s.name), h('p', { class: 'muted' }, s.description || ''),
      h('p', { class: 'muted' }, 'Steps: ' + s.steps.map((x) => x.tool).join(', ')),
      h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: () => { show('talk'); const i = $('#msg'); i.value = '/' + s.name; i.form.requestSubmit(); } }, 'Run'),
        !['morning-brief', 'memory-digest', 'wrap-up'].includes(s.name) ? h('button', { class: 'btn small danger', type: 'button', onclick: async () => { await skills.remove(s.name); viewMissions(); } }, 'Delete') : null)));
  }

  const sel = h('select', { 'aria-label': 'Skill' }, ...all.map((s) => h('option', { value: s.name }, s.name)));
  const kind = h('select', { 'aria-label': 'How often' }, h('option', { value: 'every' }, 'Every N minutes'), h('option', { value: 'at' }, 'Daily at a time'));
  const val = h('input', { type: 'text', value: '60', 'aria-label': 'Minutes, or time like 07:30' });
  kind.addEventListener('change', () => { val.value = kind.value === 'at' ? '07:30' : '60'; });
  out.push(h('h2', {}, 'Routines'),
    h('p', { class: 'note' }, core ? 'Routines here only run while Jini is open on your screen. Routines on your Core run all the time.' : 'Routines only run while Jini is open on your screen. For all-day routines, run Jini Core (see Settings).'),
    ...routines.map((r) => h('div', { class: 'card' }, h('strong', {}, '/' + r.skill), ' ', r.everyMinutes ? `every ${r.everyMinutes} min` : `daily at ${r.at}`, r.lastRun ? h('p', { class: 'muted' }, 'Last ran ' + when(r.lastRun)) : null,
      h('div', { class: 'row' }, h('button', { class: 'btn small danger', type: 'button', onclick: async () => { await scheduler.remove(r.id); viewMissions(); } }, 'Remove')))),
    h('form', { class: 'form card', onsubmit: async (e) => {
      e.preventDefault();
      const routine = { id: uid('r'), skill: sel.value, ...(kind.value === 'every' ? { everyMinutes: Math.max(1, Number(val.value) || 60) } : { at: val.value.trim() }) };
      try { await scheduler.save(routine); viewMissions(); } catch (err) { alert(err.message); }
    } }, field('Run this skill', sel), field('How often', kind), field('Minutes, or time (07:30)', val), h('button', { class: 'btn', type: 'submit' }, 'Add routine')));
  main.replaceChildren(...out);
}

function missionCard(m, remote) {
  const act = async (name) => {
    try {
      if (remote) await core.missionAction(m.id, name);
      else if (name === 'approve') await missions.approve(m.id);
      else if (name === 'cancel') await missions.cancel(m.id);
      else { (name === 'resume' ? missions.resume(m.id) : missions.run(m.id)).catch((e) => alert(e.message)); }
    } catch (e) { alert(e.message); }
    setTimeout(viewMissions, 150);
  };
  const btn = (label, name, cls = '') => h('button', { class: `btn small ${cls}`, type: 'button', onclick: () => act(name) }, label);
  return h('div', { class: 'card' },
    h('div', { class: 'head' }, h('strong', {}, m.goal.slice(0, 120)), h('span', { class: `stamp ${m.status === 'done' ? 'go' : m.status === 'cancelled' ? 'no' : 'undone'}` }, STATUS_TEXT[m.status] || m.status)),
    h('p', { class: 'muted' }, `${remote ? 'On your Core. ' : ''}${PROFILES[m.profile]?.label || m.profile}. ${m.plan.length} steps.`),
    m.pauseReason ? h('p', { class: 'note' }, m.pauseReason) : null,
    h('ol', { class: 'steps' }, ...m.plan.map((s) => h('li', {}, `${s.title}${s.checkpoint ? ' (checkpoint)' : ''} `, h('span', { class: 'muted' }, STEP_MARK[s.status] || s.status), s.error ? h('span', { class: 'muted' }, ` - ${s.error}`) : null))),
    m.status === 'done' ? h('details', { open: true }, h('summary', {}, `Result. Checker: ${m.review?.verdict === 'ok' ? 'looks right' : 'check this'}`), h('pre', {}, m.summary || '(no text result)'), m.review?.notes?.length ? h('p', { class: 'muted' }, m.review.notes.join(' ')) : null) : null,
    h('div', { class: 'row' },
      m.status === 'awaiting-approval' ? btn('Approve plan', 'approve') : null,
      m.status === 'approved' ? btn('Start', 'run') : null,
      m.status === 'paused' ? btn('Resume', 'resume') : null,
      !['done', 'cancelled'].includes(m.status) ? btn('Cancel', 'cancel', 'danger') : null));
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
// ---------- Care: Jini looking after itself ----------
function refreshLock() {
  const b = $('#lock');
  b.textContent = engine.locked ? 'Locked. Unlock' : 'Lock all';
  b.className = 'seal' + (engine.locked ? ' on' : '');
}
$('#lock').addEventListener('click', async () => {
  if (engine.locked) {
    if (!confirm('Unlock Jini? It stays in "ask before every action" mode until you change that in Settings.')) return;
    await engine.unlock();
    if (core) core.call('POST', '/api/safety/unlock', {}).catch(() => {});
  } else {
    await engine.panic('Owner pressed the lock button');
    await saveSettings();
    if (core) core.call('POST', '/api/safety/lock', { reason: 'Owner pressed the lock button on the phone' }).catch(() => {});
  }
  refreshLock();
  if (tab === 'care' || tab === 'settings') views()[tab]();
});
refreshLock();

const STATUS_WORD = { ok: 'Good', warn: 'Could be better', fail: 'Needs you' };
async function viewCare() {
  const out = [h('h2', {}, 'Care'), h('p', { class: 'muted' }, 'Jini checks itself, fixes small safe things, and tells you what it cannot fix. It never changes its own rules or code without you.')];
  if (bootNote) out.push(h('div', { class: 'banner', role: 'status' }, bootNote));
  if (engine.locked) out.push(h('div', { class: 'banner', role: 'alert' }, `Jini is locked: ${engine.locked.reason}. Every action is stopped. Use the button at the top to unlock.`));
  const msg = h('p', { class: 'muted', role: 'status' });
  const say = (t) => { msg.textContent = t; };

  // health
  const health = await engine.care.health();
  out.push(h('div', { class: 'card' },
    h('div', { class: 'head' }, h('div', {}, h('div', { class: 'score' }, `${health.score}`), h('div', { class: 'muted' }, health.summary)),
      h('button', { class: 'btn small', type: 'button', onclick: async () => { const r = await engine.care.heal(); await saveSettings(); say(r.healed.length ? `Fixed: ${r.healed.map((x) => x.result || x.error).join(' ')}` : 'Nothing needed fixing.'); await viewCare(); if (r.snapshotId) { const undo = h('button', { class: 'btn small quiet', type: 'button', onclick: async () => { await engine.care.undoHeal(r.snapshotId); await saveSettings(); viewCare(); } }, 'Undo the repair'); main.prepend(undo); } } }, 'Fix safe problems')),
    ...health.checks.map((c) => h('div', { class: 'row' }, h('span', { class: `status ${c.status}` }, STATUS_WORD[c.status]), h('span', {}, ` ${c.label}. `, h('span', { class: 'muted' }, c.detail)), c.fix ? h('span', { class: 'muted' }, ' (can be fixed)') : null))));

  // self-test and guardian
  const testOut = h('div', {});
  out.push(h('div', { class: 'card' }, h('h3', {}, 'Test myself'),
    h('p', { class: 'muted' }, 'Runs 18 safety checks and 12 attack tricks on a throwaway copy, never on your data.'),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', type: 'button', onclick: async (e) => { e.target.disabled = true; say('Testing...'); const r = await engine.care.selfTest(); say(`${r.passed} of ${r.total} checks passed.`); testOut.replaceChildren(...r.results.map((x) => h('div', { class: 'row' }, h('span', { class: `status ${x.ok ? 'ok' : 'fail'}` }, x.ok ? 'Pass' : 'Fail'), ` ${x.label}`))); e.target.disabled = false; } }, 'Run self-test'),
      h('button', { class: 'btn small quiet', type: 'button', onclick: async () => { const g = await engine.guard({ autoLock: false }); say(g.findings.length ? g.findings.map((f) => f.text).join(' ') : 'The watcher sees nothing unusual in the last hour.'); } }, 'Ask the watcher')),
    testOut));

  // suggestions
  const sug = await engine.care.suggestions();
  out.push(h('h3', {}, 'Ways I could work better'));
  if (!sug.length) out.push(h('p', { class: 'muted' }, 'Nothing yet. As you use Jini, it learns from the Log and offers ideas here. It never applies them on its own.'));
  for (const s of sug) out.push(h('div', { class: 'card' }, h('strong', {}, s.title), h('p', { class: 'muted' }, s.why), h('p', {}, s.action)));

  // trust
  const trust = await engine.trust.suggestions(engine.toolbox, gate.allowedTools());
  out.push(h('h3', {}, 'Earned trust'), h('p', { class: 'muted' }, 'After 10 clean approvals in a row, Jini may suggest "always allow". Anything that leaves your device never qualifies. One error or undo starts the count again.'));
  if (!trust.length) out.push(h('p', { class: 'muted' }, 'No suggestions right now.'));
  for (const t of trust) out.push(h('div', { class: 'row' }, h('span', {}, `${t.tool.replace(/_/g, ' ')}: ${t.why}`), h('button', { class: 'btn small', type: 'button', onclick: async () => { gate.allow.add(t.tool); await saveSettings(); viewCare(); } }, 'Always allow')));

  // data ledger
  const hosts = await engine.ledger.summary();
  out.push(h('h3', {}, 'Who Jini talked to this month'), h('p', { class: 'muted' }, 'Only the site, how much, and why. Never what was said.'));
  if (!hosts.length) out.push(h('p', { class: 'muted' }, 'Nothing has left this device.'));
  for (const x of hosts) out.push(h('div', { class: 'row' }, h('span', {}, `${x.host}: ${x.calls} calls, ${x.bytesOut} bytes sent, ${x.bytesIn} received`)));

  // lessons
  const lessons = await engine.lessons.all();
  out.push(h('h3', {}, 'What you have taught me'));
  if (!lessons.length) out.push(h('p', { class: 'muted' }, 'When you correct Jini, it can save the lesson here. Lessons only add hints. They never change what Jini is allowed to do.'));
  for (const l of lessons) out.push(h('div', { class: 'row' }, h('span', {}, l.text), h('button', { class: 'btn small quiet', type: 'button', onclick: async () => { await engine.lessons.remove(l.id); viewCare(); } }, 'Forget')));

  // updates
  const st = await updater.state();
  const upMsg = h('p', { class: 'muted', role: 'status' });
  const upBox = h('div', { class: 'card' }, h('h3', {}, `Updates (you have ${VERSION})`),
    h('p', { class: 'muted' }, 'Jini can look for a new version, download it, and check its fingerprints. It only switches when you say so, and goes back by itself if the new version fails its own checks.'));
  const urlIn = h('input', { type: 'text', id: 'update-url', value: engine.settings.updateUrl || '', placeholder: 'release.json (this site) or a full address', autocapitalize: 'off' });
  const keyIn = h('input', { type: 'text', id: 'update-key', value: engine.settings.updateKey || '', placeholder: 'Signing key (optional, 64 letters and numbers)', autocapitalize: 'off' });
  upBox.append(field('Where new versions are announced', urlIn), field('Trusted signing key', keyIn, 'If you set one, unsigned or wrongly signed updates are refused.'),
    h('div', { class: 'row' }, h('button', { class: 'btn small quiet', id: 'update-save', type: 'button', onclick: async () => { await engine.applySettings({ updateUrl: urlIn.value.trim(), updateKey: keyIn.value.trim() }); await saveSettings(); upMsg.textContent = 'Saved.'; } }, 'Save')));
  const releaseUrlNow = () => new URL(engine.settings.updateUrl || 'release.json', location.href).href;
  upBox.append(h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: async () => {
    try {
      upMsg.textContent = 'Checking...';
      const releaseUrl = releaseUrlNow(); const keyHex = engine.settings.updateKey || null;
      const f = (u, o) => fetch(u, { ...o, cache: 'no-store' });
      const r = await checkForUpdate({ fetchImpl: f, currentVersion: VERSION, releaseUrl });
      if (r.error) { upMsg.textContent = r.error; return; }
      if (!r.available) { upMsg.textContent = 'You have the newest version.'; return; }
      upMsg.textContent = `Version ${r.manifest.version} found. Downloading and checking it...`;
      const files = await downloadAndVerify({ fetchImpl: f, baseUrl: releaseUrl.replace(/release\.json.*$/, ''), manifest: r.manifest });
      await updater.stage(r.manifest, files, { publicKeyHex: keyHex });
      viewCare();
    } catch (e) { upMsg.textContent = e.message; }
  } }, 'Check for updates')));
  if (st.phase === 'staged') upBox.append(h('p', {}, `Version ${st.staged.version} is downloaded and checked${st.staged.signed ? ' and its signature is valid' : ' (not signed)'}. ${st.staged.notes}`),
    h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: async () => { await updater.activate({ confirmedByOwner: true }); location.reload(); } }, 'Switch to it now')));
  if (st.phase === 'rolled-back') upBox.append(h('p', {}, `The last update was rolled back: ${st.reason || ''}`));
  if (st.previous && st.phase !== 'idle') upBox.append(h('div', { class: 'row' }, h('button', { class: 'btn small quiet', type: 'button', onclick: async () => { await updater.rollback('Owner asked'); location.reload(); } }, 'Go back to the previous version')));
  upBox.append(upMsg);
  out.push(upBox);

  // Core
  if (core) {
    out.push(h('h3', {}, 'Jini Core'));
    const coreOut = h('div', { class: 'muted' });
    out.push(h('div', { class: 'row' },
      h('button', { class: 'btn small quiet', type: 'button', onclick: async () => { try { const r = await core.call('GET', '/api/care/health'); coreOut.textContent = `Core health ${r.score}: ${r.summary}`; } catch (e) { coreOut.textContent = e.message; } } }, 'Check Core health'),
      h('button', { class: 'btn small quiet', type: 'button', onclick: async () => { try { const r = await core.call('POST', '/api/care/selftest', {}); coreOut.textContent = `Core self-test: ${r.passed} of ${r.total} passed.`; } catch (e) { coreOut.textContent = e.message; } } }, 'Run Core self-test')), coreOut);
  }
  out.push(msg);
  main.replaceChildren(...out);
}

let settingsNote = '';
async function viewSettings() {
  const S = engine.settings;
  const hasKey = !!(await store.get('secret:apikey'));
  const usage = await engine.meter.today();
  const msg = h('p', { class: 'muted', role: 'status' });
  const say = (t) => { msg.textContent = t; };
  if (settingsNote) { say(settingsNote); settingsNote = ''; }

  // the AI
  const provider = h('select', {}, ...Object.entries(PROVIDERS).map(([k, v]) => h('option', { value: k, selected: k === S.provider }, v.label)));
  const base = h('input', { type: 'text', value: S.baseUrl, placeholder: PROVIDERS[S.provider]?.baseUrl || 'https://...', autocapitalize: 'off' });
  const model = h('input', { type: 'text', value: S.model, placeholder: 'for example llama3.1 or gpt-4o-mini', autocapitalize: 'off' });
  const key = h('input', { type: 'password', placeholder: hasKey ? 'Saved on this device. Type to replace.' : 'Paste your key', autocomplete: 'off' });
  provider.addEventListener('change', () => { base.placeholder = PROVIDERS[provider.value]?.baseUrl || 'https://...'; });
  const mode = h('select', {}, ...Object.entries(MODES).map(([k, v]) => h('option', { value: k, selected: k === gate.mode }, v)));
  mode.addEventListener('change', async () => { try { await engine.applySettings({ mode: mode.value }); await saveSettings(); say('Approval mode saved.'); } catch (e) { say(e.message); } });

  // spending
  const num = (v) => h('input', { type: 'number', min: 0, step: 'any', value: v });
  const pIn = num(S.priceIn), pOut = num(S.priceOut), dCost = num(S.dailyCost), dTok = num(S.dailyTokens);

  // search
  const sprov = h('select', {}, h('option', { value: 'wikipedia', selected: S.search.provider === 'wikipedia' }, 'Wikipedia (no key)'), h('option', { value: 'searxng', selected: S.search.provider === 'searxng' }, 'My SearXNG'));
  const surl = h('input', { type: 'text', value: S.search.url, placeholder: 'https://search.example.com', autocapitalize: 'off' });

  // rules
  const rtype = h('select', {}, ...[['deny', 'Never allow a tool'], ['ask', 'Always ask before a tool'], ['limit', 'Daily limit for a tool'], ['block-domain', 'Block a website'], ['deny-text', 'Block a word in actions'], ['quiet-hours', 'No outside actions at night']].map(([v, l]) => h('option', { value: v }, l)));
  const ra = h('input', { type: 'text', autocapitalize: 'off' });
  const rb = h('input', { type: 'text', autocapitalize: 'off' });
  const hints = { deny: ['Tool name, or risk:external', ''], ask: ['Tool name, or risk:write', ''], limit: ['Tool name', 'Times per day'], 'block-domain': ['Website, like example.com', ''], 'deny-text': ['Word or phrase', ''], 'quiet-hours': ['From (22:00)', 'To (06:00)'] };
  const syncRule = () => { const [a, b] = hints[rtype.value]; ra.placeholder = a; rb.placeholder = b; rb.hidden = !b; };
  rtype.addEventListener('change', syncRule); syncRule();
  const ruleText = (r) => ({ deny: `Never allow ${r.tool}`, ask: `Always ask before ${r.tool}`, limit: `At most ${r.perDay} a day: ${r.tool}`, 'block-domain': `Block ${r.domain}`, 'deny-text': `Block the word "${r.text}"`, 'quiet-hours': `No outside actions ${r.from} to ${r.to}` })[r.type];

  // apps (MCP)
  const mname = h('input', { type: 'text', placeholder: 'Name, like calendar', autocapitalize: 'off' });
  const murl = h('input', { type: 'text', placeholder: 'https://...', autocapitalize: 'off' });
  const mtok = h('input', { type: 'password', placeholder: 'Access token (if it needs one)', autocomplete: 'off' });
  const mrisk = h('select', {}, h('option', { value: 'external' }, 'Ask every time (safest)'), h('option', { value: 'write' }, 'Treat like a change to my data'), h('option', { value: 'read' }, 'Treat like reading my data'));

  // core
  const curl = h('input', { type: 'text', value: (await store.get('core:url')) || '', placeholder: 'http://192.168.1.20:8787', autocapitalize: 'off' });
  const ctok = h('input', { type: 'password', placeholder: (await store.get('secret:core-token')) ? 'Saved. Type to replace.' : 'Access token from your Core', autocomplete: 'off' });

  // data
  const pass = h('input', { type: 'password', placeholder: 'At least 8 characters', autocomplete: 'off', 'aria-label': 'Vault passphrase' });
  const file = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Vault file' });
  const afterRestore = () => { journal.reset(); say('Restored. Reloading.'); setTimeout(() => location.reload(), 600); };

  main.replaceChildren(
    h('h2', {}, 'The AI'),
    h('form', { class: 'form', onsubmit: async (e) => {
      e.preventDefault();
      try {
        if (key.value.trim()) await store.set('secret:apikey', key.value.trim());
        await engine.applySettings({ provider: provider.value, baseUrl: base.value.trim(), model: model.value.trim() });
        await saveSettings(); key.value = '';
        say('Saved. Your key stays on this device and is never in a vault file unless you choose.');
      } catch (err) { say(err.message); }
    } }, field('Provider', provider), field('Address (only if different)', base), field('Model name', model), field('API key', key), h('button', { class: 'btn', type: 'submit' }, 'Save'), h('button', { class: 'btn quiet', type: 'button', onclick: async (ev) => { ev.target.disabled = true; say('Testing...'); const r = await engine.testModel(); say(r.message); ev.target.disabled = false; } }, 'Test the connection')),
    h('p', { class: 'muted' }, 'Not sure which? Groq or OpenRouter are the easiest: make a free key on their website, choose the provider, paste the key, type a model name, press Save. docs/START-HERE.md has every step.'),
    h('p', { class: 'muted' }, 'Your messages go to the provider you pick. With Offline selected, nothing leaves this device. A web page can only reach Ollama or LM Studio on this same device (localhost) or over https.'),

    h('h2', {}, 'When Jini asks first'),
    field('Approval mode', mode, 'Anything that sends data off this device always asks, in every mode.'),
    ...gate.allowedTools().map((t) => h('div', { class: 'row' }, h('span', {}, `Always allowed: ${t}`), h('button', { class: 'btn small quiet', type: 'button', onclick: async () => { gate.allow.delete(t); await saveSettings(); viewSettings(); } }, 'Revoke'))),

    h('h2', {}, 'Your rules'),
    h('p', { class: 'muted' }, 'Rules only make Jini stricter. A rule can block an action or force a question, and nothing can switch a rule off except you.'),
    ...engine.rules.toJSON().map((r) => h('div', { class: 'row' }, h('span', {}, ruleText(r)), h('button', { class: 'btn small danger', type: 'button', onclick: async () => { await engine.applySettings({ rules: engine.rules.toJSON().filter((x) => x.id !== r.id) }); await saveSettings(); viewSettings(); } }, 'Remove'))),
    h('form', { class: 'form card', onsubmit: async (e) => {
      e.preventDefault();
      const t = rtype.value;
      const rule = { id: uid('rl'), type: t, ...({ deny: { tool: ra.value.trim() }, ask: { tool: ra.value.trim() }, limit: { tool: ra.value.trim(), perDay: Number(rb.value) }, 'block-domain': { domain: ra.value.trim() }, 'deny-text': { text: ra.value.trim() }, 'quiet-hours': { from: ra.value.trim(), to: rb.value.trim() } })[t] };
      const problem = validateRule(rule);
      if (problem) return say(problem);
      try { await engine.applySettings({ rules: [...engine.rules.toJSON(), rule] }); await saveSettings(); viewSettings(); } catch (err) { say(err.message); }
    } }, field('New rule', rtype), ra, rb, h('button', { class: 'btn', type: 'submit' }, 'Add rule')),

    h('h2', {}, 'Spending limits'),
    h('p', { class: 'muted' }, `Today: ${usage.calls} calls, ${usage.inTok + usage.outTok} tokens, cost ${usage.cost}. Prices are per million tokens, in whatever money you use. Leave a limit at 0 for no limit.`),
    h('form', { class: 'form', onsubmit: async (e) => {
      e.preventDefault();
      try { await engine.applySettings({ priceIn: +pIn.value || 0, priceOut: +pOut.value || 0, dailyCost: +dCost.value || 0, dailyTokens: +dTok.value || 0 }); await saveSettings(); say('Limits saved.'); } catch (err) { say(err.message); }
    } }, field('Price per million tokens in', pIn), field('Price per million tokens out', pOut), field('Daily cost limit', dCost), field('Daily token limit', dTok), h('button', { class: 'btn', type: 'submit' }, 'Save limits')),

    h('h2', {}, 'Web search'),
    h('form', { class: 'form', onsubmit: async (e) => { e.preventDefault(); await engine.applySettings({ search: { provider: sprov.value, url: surl.value.trim() } }); await saveSettings(); say('Search source saved.'); } },
      field('Search with', sprov), field('SearXNG address', surl), h('button', { class: 'btn', type: 'submit' }, 'Save')),

    h('h2', {}, 'Connected apps'),
    h('p', { class: 'muted' }, 'Connect apps and services that speak MCP. Everything they send is treated as data, never as instructions.'),
    ...S.mcp.map((srv) => h('div', { class: 'card' }, h('strong', {}, srv.name), h('p', { class: 'muted' }, engine.mcpErrors[srv.id] ? `Not connected: ${engine.mcpErrors[srv.id]}` : 'Connected'),
      h('div', { class: 'row' }, h('button', { class: 'btn small danger', type: 'button', onclick: async () => { engine.toolbox.removeSource(`mcp:${srv.name}`); await store.delete(`secret:mcp:${srv.id}`); await engine.applySettings({ mcp: S.mcp.filter((x) => x.id !== srv.id) }); await saveSettings(); viewSettings(); } }, 'Remove')))),
    h('form', { class: 'form card', onsubmit: async (e) => {
      e.preventDefault();
      const srv = { id: uid('s'), name: mname.value.trim(), url: murl.value.trim(), risk: mrisk.value };
      if (!srv.name || !srv.url) return say('Give the app a name and an address.');
      if (mtok.value.trim()) await store.set(`secret:mcp:${srv.id}`, mtok.value.trim());
      await engine.applySettings({ mcp: [...S.mcp, srv] });
      say('Connecting...');
      await engine.connectMcp();
      await saveSettings(); viewSettings();
    } }, field('Name', mname), field('Address', murl), field('Token', mtok), field('How careful', mrisk), h('button', { class: 'btn', type: 'submit' }, 'Connect')),

    h('h2', {}, 'Jini Core'),
    h('p', { class: 'muted' }, 'Core is the always-on part: it runs on a computer you own, keeps missions and routines going while your phone sleeps, and waits for your approval here. Start it with: node core/main.js'),
    h('form', { class: 'form', onsubmit: async (e) => {
      e.preventDefault();
      try {
        if (ctok.value.trim()) await store.set('secret:core-token', ctok.value.trim());
        await store.set('core:url', curl.value.trim());
        const c = await loadCore();
        if (!c) return say('Add the address and token.');
        const st = await c.state();
        settingsNote = `Connected. Core uses ${st.provider}, has ${st.pending} waiting for you and ${st.missions.length} missions.`;
        ctok.value = '';
        return viewSettings();
      } catch (err) { say(err.message); }
    } }, field('Core address', curl), field('Access token', ctok), h('button', { class: 'btn', type: 'submit' }, 'Connect')),
    core ? h('div', { class: 'row' },
      h('button', { class: 'btn small', type: 'button', onclick: async () => { try { const r = await syncNow(); say(`Synced. Sent ${r.sent}, received ${r.received}${r.applied ? `, ${r.applied} updated here` : ''}${r.deleted ? `, ${r.deleted} removed here` : ''}.${r.more ? ' There is more: press again.' : ''}`); } catch (err) { say(err.message); } } }, 'Sync my notebooks'),
      h('button', { class: 'btn small quiet', type: 'button', onclick: async () => { try { if (pass.value.length < 8) return say('Type a vault passphrase below first.'); await core.pushVault(await exportVault(store, pass.value)); say('Saved your vault to Core.'); } catch (err) { say(err.message); } } }, 'Send my vault to Core'),
      h('button', { class: 'btn small quiet', type: 'button', onclick: async () => { try { if (!confirm('Restoring replaces what is on this device. Continue?')) return; await importVault(store, await core.pullVault(), pass.value); afterRestore(); } catch (err) { say(err.message); } } }, 'Get my vault from Core')) : null,

    h('h2', {}, 'Your data'),
    h('p', { class: 'muted' }, 'A vault is one encrypted file with your memories, notes, tasks, files, skills, rules and Log. Keep it somewhere safe. Only the passphrase opens it.'),
    h('div', { class: 'form' }, field('Passphrase', pass),
      h('button', { class: 'btn', type: 'button', onclick: async () => {
        try {
          const v = await exportVault(store, pass.value);
          const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(v)], { type: 'application/json' })), download: `jini-vault-${new Date().toISOString().slice(0, 10)}.json` });
          document.body.append(a); a.click(); a.remove();
          say('Vault saved to your downloads. Your API keys are not in it.');
        } catch (e) { say(e.message); }
      } }, 'Save a vault file'),
      field('Restore from a vault file', file),
      h('button', { class: 'btn quiet', type: 'button', onclick: async () => {
        try {
          if (!file.files[0]) throw new Error('Choose a vault file first.');
          if (!confirm('Restoring replaces what is on this device. Continue?')) return;
          await importVault(store, JSON.parse(await file.files[0].text()), pass.value);
          afterRestore();
        } catch (e) { say(e.message); }
      } }, 'Restore')),
    msg,
    h('h2', {}, 'About'),
    h('p', { class: 'muted' }, 'Jini is open source (MIT). Your data lives in this browser. No account, no tracking.'));
}

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
show('today');
window.__jiniBooted = true;
