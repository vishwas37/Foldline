# Foldline security boundaries

**Use synthetic messages only.** No independent audit, formal security review or high-risk deployment assessment has been completed. This prototype is unsuitable for confidential sources or anyone whose safety depends on anonymity.

## What the demo assumes

Both browsers run the published client unchanged, their devices and random number generators are trustworthy, and the invitation reaches only the intended guest through a separate confidential, authenticated channel. The relay follows the specified room and token rules. In that setting both browsers authenticate the handshake with the invitation credential, check possession of matching key material and encrypt message bodies before upload. The check identifies possession of secrets, not a human identity. The reference client checks authentication tags and sequence numbers before displaying incoming text.

## Who can learn what?

| Observer | Exposure |
| --- | --- |
| Relay or reverse proxy | Connection information, room membership, access tokens, timings, packet sizes, message counts and ciphertext. Infrastructure may log requests. |
| Site operator | Can alter delivered JavaScript to read messages or keys. Same-origin restrictions cannot prevent a malicious first-party script. |
| Anyone who copies the invitation | Can race to claim an unused seat or impersonate a participant during setup. The invitation alone no longer contains all the inputs for the traffic keys. |
| Participant or compromised device | Can retain plaintext, clipboard contents, screen captures and other local traces. |
| Network observer | Can observe traffic patterns. The software provides no traffic analysis protection, IP masking or device unlinkability. |

The relay can omit messages, deny access or lie about guest presence. Single use applies to admission only. A claimed seat does not authenticate a person. Each room has one ephemeral hybrid exchange. Foldline uses the library's ML-KEM-1024 + P-384 preset and its own application handshake. FIPS 203 specifies the ML-KEM component only. There is no FIPS validation or independent audit of the combined system. The [library's security notes](https://github.com/paulmillr/noble-post-quantum#security) describe the review status and limitations of JavaScript cryptography.

Disclosure of a used invitation alone should no longer expose a recorded conversation. This assumes uncompromised ephemeral keys, random generation, trusted code and secure handling of the shared secret. There is no formal forward-secrecy claim. Each direction uses one traffic key per room. Exposure of that key compromises messages in that direction. There is no message ratchet or post-compromise recovery.

The host attempts to clear its private seed after exchange or explicit teardown. The clients overwrite some temporary byte arrays. Copies in strings, runtime memory or library internals can persist. Anyone with a compromised endpoint may obtain the session.

A guest checks the host fingerprint before joining. A mismatched proof causes the reference client to stop the session and request room removal. If the network fails, the relay can retain the room until expiry. Legacy FL1 inputs are rejected. Always share the full FL2 invitation confidentially and verify your recipient independently.

## Retention and limits

The application uses process memory and browser session variables. It has no database, analytics, third-party scripts or deliberate message logging. This says nothing about operating-system memory, browser restoration, clipboard managers, external proxies or screenshots. Room removal drops references without guaranteed secure erasure. Ending a room cannot revoke previously received content.

The join field clears on submission. Clipboard failure leaves the invitation masked unless the host explicitly reveals it for up to ten seconds. Hiding the tab conceals the room and clears the invitation field. The waiting host retains the invitation in memory while the room is active. A fresh poll is required to show it again. A local expiry timer runs independently of polling, but a suspended browser can delay timers and page events.

Ending the session clears the local interface immediately. Closing the tab or losing connectivity can prevent the relay from receiving the closure request. The reference relay rejects further room operations 30 seconds after either occupied seat’s last valid poll, or its admission if it never polled. It also enforces a 15-minute maximum. During the disconnect window the relay may accept messages that nobody receives. A successful poll does not prove that a human is present.

The recipient’s next successful poll tells the relay which packet numbers it can discard. The relay can infer how far a recipient has progressed. That information says nothing about whether a person read the text. A repeated poll at the same position can retrieve all later packets. Room closure and expiry clear the remaining queue references.

The relay limits active connections, API requests, room count, packet sizes and per-seat polls. The browser streams responses with a byte limit and validates the expected JSON before accepting acknowledgements. These checks apply to the published client. A site operator can still replace that client. The relay lacks production abuse controls. Anyone who can reach it may be able to exhaust its capacity. Host and Origin checks are browser safeguards. They cannot authenticate non-browser clients. Do not expose the demo to the public internet.

## Review and reporting

Reproduce functional issues locally using test data. Share only sanitised examples in public issues. Never post real invitations, tokens or private conversations. For security-sensitive reports use GitHub private vulnerability reporting if enabled, or ask the maintainer for a private contact before sharing details.

Further reading includes the [W3C security considerations](https://www.w3.org/TR/webcrypto/#security-considerations), [Signal Double Ratchet specification](https://signal.org/docs/specifications/doubleratchet/) and [Tor's description of traffic correlation](https://support.torproject.org/about-tor/security/attacks-on-onion-routing/).
