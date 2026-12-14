// Reads a streaming web response (server-sent events) and yields { event, data } pieces.
export async function* parseSSE(body) {
  const dec = new TextDecoder();
  let buf = '';
  const chunks = body[Symbol.asyncIterator] ? body : (async function* () {
    const r = body.getReader();
    for (;;) { const { done, value } = await r.read(); if (done) return; yield value; }
  })();
  const flush = function* (block) {
    let event = 'message';
    const data = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length) yield { event, data: data.join('\n') };
  };
  for await (const chunk of chunks) {
    buf += typeof chunk === 'string' ? chunk : dec.decode(chunk, { stream: true });
    buf = buf.replace(/\r\n/g, '\n');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      yield* flush(buf.slice(0, i));
      buf = buf.slice(i + 2);
    }
  }
  if (buf.trim()) yield* flush(buf);
}
