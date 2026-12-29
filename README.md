![Foldline. A letter for two.](cover.svg)

**Experimental browser messaging for two people.** Open a room, pass one invitation to a guest, and exchange encrypted text for up to 15 minutes. Neither person needs an account, email address, phone number or installed chat client.

[Protocol draft](PROTOCOL.md) · [Threat model](SECURITY.md) · [Test vector](test/vector.json) · [Tests](test/foldline.test.mjs)

> **For sample messages only.** This is an unaudited research prototype. It does not provide anonymity, forward secrecy or proof of who joined. Anyone with the full invitation can derive both message keys, even after the guest seat has been claimed.

## Try it in two tabs

Use Node.js 22 or 24 on the computer running the relay. The project has no third-party runtime dependencies and needs no build step.

```sh
git clone https://github.com/vishwas37/Foldline.git
cd Foldline
node --test
node relay.mjs
```

1. Open [http://127.0.0.1:8787](http://127.0.0.1:8787) in a browser with JavaScript and Web Crypto. The server checks the exact host, so use that address.
2. Click **Create invitation** and copy the code. Keep the first tab open.
3. Open the same address in another tab. Paste the code into **Join with an invitation** and click **Join room**.
4. Send a sample message each way. Try the invitation in a third tab to see the one-guest limit.
5. Click **End for both**. The other tab should return to the start screen on its next poll. Stop the relay with Ctrl+C.

Reloading discards that tab’s session. A room accepts up to 64 messages per direction, each up to 2,048 UTF-8 bytes. The time limit starts at creation. Closing a tab alone leaves the room in relay memory until expiry or an explicit end.

## Follow one letter

The host's browser creates a secret. The relay creates a separate ticket for the guest. The invitation carries both. When a guest joins, the browser sends only the room ID and the ticket to the relay. Both clients derive encryption keys locally.

```mermaid
sequenceDiagram
    participant A as Host browser
    participant R as Local relay
    participant B as Guest browser
    A->>R: Create room
    R-->>A: Room ID, host token, guest ticket
    A-->>B: Invite shared separately, including secret
    B->>R: Redeem ticket and room ID
    R-->>B: Guest token
    A->>R: Encrypted packet
    B->>R: Poll with guest token
    R-->>B: Encrypted packet
    B->>B: Authenticate and read
```

The relay also serves the browser code. A malicious operator could replace that code. See [what the relay can learn](SECURITY.md) before experimenting.

## Two-device testing

The default address works only on the computer running the server. For a controlled lab with an existing HTTPS reverse proxy, set `FOLDLINE_ORIGIN` to its exact HTTPS origin, for example `https://chat.example.org`, without a trailing slash. The proxy must preserve Host and Origin and forward to 127.0.0.1 port 8787. Both browsers must load the same trusted site. The relay still listens only on loopback. The setting does not configure TLS, access control or a public host.

Keep the test site access-restricted. There is no hosted messenger or onion service in this release. Tor Browser compatibility is untested.

## Read the code

| File | Responsibility |
| --- | --- |
| [packet.mjs](web/packet.mjs) | Invitation format, key derivation, encryption and packet validation |
| [client.mjs](web/client.mjs) | Session state, delivery and polling |
| [relay.mjs](relay.mjs) | Static client, room lifecycle and bounded in-memory queues |
| [app.mjs](web/app.mjs) | Browser controls and text-only rendering |

The next research questions are how to verify the peer independently, how to integrate an established ratcheting protocol and how to verify the code delivered to each browser. Independent review is still needed.
