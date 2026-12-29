import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createDecipheriv, hkdfSync } from 'node:crypto';
import { relay } from '../relay.mjs';
import { channel, freshSecret, parseInvite, LIMIT } from '../web/packet.mjs';
import { connect } from '../web/client.mjs';

const room = '0123456789abcdef'.repeat(2);
const secret = freshSecret();

async function fixture(t, config) {
  const server = relay(config);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const capture = [];
  const request = (body, source=origin) => fetch(origin + '/v1', {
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
  assert.ok(a.ready && b.ready);
  const text = 'ಬೆಂಗಳೂರು 💌\n<em>plain text</em>';
  await a.send(text);
  await b.send('Letter received');
  assert.deepEqual(await a.poll(), ['Letter received']);
  assert.deepEqual(await b.poll(), [text]);
  assert.deepEqual(await b.poll(), []);
  for (const value of [parseInvite(invitation).secret, 'ಬೆಂಗಳೂರು', 'Letter received'])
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
  for (const bad of ['FL2.bad', '', 'FL1.'+'0'.repeat(144), 'FL1.abc.abc.abc'])
    await assert.rejects(connect(bad, () => assert.fail('unexpected request')), /FL1/);
});

test('independent Node crypto implementation reads Foldline 1 wire format', async () => {
  const sender = await channel(room,secret,'host');
  const data = await sender.seal('interoperability');
  const key = hkdfSync('sha256',Buffer.from(secret,'hex'),Buffer.from(room,'hex'),'foldline/1/host',32);
  const reader = createDecipheriv('aes-256-gcm',key,Buffer.from(data.iv,'hex'));
  reader.setAAD(Buffer.from('foldline/1/'+room+'/host/1'));
  const box = Buffer.from(data.box,'hex');
  reader.setAuthTag(box.subarray(-16));
  assert.equal(Buffer.concat([reader.update(box.subarray(0,-16)),reader.final()]).toString(),'interoperability');
});

test('reject altered ciphertext, replay, reflection, out-of-order packets and wrong room or key', async () => {
  const a = await channel(room,secret,'host');
  const b = await channel(room,secret,'guest');
  const first = await a.seal('one'), second = await a.seal('two');
  await assert.rejects(b.open(second));
  await assert.rejects(b.open({...second,n:1}));
  const flip = first.box[0]==='a'?'b':'a';
  await assert.rejects(b.open({...first,box:flip+first.box.slice(1)}));
  await assert.rejects(a.open(first));
  await assert.rejects((await channel(room,freshSecret(),'guest')).open(first));
  await assert.rejects((await channel('f'.repeat(32),secret,'guest')).open(first));
  assert.equal(b.read,0);
  assert.equal(await b.open(first),'one');
  await assert.rejects(b.open(first));
  assert.equal(await b.open(second),'two');
});

test('enforce size in bytes, plus a fixed per-side send budget', async () => {
  const a = await channel(room,secret,'host');
  await assert.rejects(a.seal('  '));
  await assert.rejects(a.seal('💌'.repeat(513)));
  for (let i=1;i<=LIMIT;i++) assert.equal((await a.seal('💌'.repeat(512))).n,i);
  await assert.rejects(a.seal('over'));
});

test('relay enforces order, ticket separation, schemas and expiry', async t => {
  let now = 0;
  const {rpc} = await fixture(t,{now:()=>now,maxRooms:1});
  const a = await rpc({op:'create'});
  await assert.rejects(rpc({op:'create'}), /429/);
  const {room,auth,ticket} = a;
  await assert.rejects(rpc({op:'poll',room,auth:ticket,after:0}), /410/);
  const guest = await rpc({op:'join',room,auth:ticket});
  const packet = await (await channel(room,secret,'host')).seal('one');
  const send = packet=>rpc({op:'send',room,auth,packet});
  await assert.rejects(send({...packet,extra:true}), /400/);
  await assert.rejects(send({...packet,n:2}), /409/);
  await send(packet);
  await assert.rejects(send(packet), /409/);
  now = 900000;
  await assert.rejects(rpc({op:'poll',room,auth:guest.auth,after:0}), /410/);
  assert.ok((await rpc({op:'create'})).room);
});

test('an unconfirmed send stops the client from advancing', async t => {
  const {rpc} = await fixture(t);
  const a = await connect(null,rpc);
  const b = await connect(a.invite,async p => {
    const result = await rpc(p);
    if (p.op === 'send') throw Error('lost acknowledgement');
    return result;
  });
  await assert.rejects(b.send('delivery uncertain'), /uncertain/);
  await assert.rejects(b.send('next'));
  assert.deepEqual(await a.poll(), ['delivery uncertain']);
});

test('serve only the client, enforce origin, reject malformed and oversized requests', async t => {
  const {origin, request} = await fixture(t);
  for (const path of ['/','/style.css','/app.mjs','/packet.mjs','/client.mjs']) {
    const res = await fetch(origin+path);
    assert.equal(res.status,200);
    assert.match(res.headers.get('content-security-policy'),/frame-ancestors 'none'/);
    assert.equal(res.headers.get('cache-control'),'no-store');
    assert.ok((await res.text()).length);
  }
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
    const req = httpRequest(origin+'/v1',{
      method:'POST',headers:{Host:'test.example.org',Origin:originHeader,'Content-Type':'application/json'}
    },res=>{res.resume();resolve(res.statusCode);});
    req.on('error',reject);
    req.end(JSON.stringify({op:'create'}));
  });
  assert.equal(await viaProxy('https://wrong.example.org'),403);
  assert.equal(await viaProxy(externalOrigin),201);
});

test('published interoperability fixture opens in the browser module', async () => {
  const {readFileSync} = await import('node:fs');
  const v = JSON.parse(readFileSync(new URL('./vector.json',import.meta.url)));
  const guest = await channel(v.room,v.secret,'guest');
  assert.equal(await guest.open(v.packet), v.text);
});
