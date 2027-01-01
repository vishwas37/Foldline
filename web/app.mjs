import { connect } from './client.mjs';
import { MAX_TEXT } from './packet.mjs';

const el = id => document.getElementById(id);
const note = text => { el('note').textContent = text; };
const supported = !!globalThis.crypto?.subtle && typeof globalThis.AbortSignal?.any === 'function'
  && typeof AbortSignal.timeout === 'function';
let current = null, generation = 0, revealTimer;

function mask() {
  clearTimeout(revealTimer);
  el('invite').type = 'password';
  el('reveal').textContent = 'Show code for 10 seconds';
}
function entryBusy(busy) {
  el('start').disabled = el('accept').disabled = el('code').disabled = busy || !supported;
}

// All paths invalidate callbacks and clear the display before any network wait.
function leave(message, report = false) {
  const old = current;
  current = null;
  const revision = ++generation;
  el('room').hidden = true;
  mask();
  el('reveal').hidden = true;
  el('invite').value = el('draft').value = el('code').value = '';
  el('state').textContent = el('clock').textContent = el('balance').textContent = '';
  el('log').replaceChildren();
  el('draft').disabled = el('copy').disabled = false;
  el('copy').textContent = 'Copy';
  el('home').hidden = false;
  entryBusy(false);
  note(message);
  if (!old) return;
  clearTimeout(old.timer);
  clearTimeout(old.deadline);
  old.controller.abort();
  if (!old.session) return;
  return old.session.end().then(() => {
    if (report && generation === revision) note('Relay confirmed room closure. Other copies may remain.');
  }, () => {
    if (report && generation === revision) note('Closed locally. Relay deletion could not be confirmed.');
  });
}

function live(run) {
  if (!run?.session || run !== current) return false;
  if (Date.now() >= run.session.until) {
    leave('Room expired.');
    return false;
  }
  return true;
}
function visible(run) {
  return live(run) && !document.hidden && !run.concealed;
}
function render(run) {
  if (!visible(run)) return;
  const {ready, invite, until, remaining} = run.session;
  el('waiting').hidden = !invite;
  el('conversation').hidden = !ready;
  el('state').textContent = ready ? 'Your conversation' : invite ? 'Waiting for your guest' : 'Confirming keys with the host…';
  if (el('invite').value !== (invite ?? '')) {
    mask();
    el('reveal').hidden = true;
    el('invite').value = invite ?? '';
    note('');
  }
  el('clock').textContent = 'Expires at ' + new Date(until).toLocaleTimeString();
  el('balance').textContent = remaining + ' sends left';
  el('send').disabled = !remaining || el('draft').disabled;
  el('room').hidden = false;
}
function add(mine, text) {
  const row = document.createElement('article');
  const label = document.createElement('small');
  label.textContent = mine ? 'You · Relay accepted · Receipt unknown' : 'Peer';
  const message = document.createElement('div');
  message.dir = 'auto';
  message.textContent = text;
  row.append(label, message);
  if (mine) row.className = 'mine';
  el('log').append(row);
  el('log').scrollTop = el('log').scrollHeight;
}

async function poll(run) {
  if (!live(run)) return;
  clearTimeout(run.timer);
  if (run.polling) {
    run.again = true;
    return;
  }
  run.polling = true;
  const view = run.view;
  try {
    const messages = await run.session.poll();
    if (!live(run)) return;
    for (const text of messages) add(false, text);
    // A poll started before the tab came back cannot unlock the screen.
    if (view === run.view && !document.hidden) {
      if (run.concealed) note('');
      run.concealed = false;
      render(run);
    }
  } catch (err) {
    if (run === current) leave(err?.name === 'TimeoutError'
      ? 'Relay timed out. Room closed locally. Check with your peer before resending.'
      : 'Room closed, connection lost or verification failed. Receipt is unknown.');
  } finally {
    run.polling = false;
    if (run === current) {
      if (run.again) {
        run.again = false;
        void poll(run);
      } else {
        run.timer = setTimeout(() => poll(run), 1200);
      }
    }
  }
}

async function enter(invite) {
  if (!supported || current || document.hidden) return;
  const run = {controller:new AbortController(), view:0, concealed:false};
  current = run;
  ++generation;
  entryBusy(true);
  note(invite === null ? 'Creating invitation…' : 'Joining room…');
  try {
    const session = await connect(invite, undefined, run.controller.signal);
    if (run !== current) {
      void session.end().catch(() => {});
      return;
    }
    run.session = session;
    if (!live(run)) return;
    run.deadline = setTimeout(() => {
      if (run === current) leave('Room expired.');
    }, Math.min(900000, session.until - Date.now()));
    el('home').hidden = true;
    note('');
    render(run);
    void poll(run);
  } catch (err) {
    if (run !== current) return;
    if (err?.name !== 'TimeoutError') return leave(invite === null
      ? 'Could not create a room. Check your connection and relay capacity.'
      : 'Could not join. Check the complete FL2 invitation or ask for a fresh one.');
    leave(invite === null
      ? 'Relay timed out. Create a new invitation when your connection improves.'
      : 'Relay timed out. The invitation may have been used. Ask for a fresh one.');
  }
}
el('start').onclick = () => enter(null);
el('join').onsubmit = e => {
  e.preventDefault();
  const code = el('code').value;
  el('code').value = '';
  return enter(code);
};
el('copy').onclick = async () => {
  const run = current;
  if (!visible(run) || !run.session.invite || el('copy').disabled) return;
  const view = run.view;
  mask();
  el('copy').disabled = true;
  el('reveal').hidden = true;
  note('');
  try {
    await navigator.clipboard.writeText(run.session.invite);
    if (visible(run) && run.view === view && run.session.invite) el('copy').textContent = 'Copied';
  } catch {
    if (!visible(run) || run.view !== view || !run.session.invite) return;
    el('copy').textContent = 'Copy';
    el('reveal').hidden = false;
    note('Copy failed. You can briefly show the invitation to copy it manually.');
  } finally {
    if (run === current && run.view === view) el('copy').disabled = false;
  }
};
el('reveal').onclick = () => {
  const input = el('invite');
  if (!visible(current) || !current.session.invite || el('reveal').hidden) return;
  if (input.type === 'text') return mask();
  input.type = 'text';
  input.focus();
  input.select();
  el('reveal').textContent = 'Hide code';
  revealTimer = setTimeout(mask, 10000);
};
el('invite').onblur = e => {
  if (e.relatedTarget !== el('reveal')) mask();
};
el('reveal').onblur = e => {
  if (e.relatedTarget !== el('invite')) mask();
};
window.addEventListener('blur', mask);

el('compose').onsubmit = async e => {
  e.preventDefault();
  const run = current;
  const draft = el('draft');
  if (!visible(run) || !run.session.ready || draft.disabled || !run.session.remaining) return;
  const text = draft.value;
  if (!text.trim() || new TextEncoder().encode(text).length > MAX_TEXT)
    return note('Enter a message up to 2,048 UTF-8 bytes.');
  draft.disabled = el('send').disabled = true;
  note('');
  try {
    await run.session.send(text);
    if (!live(run)) return;
    add(true, text);
    draft.value = '';
    draft.disabled = false;
    render(run);
    if (visible(run)) draft.focus();
  } catch {
    if (run === current) leave('Delivery uncertain. Check with your peer before repeating a message.');
  }
};
el('end').onclick = () => leave('Closed locally. Requesting relay removal…', true);

document.addEventListener('visibilitychange', () => {
  const run = current;
  if (document.hidden) {
    mask();
    el('code').value = el('invite').value = '';
    if (!run) return;
    if (!run.session) return leave('Entry cancelled. Start again.');
    run.view++;
    run.concealed = true;
    el('room').hidden = true;
    el('copy').disabled = false;
    el('reveal').hidden = true;
    note('');
  } else if (live(run)) {
    run.view++;
    run.concealed = true;
    el('room').hidden = true;
    note('Checking room…');
    void poll(run);
  }
});
window.addEventListener('pagehide', () => leave('Session left.'));
window.addEventListener('pageshow', e => { if (e.persisted) leave('Session left.'); });
entryBusy(false);
if (!supported) note('Web Crypto and modern request cancellation are required. Use the loopback URL in the README.');
