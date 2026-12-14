// The phone's side of the link to Jini Core: check in, approve or deny requests, see missions, sync the vault.
export class CoreClient {
  constructor({ url, token, fetchImpl = (...a) => globalThis.fetch(...a) }) {
    let u;
    try { u = new URL(url); } catch { throw new Error('That is not a valid Core address.'); }
    if (!/^https?:$/.test(u.protocol)) throw new Error('The Core address must start with http:// or https://');
    if (!token) throw new Error('Add your Core access token.');
    Object.assign(this, { base: u.origin, token, fetchImpl });
  }

  async call(method, path, body, headers = {}) {
    let res;
    try {
      res = await this.fetchImpl(this.base + path, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Error('Could not reach Core. Is it running, and is this device on the same network? A page opened over https cannot talk to a plain http address on your network.');
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    if (res.status === 401) throw new Error('Core did not accept that token.');
    if (res.status === 429) throw new Error('Core is asking you to wait a minute (too many wrong tokens).');
    if (!res.ok) { const e = new Error(json?.error || `Core said ${res.status}.`); e.status = res.status; e.body = json; throw e; }
    return json;
  }

  state() { return this.call('GET', '/api/state'); }
  approvals() { return this.call('GET', '/api/approvals'); }
  decide(id, decision) { return this.call('POST', `/api/approvals/${id}`, { decision }); }
  missions() { return this.call('GET', '/api/missions'); }
  missionAction(id, action) { return this.call('POST', `/api/missions/${id}/${action}`); }
  createMission(spec) { return this.call('POST', '/api/missions', spec); }
  async pushVault(vault) {
    let rev = '';
    try { rev = String((await this.call('GET', '/api/vault')).rev); } catch (e) { if (e.status !== 404) throw e; }
    return this.call('PUT', '/api/vault', vault, rev ? { 'if-match': rev } : {});
  }
  pullVault() { return this.call('GET', '/api/vault'); }
}
