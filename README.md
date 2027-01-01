![Foldline · A letter for two](cover.svg)

# Foldline 2

[![Foldline checks](https://github.com/vishwas37/Foldline/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/vishwas37/Foldline/actions/workflows/check.yml)

Foldline is a browser experiment in encrypted, one-to-one messaging. One person creates a room, the other joins with a single-use invitation, and both can exchange text for up to 15 minutes. There are no accounts, phone numbers or installed chat clients.

**Try it on one computer with two tabs.** You run a small Node.js relay. The browsers establish keys with ML-KEM-1024 and P-384, then encrypt messages locally with AES-256-GCM. This repository provides the software. There is no hosted chat service.

> [!WARNING]
> **Use sample messages only.** Foldline is an unaudited research prototype. It does not hide your IP address, verify the person holding an invitation or guarantee that a conversation leaves no traces. Anyone who gets a live invitation can try to join first.

[Quick start](#quick-start) · [Upgrade from v1](#upgrade-from-v1) · [How it works](#how-it-works) · [Live internet test](#live-internet-test) · [Privacy limits](#privacy-limits) · [Troubleshooting](#troubleshooting) · [Tests](#tests)

## Quick start

You need Git, Node.js with npm, and a browser with JavaScript, Web Crypto, `AbortSignal.any` and `AbortSignal.timeout`. **Node.js 24.8 or newer** is recommended for the full test suite. The project declares Node.js 22 as its minimum. The browser gets the hybrid key exchange code from the local relay, so it does not need native ML-KEM support.

### 1. Start the relay

```sh
git clone https://github.com/vishwas37/Foldline.git
cd Foldline
npm ci --ignore-scripts
npm test
npm start
```

The install uses the versions in [package-lock.json](package-lock.json). At startup, esbuild bundles the browser code in memory. Keep the terminal open. With the default settings you should see this line.

```text
Foldline listening on loopback. Site origin http://127.0.0.1:8787
```

### 2. Exchange a message

1. **Host tab.** Open [http://127.0.0.1:8787](http://127.0.0.1:8787). Choose **Create invitation**, then **Copy**. Leave the tab open. If copying fails, choose **Show code for 10 seconds** to copy manually. Choose **Hide code** to mask it sooner.
2. **Guest tab.** Open the same address in another tab. Paste the entire `FL2.` code under **Join with an invitation** and choose **Join room**.
3. **Both tabs.** Wait for **Hybrid keys confirmed**. Send `Hello, ಬೆಂಗಳೂರು!` from the host and reply from the guest. Each tab should show its own messages under **You** and incoming messages under **Peer**.
4. **Optional check.** Open a third tab and try the same invitation. The relay should reject it. The original two tabs can keep talking.

### 3. End the room

Choose **End for both** in either tab. Foldline immediately clears the local invitation, draft and conversation. It then reports whether the relay confirmed removal. Once the relay removes the room, the other tab returns to the start screen on its next poll. Press **Ctrl+C** in the terminal to stop the relay.

Switching tabs conceals the room. Foldline checks with the relay before displaying it again. If the browser pauses a tab for 30 seconds, the room may close for both participants. Closing or reloading loses your seat and Foldline tries to close the room. There is no recovery code. Ending a room leaves the system clipboard and any clipboard history untouched.

## Upgrade from v1

Finish any active conversations and stop the old relay. Run these commands from your existing Foldline checkout on `main`.

```sh
git pull --ff-only
npm ci --ignore-scripts
npm test
npm start
```

Reload **both** tabs and create a fresh invitation. The new client rejects `FL1` codes and the new relay rejects requests to `/v1`. There is no automatic downgrade.

| Component | Foldline 1 | Foldline 2 |
| --- | --- | --- |
| Key establishment | Shared secret carried in the invitation | Fresh hybrid exchange plus an invitation credential |
| Host key check | None | SHA-384 fingerprint in the invitation |
| Key derivation | HKDF-SHA-256 | HKDF-SHA-384 |
| Key confirmation | No separate exchange | Each browser verifies a role-specific HMAC-SHA-384 proof |
| Message encryption | AES-256-GCM | AES-256-GCM |
| Invitation and endpoint | `FL1` and `/v1` | `FL2` and `/v2` |

The practical change is what a copied invitation reveals. In v1 the invitation contained enough information to derive the message keys. In v2 those keys also depend on a fresh secret established by the two browsers. An unused invitation still gives its holder a chance to take the guest seat.

## How it works

The **host** creates the invitation. The **guest** redeems it. The **relay** serves the web page, passes handshake data between the browsers and holds encrypted messages until the room ends.

```mermaid
sequenceDiagram
    participant H as Host browser
    participant R as Relay
    participant G as Guest browser
    H->>R: Create room with fresh hybrid public key
    R-->>H: Room ID, host token and guest ticket
    H-->>G: Share FL2 invitation separately
    G->>R: Request public key with guest ticket
    R-->>G: Host public key
    G->>G: Check fingerprint and establish shared secret
    G->>R: Redeem ticket with ciphertext and guest proof
    R-->>H: Return guest response on poll
    H->>H: Recover shared secret and verify guest proof
    H->>R: Submit host proof
    R-->>G: Return host proof on poll
    G->>G: Verify host proof
    H->>R: Send encrypted message
    R-->>G: Return packet on poll
    G->>G: Check sequence and tag, then display text
```

### What the invitation contains

An invitation has 247 characters. The following line shows the field order using placeholders.

```text
FL2.<room>.<ticket>.<credential>.<fingerprint>
```

| Field | Purpose | What reaches the relay |
| --- | --- | --- |
| Room ID | Identifies one room | The relay generates this 16-byte ID. |
| Ticket | Admits one guest | The relay issues the 24-byte ticket and consumes it on the first accepted join. |
| Credential | Adds a 32-byte secret to key derivation | The host generates it locally. The reference client never sends it to the relay. |
| Fingerprint | Lets the guest check the host public key | The guest computes SHA-384 over the public key it receives and compares the result with the invitation. |

For a two-person test, pass the **whole invitation** through a separate confidential channel where you can verify the recipient. The fingerprint check depends on receiving the original invitation intact. Keep codes out of URLs, screenshots, issue reports and logs.

### What each cryptographic step does

| Step | Implementation | Purpose |
| --- | --- | --- |
| Establish a shared secret | [ML-KEM-1024](https://csrc.nist.gov/pubs/fips/203/final) + P-384 via [Noble's hybrid preset](https://github.com/paulmillr/noble-post-quantum#hybrid-x-wing-kitchensink-and-others) | Combine a post-quantum mechanism with a classical elliptic-curve mechanism. The host generates a fresh key pair per room. |
| Bind the exchange to this room | SHA-384 | Hash the suite label, room ID, ticket, public key and handshake ciphertext. Both browsers must agree on these inputs. |
| Derive separate keys | [HKDF](https://www.rfc-editor.org/rfc/rfc5869) with SHA-384 | Combine the hybrid shared secret and invitation credential. Derive separate keys for confirmation and messages in each direction. |
| Confirm the keys | HMAC-SHA-384 | Each browser verifies the other role's proof before opening its chat controls. |
| Protect a message | AES-256-GCM | Encrypt UTF-8 text with a fresh random 12-byte IV and a 16-byte authentication tag. Bind the packet to its room, sender role, suite and sequence number. |

**“Hybrid keys confirmed” means that the other browser demonstrated possession of matching key material.** A stranger who claimed the invitation first could also pass that check.

NIST FIPS 203 specifies the ML-KEM component. Foldline's combined protocol has no FIPS validation. For the exact byte encodings, derivation labels and relay operations, read the [protocol specification](PROTOCOL.md). [NIST SP 800-227](https://csrc.nist.gov/pubs/sp/800/227/final) gives background on key establishment and confirmation.

### Follow one message

The [published test vector](test/vector.json) uses the text `Hello, ಬೆಂಗಳೂರು!`. It occupies 32 bytes in UTF-8. Encryption adds a 16-byte authentication tag, so the `box` field contains 48 bytes represented by 96 hexadecimal characters.

This is the **packet** portion of the first host send in that fixture. The surrounding request also carries a room ID, a seat token and the operation name.

```json
{
  "n": 1,
  "iv": "060606060606060606060606",
  "box": "b863972412f31ba84f571cafbdf1ddaeac30926d30468ba6595466384da1f1a2549be470a25e3e5edc914a0c0bb3545c"
}
```

The guest expects packet 1, verifies the authentication tag and decodes the text. A replay of packet 1 or an unexpected jump to packet 3 stops the receiving session. The relay can still withhold a final packet without the recipient knowing.

The fixture deliberately fixes its inputs so implementations can reproduce the result. **Never reuse its seeds, credential or IV in a real room.** Sending the same sentence in the demo should produce a different packet.

## Room limits and delivery

| Setting | Default behaviour |
| --- | --- |
| Participants | One host and one guest. No group chat or account directory. |
| Lifetime | Up to 15 minutes from creation. Joining and sending do not reset the clock. |
| Inactivity | Each occupied seat must poll within 30 seconds, including the host waiting for a guest. One active tab cannot keep a silent peer’s seat alive. |
| Send budget | 64 messages per person. One person reaching the limit can still receive. |
| Text size | 1–2,048 UTF-8 bytes per message. Whitespace-only messages are rejected. |
| Delivery | Each client schedules its next poll about 1.2 seconds after a successful poll. Each request has a 15-second timeout, including reading the response body. A handshake uses several requests. A dropped connection before a poll response allows one retry within the same deadline. Sends and joins are never retried automatically. |
| Relay capacity | Up to 32 rooms, 128 connections and 64 active API requests per process. Requests are limited to 5,000 bytes. |
| Retention | The relay drops encrypted packets through the position reported by the recipient’s next successful poll. Remaining packets expire with the room. |

A poll can repeat its last position after a lost response. Once the recipient advances that position, earlier packets are unavailable through the relay. This does not erase copies on devices, in memory or in infrastructure logs. Each browser still has the visible transcript until it leaves the room.

**You · Relay accepted · Receipt unknown** means the relay queued the message. The other tab might already be offline. There are no delivery or read receipts. If the acknowledgement is lost, Foldline stops the session because delivery is uncertain. Confirm receipt separately before repeating a message.

## Privacy limits

The design assumes both devices are trustworthy, both browsers run the published code unchanged and the intended guest receives the original invitation privately.

| Who | What they can observe or do |
| --- | --- |
| Relay or reverse proxy | See connection information, room membership, tokens, timing, packet lengths and encrypted traffic. Message length is inferable because the client adds no padding. |
| Site operator | Change the JavaScript delivered to either browser. A modified client could read plaintext or keys. |
| Network observer | Observe traffic patterns. Foldline includes no IP masking or traffic-analysis protection. |
| Participant or someone with device access | Copy messages, invitations, screenshots or other local traces. Ending the room cannot revoke copies. |

The reference relay has no message database. Removing an in-memory room does not guarantee secure erasure. The client uses one message key per direction for the room's lifetime. Exposure of a key compromises that direction's traffic. Foldline has no per-message ratchet, post-compromise recovery or formal forward-secrecy guarantee.

**Tor Browser compatibility remains untested.** The project includes no onion service. The two-tab demo tests message handling on one computer and provides no evidence of network anonymity.

Read the [threat model and reporting guidance](SECURITY.md) before running a shared test.

## Two-device lab setup

The default address `127.0.0.1` points to the device opening the page. Opening it on a phone reaches the phone itself. For a controlled test on two devices, use an existing **access-restricted HTTPS reverse proxy** on the relay machine.

1. Configure the proxy to serve the site at the root of one HTTPS origin. Forward requests to `127.0.0.1:8787` and preserve the original `Host` and `Origin` headers.
2. Start the relay with the same canonical HTTPS origin. Replace the example domain below with your lab origin. Omit paths and trailing slashes.
3. Open that HTTPS address on both devices and run the invitation flow above.

```sh
FOLDLINE_ORIGIN=https://chat.example.org npm start
```

This POSIX shell example changes which origin the relay accepts. The process still listens on loopback. You must supply TLS, access controls and proxy configuration separately. Keep the relay off the public internet. For the local demo, stop the process and run `npm start` with `FOLDLINE_ORIGIN` unset.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The page returns `403` | Use `http://127.0.0.1:8787` exactly. The default relay rejects `localhost` and other hostnames. In a lab, check the proxy headers and configured origin. |
| The page will not connect | Keep `npm start` running. If the terminal reports `EADDRINUSE`, check whether another relay is already using port 8787. |
| Buttons stay disabled | Check the browser requirements in [Quick start](#quick-start). Open the served URL instead of double-clicking the HTML file. |
| The invitation is rejected | Copy the complete `FL2.` code. A used ticket, expired room or relay restart requires a fresh invitation. |
| The guest is waiting for confirmation | Keep the original host tab open and connected. If either tab reloaded, create a new room. |
| The relay times out | Wait for the connection to stabilise. If joining timed out, the relay may have accepted the invitation already. Ask the host for a fresh one. |
| Verification failed | Stop the exchange. Verify the recipient and invitation channel independently before starting over. |
| The message looks short but exceeds the limit | The limit counts UTF-8 bytes. Emoji and many non-Latin characters take several bytes each. |
| The relay reports `429` | The room capacity or a seat’s poll budget was reached. Wait before creating a new room. Check with the other participant before resending anything. |
| The client reports uncertain delivery | The relay may already have accepted the message. Start a new room and check with the recipient before sending it again. |

## Tests

Run `npm test` after installing dependencies. To run only the deterministic interoperability fixture, use the following command from the repository root.

```sh
node --test --test-name-pattern="published interoperability fixture" test/foldline.test.mjs
```

The [protocol and relay tests](test/foldline.test.mjs), [defensive checks](test/hardening.test.mjs), [timeout tests](test/timeout.test.mjs) and [simulated tab tests](test/ui.test.mjs) cover the following behaviours.

- **Relay and browser limits.** Strict JSON, full-size queues, response size, poll throttling, cursor retries, cancellation and late acknowledgements.
- **Room lifecycle.** Competing invitation claims, ticket reuse, role checks, expiry, capacity, explicit closure and independent inactivity deadlines.
- **Browser state.** Clipboard failures, timed masking, immediate local clearing, suspended tabs, late responses, failed joins and peer disconnects.
- **Request deadlines.** All relay operations use the same client timeout. Tests cover cancelled requests, stalled response bodies, uncertain sends and recovery after a timeout.
- **Handshake.** Public-key substitution, changed credentials, modified ciphertext, invalid proofs and messages arriving alongside confirmation.
- **Packets.** Unicode round trips, size limits, replay, sequence errors, altered ciphertext, wrong keys and lost acknowledgements.
- **Integration.** The bundled client runs in two simulated tabs against a real local HTTP relay. Separate checks exercise the published vector, Node's AES-GCM implementation and native ML-KEM-1024 interoperability.

All **53 tests passed** locally on Node.js 24.24.0. The native ML-KEM test skips when Node lacks `crypto.subtle.decapsulateBits`. It checks the standalone ML-KEM component. The simulated tabs use DOM stubs under Node.

### Browser check

Run `npm run test:browser` with Google Chrome installed, or set `CHROME_BIN` to the absolute path of a compatible Chromium executable. The [browser script](scripts/browser.mjs) starts a temporary loopback relay and two isolated browser contexts. It exchanges Kannada text, literal HTML characters and a maximum-size emoji message. It checks both transcripts after closure, browser storage, cookies and off-origin requests. It uses synthetic data and does not publish a relay.

The [workflow](.github/workflows/check.yml) runs the Node suite on 22 and 24. The Node 24 job also runs the browser check, npm advisory check and registry signature verification. These checks cannot establish anonymity or replace an independent review.

## Live internet test

This historical test predates the current relay and browser hardening. On 29 December 2026, Foldline completed **26 of 26 operations** in a [live HTTPS test](https://github.com/vishwas37/Foldline/actions/runs/52586029991). Eight operations took longer than the old six-second timeout. All finished within the current 15-second limit.

Two Node.js clients and the relay ran on one GitHub Actions runner. Each request travelled over the internet through a temporary, access-restricted HTTPS gateway and back to the relay. The [test script](https://github.com/vishwas37/Foldline/blob/caecbd5db8dcd43f942737002362da5cb95b37e9/https-check.mjs) used Foldline’s [request code](web/client.mjs) with a fresh HTTP connection for each request. The gateway rejected an unauthenticated request before the exchange and shut down after the run.

| Run | Operations completed | Median | Slowest | Over 6 seconds |
| --- | ---: | ---: | ---: | ---: |
| [Initial diagnostic with a 15-second test timeout](https://github.com/vishwas37/Foldline/actions/runs/52582597663) | 25 of 25 | 3.768 s | 7.028 s | 5 |
| [Updated client with its own 15-second timeout](https://github.com/vishwas37/Foldline/actions/runs/52586029991) | 26 of 26 | 4.021 s | 8.089 s | 8 |

The clients confirmed matching keys and exchanged synthetic messages in both directions. All three messages matched exactly after decryption, including Kannada text and a 2,048-byte message. The relay rejected a reused invitation, reported room closure to the peer and expired a room when one participant stopped polling.

**What remains open.** These timings measure individual API operations on one route. A message needs both a send and a poll to reach the other client. [Earlier attempts](https://github.com/vishwas37/Foldline/actions/runs/52585578259) encountered a timeout and a dropped socket. Reliability with persistent connections, communication between separate devices and Tor Browser compatibility remain unverified. This test provides no evidence of anonymity.

## Read the implementation

| Start here | What to follow |
| --- | --- |
| [Browser controls](web/app.mjs) · [HTML](web/index.html) · [Styles](web/style.css) | Invitation, waiting, chat and room closure screens |
| [Wire validation](web/wire.mjs) | JSON, operation fields, reply shapes and size limits |
| [Session client](web/client.mjs) | Requests, polling, send acknowledgements and error handling |
| [Handshake](web/handshake.mjs) | Invitation parsing, hybrid key exchange, transcript binding and confirmation |
| [Packets](web/packet.mjs) | Directional AES keys, authenticated fields and sequence checks |
| [Relay](relay.mjs) | Client bundling, origin checks, room state and encrypted queues |
| [Protocol draft](PROTOCOL.md) · [Test vector](test/vector.json) | Exact wire format and reproducible inputs for another implementation |

### Contributing

For a reproducible bug report, include your Node version, browser version, the step that failed and a minimal example using synthetic text. Leave out invitations, tokens and private messages. Follow [SECURITY.md](SECURITY.md) for sensitive reports.

For protocol changes, update the wire specification and add a regression test. If the format changes, include a new synthetic vector and document how clients handle the previous version.
