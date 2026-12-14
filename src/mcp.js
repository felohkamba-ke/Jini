// MCP client (Model Context Protocol over HTTP). Lets Jini use tools from other apps and services.
// Everything an MCP server says is untrusted: descriptions are trimmed, results are wrapped as data,
// and every call goes through the same approval gate. The owner sets how risky each server counts as.

import { parseSSE } from './sse.js';

const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f]+/g, ' ').slice(0, n);

export class McpClient {
  constructor({ url, token = '', fetchImpl = (...a) => globalThis.fetch(...a) }) {
    let u;
    try { u = new URL(url); } catch { throw new Error('That is not a valid server address.'); }
    if (!/^https?:$/.test(u.protocol)) throw new Error('The server address must start with http:// or https://');
    Object.assign(this, { url: u.href, token, fetchImpl, id: 0, session: null, ready: false });
  }

  async rpc(method, params, { notify = false } = {}) {
    const body = { jsonrpc: '2.0', method, ...(params ? { params } : {}), ...(notify ? {} : { id: ++this.id }) };
    const res = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        ...(this.session ? { 'mcp-session-id': this.session } : {}),
      },
      body: JSON.stringify(body),
    });
    const sid = res.headers?.get?.('mcp-session-id');
    if (sid) this.session = sid;
    if (!res.ok) throw new Error(`The server said ${res.status}.`);
    if (notify) return null;
    const type = res.headers?.get?.('content-type') || '';
    let msg;
    if (type.includes('text/event-stream')) {
      for await (const { data } of parseSSE(res.body)) {
        try { const j = JSON.parse(data); if (j.id === body.id) { msg = j; break; } } catch { /* skip */ }
      }
    } else msg = JSON.parse(await res.text());
    if (!msg) throw new Error('The server sent no answer.');
    if (msg.error) throw new Error(clean(msg.error.message, 300) || 'The server reported an error.');
    return msg.result;
  }

  async init() {
    if (this.ready) return;
    await this.rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'jini', version: '0.2.0' } });
    await this.rpc('notifications/initialized', null, { notify: true });
    this.ready = true;
  }

  async listTools() {
    await this.init();
    const out = [];
    let cursor;
    do {
      const r = await this.rpc('tools/list', cursor ? { cursor } : undefined);
      out.push(...(r.tools || []));
      cursor = r.nextCursor;
    } while (cursor && out.length < 200);
    return out;
  }

  async callTool(name, args) {
    await this.init();
    const r = await this.rpc('tools/call', { name, arguments: args || {} });
    const text = (r.content || []).map((c) => (c.type === 'text' ? c.text : `[${c.type} not shown]`)).join('\n');
    if (r.isError) throw new Error(clean(text, 300) || 'The tool reported an error.');
    return text;
  }
}

// Turns a server's tools into Jini tools. `risk` is chosen by the owner for the whole server.
export function mcpTools(client, serverName, remoteTools, risk = 'external') {
  const prefix = 'mcp_' + serverName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 16);
  return remoteTools.map((t) => {
    const name = `${prefix}_${String(t.name).toLowerCase().replace(/[^a-z0-9]+/g, '_')}`.slice(0, 64);
    return {
      name,
      risk,
      source: `mcp:${serverName}`,
      description: `[${serverName}] ${clean(t.description, 300)}`,
      parameters: t.inputSchema && t.inputSchema.type === 'object' ? t.inputSchema : { type: 'object', properties: {} },
      async run(args) {
        return { result: { text: await client.callTool(t.name, args) } };
      },
    };
  });
}
