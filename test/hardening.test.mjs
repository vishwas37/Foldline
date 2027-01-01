import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { relay } from '../relay.mjs';
import { post, connect } from '../web/client.mjs';
import { POLL_BYTES } from '../web/wire.mjs';

const create = {op:'create', publicKey:'aa'.repeat(1665)};
const proof = 'bb'.repeat(48);
const packet = n => ({n,iv:'cc'.repeat(12),box:'dd'.repeat(2064)});
const poll = (room, auth, after = 0) => ({op:'poll',room,auth,after});

async function setup(t, options) {
  const server = relay(options).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:'+server.address().port;
  const send = (body, headers={}) => fetch(origin+'/v2', {
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...headers},body
  });
  const rpc = async (payload, expected=payload.op==='create'?201:200) => {
    const res = await send(JSON.stringify(payload));
    assert.equal(res.status,expected);
    return res.json();
  };
  return {send,rpc,origin};
}

async function pair(rpc) {
  const {room,auth:host,ticket} = await rpc(create);
  const {auth:guest} = await rpc({op:'join',room,auth:ticket,ciphertext:create.publicKey,proof});
  await rpc({op:'confirm',room,auth:host,proof});
  return {room,host,guest};
}

test('request encoding and exact fields are checked before allocating a room', async t => {
  const {send,rpc} = await setup(t,{maxRooms:1});
  const valid = JSON.stringify(create);
  for (const body of [
    '{"op":"create",'+valid.slice(1), JSON.stringify({...create,extra:true}),
    Buffer.concat([Buffer.from(valid), Buffer.from([255])]), 'null', '[]'
  ]) assert.equal((await send(body)).status,400);
  assert.equal((await send(valid,{'Content-Encoding':'gzip'})).status,415);
  assert.equal((await send(valid,{'Sec-Fetch-Site':'cross-site'})).status,403);
  const {room,auth} = await rpc(create);
  await rpc({op:'end',room,auth,extra:'ignored'},400);
  await rpc({op:'end',room,auth});
});

test('a poll retry keeps undelivered packets and a later cursor releases only its prefix',async t=>{
  const {rpc} = await setup(t);
  const {room,host,guest} = await pair(rpc);
  const send = n => rpc({op:'send',room,auth:host,packet:packet(n)});
  await send(1);
  await send(2);
  for (let i=0;i<2;i++) assert.deepEqual((await rpc(poll(room,guest))).packets,[packet(1),packet(2)]);
  assert.deepEqual((await rpc(poll(room,guest,1))).packets,[packet(2)]);
  await rpc(poll(room,guest,0),400);
  await rpc(poll(room,guest,3),400);
  await send(3);
  assert.deepEqual((await rpc(poll(room,guest,1))).packets,[packet(2),packet(3)]);
  assert.deepEqual((await rpc(poll(room,guest,3))).packets,[]);
  await rpc({op:'send',room,auth:host,packet:packet(1)},409);
});

test('one full inbox fits a bounded browser response and the 64-send limit survives release',async t=>{
  const {rpc,origin} = await setup(t);
  const {room,host,guest} = await pair(rpc);
  for(let n=1;n<=64;n++) await rpc({op:'send',room,auth:host,packet:packet(n)});
  const network = globalThis.fetch;
  t.mock.method(globalThis,'fetch',(path,init)=>network(new URL(path,origin),{
    ...init, headers:{...init.headers,Origin:origin}
  }));
  const {packets} = await post(poll(room,guest));
  assert.equal(packets.length,64);
  assert.deepEqual(packets[63],packet(64));
  assert.deepEqual((await post(poll(room,guest,64))).packets,[]);
  await rpc({op:'send',room,auth:host,packet:packet(1)},409);
});

test('poll budgets are separate, refill with time and never block closure',async t=>{
  let now = 100;
  const {rpc} = await setup(t,{now:()=>now});
  const {room,host,guest} = await pair(rpc);
  for (let i=0;i<16;i++) await rpc(poll(room,host));
  await rpc(poll(room,host),429);
  await rpc(poll(room,guest));
  now+=500;
  await rpc(poll(room,host));
  await rpc(poll(room,host),429);
  await rpc({op:'end',room,auth:host});
  await rpc(poll(room,guest),410);
});

test('browser cancels oversized streamed and declared responses',async t=>{
  let cancelled = 0;
  const stream = () => new ReadableStream({
    pull(controller){ controller.enqueue(new Uint8Array(8192)); },
    cancel(){ cancelled++; }
  });
  const headers = {'Content-Type':'application/json'};
  t.mock.method(globalThis,'fetch',async()=>new Response(stream(),{headers}));
  await assert.rejects(post({op:'poll',after:0}), /Oversized/);
  headers['Content-Length'] = String(POLL_BYTES+1);
  await assert.rejects(post({op:'poll',after:0}), /Invalid/);
  assert.equal(cancelled,2);
});

test('browser rejects inconsistent acknowledgements without exposing response content', async t=>{
  const replies = [
    new Response('{}',{status:202}), Response.json({ok:true}), new Response('{}'),
    new Response('{"diagnostic":"sample-private-detail"',{headers:{'Content-Type':'application/json'}}),
    Response.json({handshake:null,packets:[packet(2)]})
  ];
  const mock = t.mock.method(globalThis,'fetch',async()=>replies.shift());
  for (const op of ['end','send','send','send','poll']) {
    await assert.rejects(post({op,after:0}),err=>!err.message.includes('sample-private-detail'));
  }
  assert.equal(mock.mock.callCount(),5);
});

test('a delayed send cannot report success after session cancellation',async t=>{
  const {rpc} = await setup(t);
  const received = Promise.withResolvers();
  const release = Promise.withResolvers();
  const cancel = new AbortController();
  let closes = 0;
  const host = await connect(null, async p => {
    if (p.op === 'end') closes++;
    const result = await rpc(p);
    if (p.op === 'send') { received.resolve(); await release.promise; }
    return result;
  },cancel.signal);
  const guest = await connect(host.invite,p=>rpc(p));
  await host.poll();
  await guest.poll();
  const pending = host.send('synthetic');
  await received.promise;
  cancel.abort();
  assert.equal(host.ready,false);
  release.resolve();
  await assert.rejects(pending,/uncertain/);
  await host.end();
  assert.equal(closes,1);
});
