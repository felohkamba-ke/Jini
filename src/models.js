// Model adapters. Jini speaks one internal message format and each adapter translates it.
// The AI is replaceable: switching provider never changes your data, tools or Log.
//
// Internal messages:
//   { role: 'system' | 'user' | 'assistant' | 'tool', content, toolCalls?, toolCallId?, name?, data?, ok? }
//   toolCalls: [{ id, name, args }]
// Every adapter implements: async chat({ messages, tools, signal }) -> { content, toolCalls }

import { formatResult } from './format.js';
import { parseSSE } from './sse.js';

export const PROVIDERS = {
  offline: { label: 'Offline (no AI, built-in commands)', needsKey: false },
  ollama: { label: 'Ollama on your network', baseUrl: 'http://localhost:11434/v1', needsKey: false },
  lmstudio: { label: 'LM Studio on your network', baseUrl: 'http://localhost:1234/v1', needsKey: false },
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', needsKey: true },
  groq: { label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', needsKey: true },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', needsKey: true },
  anthropic: { label: 'Anthropic (Claude)', baseUrl: 'https://api.anthropic.com/v1', needsKey: true },
  custom: { label: 'Other (OpenAI-compatible address)', baseUrl: '', needsKey: false },
};

// Turn a service error into plain words the person can act on.
export function friendlyModelError(status, message = '') {
  const m = String(message || '').slice(0, 200);
  if (status === 401 || status === 403) return `The AI service refused the key (${status}). Check the key in Settings: no spaces, and it is for the provider you picked. ${m}`.trim();
  if (status === 404) return `The AI service does not know that model or address (404). Check the model name and the address in Settings. ${m}`.trim();
  if (status === 429) return `The AI service says you are asking too fast or have used up the free allowance (429). Wait a minute and try again, or pick another model. ${m}`.trim();
  if (status === 402) return `The AI service says the account needs credit (402). ${m}`.trim();
  if (status >= 500) return `The AI service had a problem on its side (${status}). Try again in a moment. ${m}`.trim();
  return `Model service said ${status}: ${m}`;
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
const defaultSleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener?.('abort', () => { clearTimeout(t); reject(new Error('Stopped.')); }, { once: true });
});

// One request with up to 2 polite retries on busy/temporary failures (never after the answer starts).
async function send(url, init, fetchImpl, sleep = defaultSleep, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetchImpl(url, init);
      if (!RETRY_STATUS.has(res.status) || i === tries - 1) return res;
      const ra = Number(res.headers?.get?.('retry-after'));
      last = res;
      await sleep(Math.min(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 800 * 2 ** i, 8000), init.signal);
    } catch (e) {
      if (init.signal?.aborted || e?.name === 'AbortError' || i === tries - 1) {
        if (init.signal?.aborted || e?.name === 'AbortError') throw e;
        throw new Error('Could not reach the AI service. Check the internet and the address in Settings.');
      }
      await sleep(800 * 2 ** i, init.signal);
    }
  }
  return last;
}

async function postJson(url, headers, body, signal, fetchImpl, sleep) {
  const res = await send(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal,
  }, fetchImpl, sleep);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) {
    const msg = json?.error?.message || json?.message || text.slice(0, 200) || res.statusText;
    throw new Error(friendlyModelError(res.status, msg));
  }
  if (!json) throw new Error('Model service sent something that is not JSON.');
  return json;
}

async function postStream(url, headers, body, signal, fetchImpl, sleep) {
  const res = await send(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  }, fetchImpl, sleep);
  if (!res.ok) {
    const text = await res.text();
    let j;
    try { j = JSON.parse(text); } catch { j = null; }
    throw new Error(friendlyModelError(res.status, j?.error?.message || j?.message || text.slice(0, 200) || res.statusText));
  }
  if (!res.body) throw new Error('Model service did not stream.');
  return res.body;
}

function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

export class OpenAICompatible {
  constructor({ baseUrl, apiKey = '', model, fetchImpl = (...a) => globalThis.fetch(...a), sleep }) {
    if (!baseUrl) throw new Error('Add the model service address in Settings.');
    if (!model) throw new Error('Add a model name in Settings.');
    Object.assign(this, { baseUrl: baseUrl.replace(/\/+$/, ''), apiKey, model, fetchImpl, sleep });
  }

  toWire(messages) {
    return messages.map((m) => {
      if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
      if (m.role === 'assistant' && m.toolCalls?.length) {
        return {
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.toolCalls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.args || {}) },
          })),
        };
      }
      return { role: m.role, content: m.content };
    });
  }

  async chat({ messages, tools, signal, onText }) {
    const body = {
      model: this.model,
      messages: this.toWire(messages),
      ...(tools?.length
        ? { tools: tools.map((t) => ({ type: 'function', function: t })), tool_choice: 'auto' }
        : {}),
    };
    const headers = this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {};
    if (onText) return this.stream(`${this.baseUrl}/chat/completions`, headers, body, signal, onText);
    const json = await postJson(`${this.baseUrl}/chat/completions`, headers, body, signal, this.fetchImpl, this.sleep);
    const msg = json.choices?.[0]?.message;
    if (!msg) throw new Error('Model service sent no answer.');
    return {
      content: msg.content || '',
      toolCalls: (msg.tool_calls || []).map((c, i) => ({
        id: c.id || `call_${i}`,
        name: c.function?.name,
        args: parseArgs(c.function?.arguments),
      })),
      ...(json.usage ? { usage: { inTok: json.usage.prompt_tokens || 0, outTok: json.usage.completion_tokens || 0 } } : {}),
    };
  }

  async stream(url, headers, body, signal, onText) {
    const res = await postStream(url, headers, { ...body, stream_options: { include_usage: true } }, signal, this.fetchImpl, this.sleep);
    let content = '';
    let usage;
    const calls = [];
    for await (const { data } of parseSSE(res)) {
      if (data === '[DONE]') break;
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      if (j.usage) usage = { inTok: j.usage.prompt_tokens || 0, outTok: j.usage.completion_tokens || 0 };
      const d = j.choices?.[0]?.delta;
      if (!d) continue;
      if (d.content) { content += d.content; onText(d.content); }
      for (const t of d.tool_calls || []) {
        const c = (calls[t.index ?? 0] ??= { id: '', name: '', raw: '' });
        if (t.id) c.id = t.id;
        if (t.function?.name) c.name += t.function.name;
        if (t.function?.arguments) c.raw += t.function.arguments;
      }
    }
    return {
      content,
      toolCalls: calls.filter(Boolean).map((c, i) => ({ id: c.id || `call_${i}`, name: c.name, args: parseArgs(c.raw) })),
      ...(usage ? { usage } : {}),
    };
  }
}

export class AnthropicModel {
  constructor({ baseUrl = PROVIDERS.anthropic.baseUrl, apiKey, model, fetchImpl = (...a) => globalThis.fetch(...a), sleep }) {
    if (!apiKey) throw new Error('Add your Anthropic key in Settings.');
    if (!model) throw new Error('Add a model name in Settings.');
    Object.assign(this, { baseUrl: baseUrl.replace(/\/+$/, ''), apiKey, model, fetchImpl, sleep });
  }

  toWire(messages) {
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const out = [];
    for (const m of messages) {
      if (m.role === 'system') continue;
      if (m.role === 'tool') {
        const block = { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content };
        const last = out[out.length - 1];
        if (last && last.role === 'user' && Array.isArray(last.content) && last.content[0]?.type === 'tool_result') {
          last.content.push(block);
        } else out.push({ role: 'user', content: [block] });
      } else if (m.role === 'assistant' && m.toolCalls?.length) {
        const blocks = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const c of m.toolCalls) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args || {} });
        out.push({ role: 'assistant', content: blocks });
      } else {
        out.push({ role: m.role, content: m.content });
      }
    }
    return { system, messages: out };
  }

  async chat({ messages, tools, signal, onText }) {
    const { system, messages: wire } = this.toWire(messages);
    const body = {
      model: this.model,
      max_tokens: 2048,
      system,
      messages: wire,
      ...(tools?.length
        ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) }
        : {}),
    };
    const headers = {
      'x-api-key': this.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    };
    if (onText) return this.stream(`${this.baseUrl}/messages`, headers, body, signal, onText);
    const json = await postJson(`${this.baseUrl}/messages`, headers, body, signal, this.fetchImpl, this.sleep);
    const blocks = json.content || [];
    return {
      content: blocks.filter((b) => b.type === 'text').map((b) => b.text).join(''),
      toolCalls: blocks
        .filter((b) => b.type === 'tool_use')
        .map((b) => ({ id: b.id, name: b.name, args: b.input || {} })),
      ...(json.usage ? { usage: { inTok: json.usage.input_tokens || 0, outTok: json.usage.output_tokens || 0 } } : {}),
    };
  }

  async stream(url, headers, body, signal, onText) {
    const res = await postStream(url, headers, body, signal, this.fetchImpl, this.sleep);
    const blocks = [];
    const usage = { inTok: 0, outTok: 0 };
    for await (const { data } of parseSSE(res)) {
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      if (j.type === 'message_start') usage.inTok = j.message?.usage?.input_tokens || 0;
      else if (j.type === 'message_delta') usage.outTok = j.usage?.output_tokens || usage.outTok;
      else if (j.type === 'content_block_start') blocks[j.index] = { ...j.content_block, text: j.content_block.text || '', raw: '' };
      else if (j.type === 'content_block_delta') {
        const b = (blocks[j.index] ??= { type: 'text', text: '', raw: '' });
        if (j.delta.type === 'text_delta') { b.text += j.delta.text; onText(j.delta.text); }
        else if (j.delta.type === 'input_json_delta') b.raw += j.delta.partial_json;
      } else if (j.type === 'error') throw new Error(`Model service said: ${j.error?.message || 'stream error'}`);
    }
    const done = blocks.filter(Boolean);
    return {
      content: done.filter((b) => b.type === 'text').map((b) => b.text).join(''),
      toolCalls: done.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: parseArgs(b.raw) })),
      usage,
    };
  }
}

// ---------------------------------------------------------------------------------------
// Offline mode: no AI at all. A small command reader that works with no internet and no key.
// It is deliberately plain. It is the floor Jini always has, and it makes the whole
// pipeline (gate, journal, undo) testable without any model.
// ---------------------------------------------------------------------------------------

export const OFFLINE_HELP = [
  'I am in offline mode, so I understand these commands.',
  '',
  'Notes and tasks',
  '- remember <fact>',
  '- what do you remember about <topic>',
  '- note: <text>  /  find notes <words>',
  '- task: <title>  /  list tasks  /  done <words>',
  '',
  'Your day',
  '- my day  /  plan tomorrow',
  '- promise to Amina: send CV by friday  /  promises',
  '- habit add <name>  /  habit done <name>  /  habits',
  '- review (study cards)',
  '',
  'Money',
  '- spent 500 on lunch  /  received 20000 from salary',
  '- my money  /  who owes',
  '',
  'Quick answers',
  '- calc <sum>  /  what time is it',
  '- convert 60 mph to km/h  /  tyre 205/55R16',
  '',
  'Add an AI in Settings for open-ended help.',
].join('\n');

export class OfflineModel {
  async chat({ messages }) {
    const lastUser = [...messages].map((m, i) => ({ m, i })).reverse().find((x) => x.m.role === 'user');
    const after = lastUser ? messages.slice(lastUser.i + 1) : [];
    const toolMsgs = after.filter((m) => m.role === 'tool');
    if (toolMsgs.length) {
      const text = toolMsgs
        .map((m) => (m.ok === false ? formatResult(m.name, { error: m.content }) : formatResult(m.name, m.data)))
        .join('\n\n');
      return { content: text, toolCalls: [] };
    }
    return this.plan(lastUser?.m.content || '');
  }

  plan(input) {
    const text = input.trim();
    const call = (name, args = {}) => ({ id: `off_${name}`, name, args });
    const reply = (...calls) => ({ content: '', toolCalls: calls });
    const say = (content) => ({ content, toolCalls: [] });
    let m;

    if (/^(?:my day|what(?:'s| is) my day|(?:plan|schedule) (?:my )?(?:day|today)|brief me|life brief)\b/i.test(text)) return reply(call('life_brief'));
    if ((m = text.match(/^(?:plan|schedule) (?:my )?(tomorrow|kesho|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i))) return reply(call('plan_day', { date: m[1] }));
    if (/^(?:plan|show) (?:my )?week\b/i.test(text)) return reply(call('plan_week'));
    if ((m = text.match(/^(?:i )?(?:spent|paid)\s+([\d.,]+)\s*(?:on|for)?\s*(.*)$/i)) && Number(m[1].replace(/,/g, '')) > 0) return reply(call('money_add', { kind: 'expense', amount: Number(m[1].replace(/,/g, '')), category: (m[2] || 'other').trim().split(/\s+/).slice(-1)[0] || 'other', note: m[2] || '' }));
    if ((m = text.match(/^(?:i )?(?:received|earned|got paid)\s+([\d.,]+)\s*(?:for|from)?\s*(.*)$/i)) && Number(m[1].replace(/,/g, '')) > 0) return reply(call('money_add', { kind: 'income', amount: Number(m[1].replace(/,/g, '')), category: 'income', note: m[2] || '' }));
    if (/^(?:how much (?:did i|have i) spen[dt]|money summary|my money|budget)\b/i.test(text)) return reply(call('money_summary'));
    if (/^(?:who owes|my debts|debts)\b/i.test(text)) return reply(call('debt_list'));
    if ((m = text.match(/^promise(?: to)?\s+([A-Za-z][\w ]{0,30}?)\s*:\s*(.+?)(?:\s+by\s+(.+))?$/i))) return reply(call('promise_add', { who: m[1].trim(), text: m[2].trim(), ...(m[3] ? { due: m[3].trim() } : {}) }));
    if (/^(?:my )?promises$/i.test(text)) return reply(call('promise_list'));
    if ((m = text.match(/^habit (?:done|check)\s+(.+)$/i))) return reply(call('habit_check', { name: m[1].trim() }));
    if ((m = text.match(/^habit add\s+(.+)$/i))) return reply(call('habit_add', { name: m[1].trim() }));
    if (/^(?:my )?habits$/i.test(text)) return reply(call('habit_status'));
    if (/^(?:review|study|flash ?cards?)$/i.test(text)) return reply(call('card_review'));
    if ((m = text.match(/^convert\s+(-?[\d.]+)\s*([^\s]+)\s+(?:to|in|into)\s+([^\s]+)$/i))) return reply(call('convert_units', { value: Number(m[1]), from: m[2], to: m[3] }));
    if ((m = text.match(/^tyre\s+(\d{3}\/\d{2}\s*Z?R\s*\d{2})$/i))) return reply(call('tyre_size', { code: m[1] }));
    if (/^\/?(morning[- ]?brief|brief|good morning)\b/i.test(text)) {
      return reply(call('time_now'), call('task_list', { status: 'open' }));
    }
    if ((m = text.match(/^remember(?:\s+that)?[:\s]+([\s\S]+)$/i))) return reply(call('remember', { text: m[1].trim() }));
    if ((m = text.match(/^(?:what do you (?:know|remember)(?: about)?|recall|search memory(?: for)?)[:\s]*([\s\S]*)$/i))) {
      return reply(call('recall', { query: m[1].trim() }));
    }
    if ((m = text.match(/^forget\s+(\S+)$/i))) return reply(call('forget', { id: m[1] }));
    if ((m = text.match(/^(?:find|search) notes?(?: for)?[:\s]+([\s\S]+)$/i))) return reply(call('note_search', { query: m[1].trim() }));
    if ((m = text.match(/^note[:\s]+([\s\S]+)$/i))) {
      const body = m[1].trim();
      return reply(call('note_add', { title: body.split('\n')[0].slice(0, 48), body }));
    }
    if (/^(?:list|show)(?: my)?(?: open)? tasks?$/i.test(text)) return reply(call('task_list', { status: 'open' }));
    if ((m = text.match(/^(?:done|complete|finish)(?: task)?[:\s]+([\s\S]+)$/i))) return reply(call('task_done', { title: m[1].trim() }));
    if ((m = text.match(/^(?:add )?(?:task|todo)[:\s]+([\s\S]+)$/i))) return reply(call('task_add', { title: m[1].trim() }));
    if ((m = text.match(/^(?:calc(?:ulate)?|what(?:'s| is))[:\s]+([\s\S]+)$/i)) && /\d/.test(m[1]) && /^[\d\s+\-*/%^().,×÷a-z]+$/i.test(m[1])) {
      return reply(call('calc', { expression: m[1].replace(/\?+$/, '').trim() }));
    }
    if (/^[\d\s+\-*/%^().,×÷]+$/.test(text) && /\d/.test(text) && /[+\-*/%^×÷]/.test(text)) {
      return reply(call('calc', { expression: text }));
    }
    if (text.split(/\s+/).length <= 8 && /\b(time|date|today)\b/i.test(text)) return reply(call('time_now'));
    return say(OFFLINE_HELP);
  }
}

export function createModel(config, fetchImpl, sleep) {
  const { provider = 'offline', baseUrl, apiKey, model } = config || {};
  if (provider === 'offline') return new OfflineModel();
  if (provider === 'anthropic') return new AnthropicModel({ baseUrl: baseUrl || undefined, apiKey, model, fetchImpl, sleep });
  const url = baseUrl || PROVIDERS[provider]?.baseUrl;
  return new OpenAICompatible({ baseUrl: url, apiKey, model, fetchImpl, sleep });
}
