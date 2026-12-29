import { channel, freshSecret, parseInvite, LIMIT } from './packet.mjs';

export async function post(payload) {
  const res = await fetch('/v1', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
    credentials:'omit', redirect:'error', signal:AbortSignal.timeout(6000)
  });
  if (res.status === 410) throw Error('Room closed, invitation used or access expired.');
  if (res.status === 429) throw Error('The local relay is full. Try again later.');
  if (!res.ok) throw Error('The relay rejected the request.');
  return res.json();
}

export async function connect(invite = null, rpc = post) {
  const host = invite === null;
  const entry = host ? await rpc({op:'create'}) : parseInvite(invite);
  const {room, ticket} = entry;
  const secret = host ? freshSecret() : entry.secret;
  const keys = await channel(room, secret, host ? 'host' : 'guest');
  const {auth, until} = host ? entry : await rpc({op:'join', room, auth:ticket});
  let joined = !host, done = false, pending = false, polling = false;
  const call = (op, fields) => rpc({op, room, auth, ...fields});
  return {
    until,
    get invite() { return joined || done ? null : ['FL1',room,ticket,secret].join('.'); },
    get remaining() { return LIMIT - keys.sent; },
    get ready() { return joined && !done; },
    async poll() {
      if (done || polling) throw Error('Session unavailable.');
      polling = true;
      try {
        const result = await call('poll', {after:keys.read});
        joined = result.joined === true;
        const messages = [];
        for (const packet of result.packets) messages.push(await keys.open(packet));
        return messages;
      } finally { polling = false; }
    },
    async send(text) {
      if (done || !joined || pending) throw Error('Wait for the other tab or the pending send.');
      pending = true;
      try {
        const packet = await keys.seal(text);
        if (done) throw Error('Room closed.');
        // A lost acknowledgement leaves delivery ambiguous. Never reuse this session.
        try { await call('send', {packet}); }
        catch { done = true; throw Error('Delivery uncertain. Start a fresh room.'); }
      } finally { pending = false; }
    },
    async end() {
      done = true;
      await call('end');
    }
  };
}
