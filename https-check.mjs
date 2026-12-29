// Place at the root of a Foldline checkout. The public-facing gateway allows
// only a short-lived, authenticated test and never serves application files.
import {createServer,request} from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {relay} from './relay.mjs';
import {connect,post} from './web/client.mjs';

const local = process.argv[2]==='--local';
const secret = Buffer.from('Bearer '+randomBytes(32).toString('hex'));
let origin, edge, server, tunnel, count=0;
const listen=async s=>{
  s.listen(0,'127.0.0.1');
  await once(s,'listening');
  return s.address().port;
};
const cleanup=()=>{
  edge?.close(); edge?.closeAllConnections();
  server?.close(); server?.closeAllConnections();
  tunnel?.kill('SIGTERM');
  secret.fill(0);
};
process.once('SIGINT',()=>{cleanup();process.exit(130)});
process.once('SIGTERM',()=>{cleanup();process.exit(143)});
const timeout=setTimeout(()=>{cleanup();console.error('Test timed out');process.exit(1)},245000);
async function start(port) {
  const url='http://127.0.0.1:'+port;
  if(local)return url;
  tunnel=spawn('ssh',['-T','-o','BatchMode=yes','-o','IdentityAgent=none','-o','IdentitiesOnly=yes',
      '-o','UserKnownHostsFile='+process.env.RUNNER_TEMP+'/known_hosts',
      '-o','StrictHostKeyChecking=yes','-o','ExitOnForwardFailure=yes','-o','ConnectTimeout=12',
      '-R','80:127.0.0.1:'+port,'nokey@localhost.run'],{stdio:['ignore','pipe','pipe']});
  return new Promise((resolve,reject)=>{
    let buffer='';
    const read=data=>{
      buffer=(buffer+data.toString()).slice(-8192);
      // The startup banner can also link to the provider's admin portal.
      // Only use the ephemeral application host in the forwarding notice.
      // Take the HTTPS hostname only from the authenticated allocation line.
      const notice=buffer.replace(/\x1b\[[0-9;]*m/g,'').split(/\r?\n/).find(line=>/tunneled with tls termination/i.test(line));
      if(!notice)return;
      const match=notice.match(/tunneled with tls termination[^\r\n]*?https:\/\/([a-z0-9.-]+)(?=$|[^a-z0-9.-])/i);
      if(match && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.[a-z]+$/i.test(match[1])){
        console.log('Temporary HTTPS address assigned');
        resolve('https://'+match[1]);
      } else console.log('Incomplete forwarding notice',notice.replace(/[a-z0-9.-]+/gi,'*').slice(-110));
    };
    const timer=setTimeout(()=>reject(Error('Registration timed out')),25000);
    timer.unref();
    tunnel.stdout.on('data',read);
    tunnel.stderr.on('data',read);
    tunnel.once('error',reject);
    tunnel.once('exit',(code,signal)=>{
      console.log('Temporary connector stopped',code,signal);
      reject(Error('Test gateway stopped'));
    });
  });
}
const originalFetch=globalThis.fetch;
let stage='startup';
try {
  let upstream, rejects=0;
  const check=randomBytes(24).toString('hex');
  edge=createServer({requestTimeout:16000,headersTimeout:5000},(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    const deny=n=>{res.writeHead(n);res.end();};
    const auth=Buffer.from(req.headers.authorization||'');
    if(!upstream || auth.length!==secret.length || !timingSafeEqual(auth,secret)){
      rejects++;res.setHeader('X-Foldline-Check',check);return deny(403);
    }
    if(req.method!=='POST'||req.url!=='/v2'||req.headers.origin!==origin||
       req.headers['content-type']!=='application/json'||++count>40)return deny(400);
    const serial=count;
    console.log('Gateway admitted',serial);
    const toRelay=request({host:'127.0.0.1',port:upstream,path:'/v2',method:'POST',
      headers:{host:local?'127.0.0.1:'+upstream:new URL(origin).host,origin:local?'http://127.0.0.1:'+upstream:req.headers.origin,'content-type':'application/json'}},reply=>{
      console.log('Relay response',serial,reply.statusCode);
      res.writeHead(reply.statusCode,{'Content-Type':'application/json'});
      reply.pipe(res);
    });
    toRelay.on('error',()=>{if(!res.headersSent)deny(502);else res.destroy()});
    req.pipe(toRelay);
  });
  origin=await start(await listen(edge));
  if(!local) assert.equal(new URL(origin).protocol,'https:');
  server=relay({externalOrigin:local?undefined:origin});
  upstream=await listen(server);
  stage='unauthenticated request rejection';
  const endpoint=origin+'/v2';
  if(!local)await wait(3000);
  const deadline=Date.now()+35000;
  for(let i=0;;i++){
    try {
      const r=await fetch(endpoint,{method:'POST',headers:{Origin:origin,Connection:'close',Accept:'application/json','Content-Type':'application/json'},body:'{}',redirect:'error',signal:AbortSignal.timeout(10000)});
      await r.body?.cancel();
      if(r.status===403&&rejects>0&&r.headers.get('x-foldline-check')===check)break;
      if(i%6===0)console.log('Readiness HTTP',r.status,r.headers.get('content-type'),'gateway rejections',rejects);
    } catch(e) {
      if(i%6===0)console.log('Readiness error',e.cause?.code||e.name);
    }
    if(Date.now()>=deadline) throw Error('Gateway unavailable');
    await wait(2500);
  }
  console.log('PASS access denied without test credential');
  const durations=[];
  // Resolve the relative URL in Node. Don't reuse idle HTTP/1.1 sockets at the test gateway.
  // The repository's post() sets the real signal, method and response handling.

  let status, attempts=0;
  globalThis.fetch=async(path,opts)=>{
    assert.equal(path,'/v2');
    assert.equal(opts.method,'POST');
    assert.equal(opts.redirect,'error');
    assert.ok(opts.signal instanceof AbortSignal);
    attempts++;
    const response=await originalFetch(endpoint,{...opts,headers:{
      ...opts.headers,Connection:'close',Accept:'application/json',Origin:origin,Authorization:secret.toString()
    }});
    status=response.status;
    return response;
  };
  const controller=new AbortController();
  async function rpc(payload,signal) {
    const started=performance.now();
    status=null;
    console.log('Request',payload.op);
    try {
      return await post(payload,signal);
    } finally {
      durations.push(Math.round(performance.now()-started));
      console.log('Received',status,durations.at(-1),'ms');
    }
  }
  const startSession=invite=>connect(invite,rpc,controller.signal);
  stage='host and guest admission';
  const host=await startSession(null),invite=host.invite;
  const guest=await startSession(invite);
  stage='key confirmation';
  await host.poll();await guest.poll();
  assert.ok(host.ready&&guest.ready);
  console.log('PASS hybrid handshake');
  stage='invitation reuse';
  await assert.rejects(startSession(invite),/Room closed, invitation used or access expired/);
  console.log('PASS single use');
  for(const [from,to,text] of [[host,guest,'Hello, ಬೆಂಗಳೂರು!'],[guest,host,'Reply ☀'],[host,guest,'🌍'.repeat(512)]]){
    stage='message round trip';
    await from.send(text);
    assert.deepEqual(await to.poll(),[text]);
    console.log('PASS exact match',Buffer.byteLength(text),'bytes');
  }
  stage='explicit closure';
  await guest.end();
  await assert.rejects(host.poll(),/Room closed, invitation used or access expired/);
  await host.end().catch(()=>{});
  console.log('PASS peer observed closure');
  stage='inactivity cutoff';
  const a=await startSession(null),b=await startSession(a.invite);
  await a.poll();await b.poll();
  const silentSince=Date.now();
  await wait(5500);await a.poll();
  await wait(5500);await a.poll();
  await wait(Math.max(0,31_000-(Date.now()-silentSince)));
  await assert.rejects(a.poll(),/Room closed, invitation used or access expired/);
  await a.end().catch(()=>{});
  console.log('PASS silent participant expired while peer polled');
  durations.sort((a,b)=>a-b);
  assert.ok(count>=durations.length && count<=attempts);
  console.log('Transport attempts',attempts,'admitted',count,'operations',durations.length);
  console.log('Shipping post() responses past the previous 6000 ms deadline:',durations.filter(v=>v>=6000).length);
  console.log(local?'LOOPBACK ONLY':'INTERNET HTTPS',durations.length,'operations, median ms',(durations[(durations.length-1)>>1]+durations[durations.length>>1])/2,'max ms',durations.at(-1));
} catch(e) {
  const status=/^status [0-9]{3}$/.test(e.message) ? e.message : (e.cause?.code||e.name);
  console.error('FAIL during '+stage,status);
  process.exitCode=1;
} finally {
  globalThis.fetch=originalFetch;
  clearTimeout(timeout);
  cleanup();
}
