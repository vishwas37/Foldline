import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createDecipheriv, hkdfSync } from 'node:crypto';
import { relay } from '../relay.mjs';
import { channel, hex, bytes, LIMIT } from '../web/packet.mjs';
import { parseInvite, schedule } from '../web/handshake.mjs';
import { ml_kem1024_p384 as kem } from '@noble/post-quantum/hybrid.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { connect } from '../web/client.mjs';

const room = '0123456789abcdef'.repeat(2);
const freshSecret = () => crypto.getRandomValues(new Uint8Array(64));
const secret = freshSecret();
const salt = crypto.getRandomValues(new Uint8Array(48));
const dataChannel = async (room, secret, side) => channel(room,
  await crypto.subtle.importKey('raw',secret,'HKDF',false,['deriveKey']),salt,side);
const create = {op:'create',publicKey:'01'.repeat(1665)};
const flipFirst = s => (s[0] === '0' ? '1' : '0') + s.slice(1);


async function fixture(t, config) {
  const server = relay(config);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const capture = [];
  const request = (body, source=origin) => fetch(origin + '/v2', {
    method:'POST', headers:{Origin:source,'Content-Type':'application/json'}, body
  });
  async function rpc(payload) {
    capture.push(payload);
    const res = await request(JSON.stringify(payload));
    if (!res.ok) throw Error(String(res.status));
    const data = await res.json();
    capture.push(data);
    return data;
  }
  return {origin, request, rpc, capture};
}

test('two clients exchange Unicode over the HTTP relay with no message key or text in transit', async t => {
  const {rpc,capture} = await fixture(t);
  const a = await connect(null,rpc);
  const invitation = a.invite;
  assert.ok(invitation);
  await assert.rejects(a.send('too early'));
  const b = await connect(invitation,rpc);
  assert.deepEqual(await a.poll(), []);
  assert.equal(a.invite, null);
  assert.equal(b.ready,false);
  await assert.rejects(b.send('too early'));
  assert.deepEqual(await b.poll(), []);
  assert.ok(capture.some(p=>p.op==='confirm'));
  assert.equal(capture.find(p=>p.op==='join').ciphertext.length,3330);
  assert.ok(a.ready && b.ready);
  const text = 'ಬೆಂಗಳೂರು 💌\n<em>plain text</em>';
  await a.send(text);
  await b.send('Letter received');
  assert.deepEqual(await a.poll(), ['Letter received']);
  assert.deepEqual(await b.poll(), [text]);
  assert.deepEqual(await b.poll(), []);
  for (const value of [hex(parseInvite(invitation).secret), 'ಬೆಂಗಳೂರು', 'Letter received'])
    assert.ok(!JSON.stringify(capture).includes(value));
  await b.end();
  await assert.rejects(a.poll(), /410/);
});

test('simultaneous invite claims give one guest and block reuse', async t => {
  const {rpc} = await fixture(t);
  const {invite} = await connect(null, rpc);
  const both = await Promise.allSettled([connect(invite,rpc),connect(invite,rpc)]);
  assert.equal(both.filter(r=>r.status === 'fulfilled').length, 1);
  await assert.rejects(connect(invite,rpc), /410/);
  const {room,ticket} = parseInvite(invite);
  await assert.rejects(rpc({op:'end',room,auth:ticket}), /410/);
});

test('bad invitations are rejected locally', async () => {
  for (const bad of ['FL2.bad', '', 'FL1.'+room+'.'+'a'.repeat(48)+'.'+'f'.repeat(64), 'FL1.abc.abc.abc'])
    await assert.rejects(connect(bad, () => assert.fail('unexpected request')), /FL2/);
});

test('independent Node crypto implementation reads Foldline 2 message format', async () => {
  const sender = await dataChannel(room,secret,'host');
  const data = await sender.seal('interoperability');
  const key = hkdfSync('sha384',secret,salt,'foldline/2/mlkem1024-p384/data/host',32);
  const reader = createDecipheriv('aes-256-gcm',key,Buffer.from(data.iv,'hex'));
  reader.setAAD(Buffer.from('foldline/2/mlkem1024-p384/'+room+'/host/1'));
  const box = Buffer.from(data.box,'hex');
  reader.setAuthTag(box.subarray(-16));
  assert.equal(Buffer.concat([reader.update(box.subarray(0,-16)),reader.final()]).toString(),'interoperability');
});

test('reject altered ciphertext, replay, reflection, out-of-order packets and wrong room or key', async () => {
  const a = await dataChannel(room,secret,'host');
  const b = await dataChannel(room,secret,'guest');
  const first = await a.seal('one'), second = await a.seal('two');
  await assert.rejects(b.open(second));
  await assert.rejects(b.open({...second,n:1}));
  const flip = first.box[0]==='a'?'b':'a';
  await assert.rejects(b.open({...first,box:flip+first.box.slice(1)}));
  await assert.rejects(a.open(first));
  await assert.rejects((await dataChannel(room,freshSecret(),'guest')).open(first));
  await assert.rejects((await dataChannel('f'.repeat(32),secret,'guest')).open(first));
  assert.equal(b.read,0);
  assert.equal(await b.open(first),'one');
  await assert.rejects(b.open(first));
  assert.equal(await b.open(second),'two');
});

test('enforce size in bytes, plus a fixed per-side send budget', async () => {
  const a = await dataChannel(room,secret,'host');
  await assert.rejects(a.seal('  '));
  await assert.rejects(a.seal('💌'.repeat(513)));
  for (let i=1;i<=LIMIT;i++) assert.equal((await a.seal('💌'.repeat(512))).n,i);
  await assert.rejects(a.seal('over'));
});

test('relay enforces order, ticket separation, schemas and expiry', async t => {
  let now = 0;
  const {rpc} = await fixture(t,{now:()=>now,maxRooms:1});
  const a = await rpc(create);
  await assert.rejects(rpc(create), /429/);
  const {room,auth,ticket} = a;
  await assert.rejects(rpc({op:'poll',room,auth:ticket,after:0}), /410/);
  await assert.rejects(rpc({op:'join',room,auth:ticket}), /400/);
  const proof = 'cd'.repeat(48);
  const guest = await rpc({op:'join',room,auth:ticket,proof,ciphertext:'aa'.repeat(1665)});
  const packet = await (await dataChannel(room,secret,'host')).seal('one');
  const send = packet=>rpc({op:'send',room,auth,packet});
  await assert.rejects(send(packet), /400/);
  await assert.rejects(rpc({op:'confirm',room,auth:guest.auth,proof}), /409/);
  await rpc({op:'confirm',room,auth,proof});
  await assert.rejects(rpc({op:'confirm',room,auth,proof}), /409/);
  await assert.rejects(send({...packet,extra:true}), /400/);
  await assert.rejects(send({...packet,n:2}), /409/);
  await send(packet);
  await assert.rejects(send(packet), /409/);
  now = 900000;
  await assert.rejects(rpc({op:'poll',room,auth:guest.auth,after:0}), /410/);
  assert.ok((await rpc(create)).room);
});

test('an unconfirmed send stops the client from advancing', async t => {
  const {rpc} = await fixture(t);
  const a = await connect(null,rpc);
  const b = await connect(a.invite,async p => {
    const result = await rpc(p);
    if (p.op === 'send') throw Error('lost acknowledgement');
    return result;
  });
  await a.poll();
  await b.poll();
  await assert.rejects(b.send('delivery uncertain'), /uncertain/);
  await assert.rejects(b.send('next'));
  assert.deepEqual(await a.poll(), ['delivery uncertain']);
});

test('serve only the client, enforce origin, reject malformed and oversized requests', async t => {
  const {origin, request} = await fixture(t);
  for (const path of ['/','/style.css','/app.mjs']) {
    const res = await fetch(origin+path);
    assert.equal(res.status,200);
    assert.match(res.headers.get('content-security-policy'),/frame-ancestors 'none'/);
    assert.equal(res.headers.get('cache-control'),'no-store');
    assert.ok((await res.text()).length);
  }
  assert.equal((await fetch(origin+'/v1',{method:'POST'})).status,404);
  assert.equal((await request('{"op":"create"}')).status,400);
  assert.equal((await fetch(origin+'/relay.mjs')).status,404);
  assert.equal((await request('{}','https://unrelated.invalid')).status,403);
  assert.equal((await request('{')).status,400);
  assert.equal((await request('x'.repeat(5010))).status,413);
});

test('optional HTTPS test origin requires an exact host and origin', async t => {
  for (const bad of ['http://example.org','https://example.org/path','https://example.org/'])
    assert.throws(()=>relay({externalOrigin:bad}));
  const externalOrigin = 'https://test.example.org';
  const {origin,request} = await fixture(t,{externalOrigin});
  assert.equal((await request('{}',externalOrigin)).status,403);
  const {request:httpRequest} = await import('node:http');
  const viaProxy = originHeader => new Promise((resolve,reject)=>{
    const req = httpRequest(origin+'/v2',{
      method:'POST',headers:{Host:'test.example.org',Origin:originHeader,'Content-Type':'application/json'}
    },res=>{res.resume();resolve(res.statusCode);});
    req.on('error',reject);
    req.end(JSON.stringify(create));
  });
  assert.equal(await viaProxy('https://wrong.example.org'),403);
  assert.equal(await viaProxy(externalOrigin),201);
});

test('published interoperability fixture opens in the browser module', async () => {
  const {readFileSync} = await import('node:fs');
  const v = JSON.parse(readFileSync(new URL('./vector.json',import.meta.url)));
  const {publicKey,secretKey} = kem.keygen(bytes(v.hostSeed));
  const {cipherText,sharedSecret} = kem.encapsulate(publicKey,bytes(v.guestRandom));
  const params = [v.room,v.ticket,hex(publicKey),hex(cipherText)];
  assert.equal(hex(new Uint8Array(await crypto.subtle.digest('SHA-384',publicKey))),v.fingerprint);
  const material = new TextEncoder().encode(['foldline/2/mlkem1024-p384',...params].join('/'));
  assert.equal(hex(new Uint8Array(await crypto.subtle.digest('SHA-384',material))),v.transcriptHash);
  const guest = await schedule(...params,sharedSecret,bytes(v.credential),'guest');
  const host = await schedule(...params,kem.decapsulate(cipherText,secretKey),bytes(v.credential),'host');
  assert.equal(guest.proof,v.guestProof);
  assert.equal(host.proof,v.hostProof);
  await assert.rejects(guest.verify(v.guestProof));
  assert.equal(await (await guest.verify(v.hostProof)).open(v.packet),v.text);
});

test('ML-KEM-1024 component interoperates with native Web Crypto in Node 24.8+', {
  skip: !crypto.subtle.decapsulateBits
}, async () => {
  const params = {name:'ML-KEM-1024'};
  const pair = await crypto.subtle.generateKey(params,true,['encapsulateBits','decapsulateBits']);
  const pk = new Uint8Array(await crypto.subtle.exportKey('raw-public',pair.publicKey));
  const {cipherText,sharedSecret} = ml_kem1024.encapsulate(pk);
  const native = await crypto.subtle.decapsulateBits(params,pair.privateKey,cipherText);
  assert.deepEqual(new Uint8Array(native),sharedSecret);
});

test('reject substituted host key before ticket redemption', async t => {
  const {rpc,capture} = await fixture(t);
  const host = await connect(null,rpc);
  await assert.rejects(connect(host.invite,async p=>{
    const response = await rpc(p);
    return {...response,publicKey:flipFirst(response.publicKey)};
  }),/verification/);
  assert.ok(!capture.some(p=>p.op==='join'));
});

for (const field of ['proof','ciphertext','credential']) {
  test('host refuses an altered guest '+field+' and discards its session', async t => {
    const {rpc,capture} = await fixture(t);
    const a = await connect(null,rpc);
    const parts = a.invite.split('.');
    if (field === 'credential') parts[3] = flipFirst(parts[3]);
    const b = await connect(parts.join('.'),p=>{
      if (p.op==='join' && field!=='credential') p[field] = flipFirst(p[field]);
      return rpc(p);
    });
    await assert.rejects(a.poll());
    assert.equal(a.ready,false);
    assert.equal(a.invite,null);
    assert.equal(b.ready,false);
    await assert.rejects(b.poll(), /410/);
    await assert.rejects(a.poll());
    assert.ok(!capture.some(p=>p.op==='confirm'));
  });
}

test('guest cannot send until the host proof is verified, even with pending data', async t => {
  const {rpc} = await fixture(t);
  const a = await connect(null,rpc);
  const b = await connect(a.invite,async p=>{
    const data = await rpc(p);
    if (p.op==='poll' && data.handshake) data.handshake.proof = flipFirst(data.handshake.proof);
    return data;
  });
  assert.deepEqual(await b.poll(),[]);
  await a.poll();
  await a.send('one');
  await assert.rejects(b.poll(),/verification/);
  await assert.rejects(b.send('two'));
  assert.equal(b.ready,false);
});

test('first packet can arrive with confirmation and long Unicode messages fit the relay', async t => {
  const {rpc} = await fixture(t);
  const a = await connect(null,rpc);
  const b = await connect(a.invite,rpc);
  await a.poll();
  const text = '💌'.repeat(512);
  await a.send(text);
  assert.deepEqual(await b.poll(),[text]);
  await b.send(text);
  assert.deepEqual(await a.poll(),[text]);
});

test('served client bundle handles two simulated tabs using the real HTTP relay', async t => {
  const {runInNewContext} = await import('node:vm');
  const {origin} = await fixture(t);
  const html = await (await fetch(origin+'/')).text();
  const code = await (await fetch(origin+'/app.mjs')).text();
  // Minimal DOM stubs exercise the bundled event handlers under Node.
  function tab() {
    const element = () => ({
      value:'', children:[], focus(){},
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren() { this.children = []; }
    });
    const ui = Object.fromEntries([...html.matchAll(/ id="(.*?)"/g)].map(m=>[m[1],element()]));
    let next;
    const fetchLocal = (path,init) => {
      assert.equal(path,'/v2');
      return fetch(origin+path,{...init,headers:{...init.headers,Origin:origin}});
    };
    runInNewContext(code, {
      crypto, TextEncoder, TextDecoder, AbortSignal, Uint8Array, Uint32Array, ArrayBuffer,
      DataView, fetch:fetchLocal, window:{addEventListener(){}},
      document:{getElementById:id=>ui[id], createElement:element},
      setTimeout(callback){next = callback;},clearTimeout(){next = null;}
    });
    ui.tick = async () => {
      for (let i=0; !next && i<200; i++) await new Promise(resolve=>setTimeout(resolve,5));
      assert.ok(next,ui.note.textContent || 'missing timer');
      const fn = next;
      next = null;
      await fn();
    };
    return ui;
  }
  const host = tab(), guest = tab();
  const event = {preventDefault() {}};
  await host.start.onclick();
  assert.match(host.invite.value,/^FL2\./);
  guest.code.value = host.invite.value;
  guest.join.onsubmit(event);
  for (let i=0; !guest.state.textContent && i<200; i++) await new Promise(resolve=>setTimeout(resolve,5));
  await host.tick();
  await guest.tick();
  assert.equal(host.conversation.hidden,false);
  assert.equal(guest.conversation.hidden,false);
  host.draft.value = 'message from the bundle';
  await host.compose.onsubmit(event);
  await guest.tick();
  assert.equal(guest.log.children[0].children[1].textContent,'message from the bundle');
  await guest.end.onclick();
  await host.tick();
  assert.equal(host.room.hidden,true);
});
