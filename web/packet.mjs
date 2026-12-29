// Foldline 2. All encryption and key derivation happen on the client.
const utf8 = new TextEncoder();
const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const label = 'foldline/2/mlkem1024-p384';
export const LIMIT = 64;
export const MAX_TEXT = 2048;
export const REQUEST_TIMEOUT_MS = 15_000;

export function hex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}
export function bytes(s) {
  return Uint8Array.from(s.match(/../g), pair => parseInt(pair, 16));
}
export const isHex = (s, n) => typeof s === 'string' && s.length === n * 2 && !/[^a-f0-9]/.test(s);
export const validKey = s => isHex(s, 1665);
export const validProof = s => isHex(s, 48);
export const validToken = s => isHex(s, 24);

export function validPacket(p) {
  return p !== null && typeof p === 'object' && Object.keys(p).length === 3 &&
    Number.isInteger(p.n) && p.n >= 1 && p.n <= LIMIT &&
    typeof p.iv === 'string' && /^[a-f0-9]{24}$/.test(p.iv) &&
    typeof p.box === 'string' && /^(?:[a-f0-9]{2}){17,2064}$/.test(p.box);
}
export async function channel(room, root, salt, side) {
  if (!isHex(room, 16) || salt.byteLength !== 48 || !['host','guest'].includes(side))
    throw Error('Invalid session.');
  const other = side === 'host' ? 'guest' : 'host';
  const key = (sender, use) => crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-384', salt, info: utf8.encode(label + '/data/' + sender)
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
