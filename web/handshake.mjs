import { ml_kem1024_p384 as kem } from '@noble/post-quantum/hybrid.js';
import { label, channel, bytes, hex, isHex, validKey, validProof, validToken } from './packet.mjs';

const utf8 = new TextEncoder();
const digest = async data => new Uint8Array(await crypto.subtle.digest('SHA-384', data));
const failure = () => Error('Session verification failed. Create a new invitation.');

export function parseInvite(invite) {
  const fields = invite.trim().split('.');
  const [version, room, ticket, secret, fingerprint] = fields;
  if (fields.length !== 5 || version !== 'FL2' || !isHex(room, 16) || !validToken(ticket) ||
      !isHex(secret, 32) || !isHex(fingerprint, 48))
    throw Error('Paste a complete FL2 invitation. Older invitations cannot be used.');
  return { room, ticket, secret: bytes(secret), fingerprint };
}

// The library combines ML-KEM-1024 and P-384. Mix the invitation credential
// into that result and bind every derived key to this specific exchange.
export async function schedule(room, ticket, publicKey, ciphertext, sharedSecret, credential, side) {
  const ikm = new Uint8Array(64);
  let root;
  try {
    if (sharedSecret.length !== 32 || credential.length !== 32) throw failure();
    ikm.set(sharedSecret);
    ikm.set(credential, 32);
    root = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
  } finally {
    ikm.fill(0);
    sharedSecret.fill(0);
    credential.fill(0);
  }
  const salt = await digest(utf8.encode([label, room, ticket, publicKey, ciphertext].join('/')));
  const peer = side === 'host' ? 'guest' : 'host';
  const mac = (role, use) => crypto.subtle.deriveKey({
    name:'HKDF', hash:'SHA-384', salt, info:utf8.encode(label + '/confirm/' + role)
  }, root, {name:'HMAC', hash:'SHA-384', length:384}, false, [use]);
  const signing = await mac(side, 'sign');
  const verifying = await mac(peer, 'verify');
  const proof = hex(new Uint8Array(await crypto.subtle.sign('HMAC', signing, salt)));
  return {
    proof,
    async verify(otherProof) {
      if (!validProof(otherProof) ||
          !await crypto.subtle.verify('HMAC', verifying, bytes(otherProof), salt)) throw failure();
      return channel(room, root, salt, side);
    }
  };
}

export async function offer(rpc) {
  const {publicKey, secretKey} = kem.keygen();
  const pk = hex(publicKey);
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const destroy = () => { secretKey.fill(0); secret.fill(0); };
  try {
    const {room, ticket, auth, until} = await rpc({op:'create', publicKey:pk});
    if (!isHex(room,16) || !validToken(ticket) || !validToken(auth)) throw failure();
    const fingerprint = hex(await digest(publicKey));
    return {
      room, auth, until, destroy,
      invite: ['FL2', room, ticket, hex(secret), fingerprint].join('.'),
      async finish(response) {
        try {
          const {ciphertext, proof} = response;
          if (!validKey(ciphertext) || !validProof(proof)) throw failure();
          const shared = kem.decapsulate(bytes(ciphertext), secretKey);
          const derived = await schedule(room, ticket, pk, ciphertext, shared, secret, 'host');
          const keys = await derived.verify(proof);
          await rpc({op:'confirm', room, auth, proof:derived.proof});
          return keys;
        } finally { destroy(); }
      }
    };
  } catch (err) { destroy(); throw err; }
}

export async function accept(invite, rpc) {
  const {room, ticket, secret, fingerprint} = parseInvite(invite);
  try {
    const {publicKey} = await rpc({op:'offer', room, auth:ticket});
    if (!validKey(publicKey) || hex(await digest(bytes(publicKey))) !== fingerprint) throw failure();
    const {cipherText, sharedSecret} = kem.encapsulate(bytes(publicKey));
    const ciphertext = hex(cipherText);
    const derived = await schedule(room, ticket, publicKey, ciphertext, sharedSecret, secret, 'guest');
    const {auth, until} = await rpc({op:'join', room, auth:ticket, ciphertext, proof:derived.proof});
    if (!validToken(auth)) throw failure();
    return { room, auth, until, invite:null, finish:response => derived.verify(response.proof) };
  } finally { secret.fill(0); }
}
