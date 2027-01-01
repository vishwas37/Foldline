import { createServer } from 'node:http';
import { parseWire, requestShape, REQUEST_BYTES } from './web/wire.mjs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {buildSync} from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validPacket, validKey, validProof, validToken, LIMIT, REQUEST_TIMEOUT_MS } from './web/packet.mjs';

// A stopped tab may never get a chance to send 'end'. Each seat must
// renew its own lease. Sends and polls from the other seat cannot extend it.
const IDLE_MS = 30_000;
const sameToken = (a,b) => validToken(a) && validToken(b) &&
  timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const inbox = () => ({ack:0, sent:0, packets:[]});
// Bound repeated poll responses per seat without keeping IP address records.
// Even an exhausted seat can close the room immediately.
function allowPoll(box, time) {
  const prior = box.last ?? time;
  box.last = Math.max(prior, time);
  box.credit = Math.min(16, (box.credit ?? 16) + (box.last - prior) / 500);
  if (box.credit < 1) return false;
  box.credit--;
  return true;
}
const token = size => randomBytes(size).toString('hex');
// Compile the locked, locally installed dependencies once. No remote script loads.
const bundle = buildSync({
  entryPoints:[fileURLToPath(new URL('./web/app.mjs', import.meta.url))],
  bundle:true, write:false, format:'esm', platform:'browser', target:'es2022'
}).outputFiles[0].contents;
const assets = new Map([['/app.mjs', {type:'text/javascript', data:bundle}]]);
for (const [file, type] of Object.entries({'index.html':'text/html', 'style.css':'text/css'})) {
  assets.set(file === 'index.html' ? '/' : '/' + file, {
    type, data: readFileSync(new URL('./web/' + file, import.meta.url))
  });
}

export function relay({ now = Date.now, maxRooms = 32, externalOrigin } = {}) {
  // For an isolated HTTPS test behind a locally trusted reverse proxy only.
  const site = externalOrigin === undefined ? null : new URL(externalOrigin);
  if (site && (site.protocol !== 'https:' || site.origin !== externalOrigin))
    throw Error('Use a canonical HTTPS origin without a trailing slash.');
  if (!Number.isSafeInteger(maxRooms) || maxRooms < 1 || maxRooms > 32) throw Error('Invalid room limit.');
  const rooms = new Map();
  let active = 0;
  function sweep() {
    const time = now();
    for (const [id, r] of rooms) {
      if (time >= r.until || time >= r.expires.host || time >= r.expires.guest)
        rooms.delete(id);
    }
  }
  const timer = setInterval(sweep, 5000).unref();
  const server = createServer({requestTimeout: REQUEST_TIMEOUT_MS, headersTimeout: 8000,
    connectionsCheckingInterval:1000, maxHeaderSize:8192, keepAliveTimeout:5000}, async (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), clipboard-read=()');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const reply = (status, value = {}) => {
      res.writeHead(status, {'Content-Type':'application/json'});
      res.end(JSON.stringify(value));
    };
    const host = site?.host ?? ('127.0.0.1:' + req.socket.localPort);
    const origin = site?.origin ?? ('http://' + host);
    const headers = req.headersDistinct;
    const single = (name, value) => headers[name]?.length === 1 && headers[name][0] === value;
    if (!single('host', host)) return reply(403);
    if (req.method === 'GET' && assets.has(req.url)) {
      const {data, type} = assets.get(req.url);
      res.writeHead(200, {'Content-Type': type + '; charset=utf-8'});
      return res.end(data);
    }
    if (req.method !== 'POST' || req.url !== '/v2') return reply(404);
    if (!single('origin',origin) || !single('content-type','application/json') ||
        (headers['sec-fetch-site'] && !single('sec-fetch-site','same-origin'))) return reply(403);
    if (headers['content-encoding']) return reply(415);
    if (Number(req.headers['content-length']) > REQUEST_BYTES || active >= 64) {
      res.setHeader('Connection','close');
      return reply(active >= 64 ? 503 : 413);
    }
    active++;
    res.once('close', () => { active--; });
    let body;
    try {
      const chunks = [];
      let count = 0;
      for await (const chunk of req) {
        count += chunk.length;
        if (count > REQUEST_BYTES) {
          res.setHeader('Connection','close');
          return reply(413);
        }
        chunks.push(chunk);
      }
      body = parseWire(Buffer.concat(chunks, count));
      if (!requestShape(body)) return reply(400);
    } catch { return reply(400); }

    if (res.destroyed || !req.complete) return;
    sweep();
    const { op, room, auth, packet, after, publicKey, ciphertext, proof } = body;
    if (op === 'create') {
      if (!validKey(publicKey)) return reply(400);
      if (rooms.size >= maxRooms) return reply(429);
      const id = token(16);
      const r = { publicKey, response:null, confirmation:null, host: token(24), ticket: token(24), guest: null, until: now() + 900000,
        expires: {host:now()+IDLE_MS, guest:Infinity},
        inbox: {guest: inbox(), host: inbox()} };
      rooms.set(id, r);
      return reply(201, {room:id, auth:r.host, ticket:r.ticket, until:r.until});
    }
    const r = rooms.get(room);
    if (!r || !validToken(auth)) return reply(410);
    if (op === 'offer' || op === 'join') {
      if (!sameToken(auth, r.ticket)) return reply(410);
      if (op === 'offer') return reply(200, {publicKey:r.publicKey});
      if (!validKey(ciphertext) || !validProof(proof)) return reply(400);
      r.response = {ciphertext, proof};
      r.publicKey = r.ticket = null;
      r.guest = token(24);
      r.expires.guest = now()+IDLE_MS;
      return reply(200, {auth:r.guest, until:r.until});
    }
    const side = sameToken(auth, r.host) ? 'host' : sameToken(auth, r.guest) ? 'guest' : null;
    if (!side) return reply(410);
    if (op === 'end') {
      rooms.delete(room);
      return reply(200);
    }
    if (op === 'confirm') {
      if (side !== 'host' || !r.response || r.confirmation) return reply(409);
      if (!validProof(proof)) return reply(400);
      r.confirmation = {proof};
      r.response = null;
      return reply(200);
    }
    if (op === 'poll') {
      const inbox = r.inbox[side];
      if (!Number.isInteger(after) || after < inbox.ack || after > inbox.sent) return reply(400);
      if (!allowPoll(inbox, now())) return reply(429);
      // Only a subsequent authenticated cursor releases packets. If the
      // previous response was lost, retrying its cursor still returns them.
      inbox.packets.splice(0, after - inbox.ack);
      inbox.ack = after;
      r.expires[side] = now()+IDLE_MS;
      const handshake = side === 'host' ? r.response : r.confirmation;
      return reply(200, {handshake, packets:inbox.packets});
    }
    if (op === 'send') {
      if (!r.confirmation || !validPacket(packet)) return reply(400);
      const inbox = r.inbox[side === 'host' ? 'guest' : 'host'];
      if (inbox.sent >= LIMIT || packet.n !== inbox.sent + 1) return reply(409);
      inbox.packets.push(packet);
      inbox.sent++;
      return reply(200);
    }
    return reply(400);
  });
  server.maxConnections = 128;
  server.maxRequestsPerSocket = 256;
  server.on('close', () => { clearInterval(timer); rooms.clear(); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const externalOrigin = process.env.FOLDLINE_ORIGIN;
  relay({externalOrigin}).listen(8787, '127.0.0.1', () => {
    console.log('Foldline listening on loopback. Site origin', externalOrigin ?? 'http://127.0.0.1:8787');
  });
}
