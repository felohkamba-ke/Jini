// Calls and texts (Twilio-style). Rules that never bend:
//  - Family and other essential contacts ALWAYS get through. They are never screened or declined.
//  - Jini always says it is an assistant, and never claims to be the owner.
//  - Nothing is recorded unless the owner turned it on AND the caller is told.
//  - Placing a call or sending a text is an external action, so it asks you first, showing the number and the reason.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { clip } from '../src/util.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
export const twiml = {
  say: (text) => `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${esc(text)}</Say></Response>`,
  gather: (text, action) => `<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="speech" action="${esc(action)}" speechTimeout="auto"><Say>${esc(text)}</Say></Gather></Response>`,
  dial: (number, text = '') => `<?xml version="1.0" encoding="UTF-8"?><Response>${text ? `<Say>${esc(text)}</Say>` : ''}<Dial>${esc(number)}</Dial></Response>`,
};

export function validateTwilioSignature(authToken, url, params, signature) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const want = createHmac('sha1', authToken).update(data).digest('base64');
  const a = Buffer.from(want), b = Buffer.from(String(signature || ''));
  return a.length === b.length && timingSafeEqual(a, b);
}

const digits = (n) => String(n || '').replace(/[^\d+]/g, '');
const E164 = /^\+[1-9]\d{6,14}$/;

export class CallPolicy {
  constructor({ essential = [], blocked = [], ownerName = 'the owner', recording = false } = {}) {
    this.essential = new Map(essential.map((c) => [digits(c.number), c.name]));
    this.blocked = new Set(blocked.map(digits));
    Object.assign(this, { ownerName, recording });
  }
  announcement() { return `Hello, this is Jini, an automated assistant for ${this.ownerName}.${this.recording ? ' This call may be recorded.' : ''}`; }
  decide(from) {
    const n = digits(from);
    if (this.essential.has(n)) return { action: 'put-through', who: this.essential.get(n), reason: 'essential contact' }; // checked first: nothing can block family
    if (this.blocked.has(n)) return { action: 'decline', reason: 'blocked number' };
    return { action: 'screen', reason: 'unknown caller' };
  }
  mayRecord(callerWasTold) { return this.recording === true && callerWasTold === true; }
}

const NEXT = { ringing: ['screening', 'relaying', 'ended'], screening: ['relaying', 'ended'], relaying: ['ended'], ended: [] };
export class CallSession {
  constructor({ id, from, policy, onLine = () => {}, now = () => new Date() }) {
    Object.assign(this, { id, from, policy, onLine, now });
    this.state = 'ringing';
    this.transcript = [];
    this.decision = policy.decide(from);
  }
  go(next) { if (!NEXT[this.state].includes(next)) throw new Error(`A call cannot go from ${this.state} to ${next}.`); this.state = next; }
  line(who, text) { const l = { ts: this.now().toISOString(), who, text: clip(text, 500) }; this.transcript.push(l); this.onLine(l); }
  answer() {
    if (this.decision.action === 'put-through') { this.go('relaying'); return { twiml: twiml.dial(this.policy.ownerNumber || '', `Putting you through to ${this.policy.ownerName}.`), put: true }; }
    if (this.decision.action === 'decline') { this.go('ended'); return { twiml: twiml.say('Sorry, this number cannot take your call.'), put: false }; }
    this.go('screening');
    const text = `${this.policy.announcement()} Please say who you are and why you are calling.`;
    this.line('jini', text);
    return { twiml: twiml.gather(text, `/calls/${this.id}/heard`), put: false };
  }
  heard(speech) {
    this.line('caller', speech);
    this.go('ended');
    return { twiml: twiml.say(`Thank you. I have passed your message to ${this.policy.ownerName}.`), summary: this.summary() };
  }
  summary() { return `Call from ${this.from}: ${this.transcript.filter((l) => l.who === 'caller').map((l) => l.text).join(' ') || '(no message)'}`; }
}

export class Twilio {
  constructor({ accountSid, getAuthToken, from, fetchImpl }) { Object.assign(this, { accountSid, getAuthToken, from, fetchImpl }); }
  async post(path, form) {
    const token = await this.getAuthToken();
    if (!this.accountSid || !token || !this.from) throw new Error('Calling is not set up. Add your Twilio details in Settings.');
    const res = await this.fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${this.accountSid}/${path}.json`, {
      method: 'POST',
      headers: { authorization: 'Basic ' + Buffer.from(`${this.accountSid}:${token}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Twilio said: ${String(data.message || res.status).slice(0, 120)}`);
    return data;
  }
  call({ to, twiml: t }) { return this.post('Calls', { To: to, From: this.from, Twiml: t }); }
  sms({ to, body }) { return this.post('Messages', { To: to, From: this.from, Body: body }); }
}

// Tools. Both are risk "external", so the gate asks every single time.
export function phoneTools({ twilio, policy }) {
  const check = (to) => { if (!E164.test(String(to))) throw new Error('Give the number with country code, like +254700000000.'); };
  return [
    { name: 'call_place', description: 'Phone someone as an assistant. You will be asked first. Say the number and the purpose.', risk: 'external',
      parameters: { type: 'object', properties: { to: { type: 'string', description: 'Number like +254700000000' }, purpose: { type: 'string', description: 'Why you are calling, in one sentence.' } }, required: ['to', 'purpose'] },
      async run({ to, purpose }) {
        check(to);
        const text = `${policy.announcement()} I am calling on behalf of ${policy.ownerName}. ${purpose}`;
        const r = await twilio.call({ to, twiml: twiml.say(clip(text, 600)) });
        return { result: { callSid: r.sid, to, purpose, announcedAsAssistant: true } };
      } },
    { name: 'sms_send', description: 'Send a text message. You will be asked first.', risk: 'external',
      parameters: { type: 'object', properties: { to: { type: 'string' }, body: { type: 'string' } }, required: ['to', 'body'] },
      async run({ to, body }) {
        check(to);
        const r = await twilio.sms({ to, body: clip(`${body}\n(Sent by Jini, an assistant for ${policy.ownerName})`, 600) });
        return { result: { sid: r.sid, to } };
      } },
  ];
}
