# Security log

## 2026-12-10 — Gateway node list discovery, no port forwarding needed
- **Type:** hardening + functional improvement
- **CVE / CWE / advisory:** none new; supports ASVS V5 (transport), NIST SP 800-218 PW.4.4
- **Severity:** informational
- **Affected:** `lib/signaling-client.js`, `index2.js`, `lib/node-roles.js`, `lib/reachability.js`
- **What changed:**
  - The gateway now sends the STUN/TURN/gateway node list to every newly-registered
    peer, so a viewer on the network can reach a provider through a volunteer
    relay. Nodes are validated by `reachability.verifyNode`: local and
    unreachable addresses are refused before they are used.
  - The provider's `SignalingClient` subscribes to the node list at register
    time and hands the STUN/TURN entries to `WebRTCRelay` as extra ICE servers.
  - A plain viewer node that discovers a gateway links it as a seed for any
    volunteer role it runs, so gateways keep forming one connected mesh.
- **Why it is secure now:**
  - Node validation rejects non-public STUN/TURN entries and closes dead
    gateways, so a gateway that hands out a private address or a closed
    port does not leak the provider's file data or let an attacker route
    around it.
  - No file data passes through the gateway; only SDP.
- **Verification:**
  - `node test/integration-network-smoke.js` (all checks pass on LAN with no
    router changes)
  - Public MQTT and tracker routes reach this machine's STUN address
    (`stun:` → `76.38.42.41`)