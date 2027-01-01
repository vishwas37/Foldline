# Foldline 2 • Experimental wire format

This draft documents the reference client. The [threat model](SECURITY.md) describes what the handshake assumes. FL1 and FL2 are incompatible. A client must never retry with an older suite.

## 1. Fixed suite

The suite label L is the literal ASCII string `foldline/2/mlkem1024-p384`. The client uses the `ml_kem1024_p384` hybrid preset from [@noble/post-quantum 0.8.1](https://www.npmjs.com/package/@noble/post-quantum/v/0.8.1) with its library-defined serialization and combiner. It combines ML-KEM-1024 and P-384. Its public key and encapsulation ciphertext each occupy 1,665 bytes. Its shared secret is 32 bytes. These lengths are specific to the hybrid preset. Public-key and ciphertext encoding are opaque to the relay.

The suite uses [FIPS 203](https://csrc.nist.gov/pubs/fips/203/final) ML-KEM as one component. The hybrid preset and Foldline protocol are experimental. The NIST standard does not certify this application.

## 2. Invitation and handshake

Encode external binary fields as lowercase hex, two characters per byte. Sizes below are raw byte counts. Use fresh independent randomness for every room.

1. The host generates a new hybrid key pair locally and uploads the public key PK with create. The relay generates a 16-byte room ID, a 24-byte host token and a 24-byte single-use ticket.
2. The host generates a separate random 32-byte credential C in Web Crypto. Share the 247-character invitation through a confidential authenticated channel. Its exact format is `FL2.<room>.<ticket>.<C>.<SHA384(PK)>`. Hash the raw public key. The credential and private key stay off the relay.
3. The guest validates the five fields and lengths after trimming surrounding whitespace. Fetch PK with offer and compare its SHA-384 fingerprint to the invitation. Abort on mismatch. Encapsulate once to PK, producing ciphertext CT and shared secret Z. Send CT and the guest proof with join.
4. The relay atomically consumes the first accepted ticket and generates a new 24-byte guest token. The host obtains the response via poll, decapsulates CT, verifies the guest proof and publishes its host proof via confirm. It enables messages after the relay acknowledges. The guest verifies the host proof before accepting messages, including any in the same poll.
5. Verification failure terminates the session. Start a new room. A claimed ticket does not verify the holder's real identity.

## 3. Key schedule and confirmation

Let slash-join mean literal ASCII strings concatenated with a single slash and no whitespace or newline. Hash the UTF-8 bytes of slash-join(L, hex(room), hex(ticket), hex(PK), hex(CT)) with SHA-384 to obtain the raw 48-byte transcript hash T. Inputs use fixed lengths.

Use [HKDF](https://www.rfc-editor.org/rfc/rfc5869) with SHA-384, input key material Z followed by C (64 raw bytes), salt T, and the following UTF-8 info labels. In the table substitute L with the exact suite label and role with the literal sender role `host` or `guest`.

| Purpose | Info | Length |
| --- | --- | --- |
| Confirmation | `L/confirm/role` | 48 bytes |
| Message encryption | `L/data/role` | 32 bytes |

For each role the proof is the full HMAC-SHA-384 over raw T using that role's confirmation key. Verify with Web Crypto and the opposite role's expected key. Use distinct non-exportable keys for confirmation and traffic. The relay checks only field format and state transitions.

## 4. Message packets

| Field | Encoding |
| --- | --- |
| n | Integer 1 through 64, independent in each direction |
| iv | 12 fresh random bytes in hex |
| box | AES-256-GCM ciphertext followed by its 16-byte tag, together in hex |

Use 1–2,048 bytes of UTF-8. The sender rejects whitespace-only messages. Additional authenticated data is the UTF-8 encoding of slash-join(L, hex(room), sender, n) with the literal sender role and unpadded decimal n. Never reuse a key/IV pair. Random IVs have a small collision risk. Do not restore discarded sessions.

The receiver checks the next sequence number, authenticates with the sender key and decodes strict UTF-8 before advancing the receive counter. It stops on failure. Withholding a final packet is undetectable.

## 5. Relay contract

Use same-origin POST to `/v2` with a single `Content-Type: application/json` header and no content encoding. The maximum request body is 5,000 bytes. Times are Unix milliseconds. Tokens belong in request bodies. When present, `Sec-Fetch-Site` must be `same-origin`.

Send UTF-8 JSON without a byte order mark, with exactly the named fields. All names and string values use unescaped ASCII. Field order and whitespace between tokens are immaterial. Duplicate keys, extra fields and alternate number spellings are rejected. The browser checks the success status, response type, field set and decoded body size before using a reply. Poll replies can occupy up to 288 KiB, including a full 64-message inbox. Other success replies are limited to 5,000 bytes.

| op | Other fields | Success response |
| --- | --- | --- |
| create | publicKey | 201 with room, auth (host), ticket, until |
| offer | room, auth (ticket) | 200 with publicKey |
| join | room, auth (ticket), ciphertext, proof | 200 with auth (guest), until |
| confirm | room, auth (host), proof | 200 with empty object |
| send | room, auth, packet | 200 with empty object after enqueue |
| poll | room, auth, after | 200 with handshake and packets |
| end | room, auth | 200 with empty object after removal |

For send, poll and end, auth is the caller's seat token. The relay rejects sends before confirmation. Poll returns a null handshake when no response is available, a ciphertext and proof object to a waiting host, or a proof object to the guest after confirmation. The guest ignores repeated confirmation once ready. The cursor after is the last accepted incoming n, initially 0. Poll returns subsequent packets in order. Each inbox tracks the largest accepted cursor and the total sent separately. The relay discards references to packets through the accepted cursor. It rejects a cursor below that position or beyond the total sent. Repeating a cursor returns all available packets after it. This preserves retry safety even if a response is lost. Advancing the cursor never resets the send budget. The sending client receives no read notification. The browser schedules the next poll about 1.2 seconds after the previous one completes. A relay acknowledgement confirms enqueue only. An ambiguous send or a failed poll stops the reference client. It attempts one authenticated end request, independently of any cancellation of earlier requests. The UI clears local content before waiting for an acknowledgement.

Each client request has a 15,000 ms timeout that covers fetching and reading the response. The reference relay allows 15,000 ms for receiving a request, with an 8,000 ms header timeout. A timeout can occur after the relay has acted. If fetch reports a network error before receiving a poll response, the client may repeat that poll once with the same cursor and the original deadline. Cancellation, timeout, HTTP errors, body read errors and verification failures never trigger retries. The client never automatically repeats other operations, including sends and joins. After a join times out, use a fresh invitation.

The absolute expiry is 900,000 ms after creation. Each occupied seat also has a 30,000 ms inactivity deadline starting at creation for the host and admission for the guest. Only an authenticated poll with a valid cursor renews the caller’s deadline. If any deadline has been reached, the relay expires the entire room before processing the next operation. It also sweeps every five seconds.

The reference process allows up to 32 rooms, 128 connections and 64 concurrent API requests. Each seat starts with 16 poll credits, replenished at two per second up to 16. One valid poll costs one credit. A throttled poll neither renews the lease nor advances the cursor. This budget does not apply to closing a room. The relay stores budgets in each room without tracking IPs.

Errors include invalid input (400), foreign origin or host (403), unsupported path (404), state or sequence conflict (409), expired or invalid credentials (410), oversized body (413), unsupported content encoding (415), full capacity or poll throttling (429) and temporary overload (503).

## 6. Interoperability checks

The [public test vector](test/vector.json) contains synthetic inputs only. Reproduce PK using the preset's keygen with hostSeed. Encapsulate with guestRandom as the second argument. Recompute the fingerprint, transcript, both proofs and the first host packet. The fixture was generated with Node crypto for HKDF, HMAC and AES-GCM. Never use test keys or fixed randomness for live rooms.

The [tests](test/foldline.test.mjs) also cross-check the standalone ML-KEM-1024 component with native Node Web Crypto where available. This is separate from testing the full hybrid handshake. See [NIST SP 800-227](https://csrc.nist.gov/pubs/sp/800/227/final) for KEM and confirmation guidance.
