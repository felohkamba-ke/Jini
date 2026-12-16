// A small WebSocket server (RFC 6455) so the phone companion app can connect to Jini Core. No dependencies.
// The token is never sent: the server sends a fresh random nonce and the phone answers with HMAC-SHA256(token, nonce).

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME = 1_000_000;

export function encodeFrame(opcode, payload, mask = false) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const head = [0x80 | opcode];
  const m = mask ? 0x80 : 0;
  if (data.length < 126) head.push(m | data.length);
  else if (data.length < 65536) head.push(m | 126, data.length >> 8, data.length & 255);
  else { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(data.length)); head.push(m | 127, ...b); }
  if (!mask) return Buffer.concat([Buffer.from(head), data]);
  const key = randomBytes(4), out = Buffer.from(data);
  for (let i = 0; i < out.length; i++) out[i] ^= key[i % 4];
  return Buffer.concat([Buffer.from(head), key, out]);
}

// Incremental parser. Returns frames { opcode, payload } and keeps leftovers.
export class FrameParser {
  constructor({ requireMask }) { this.buf = Buffer.alloc(0); this.requireMask = requireMask; this.partial = null; }
  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out = [];
    for (;;) {
      if (this.buf.length < 2) break;
      const b0 = this.buf[0], b1 = this.buf[1];
      if (b0 & 0x70) throw new Error('Unsupported extension bits.');
      const fin = !!(b0 & 0x80), opcode = b0 & 0x0f, masked = !!(b1 & 0x80);
      if (this.requireMask && !masked) throw new Error('Client frames must be masked.');
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (this.buf.length < 4) break; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (this.buf.length < 10) break; const big = this.buf.readBigUInt64BE(2); if (big > BigInt(MAX_FRAME)) throw new Error('Frame too large.'); len = Number(big); off = 10; }
      if (len > MAX_FRAME) throw new Error('Frame too large.');
      if (this.buf.length < off + (masked ? 4 : 0) + len) break;
      let payload = this.buf.subarray(off + (masked ? 4 : 0), off + (masked ? 4 : 0) + len);
      if (masked) { const key = this.buf.subarray(off, off + 4); payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= key[i % 4]; }
      this.buf = this.buf.subarray(off + (masked ? 4 : 0) + len);
      if (opcode >= 8) { if (!fin || len > 125) throw new Error('Bad control frame.'); out.push({ opcode, payload }); continue; }
      if (opcode === 0) { if (!this.partial) throw new Error('Unexpected continuation.'); this.partial.parts.push(payload); if (Buffer.concat(this.partial.parts).length > MAX_FRAME) throw new Error('Message too large.'); if (fin) { out.push({ opcode: this.partial.opcode, payload: Buffer.concat(this.partial.parts) }); this.partial = null; } continue; }
      if (fin) out.push({ opcode, payload }); else this.partial = { opcode, parts: [payload] };
    }
    return out;
  }
}

export const proof = (token, nonce) => createHmac('sha256', token).update(nonce).digest('hex');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

export function createDeviceServer({ token, path = '/device', requestTimeoutMs = 15000, authTimeoutMs = 5000 }) {
  if (!token || token.length < 24) throw new Error('The device token must be at least 24 characters.');
  let current = null; // { socket, authed }
  const pending = new Map();
  let nextId = 1;

  function drop(c) { if (current === c) current = null; for (const [id, p] of pending) if (p.conn === c) { clearTimeout(p.timer); pending.delete(id); p.reject(new Error('The phone disconnected.')); } try { c.socket.destroy(); } catch { /* gone */ } }

  function onUpgrade(req, socket) {
    const key = req.headers['sec-websocket-key'];
    if (new URL(req.url, 'http://x').pathname !== path || !key || req.headers.upgrade?.toLowerCase() !== 'websocket') { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    const accept = createHash('sha1').update(key + GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const conn = { socket, authed: false, nonce: randomBytes(16).toString('hex'), parser: new FrameParser({ requireMask: true }) };
    const sendJson = (o) => socket.write(encodeFrame(1, JSON.stringify(o)));
    sendJson({ type: 'hello', nonce: conn.nonce });
    const authTimer = setTimeout(() => { if (!conn.authed) { socket.write(encodeFrame(8, Buffer.from([0x03, 0xe8]))); drop(conn); } }, authTimeoutMs);
    authTimer.unref?.();

    socket.on('data', (chunk) => {
      let frames;
      try { frames = conn.parser.push(chunk); } catch { drop(conn); return; }
      for (const f of frames) {
        if (f.opcode === 8) { socket.write(encodeFrame(8, f.payload.subarray(0, 2))); drop(conn); return; }
        if (f.opcode === 9) { socket.write(encodeFrame(10, f.payload)); continue; }
        if (f.opcode === 10 || f.opcode !== 1) continue;
        let m; try { m = JSON.parse(f.payload.toString('utf8')); } catch { drop(conn); return; }
        if (!conn.authed) {
          if (m.type === 'auth' && same(m.proof, proof(token, conn.nonce))) {
            clearTimeout(authTimer); conn.authed = true;
            if (current) { try { current.socket.destroy(); } catch { /* old one */ } }
            current = conn; sendJson({ type: 'ready' });
          } else { drop(conn); return; }
        } else if (m.id && pending.has(m.id)) {
          const p = pending.get(m.id); clearTimeout(p.timer); pending.delete(m.id); p.resolve(m);
        }
      }
    });
    socket.on('close', () => { clearTimeout(authTimer); drop(conn); });
    socket.on('error', () => drop(conn));
  }

  return {
    attach(server) { server.on('upgrade', onUpgrade); },
    connected: () => !!current?.authed,
    transport: {
      send(msg) {
        if (!current?.authed) return Promise.reject(new Error('The phone is not connected.'));
        const id = String(nextId++), conn = current;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => { pending.delete(id); reject(new Error('The phone did not answer in time.')); }, requestTimeoutMs);
          pending.set(id, { resolve, reject, timer, conn });
          conn.socket.write(encodeFrame(1, JSON.stringify({ ...msg, id })));
        });
      },
    },
    close() { if (current) drop(current); },
  };
}

// A client for tests (and a reference for people writing the phone app).
export function connectTestClient({ port, host = '127.0.0.1', path = '/device', token, onMessage = null, badProof = false, noAuth = false }) {
  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString('base64');
    const req = http.request({ port, host, path, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' } });
    req.on('upgrade', (res, socket, head) => {
      const want = createHash('sha1').update(key + GUID).digest('base64');
      if (res.headers['sec-websocket-accept'] !== want) return reject(new Error('Bad accept key.'));
      const parser = new FrameParser({ requireMask: false });
      const client = { socket, messages: [], closed: false, send: (o) => socket.write(encodeFrame(1, JSON.stringify(o), true)), sendRaw: (buf) => socket.write(buf) };
      let resolveReady; client.ready = new Promise((r) => { resolveReady = r; });
      const handle = (chunk) => {
        for (const f of parser.push(chunk)) {
          if (f.opcode === 8) { client.closed = true; continue; }
          if (f.opcode === 9) { socket.write(encodeFrame(10, f.payload, true)); continue; }
          if (f.opcode !== 1) continue;
          const m = JSON.parse(f.payload.toString('utf8'));
          client.messages.push(m);
          if (m.type === 'hello') { if (!noAuth) client.send({ type: 'auth', proof: badProof ? 'nope' : proof(token, m.nonce) }); }
          else if (m.type === 'ready') resolveReady(true);
          else if (onMessage) onMessage(m, client);
        }
      };
      if (head?.length) handle(head);
      socket.on('data', handle);
      socket.on('close', () => { client.closed = true; resolveReady(false); });
      socket.on('error', () => {});
      resolve(client);
    });
    req.on('error', reject);
    req.end();
  });
}
