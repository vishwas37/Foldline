![Foldline. A letter for two.](cover.svg)

**Foldline 2 · Experimental browser messaging for two people.** Open a room, pass one invitation to a guest, and exchange encrypted text for up to 15 minutes. Neither person needs an account, email address, phone number or installed chat client.

[Protocol draft](PROTOCOL.md) · [Threat model](SECURITY.md) · [Test vector](test/vector.json) · [Tests](test/foldline.test.mjs)

**Key exchange** uses ML-KEM-1024 and P-384 together. Each room gets a fresh hybrid key pair. Messages use AES-256-GCM. Both clients check key confirmation before enabling chat.

> **For sample messages only.** Foldline is an unaudited experimental protocol. It provides no anonymity or proof of a person's identity. Whoever gets a live invitation can try to claim the guest seat.

**Upgrading from v1?** Finish old conversations first. Update the relay and reload both tabs, then create a fresh FL2 invitation. FL1 codes and the old /v1 endpoint are unsupported. There is no fallback. In your existing clone, run `git pull --ff-only`, `npm ci --ignore-scripts`, `npm test` and `npm start` after stopping the old relay.

## Try it in two tabs

Use Node.js 24.8 or newer for the full test suite. Node 22 can run the demo but skips the native ML-KEM interoperability check. On startup esbuild bundles the client in memory from the locked local dependencies. The browser loads all code from the relay.

```sh
git clone https://github.com/vishwas37/Foldline.git
cd Foldline
npm ci --ignore-scripts
npm test
npm start
```

1. Open [http://127.0.0.1:8787](http://127.0.0.1:8787) in a browser with JavaScript and Web Crypto. The server checks the exact host, so use that address.
2. Click **Create invitation** and copy the code. Keep the first tab open.
3. Open the same address in another tab. Paste the code into **Join with an invitation** and click **Join room**.
4. Wait for **Hybrid keys confirmed** in both tabs. Send a sample message each way. Try the invitation in a third tab to see the one-guest limit.
5. Click **End for both**. The other tab should return to the start screen on its next poll. Stop the relay with Ctrl+C.

Reloading discards that tab’s session. A room accepts up to 64 messages per direction, each up to 2,048 UTF-8 bytes. The time limit starts at creation. Closing a tab alone leaves the room in relay memory until expiry or an explicit end.

## Follow one letter

The host generates a hybrid key pair and an invitation credential in the browser. The invitation pins the public key's fingerprint. The guest checks that fingerprint before encapsulating a shared secret. The two browsers combine the secret with the invitation credential and check each other's confirmation proofs. The relay receives the public key, ciphertext and proofs. It never needs the private key or invitation credential.

```mermaid
sequenceDiagram
    participant A as Host
    participant R as Relay
    participant B as Guest
    A->>R: Create room with fresh hybrid public key
    R-->>A: Room, seat token and ticket
    A-->>B: FL2 invitation via a separate trusted channel
    B->>R: Request offer with ticket
    R-->>B: Hybrid public key
    B->>B: Check fingerprint and encapsulate
    B->>R: Claim seat with ciphertext and guest proof
    R-->>A: Forward guest response on poll
    A->>A: Decapsulate and check guest proof
    A->>R: Host proof
    R-->>B: Forward host proof on poll
    B->>B: Check host proof before opening chat
```

The relay also serves the browser code. A malicious operator could replace that code. See [what the relay can learn](SECURITY.md) before experimenting.

## Two-device testing

The default address works only on the computer running the server. For a controlled lab with an existing HTTPS reverse proxy, set `FOLDLINE_ORIGIN` to its exact HTTPS origin, for example `https://chat.example.org`, without a trailing slash. The proxy must preserve Host and Origin and forward to 127.0.0.1 port 8787. Both browsers must load the same trusted site. The relay still listens only on loopback. The setting does not configure TLS, access control or a public host.

Keep the test site access-restricted. There is no hosted messenger or onion service in this release. Tor Browser compatibility is untested.

## Read the code

| File | Responsibility |
| --- | --- |
| [handshake.mjs](web/handshake.mjs) | Invitation, hybrid exchange, transcript and confirmation |
| [packet.mjs](web/packet.mjs) | Directional keys, encryption and packet validation |
| [client.mjs](web/client.mjs) | Session state, delivery and polling |
| [relay.mjs](relay.mjs) | Static client, room lifecycle and bounded in-memory queues |
| [app.mjs](web/app.mjs) | Browser controls and text-only rendering |

The next research questions are how to verify the peer independently, how to integrate an established ratcheting protocol and how to verify the code delivered to each browser. Independent review is still needed.
