import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {connect, post} from '../web/client.mjs';
import {relay} from '../relay.mjs';

// Drive the signal used by post() without waiting 15 seconds per failure.
function deadline(t) {
  const controller = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => controller.signal);
  return {
    expire() { controller.abort(new DOMException('Deadline reached', 'TimeoutError')); }
  };
}

test('all browser operations allow slow responses and keep a bounded deadline', async t => {
  const server = relay();
  t.after(() => server.close());
  assert.equal(server.requestTimeout, 15_000);
  assert.equal(server.headersTimeout, 8_000);
  deadline(t);
  const replies = {
    create:{room:'11'.repeat(16), auth:'22'.repeat(24), ticket:'33'.repeat(24), until:900000},
    offer:{publicKey:'ab'.repeat(1665)}, join:{auth:'44'.repeat(24),until:900000},
    poll:{handshake:null, packets:[]}, confirm:{}, send:{}, end:{}
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/v2');
    assert.ok(options.signal);
    const {op} = JSON.parse(options.body);
    return Response.json(replies[op], {status:op==='create'?201:200});
  });
  for (const op of ['create','offer','join','poll','confirm','send','end']) {
    const result = await post({op,after:0}, op==='end' ? undefined : new AbortController().signal);
    assert.deepEqual(result, replies[op]);
  }
  assert.equal(AbortSignal.timeout.mock.callCount(), 7);
  for (const call of AbortSignal.timeout.mock.calls) assert.equal(call.arguments[0], server.requestTimeout);
});

test('a stalled acknowledgement times out during body reading without a second send', async t => {
  const timer = deadline(t);
  const reading = Promise.withResolvers();
  const requests = t.mock.method(globalThis, 'fetch', async (_, {signal}) =>
    new Response(new ReadableStream({
      start(controller) {
        signal.addEventListener('abort',()=>controller.error(new DOMException('Body aborted','AbortError')), {once:true});
      },
      pull() { reading.resolve(); }
    }), {headers:{'Content-Type':'application/json'}}));
  const pending = post({op:'send'}, new AbortController().signal);
  await reading.promise;
  timer.expire();
  await assert.rejects(pending,{name:'TimeoutError'});
  assert.equal(requests.mock.callCount(),1);
});

test('closing the room still cancels pending requests before their timeout', async t => {
  const timer = deadline(t);
  const session = new AbortController();
  t.mock.method(globalThis, 'fetch', (_, {signal}) => new Promise((resolve,reject) => {
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  }));
  const pending = post({op:'poll'}, session.signal);
  session.abort();
  timer.expire();
  await assert.rejects(pending,{name:'AbortError'});
});

test('a dropped poll retries the same cursor once under the original deadline',async t=>{
  deadline(t);
  let attempt=0;
  const requests = t.mock.method(globalThis,'fetch',async()=>{
    if (++attempt===1) throw TypeError('connection closed');
    return Response.json({handshake:null,packets:[]});
  });
  const result = await post({op:'poll',after:7},new AbortController().signal);
  assert.deepEqual(result,{handshake:null,packets:[]});
  assert.equal(AbortSignal.timeout.mock.callCount(),1);
  assert.equal(requests.mock.callCount(),2);
  const [first,second]=requests.mock.calls.map(call=>call.arguments[1]);
  assert.equal(first.body,second.body);
  assert.equal(JSON.parse(second.body).after,7);
  assert.equal(first.signal,second.signal);
});

test('persistent network errors stop after two poll attempts and one of any other operation',async t=>{
  const requests=t.mock.method(globalThis,'fetch',async()=>{throw TypeError('offline');});
  for (const op of ['create','offer','join','confirm','send','end','poll']) {
    const before=requests.mock.callCount();
    await assert.rejects(post({op}),/offline/);
    assert.equal(requests.mock.callCount()-before,op==='poll'?2:1);
  }
});

test('polls never retry an HTTP response, unreadable body or expired deadline',async t=>{
  const timer=deadline(t);
  let attempt=0;
  const requests=t.mock.method(globalThis,'fetch',async()=>{
    switch(++attempt) {
      case 1: return {status:410,ok:false};
      case 2: return new Response(new ReadableStream({
        start(controller){controller.error(TypeError('incomplete body'));}
      }), {headers:{'Content-Type':'application/json'}});
      default: timer.expire(); throw TypeError('connection closed');
    }
  });
  await assert.rejects(post({op:'poll'}),/Room closed/);
  await assert.rejects(post({op:'poll'}),/incomplete body/);
  await assert.rejects(post({op:'poll'}),{name:'TimeoutError'});
  assert.equal(requests.mock.callCount(),3);
});

test('a dropped HTTP connection recovers a queued message exactly once', async t => {
  const server = relay();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const origin = 'http://127.0.0.1:'+server.address().port;
  const nativeFetch = globalThis.fetch;
  const transport = t.mock.method(globalThis,'fetch',(path,init)=>
    nativeFetch(origin+path,{...init,headers:{...init.headers,Origin:origin}}));
  const host = await connect();
  const guest = await connect(host.invite);
  await host.poll();
  await guest.poll();
  await host.send('one message');
  // Drop the socket before the client can read the first poll response.
  server.prependOnceListener('request',req=>req.socket.destroy());
  const before = transport.mock.callCount();
  assert.deepEqual(await guest.poll(),['one message']);
  assert.equal(transport.mock.callCount()-before,2);
  assert.deepEqual(await guest.poll(),[]);
  await guest.end();
});
