import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {runInNewContext} from 'node:vm';
import {setTimeout as wait} from 'node:timers/promises';
import {relay} from '../relay.mjs';

const event = {preventDefault() {}};
async function until(check) {
  for (let n=0; n<500; n++) {
    if (check()) return;
    await wait(5);
  }
  assert.fail('Timed out waiting for a UI transition');
}

// Run the actual browser bundle against loopback HTTP. Model focus, hidden
// tabs, a paused clock and asynchronous failures without storing invitations.
async function lab(t) {
  let now = Date.now();
  const server = relay({now:()=>now});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const origin = 'http://127.0.0.1:'+server.address().port;
  const html = await (await fetch(origin)).text();
  const code = await (await fetch(origin+'/app.mjs')).text();

  function tab() {
    let timerId=0, focus;
    const timers = new Map(), events = {}, completed = [];
    const element = () => ({
      value:'', children:[], select(){},
      focus() {
        const prev = focus;
        focus = this;
        if (prev !== this) prev?.onblur?.({relatedTarget:this});
      },
      append(...nodes){ this.children.push(...nodes); },
      replaceChildren(){ this.children=[]; }
    });
    const ui = Object.fromEntries([...html.matchAll(/<[^>]* id="(.*?)"[^>]*>/g)].map(([tag,id])=>[
      id, {...element(), type:tag.match(/type="(.*?)"/)?.[1], hidden:tag.includes(' hidden')}
    ]));
    const listener = (name,fn) => { events[name]=fn; };
    const document = {hidden:false, getElementById:id=>ui[id],createElement:element,addEventListener:listener};
    const fetchLocal = async (path, init) => {
      assert.equal(path,'/v2');
      const {op} = JSON.parse(init.body);
      if (ui.timeout === op) throw new DOMException('Deadline reached','TimeoutError');
      if (ui.fail === op) throw Error('offline');
      const res = await fetch(origin+path,{...init,headers:{...init.headers,Origin:origin}});
      if (res.ok) completed.push(op);
      // Simulate a response already read when cancellation happens.
      if (ui.delay === op) {
        const data = await res.json();
        ui.blocked = op;
        await until(()=>ui.delay !== op);
        return Response.json(data, {status:res.status});
      }
      return res;
    };
    const navigator = {clipboard:{writeText:()=>ui.write()}};
    runInNewContext(code, {
      crypto, TextEncoder, TextDecoder, AbortSignal, AbortController, Uint8Array, Uint32Array, ArrayBuffer,
      DataView, document, fetch:fetchLocal, window:{addEventListener:listener},
      navigator,
      Date:class extends Date { static now(){return now;} },
      setTimeout(fn,delay){timers.set(++timerId,{fn,delay});return timerId;},
      clearTimeout(id){timers.delete(id);}
    });
    const find = match=>[...timers].find(([,timer])=>match(timer.delay));
    const fire = async match=>{
      await until(()=>find(match));
      const [id,timer] = find(match);
      timers.delete(id);
      await timer.fn();
    };
    return Object.assign(ui,{
      events, completed, navigator, fire,
      write:async()=>{throw Error('clipboard unavailable');},
      hide(hidden){document.hidden=hidden;events.visibilitychange();},
      tick:()=>fire(delay=>delay===1200),
      joinRoom(invite){ui.code.value=invite;return ui.join.onsubmit(event);},
      sendText(text){ui.draft.value=text;return ui.compose.onsubmit(event);}
    });
  }
  async function pair() {
    const host=tab(), guest=tab();
    await host.start.onclick();
    assert.match(host.invite.value,/^FL2\./);
    await guest.joinRoom(host.invite.value);
    await host.tick();
    await guest.tick();
    assert.equal(host.conversation.hidden,false);
    assert.equal(guest.conversation.hidden,false);
    return {host, guest};
  }
  return {tab,pair,advance:ms=>{now+=ms;}};
}

test('served client bundle handles two simulated tabs using the real HTTP relay',async t=>{
  const {pair}=await lab(t);
  const {host,guest}=await pair();
  await host.sendText('message from the bundle');
  await guest.tick();
  assert.equal(guest.log.children[0].children[1].textContent,'message from the bundle');
  assert.match(host.log.children[0].children[0].textContent,/Relay accepted · Receipt unknown/);
  await guest.end.onclick();
  await host.tick();
  assert.equal(host.room.hidden,true);
});

test('F01 clipboard denial stays masked, explicit reveal is temporary and hides on blur or concealment',async t=>{
  const h=(await lab(t)).tab();
  await h.start.onclick();
  await h.copy.onclick();
  assert.equal(h.invite.type,'password');
  assert.equal(h.reveal.hidden,false);
  const show=()=>{
    h.reveal.focus();
    h.reveal.onclick();
    assert.equal(h.invite.type,'text');
  };
  show();
  h.reveal.focus();
  h.reveal.onclick();
  assert.equal(h.invite.type,'password');
  show();
  await h.fire(d=>d===10000);
  assert.equal(h.invite.type,'password');
  show();
  h.copy.focus();
  assert.equal(h.invite.type,'password');
  show();
  h.hide(true);
  assert.equal(h.invite.type,'password');
  assert.equal(h.room.hidden,true);
  await h.end.onclick();
});

test('F02 closing clears text, draft and room before relay acknowledgement',async t=>{
  const {host,guest}=await (await lab(t)).pair();
  await guest.sendText('local sample');
  await host.tick();
  assert.equal(host.log.children.length,1);
  host.draft.value='draft';
  host.delay='end';
  const closing=host.end.onclick();
  assert.equal(host.room.hidden,true);
  assert.equal(host.log.children.length,0);
  assert.equal(host.draft.value,'');
  assert.equal(host.invite.value,'');
  assert.match(host.note.textContent,/Closed locally/);
  await until(()=>host.blocked==='end');
  host.delay=null;
  await closing;
  assert.match(host.note.textContent,/Relay confirmed/);
});

test('F02 an unreachable relay never produces a deletion confirmation',async t=>{
  const h=(await lab(t)).tab();
  await h.start.onclick();
  h.fail='end';
  await h.end.onclick();
  assert.equal(h.invite.value,'');
  assert.match(h.note.textContent,/could not be confirmed/);
});

test('F03 a suspended room stays concealed and clears on return after expiry',async t=>{
  const {pair,advance}=await lab(t);
  const {host}=await pair();
  await host.sendText('sample');
  host.draft.value='draft';
  host.hide(true);
  assert.equal(host.room.hidden,true);
  advance(900001);
  host.hide(false);
  assert.equal(host.room.hidden,true);
  assert.equal(host.log.children.length,0);
  assert.equal(host.draft.value,'');
  assert.match(host.note.textContent,/expired/);
});

test('F03 a deadline independent of polls clears a waiting invitation',async t=>{
  const {tab,advance}=await lab(t);
  const h=tab();
  await h.start.onclick();
  advance(900000);
  await h.fire(d=>d===900000);
  assert.equal(h.room.hidden,true);
  assert.equal(h.invite.value,'');
  assert.match(h.note.textContent,/expired/);
});

test('F03 a reply from before tab restoration cannot unlock a hidden room',async t=>{
  const {host}=await (await lab(t)).pair();
  host.delay='poll';
  const stale=host.tick();
  await until(()=>host.blocked==='poll');
  host.hide(true);
  host.hide(false);
  assert.equal(host.room.hidden,true);
  host.fail='poll';
  host.delay=null;
  await stale;
  await until(()=>host.home.hidden===false);
  assert.equal(host.room.hidden,true);
});

test('F03 a fresh successful poll restores a still-valid conversation',async t=>{
  const {host,guest}=await (await lab(t)).pair();
  host.hide(true);
  await guest.sendText('from guest');
  await host.tick();
  assert.equal(host.room.hidden,true);
  host.hide(false);
  assert.equal(host.room.hidden,true);
  await until(()=>host.room.hidden===false);
  assert.equal(host.log.children.length,1);
});

test('F04 late creation or admission cannot undo a persisted-page reset',async t=>{
  const {tab}=await lab(t);
  for (const op of ['create','join']) {
    const h=tab(), target=tab();
    if (op==='join') await h.start.onclick();
    target.delay=op;
    const pending=op==='create' ? target.start.onclick() : target.joinRoom(h.invite.value);
    await until(()=>target.blocked===op);
    target.events.pageshow({persisted:true});
    target.delay=null;
    await pending;
    assert.equal(target.room.hidden,true);
    assert.equal(target.invite.value,'');
    assert.equal(target.code.value,'');
    assert.equal(target.start.disabled,false);
    await until(()=>target.completed.includes('end'));
  }
});

test('F04 late clipboard and end callbacks cannot alter a new room',async t=>{
  const h=(await lab(t)).tab();
  await h.start.onclick();
  const waitCopy=Promise.withResolvers();
  h.write=()=>waitCopy.promise;
  const copying=h.copy.onclick();
  h.delay='end';
  const closing=h.end.onclick();
  await until(()=>h.blocked==='end');
  await h.start.onclick();
  const newInvite=h.invite.value;
  h.delay=null;
  waitCopy.reject(Error('copy denied'));
  await Promise.all([closing,copying]);
  assert.equal(h.room.hidden,false);
  assert.equal(h.invite.value,newInvite);
  assert.equal(h.invite.type,'password');
  assert.equal(h.reveal.hidden,true);
  assert.equal(h.note.textContent,'');
});

test('F05 clear join input before any network wait, including rejected entries',async t=>{
  const {tab}=await lab(t);
  const h=tab(), g=tab();
  await h.start.onclick();
  g.fail='offer';
  const joining=g.joinRoom(h.invite.value);
  assert.equal(g.code.value,'');
  await joining;
  assert.equal(g.code.value,'');
  g.fail=null;
  const valid=h.invite.value;
  await g.joinRoom(valid.slice(0,-1)+(valid.endsWith('0')?'1':'0'));
  assert.equal(g.code.value,'');
  await h.end.onclick();
  await g.joinRoom(valid);
  assert.equal(g.code.value,'');
  await g.joinRoom('incomplete');
  assert.equal(g.code.value,'');
  assert.equal(g.accept.disabled,false);
});

test('F06 guest polling failure clears the guest and closes the room for the host',async t=>{
  const {host,guest}=await (await lab(t)).pair();
  guest.fail='poll';
  await guest.tick();
  assert.equal(guest.room.hidden,true);
  await until(()=>guest.completed.includes('end'));
  await host.tick();
  assert.equal(host.room.hidden,true);
  assert.equal(host.log.children.length,0);
});

test('F01 an absent clipboard API never reveals the code automatically',async t=>{
  const h=(await lab(t)).tab();
  delete h.navigator.clipboard;
  await h.start.onclick();
  await h.copy.onclick();
  assert.equal(h.invite.type,'password');
  assert.equal(h.reveal.hidden,false);
  h.reveal.onclick();
  h.events.blur();
  assert.equal(h.invite.type,'password');
  await h.end.onclick();
});

test('F04 navigation clears a waiting room and ignores delayed copy success',async t=>{
  const h=(await lab(t)).tab();
  await h.start.onclick();
  const pending=Promise.withResolvers();
  h.write=()=>pending.promise;
  const copying=h.copy.onclick();
  h.events.pagehide();
  assert.equal(h.room.hidden,true);
  assert.equal(h.invite.value,'');
  await until(()=>h.completed.includes('end'));
  await h.start.onclick();
  pending.resolve();
  await copying;
  assert.equal(h.copy.textContent,'Copy');
  assert.equal(h.copy.disabled,false);
  assert.equal(h.room.hidden,false);
  await h.end.onclick();
});

test('F06 a tab resuming after the inactivity cutoff never reopens its transcript',async t=>{
  const {pair,advance}=await lab(t);
  const {host,guest}=await pair();
  await host.sendText('sample');
  host.hide(true);
  advance(25_000);
  await guest.tick();
  advance(5_000);
  host.hide(false);
  assert.equal(host.room.hidden,true);
  await until(()=>host.home.hidden===false);
  assert.equal(host.log.children.length,0);
  assert.equal(host.room.hidden,true);
  await guest.tick();
  assert.equal(guest.room.hidden,true);
});

test('timed-out entry explains how to recover and clears the invitation',async t=>{
  const {tab}=await lab(t);
  const host=tab(), guest=tab();
  host.timeout='create';
  const starting=host.start.onclick();
  assert.match(host.note.textContent,/Creating/);
  await starting;
  assert.match(host.note.textContent,/timed out.*Create a new invitation/);
  assert.equal(host.start.disabled,false);
  host.timeout=null;
  await host.start.onclick();
  guest.timeout='join';
  const joining=guest.joinRoom(host.invite.value);
  assert.match(guest.note.textContent,/Joining/);
  await joining;
  assert.match(guest.note.textContent,/timed out.*fresh one/);
  assert.equal(guest.code.value,'');
  assert.equal(guest.accept.disabled,false);
  await host.end.onclick();
});

test('poll timeout clears the transcript and reports local closure',async t=>{
  const {host,guest}=await (await lab(t)).pair();
  await host.sendText('sample');
  host.timeout='poll';
  await host.tick();
  assert.equal(host.room.hidden,true);
  assert.equal(host.log.children.length,0);
  assert.match(host.note.textContent,/timed out.*closed locally/);
  await until(()=>host.completed.includes('end'));
  await guest.tick();
  assert.equal(guest.room.hidden,true);
});

test('hiding a waiting tab removes the code from its field until a fresh poll',async t=>{
  const host=(await lab(t)).tab();
  await host.start.onclick();
  const invitation=host.invite.value;
  assert.ok(invitation);
  host.hide(true);
  assert.equal(host.invite.value,'');
  host.hide(false);
  assert.equal(host.invite.value,'');
  await until(()=>host.room.hidden===false);
  assert.equal(host.invite.value,invitation);
  assert.equal(host.invite.type,'password');
  await host.end.onclick();
});
