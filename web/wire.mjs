// FL2 carries only fixed ASCII field names, operation names, hex, integer
// counters, arrays, objects and null. Plaintext is never a wire field.
import { isHex, validKey, validProof, validToken, validPacket, LIMIT } from './packet.mjs';

export const REQUEST_BYTES = 5000;
// 64 full-size packets plus a handshake and JSON framing.
export const POLL_BYTES = 288 * 1024;

export function fields(value, ...names) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}

export function parseWire(data) {
  const text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(data);
  const obj = JSON.parse(text);
  // Re-encoding detects duplicate names, escapes and alternate numeric forms.
  // No FL2 string can contain whitespace. Formatting between fields is fine.
  if (JSON.stringify(obj) !== text.replace(/[ \r\n\t]/g, '')) throw Error('Invalid wire encoding.');
  return obj;
}

const operations = new Map([
  ['create', ['publicKey']], ['offer', []], ['join', ['ciphertext','proof']],
  ['confirm', ['proof']], ['poll', ['after']], ['send', ['packet']], ['end', []]
]);

export function requestShape(body) {
  const extra = operations.get(body?.op);
  if (!extra) return false;
  return body.op === 'create' ? fields(body, 'op', ...extra) :
    fields(body, 'op', 'room', 'auth', ...extra) && isHex(body.room, 16);
}

export function validReply(request, body) {
  const expiry = () => Number.isSafeInteger(body.until) && body.until > 0 && body.until <= 8640000000000000;
  switch (request.op) {
    case 'create':
      return fields(body, 'room','auth','ticket','until') && isHex(body.room,16) &&
        validToken(body.auth) && validToken(body.ticket) && body.auth !== body.ticket && expiry();
    case 'offer':
      return fields(body, 'publicKey') && validKey(body.publicKey);
    case 'join':
      return fields(body, 'auth','until') && validToken(body.auth) && body.auth !== request.auth && expiry();
    case 'poll': {
      if (!fields(body, 'handshake','packets')) return false;
      const {handshake:h, packets} = body;
      if (h !== null && !(validProof(h?.proof) && (fields(h, 'proof') ||
          (fields(h, 'proof','ciphertext') && validKey(h.ciphertext))))) return false;
      return Array.isArray(packets) && packets.length <= LIMIT - request.after &&
        packets.every((p,i) => validPacket(p) && p.n === request.after + i + 1);
    }
    case 'confirm': case 'send': case 'end':
      return fields(body);
    default: return false;
  }
}
