# Foldline security boundaries

**Use synthetic messages only.** No independent audit, formal security review or high-risk deployment assessment has been completed. This prototype is unsuitable for confidential sources or anyone whose safety depends on anonymity.

## What the demo assumes

Both browsers run the published client unchanged, their devices and random number generators are trustworthy, and the invitation reaches only the intended guest through a separate confidential, authenticated channel. The relay follows the specified room and token rules. In that setting the browser encrypts message bodies before upload. The reference client checks authentication tags and sequence numbers before displaying incoming text.

## Who can learn what?

| Observer | Exposure |
| --- | --- |
| Relay or reverse proxy | Connection information, room membership, access tokens, timings, packet sizes, message counts and ciphertext. Infrastructure may log requests. |
| Site operator | Can alter delivered JavaScript to read messages or keys. Same-origin restrictions cannot prevent a malicious first-party script. |
| Anyone who copies the invitation | Can claim an unused guest seat and derive both message keys from the invitation even after redemption. A captured transcript plus the secret exposes earlier messages. |
| Participant or compromised device | Can retain plaintext, clipboard contents, screen captures and other local traces. |
| Network observer | Can observe traffic patterns. The software provides no traffic analysis protection, IP masking or device unlinkability. |

The relay can omit messages, deny access or lie about guest presence. Single use applies to admission only. A claimed seat does not authenticate a person. The demo uses a shared invitation secret with no forward secrecy, post-compromise recovery or ratchet. A room's two keys last for the session.

## Retention and limits

The application uses process memory and browser session variables. It has no database, analytics, third-party scripts or deliberate message logging. This says nothing about operating-system memory, browser restoration, clipboard managers, external proxies or screenshots. Room removal drops references without guaranteed secure erasure. Ending a room cannot revoke previously received content.

The relay caps rooms, sizes and messages but lacks production abuse controls. Anyone who can reach it may be able to exhaust its capacity. Host and Origin checks are browser safeguards. They cannot authenticate non-browser clients. Do not expose the demo to the public internet.

## Review and reporting

Reproduce functional issues locally using test data. Share only sanitised examples in public issues. Never post real invitations, tokens or private conversations. For security-sensitive reports use GitHub private vulnerability reporting if enabled, or ask the maintainer for a private contact before sharing details.

Further reading includes the [W3C security considerations](https://www.w3.org/TR/webcrypto/#security-considerations), [Signal Double Ratchet specification](https://signal.org/docs/specifications/doubleratchet/) and [Tor's description of traffic correlation](https://support.torproject.org/about-tor/security/attacks-on-onion-routing/).
