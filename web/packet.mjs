// Foldline 1. All encryption and key derivation happen on the client.
const utf8 = new TextEncoder();
const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const label = 'foldline/1';
export const LIMIT = 64;
export const MAX_TEXT = 2048;

function hex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}
function bytes(s) {
  return Uint8Array.from(s.match(/../g), pair => parseInt(pair, 16));
}
export function freshSecret() {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}
export function parseInvite(input) {
  const match = /^FL1\.([a-f0-9]{32})\.([a-f0-9]{48})\.([a-f0-9]{64})$/.exec(input.trim());
  if (!match) throw Error('Paste the entire invitation beginning with FL1.');
  const [, room, ticket, secret] = match;
  return { room, ticket, secret };
}
export function validPacket(p) {
  return p !== null && typeof p === 'object' && Object.keys(p).length === 3 &&
    Number.isInteger(p.n) && p.n >= 1 && p.n <= LIMIT &&
    typeof p.iv === 'string' && /^[a-f0-9]{24}$/.test(p.iv) &&
    typeof p.box === 'string' && /^(?:[a-f0-9]{2}){17,2064}$/.test(p.box);
}
export async function channel(room, secret, side) {
  if (!/^[a-f0-9]{32}$/.test(room) || !/^[a-f0-9]{64}$/.test(secret) ||
      !['host', 'guest'].includes(side)) throw Error('Invalid session.');
  const other = side === 'host' ? 'guest' : 'host';
  const root = await crypto.subtle.importKey('raw', bytes(secret), 'HKDF', false, ['deriveKey']);
  const key = (sender, use) => crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: bytes(room), info: utf8.encode(label + '/' + sender)
  }, root, { name: 'AES-GCM', length: 256 }, false, [use]);
  const outbound = await key(side, 'encrypt');
  const inbound = await key(other, 'decrypt');
  const params = (sender, n, iv) => ({
    name: 'AES-GCM', tagLength: 128, iv,
    additionalData: utf8.encode([label, room, sender, n].join('/'))
  });
  let sent = 0, read = 0, sending = false, reading = false;
  return {
    get read() { return read; },
    get sent() { return sent; },
    async seal(text) {
      if (sending || sent >= LIMIT) throw Error('Sender busy or message limit reached.');
      if (typeof text !== 'string' || !text.trim() || utf8.encode(text).length > MAX_TEXT)
        throw Error('Write a message of 1 to 2,048 UTF-8 bytes.');
      sending = true;
      try {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const data = await crypto.subtle.encrypt(params(side, sent + 1, iv), outbound, utf8.encode(text));
        return { n: ++sent, iv: hex(iv), box: hex(new Uint8Array(data)) };
      } finally { sending = false; }
    },
    async open(p) {
      if (reading || !validPacket(p) || p.n !== read + 1) throw Error('Unexpected packet.');
      reading = true;
      try {
        const data = await crypto.subtle.decrypt(params(other, p.n, bytes(p.iv)), inbound, bytes(p.box));
        const text = decode.decode(data);
        read++;
        return text;
      } finally { reading = false; }
    }
  };
}
