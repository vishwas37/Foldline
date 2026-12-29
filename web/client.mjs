import { LIMIT } from './packet.mjs';
import { offer, accept } from './handshake.mjs';

export async function post(payload) {
  const res = await fetch('/v2', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
    credentials:'omit', redirect:'error', signal:AbortSignal.timeout(6000)
  });
  if (res.status === 410) throw Error('Room closed, invitation used or access expired.');
  if (res.status === 429) throw Error('The relay is full. Try again later.');
  if (!res.ok) throw Error('The relay rejected the request.');
  return res.json();
}

export async function connect(invite = null, rpc = post) {
  let exchange = invite === null ? await offer(rpc) : await accept(invite, rpc);
  invite = null;
  const {room, auth, until} = exchange;
  let keys, done = false, pending = false, polling = false;
  const call = (op, fields) => rpc({op, room, auth, ...fields});
  function discard() {
    done = true;
    exchange?.destroy?.();
    exchange = keys = null;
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
          let verified;
          try {
            verified = await exchange.finish(result.handshake);
          } catch (err) {
            // A failed handshake cannot be retried with this invitation.
            discard();
            try { await call('end'); } catch { /* Room expiry is the backstop. */ }
            throw err;
          }
          if (done) throw Error('Room closed.');
          keys = verified;
          exchange = null;
        }
        const messages = [];
        for (const packet of result.packets) messages.push(await keys.open(packet));
        return messages;
      } catch (err) { discard(); throw err; }
      finally { polling = false; }
    },
    async send(text) {
      if (done || !keys || pending) throw Error('Wait for the other tab or the pending send.');
      pending = true;
      try {
        const packet = await keys.seal(text);
        if (done) throw Error('Room closed.');
        // A lost acknowledgement leaves delivery ambiguous. Never reuse this session.
        try { await call('send', {packet}); }
        catch { discard(); throw Error('Delivery uncertain. Start a fresh room.'); }
      } finally { pending = false; }
    },
    async end() {
      discard();
      await call('end');
    }
  };
}
