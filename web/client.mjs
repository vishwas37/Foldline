import { LIMIT, REQUEST_TIMEOUT_MS } from './packet.mjs';
import { parseWire, validReply, POLL_BYTES, REQUEST_BYTES } from './wire.mjs';
import { offer, accept } from './handshake.mjs';

// Limit decoded bytes too. A missing Content-Length is normal with streaming.
async function responseBody(res, request) {
  const max = request.op === 'poll' ? POLL_BYTES : REQUEST_BYTES;
  const type = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!res.body || type !== 'application/json' || Number(res.headers.get('content-length')) > max) {
    void res.body?.cancel().catch(() => {});
    throw Error('Invalid relay response.');
  }
  const reader = res.body.getReader();
  let data = new Uint8Array(Math.min(max, 4096));
  let length = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (length + value.length > max) {
        void reader.cancel().catch(() => {});
        throw Error('Oversized relay response.');
      }
      if (length + value.length > data.length) {
        const next = new Uint8Array(Math.min(max, Math.max(data.length * 2, length + value.length)));
        next.set(data);
        data = next;
      }
      data.set(value, length);
      length += value.length;
    }
  } finally { reader.releaseLock(); }
  // Never surface JSON parser diagnostics, which can contain response text.
  try {
    const result = parseWire(data.subarray(0, length));
    if (validReply(request, result)) return result;
  } catch {}
  throw Error('Invalid relay response.');
}

export async function post(payload, signal) {
  // One deadline covers both the request and reading the response body.
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const pending = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const options = {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
    credentials:'omit', cache:'no-store', referrerPolicy:'no-referrer', redirect:'error', keepalive:payload.op === 'end', signal:pending
  };
  try {
    let res;
    try {
      res = await fetch('/v2', options);
    } catch (err) {
      // A stale connection may close before headers arrive. Polling the same
      // cursor does not consume packets. Never repeat a send or admission.
      if (payload.op !== 'poll' || pending.aborted || err?.name !== 'TypeError') throw err;
      res = await fetch('/v2', options);
    }
    if (res.status !== (payload.op === 'create' ? 201 : 200)) {
      void res.body?.cancel().catch(() => {});
      if (res.status === 410) throw Error('Room closed, invitation used or access expired.');
      if (res.status === 429 || res.status === 503) throw Error('The relay is busy. Try again later.');
      throw Error('The relay rejected the request.');
    }
    return await responseBody(res, payload);
  } catch (err) {
    // A timeout while reading the body can surface as a generic AbortError.
    if (pending.aborted) throw pending.reason;
    throw err;
  }
}

export async function connect(invite = null, rpc = post, signal) {
  const controller = new AbortController();
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const request = payload => rpc(payload, active);
  let exchange = invite === null ? await offer(request) : await accept(invite, request);
  invite = null;
  const {room, auth, until} = exchange;
  let keys, done = false, pending = false, polling = false, closing;
  const call = (op, fields) => request({op, room, auth, ...fields});
  function end() {
    if (!closing) {
      done = true;
      signal?.removeEventListener('abort', cancel);
      controller.abort();
      exchange?.destroy?.();
      exchange = keys = null;
      // Teardown must survive cancellation of ordinary requests. Multiple
      // failures in the same session share a single cleanup attempt.
      closing = Promise.resolve().then(() => rpc({op:'end', room, auth}));
    }
    return closing;
  }
  function cancel() { void end().catch(() => {}); }
  signal?.addEventListener('abort', cancel, {once:true});
  if (!Number.isSafeInteger(until) || signal?.aborted) {
    void end().catch(() => {});
    throw Error('Room unavailable.');
  }
  return {
    until,
    get invite() { return exchange?.invite ?? null; },
    get remaining() { return keys ? LIMIT - keys.sent : 0; },
    get ready() { return !!keys && !done; },
    async poll() {
      if (done || polling) throw Error('Session unavailable.');
      polling = true;
      try {
        const result = await call('poll', {after:keys?.read ?? 0});
        if (done || !Array.isArray(result.packets)) throw Error('Invalid session.');
        if (!keys) {
          if (!result.handshake) {
            if (result.packets.length) throw Error('Premature packet.');
            return [];
          }
          const verified = await exchange.finish(result.handshake);
          if (done) throw Error('Room closed.');
          keys = verified;
          exchange = null;
        }
        const messages = [];
        if (result.packets.length > LIMIT - keys.read) throw Error('Invalid packet count.');
        for (const packet of result.packets) {
          if (done || active.aborted) throw Error('Room closed.');
          messages.push(await keys.open(packet));
        }
        if (done) throw Error('Room closed.');
        return messages;
      } catch (err) {
        // Invalidate this seat even if the relay cannot be reached.
        void end().catch(() => {});
        throw err;
      } finally { polling = false; }
    },
    async send(text) {
      if (done || !keys || pending) throw Error('Wait for the other tab or the pending send.');
      pending = true;
      try {
        const packet = await keys.seal(text);
        if (done) throw Error('Room closed.');
        try {
          await call('send', {packet});
          if (done || active.aborted) throw Error('Room closed.');
        } catch {
          void end().catch(() => {});
          throw Error('Delivery uncertain. Start a fresh room.');
        }
      } finally { pending = false; }
    },
    end
  };
}
