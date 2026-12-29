import { connect } from './client.mjs';
import { MAX_TEXT } from './packet.mjs';
const el = id => document.getElementById(id);
let active, timer, ending = false;
const note = text => { el('note').textContent = text; };
function render() {
  const ready = active.ready;
  el('waiting').hidden = !active.invite;
  el('conversation').hidden = !ready;
  el('state').textContent = ready ? 'Your conversation' : active.invite ? 'Waiting for your guest' : 'Confirming keys with the host…';
  const invitation = active.invite ?? '';
  if (el('invite').value !== invitation) el('invite').value = invitation;
  el('clock').textContent = 'Expires at ' + new Date(active.until).toLocaleTimeString();
  el('balance').textContent = active.remaining + ' sends left';
  el('send').disabled = !active.remaining || el('draft').disabled;
}
function add(who, text) {
  const row = document.createElement('article');
  const label = document.createElement('small');
  label.textContent = who;
  const message = document.createElement('div');
  message.dir = 'auto';
  message.textContent = text;
  row.append(label, message);
  if (who === 'You') row.className = 'mine';
  el('log').append(row);
  el('log').scrollTop = el('log').scrollHeight;
}
function reset(message) {
  clearTimeout(timer);
  active = null;
  ending = false;
  el('invite').value = el('draft').value = el('code').value = '';
  el('invite').type = 'password';
  el('draft').disabled = false;
  el('log').replaceChildren();
  el('room').hidden = true;
  el('home').hidden = false;
  el('copy').textContent = 'Copy';
  note(message);
}
async function poll(session) {
  try {
    const messages = await session.poll();
    if (session !== active || ending) return;
    if (Date.now() >= session.until) return reset('Room expired.');
    for (const text of messages) add('Peer', text);
    render();
    timer = setTimeout(() => poll(session), 1200);
  } catch {
    if (session === active && !ending)
      reset('Room ended, relay unavailable or verification failed. This tab has stopped receiving.');
  }
}
async function enter(invite) {
  el('start').disabled = el('accept').disabled = true;
  note('');
  try {
    active = await connect(invite);
    el('code').value = '';
    el('home').hidden = true;
    el('room').hidden = false;
    render();
    poll(active);
  } catch (e) { note(e.message); }
  finally { el('start').disabled = el('accept').disabled = false; }
}
el('start').onclick = () => enter(null);
el('join').onsubmit = e => { e.preventDefault(); enter(el('code').value); };
el('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(el('invite').value);
    el('copy').textContent = 'Copied';
  } catch {
    el('invite').type = 'text';
    el('invite').select();
    note('Automatic copy failed. Copy the selected invitation manually.');
  }
};
el('invite').onblur = () => { el('invite').type = 'password'; };
el('compose').onsubmit = async e => {
  e.preventDefault();
  const session = active;
  const draft = el('draft');
  const text = draft.value;
  if (!text.trim() || new TextEncoder().encode(text).length > MAX_TEXT)
    return note('Enter a message up to 2,048 UTF-8 bytes.');
  draft.disabled = el('send').disabled = true;
  note('');
  try {
    await session.send(text);
    if (session !== active || ending) return;
    add('You', text);
    draft.value = '';
    draft.disabled = false;
    render();
    draft.focus();
  } catch {
    if (session === active && !ending) reset('Delivery uncertain. Start a new room.');
  }
};
el('end').onclick = async () => {
  if (ending || !active) return;
  ending = true;
  el('send').disabled = true;
  try { await active.end(); reset('Room closed. Other copies may remain.'); }
  catch { reset('Closed locally. Relay deletion could not be confirmed.'); }
};
window.addEventListener('pageshow', e => { if (e.persisted) reset('Session left.'); });
if (!globalThis.crypto?.subtle) note('Web Crypto is unavailable. Use the loopback URL in the README.');
else el('start').disabled = el('accept').disabled = false;
