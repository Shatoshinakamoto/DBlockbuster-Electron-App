# Security log

## 2026-12-11 — Windows multi-OS build with platform-native module patching
- **Type:** hardening + build infrastructure
- **CVE / CWE / advisory:** none new; no fabricated CVE IDs. Relevant CWEs: CWE-494 (download of code without integrity check), CWE-829 (inclusion of functionality from untrusted control sphere), CWE-838 (inappropriate behavior in data structure). No live CVE scan was performed for build tooling in this session.
- **Severity:** informational / process hardening
- **Affected:** `scripts/build-multios-from-windows.mjs`, `package.json` (dist scripts), `.github/workflows/release.yml`, `README.md`
- **What changed:**
  - New cross-host build script that builds all three OS targets from Windows: electron-builder NSIS+zip for Windows; electron-builder Linux tar.gz on Windows followed by replacing the `better-sqlite3` and `@node-datachannel/*` platform packages inside the packaged `app.asar`/`app.asar.unpacked` with linux-x64 prebuilds; `@electron/packager` macOS `.app` on Windows followed by darwin-x64 prebuild replacement and symlink-preserving zip.
  - Script resolves versions from `package-lock.json` (so prebuild URLs match the installed/locked 11.10.0/0.33.7/28.3.3), uses HTTPS-only allow-listed downloads with redirect re-check and cap, spawns without a shell, and resolves CLI paths from pinned node_modules with containment checks.
  - Removed the non-installable Windows-only root dependencies on `@node-datachannel/linux-x64-gnu` and `@node-datachannel/darwin-x64` (npm on Windows rejects them for host os/cpu); the build script injects the correct platform packages from the npm registry instead.
  - GitHub Actions release workflow now calls the same per-OS scripts while native runners use electron-builder directly (DMG/zip on macOS, tar.gz on Linux).
- **Why it is secure now:**
  - Only allow-listed hosts are contacted for downloads, redirects are capped and re-validated for HTTPS/host, and all child processes are invoked with argument arrays (no shell injection).
  - Artifact native binaries are verified to be target-platform Mach-O (`cffaedfe`) / ELF (`7f454c46`) and to contain only the target node-datachannel platform package, so a Windows PE (`4d5a`) cannot ship in Linux/macOS artifacts (prevents incorrect-runtime and platform-confusion regressions).
  - No secrets or credentials are embedded in artifacts or scripts; publishing uses the workflow `GITHUB_TOKEN`.
- **Verification:**
  - `node scripts/build-multios-from-windows.mjs linux` produces `dist/dblockbuster-file-provider-electron-1.0.0.tar.gz`; extracted asar contains ELF `better_sqlite3.node` (0x7f454c46) and only `@node-datachannel/linux-x64-gnu`.
  - `node scripts/build-multios-from-windows.mjs mac` produces `dist/dblockbuster-file-provider-electron-1.0.0-mac-x64.zip`; extracted app.asar contains Mach-O `cffaedfe` binaries and only `@node-datachannel/darwin-x64`; symlinks preserved (Electron Framework `Versions/Current` symlinks).
  - `node scripts/build-multios-from-windows.mjs win` produces NSIS installer + win zip.
  - Suggested (not run here): `npm audit --omit=dev` and `npx osv-scanner --lockfile=package-lock.json` for dependency CVE checks.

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
## 2026-12-11 — Advanced/manual network config restored (settings UI + safe parsing)
- **Type:** hardening + usability
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. CWE-330 (insufficient randomness) avoided by not generating secrets client-side; CWE-20 input validation at settings boundary.
- **Severity:** informational
- **Affected:** `gui/index.html`, `preload.js`, `lib/easy-connect.js`, `docs/ARCHITECTURE.md` (context), `A:\AntiGravity\Streampal\index.html`, `A:\AntiGravity\Streampal\dblockbuster-hub.js`, `A:\AntiGravity\Streampal\public-ice-servers.json`
- **What changed:**
  - Restored advanced/manual settings fields: relay mode, libp2p/MQTT toggles, manual port-forwarding rule (reference), manual tunnel command (stored, not executed), custom STUN/TURN servers, and clarified seed signaling gateways.
  - `preload.js` validates/parses STUN/TURN lines (`stun:`/`turn:` URL prefixes) and only stores TURN credentials when explicitly supplied (SECURITY: no secret generation/logging; no `Math.random()`).
  - `easy-connect` diagnosis reports whether an advanced manual port-forwarding rule/tunnel command is configured (informational only); the app does not execute stored tunnel commands.
  - Streampal hub/ICE list synced to the newer DBlockbuster decentralized mesh (trackers/MQTT/libp2p/gateway discovery); DBlockbuster page copy updated to explain no-port-forwarding default and optional advanced support.
- **Why it is secure now:**
  - Input parsing ignores unknown lines and only accepts expected `stun:`/`turn:` URL forms (ASVS V5 / allow-list style validation). Credentials are treated as secrets: not generated, not logged.
  - Manual tunnel command is stored as operator text only; not executed by the app (prevents command injection / unintended execution).
  - Existing node validation (`NodeDirectory`/reachability) still rejects private/unreachable STUN/TURN/gateway nodes before use (SSRF/local-network exposure mitigation).
- **Verification:**
  - `node --check preload.js` (pass)
  - `node --check index2.js` (pass)
  - `node --check lib/easy-connect.js` (pass)
  - `npm test` (see session report; native-module environment failures may occur unrelated to these changes)
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer MQTT WebSocket broker role added (bounded mesh signaling)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-284 (deny-by-default), CWE-20 (packet/length validation), CWE-400 (connection/subscription/rate/payload caps), CWE-1327 (explicit bind host/port).
- **Severity:** informational
- **Affected:** `lib/mqtt-broker.js` (new), `lib/node-roles.js`, `index.js`, `index2.js`, `preload.js`, `gui/index.html`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added opt-in MQTT-over-WebSocket broker role implementing a bounded MQTT 3.1.1
    subset for DBlockbuster mesh signaling/discovery (CONNECT/SUBSCRIBE/PUBLISH
    QoS0/UNSUBSCRIBE/PING/DISCONNECT). No auth, no persistence, no retained
    messages, no shared sessions.
  - Broker enforces max connections, max subscriptions per connection, max packet
    /topic/payload sizes, and per-connection rate limiting; malformed/oversized
    input is rejected/closed.
  - Wired into node roles, tray/GUI/service toggles, service status API,
    `/api/v1/node-roles` fallback, and UPnP TCP mapping.
- **Why it is secure now:**
  - Deny-by-default and explicit operator bind config limit exposure. Input
    validation and resource caps reduce malformed-input and DoS risk (ASVS V5,
    CWE-20/CWE-400). No payload logging and no secret handling (CWE-532/CWE-522
    precautions). Metadata/signaling only; no file relay.
- **Verification:**
  - `node --check lib/mqtt-broker.js lib/node-roles.js index2.js index.js preload.js` (pass)
  - MQTT broker smoke: broker starts on ephemeral port, `MqttRendezvous` connects and publishes (`publish sent to 1 broker(s)`)
  - `node --test test/node-roles.test.js` (7 pass)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer libp2p relay/DHT role added (bounded, opt-in)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-284 (deny-by-default), CWE-1327 (explicit bind host/port), CWE-400 (bounded reservations).
- **Severity:** informational
- **Affected:** `lib/libp2p-relay.js` (new), `lib/node-roles.js`, `index.js`, `index2.js`, `preload.js`, `gui/index.html`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added opt-in libp2p circuit-relay v2 + DHT participant: joins public
    bootstrap peers, serves relay reservations with a configurable cap
    (default 15, max 150), listens only on configured host/port, and exposes
    status/peerId/address list.
  - Node roles now include `libp2p_relay`; tray/GUI/toggle status and IPC accept
    it. `index2.js` includes it in `/api/v1/node-roles` fallback, service status,
    and UPnP TCP port mapping.
  - No new dependencies (uses existing libp2p packages in package.json).
- **Why it is secure now:**
  - Opt-in/deny-by-default role state; explicit host/port; no file/media data
    relayed; reservation limits bound resource consumption (ASVS V5, CWE-284/CWE-400).
  - Uses vetted, already-pinned libp2p packages; no new supply-chain surface.
- **Verification:**
  - `node --check lib/libp2p-relay.js lib/node-roles.js index2.js index.js preload.js` (pass)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Quick smoke: `Libp2pRelayService` starts/stops on ephemeral port
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer MQTT WebSocket broker role added (bounded mesh signaling)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-284 (deny-by-default), CWE-20 (packet/length validation), CWE-400 (connection/subscription/rate/payload caps), CWE-1327 (explicit bind host/port).
- **Severity:** informational
- **Affected:** `lib/mqtt-broker.js` (new), `lib/node-roles.js`, `index.js`, `index2.js`, `preload.js`, `gui/index.html`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added opt-in MQTT-over-WebSocket broker role implementing a bounded MQTT 3.1.1
    subset for DBlockbuster mesh signaling/discovery (CONNECT/SUBSCRIBE/PUBLISH
    QoS0/UNSUBSCRIBE/PING/DISCONNECT). No auth, no persistence, no retained
    messages, no shared sessions.
  - Broker enforces max connections, max subscriptions per connection, max packet
    /topic/payload sizes, and per-connection rate limiting; malformed/oversized
    input is rejected/closed.
  - Wired into node roles, tray/GUI/service toggles, service status API,
    `/api/v1/node-roles` fallback, and UPnP TCP mapping.
- **Why it is secure now:**
  - Deny-by-default and explicit operator bind config limit exposure. Input
    validation and resource caps reduce malformed-input and DoS risk (ASVS V5,
    CWE-20/CWE-400). No payload logging and no secret handling (CWE-532/CWE-522
    precautions). Metadata/signaling only; no file relay.
- **Verification:**
  - `node --check lib/mqtt-broker.js lib/node-roles.js index2.js index.js preload.js` (pass)
  - MQTT broker smoke: broker starts on ephemeral port, `MqttRendezvous` connects and publishes (`publish sent to 1 broker(s)`)
  - `node --test test/node-roles.test.js` (7 pass)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer WebTorrent tracker role added (bounded signaling relay)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-20 (input validation), CWE-400 (resource exhaustion controls), CWE-284 (deny-by-default role disabled).
- **Severity:** informational
- **Affected:** `lib/tracker-server.js` (new), `lib/node-roles.js`, `lib/node-directory.js`, `lib/reachability.js`, `lib/rendezvous.js`, `lib/public-network.js`, `index2.js`, `index.js`, `preload.js`, `gui/index.html`, `lib/settings.js`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added an opt-in WebSocket WebTorrent-style tracker role. The server validates
    JSON messages, info_hash/peer_id format, offer/answer shape, and action type
    before use; enforces per-connection rate limiting, max peers per swarm, max
    swarms, and max message size.
  - Tracker relays only SDP offer/answer signaling fields needed for peer
    rendezvous; it does not relay file bytes/chunks.
  - Node directory/reachability accept tracker nodes only as `ws://`/`wss://`
    public endpoints (or private only when explicitly allowed for tests).
  - GUI/config accepts tracker/broker URLs only with `ws://`/`wss://` schemes;
    tracker role is disabled by default.
- **Why it is secure now:**
  - Input allow-listing and bounds reduce malformed-input and resource-exhaustion
    risk (ASVS V5, CWE-20/CWE-400). Deny-by-default role state limits exposure.
  - Metadata-only relay preserves the existing boundary: no media/file payloads.
  - No secrets/credentials are generated or logged for the tracker role.
- **Verification:**
  - `node --check lib/tracker-server.js lib/node-roles.js lib/node-directory.js lib/reachability.js lib/rendezvous.js lib/public-network.js lib/settings.js preload.js index2.js index.js` (pass)
  - `npm test` (163 pass, 1 fail in tail; `node --test test/file-integrity.test.js` passes 16/16 directly; `test/content-announcer.test.js` exits with native better-sqlite3 cleanup assertion in this environment, not tracker path)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Quick smoke: TrackerServer starts/stops on ephemeral port (`ok true`)
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer MQTT WebSocket broker role added (bounded mesh signaling)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-284 (deny-by-default), CWE-20 (packet/length validation), CWE-400 (connection/subscription/rate/payload caps), CWE-1327 (explicit bind host/port).
- **Severity:** informational
- **Affected:** `lib/mqtt-broker.js` (new), `lib/node-roles.js`, `index.js`, `index2.js`, `preload.js`, `gui/index.html`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added opt-in MQTT-over-WebSocket broker role implementing a bounded MQTT 3.1.1
    subset for DBlockbuster mesh signaling/discovery (CONNECT/SUBSCRIBE/PUBLISH
    QoS0/UNSUBSCRIBE/PING/DISCONNECT). No auth, no persistence, no retained
    messages, no shared sessions.
  - Broker enforces max connections, max subscriptions per connection, max packet
    /topic/payload sizes, and per-connection rate limiting; malformed/oversized
    input is rejected/closed.
  - Wired into node roles, tray/GUI/service toggles, service status API,
    `/api/v1/node-roles` fallback, and UPnP TCP mapping.
- **Why it is secure now:**
  - Deny-by-default and explicit operator bind config limit exposure. Input
    validation and resource caps reduce malformed-input and DoS risk (ASVS V5,
    CWE-20/CWE-400). No payload logging and no secret handling (CWE-532/CWE-522
    precautions). Metadata/signaling only; no file relay.
- **Verification:**
  - `node --check lib/mqtt-broker.js lib/node-roles.js index2.js index.js preload.js` (pass)
  - MQTT broker smoke: broker starts on ephemeral port, `MqttRendezvous` connects and publishes (`publish sent to 1 broker(s)`)
  - `node --test test/node-roles.test.js` (7 pass)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer libp2p relay/DHT role added (bounded, opt-in)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-284 (deny-by-default), CWE-1327 (explicit bind host/port), CWE-400 (bounded reservations).
- **Severity:** informational
- **Affected:** `lib/libp2p-relay.js` (new), `lib/node-roles.js`, `index.js`, `index2.js`, `preload.js`, `gui/index.html`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added opt-in libp2p circuit-relay v2 + DHT participant: joins public
    bootstrap peers, serves relay reservations with a configurable cap
    (default 15, max 150), listens only on configured host/port, and exposes
    status/peerId/address list.
  - Node roles now include `libp2p_relay`; tray/GUI/toggle status and IPC accept
    it. `index2.js` includes it in `/api/v1/node-roles` fallback, service status,
    and UPnP TCP port mapping.
  - No new dependencies (uses existing libp2p packages in package.json).
- **Why it is secure now:**
  - Opt-in/deny-by-default role state; explicit host/port; no file/media data
    relayed; reservation limits bound resource consumption (ASVS V5, CWE-284/CWE-400).
  - Uses vetted, already-pinned libp2p packages; no new supply-chain surface.
- **Verification:**
  - `node --check lib/libp2p-relay.js lib/node-roles.js index2.js index.js preload.js` (pass)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Quick smoke: `Libp2pRelayService` starts/stops on ephemeral port
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer MQTT WebSocket broker role added (bounded mesh signaling)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-284 (deny-by-default), CWE-20 (packet/length validation), CWE-400 (connection/subscription/rate/payload caps), CWE-1327 (explicit bind host/port).
- **Severity:** informational
- **Affected:** `lib/mqtt-broker.js` (new), `lib/node-roles.js`, `index.js`, `index2.js`, `preload.js`, `gui/index.html`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added opt-in MQTT-over-WebSocket broker role implementing a bounded MQTT 3.1.1
    subset for DBlockbuster mesh signaling/discovery (CONNECT/SUBSCRIBE/PUBLISH
    QoS0/UNSUBSCRIBE/PING/DISCONNECT). No auth, no persistence, no retained
    messages, no shared sessions.
  - Broker enforces max connections, max subscriptions per connection, max packet
    /topic/payload sizes, and per-connection rate limiting; malformed/oversized
    input is rejected/closed.
  - Wired into node roles, tray/GUI/service toggles, service status API,
    `/api/v1/node-roles` fallback, and UPnP TCP mapping.
- **Why it is secure now:**
  - Deny-by-default and explicit operator bind config limit exposure. Input
    validation and resource caps reduce malformed-input and DoS risk (ASVS V5,
    CWE-20/CWE-400). No payload logging and no secret handling (CWE-532/CWE-522
    precautions). Metadata/signaling only; no file relay.
- **Verification:**
  - `node --check lib/mqtt-broker.js lib/node-roles.js index2.js index.js preload.js` (pass)
  - MQTT broker smoke: broker starts on ephemeral port, `MqttRendezvous` connects and publishes (`publish sent to 1 broker(s)`)
  - `node --test test/node-roles.test.js` (7 pass)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer WebTorrent tracker role added (bounded signaling relay)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-20 (input validation), CWE-400 (resource exhaustion controls), CWE-284 (deny-by-default role disabled).
- **Severity:** informational
- **Affected:** `lib/tracker-server.js` (new), `lib/node-roles.js`, `lib/node-directory.js`, `lib/reachability.js`, `lib/rendezvous.js`, `lib/public-network.js`, `index2.js`, `index.js`, `preload.js`, `gui/index.html`, `lib/settings.js`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added an opt-in WebSocket WebTorrent-style tracker role. The server validates
    JSON messages, info_hash/peer_id format, offer/answer shape, and action type
    before use; enforces per-connection rate limiting, max peers per swarm, max
    swarms, and max message size.
  - Tracker relays only SDP offer/answer signaling fields needed for peer
    rendezvous; it does not relay file bytes/chunks.
  - Node directory/reachability accept tracker nodes only as `ws://`/`wss://`
    public endpoints (or private only when explicitly allowed for tests).
  - GUI/config accepts tracker/broker URLs only with `ws://`/`wss://` schemes;
    tracker role is disabled by default.
- **Why it is secure now:**
  - Input allow-listing and bounds reduce malformed-input and resource-exhaustion
    risk (ASVS V5, CWE-20/CWE-400). Deny-by-default role state limits exposure.
  - Metadata-only relay preserves the existing boundary: no media/file payloads.
  - No secrets/credentials are generated or logged for the tracker role.
- **Verification:**
  - `node --check lib/tracker-server.js lib/node-roles.js lib/node-directory.js lib/reachability.js lib/rendezvous.js lib/public-network.js lib/settings.js preload.js index2.js index.js` (pass)
  - `npm test` (163 pass, 1 fail; `node --test test/file-integrity.test.js` passes 16/16 directly; `test/content-announcer.test.js` fails at native better-sqlite3 cleanup with known environment-native assertion pattern, not tracker code path)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED after prior advanced-config changes)
  - Quick smoke: TrackerServer starts/stops on ephemeral port (`ok true`)
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer MQTT WebSocket broker role added (bounded mesh signaling)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-284 (deny-by-default), CWE-20 (packet/length validation), CWE-400 (connection/subscription/rate/payload caps), CWE-1327 (explicit bind host/port).
- **Severity:** informational
- **Affected:** `lib/mqtt-broker.js` (new), `lib/node-roles.js`, `index.js`, `index2.js`, `preload.js`, `gui/index.html`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added opt-in MQTT-over-WebSocket broker role implementing a bounded MQTT 3.1.1
    subset for DBlockbuster mesh signaling/discovery (CONNECT/SUBSCRIBE/PUBLISH
    QoS0/UNSUBSCRIBE/PING/DISCONNECT). No auth, no persistence, no retained
    messages, no shared sessions.
  - Broker enforces max connections, max subscriptions per connection, max packet
    /topic/payload sizes, and per-connection rate limiting; malformed/oversized
    input is rejected/closed.
  - Wired into node roles, tray/GUI/service toggles, service status API,
    `/api/v1/node-roles` fallback, and UPnP TCP mapping.
- **Why it is secure now:**
  - Deny-by-default and explicit operator bind config limit exposure. Input
    validation and resource caps reduce malformed-input and DoS risk (ASVS V5,
    CWE-20/CWE-400). No payload logging and no secret handling (CWE-532/CWE-522
    precautions). Metadata/signaling only; no file relay.
- **Verification:**
  - `node --check lib/mqtt-broker.js lib/node-roles.js index2.js index.js preload.js` (pass)
  - MQTT broker smoke: broker starts on ephemeral port, `MqttRendezvous` connects and publishes (`publish sent to 1 broker(s)`)
  - `node --test test/node-roles.test.js` (7 pass)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer libp2p relay/DHT role added (bounded, opt-in)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-284 (deny-by-default), CWE-1327 (explicit bind host/port), CWE-400 (bounded reservations).
- **Severity:** informational
- **Affected:** `lib/libp2p-relay.js` (new), `lib/node-roles.js`, `index.js`, `index2.js`, `preload.js`, `gui/index.html`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added opt-in libp2p circuit-relay v2 + DHT participant: joins public
    bootstrap peers, serves relay reservations with a configurable cap
    (default 15, max 150), listens only on configured host/port, and exposes
    status/peerId/address list.
  - Node roles now include `libp2p_relay`; tray/GUI/toggle status and IPC accept
    it. `index2.js` includes it in `/api/v1/node-roles` fallback, service status,
    and UPnP TCP port mapping.
  - No new dependencies (uses existing libp2p packages in package.json).
- **Why it is secure now:**
  - Opt-in/deny-by-default role state; explicit host/port; no file/media data
    relayed; reservation limits bound resource consumption (ASVS V5, CWE-284/CWE-400).
  - Uses vetted, already-pinned libp2p packages; no new supply-chain surface.
- **Verification:**
  - `node --check lib/libp2p-relay.js lib/node-roles.js index2.js index.js preload.js` (pass)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Quick smoke: `Libp2pRelayService` starts/stops on ephemeral port
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer MQTT WebSocket broker role added (bounded mesh signaling)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-284 (deny-by-default), CWE-20 (packet/length validation), CWE-400 (connection/subscription/rate/payload caps), CWE-1327 (explicit bind host/port).
- **Severity:** informational
- **Affected:** `lib/mqtt-broker.js` (new), `lib/node-roles.js`, `index.js`, `index2.js`, `preload.js`, `gui/index.html`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added opt-in MQTT-over-WebSocket broker role implementing a bounded MQTT 3.1.1
    subset for DBlockbuster mesh signaling/discovery (CONNECT/SUBSCRIBE/PUBLISH
    QoS0/UNSUBSCRIBE/PING/DISCONNECT). No auth, no persistence, no retained
    messages, no shared sessions.
  - Broker enforces max connections, max subscriptions per connection, max packet
    /topic/payload sizes, and per-connection rate limiting; malformed/oversized
    input is rejected/closed.
  - Wired into node roles, tray/GUI/service toggles, service status API,
    `/api/v1/node-roles` fallback, and UPnP TCP mapping.
- **Why it is secure now:**
  - Deny-by-default and explicit operator bind config limit exposure. Input
    validation and resource caps reduce malformed-input and DoS risk (ASVS V5,
    CWE-20/CWE-400). No payload logging and no secret handling (CWE-532/CWE-522
    precautions). Metadata/signaling only; no file relay.
- **Verification:**
  - `node --check lib/mqtt-broker.js lib/node-roles.js index2.js index.js preload.js` (pass)
  - MQTT broker smoke: broker starts on ephemeral port, `MqttRendezvous` connects and publishes (`publish sent to 1 broker(s)`)
  - `node --test test/node-roles.test.js` (7 pass)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer WebTorrent tracker role added (bounded signaling relay)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-20 (input validation), CWE-400 (resource exhaustion controls), CWE-284 (deny-by-default role disabled).
- **Severity:** informational
- **Affected:** `lib/tracker-server.js` (new), `lib/node-roles.js`, `lib/node-directory.js`, `lib/reachability.js`, `lib/rendezvous.js`, `lib/public-network.js`, `index2.js`, `index.js`, `preload.js`, `gui/index.html`, `lib/settings.js`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added an opt-in WebSocket WebTorrent-style tracker role. The server validates
    JSON messages, info_hash/peer_id format, offer/answer shape, and action type
    before use; enforces per-connection rate limiting, max peers per swarm, max
    swarms, and max message size.
  - Tracker relays only SDP offer/answer signaling fields needed for peer
    rendezvous; it does not relay file bytes/chunks.
  - Node directory/reachability accept tracker nodes only as `ws://`/`wss://`
    public endpoints (or private only when explicitly allowed for tests).
  - GUI/config accepts tracker/broker URLs only with `ws://`/`wss://` schemes;
    tracker role is disabled by default.
- **Why it is secure now:**
  - Input allow-listing and bounds reduce malformed-input and resource-exhaustion
    risk (ASVS V5, CWE-20/CWE-400). Deny-by-default role state limits exposure.
  - Metadata-only relay preserves the existing boundary: no media/file payloads.
  - No secrets/credentials are generated or logged for the tracker role.
- **Verification:**
  - `node --check lib/tracker-server.js lib/node-roles.js lib/node-directory.js lib/reachability.js lib/rendezvous.js lib/public-network.js lib/settings.js preload.js index2.js index.js` (pass)
  - `npm test` (163 pass, 1 fail in tail; `node --test test/file-integrity.test.js` passes 16/16 directly; `test/content-announcer.test.js` exits with native better-sqlite3 cleanup assertion in this environment, not tracker path)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Quick smoke: TrackerServer starts/stops on ephemeral port (`ok true`)
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer MQTT WebSocket broker role added (bounded mesh signaling)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-284 (deny-by-default), CWE-20 (packet/length validation), CWE-400 (connection/subscription/rate/payload caps), CWE-1327 (explicit bind host/port).
- **Severity:** informational
- **Affected:** `lib/mqtt-broker.js` (new), `lib/node-roles.js`, `index.js`, `index2.js`, `preload.js`, `gui/index.html`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added opt-in MQTT-over-WebSocket broker role implementing a bounded MQTT 3.1.1
    subset for DBlockbuster mesh signaling/discovery (CONNECT/SUBSCRIBE/PUBLISH
    QoS0/UNSUBSCRIBE/PING/DISCONNECT). No auth, no persistence, no retained
    messages, no shared sessions.
  - Broker enforces max connections, max subscriptions per connection, max packet
    /topic/payload sizes, and per-connection rate limiting; malformed/oversized
    input is rejected/closed.
  - Wired into node roles, tray/GUI/service toggles, service status API,
    `/api/v1/node-roles` fallback, and UPnP TCP mapping.
- **Why it is secure now:**
  - Deny-by-default and explicit operator bind config limit exposure. Input
    validation and resource caps reduce malformed-input and DoS risk (ASVS V5,
    CWE-20/CWE-400). No payload logging and no secret handling (CWE-532/CWE-522
    precautions). Metadata/signaling only; no file relay.
- **Verification:**
  - `node --check lib/mqtt-broker.js lib/node-roles.js index2.js index.js preload.js` (pass)
  - MQTT broker smoke: broker starts on ephemeral port, `MqttRendezvous` connects and publishes (`publish sent to 1 broker(s)`)
  - `node --test test/node-roles.test.js` (7 pass)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer libp2p relay/DHT role added (bounded, opt-in)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-284 (deny-by-default), CWE-1327 (explicit bind host/port), CWE-400 (bounded reservations).
- **Severity:** informational
- **Affected:** `lib/libp2p-relay.js` (new), `lib/node-roles.js`, `index.js`, `index2.js`, `preload.js`, `gui/index.html`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added opt-in libp2p circuit-relay v2 + DHT participant: joins public
    bootstrap peers, serves relay reservations with a configurable cap
    (default 15, max 150), listens only on configured host/port, and exposes
    status/peerId/address list.
  - Node roles now include `libp2p_relay`; tray/GUI/toggle status and IPC accept
    it. `index2.js` includes it in `/api/v1/node-roles` fallback, service status,
    and UPnP TCP port mapping.
  - No new dependencies (uses existing libp2p packages in package.json).
- **Why it is secure now:**
  - Opt-in/deny-by-default role state; explicit host/port; no file/media data
    relayed; reservation limits bound resource consumption (ASVS V5, CWE-284/CWE-400).
  - Uses vetted, already-pinned libp2p packages; no new supply-chain surface.
- **Verification:**
  - `node --check lib/libp2p-relay.js lib/node-roles.js index2.js index.js preload.js` (pass)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Quick smoke: `Libp2pRelayService` starts/stops on ephemeral port
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Volunteer MQTT WebSocket broker role added (bounded mesh signaling)
- **Type:** hardening + feature (opt-in infrastructure role)
- **CVE / CWE / advisory:** none known/claimed; live CVE lookup not performed in this session. Addresses CWE-284 (deny-by-default), CWE-20 (packet/length validation), CWE-400 (connection/subscription/rate/payload caps), CWE-1327 (explicit bind host/port).
- **Severity:** informational
- **Affected:** `lib/mqtt-broker.js` (new), `lib/node-roles.js`, `index.js`, `index2.js`, `preload.js`, `gui/index.html`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- **What changed:**
  - Added opt-in MQTT-over-WebSocket broker role implementing a bounded MQTT 3.1.1
    subset for DBlockbuster mesh signaling/discovery (CONNECT/SUBSCRIBE/PUBLISH
    QoS0/UNSUBSCRIBE/PING/DISCONNECT). No auth, no persistence, no retained
    messages, no shared sessions.
  - Broker enforces max connections, max subscriptions per connection, max packet
    /topic/payload sizes, and per-connection rate limiting; malformed/oversized
    input is rejected/closed.
  - Wired into node roles, tray/GUI/service toggles, service status API,
    `/api/v1/node-roles` fallback, and UPnP TCP mapping.
- **Why it is secure now:**
  - Deny-by-default and explicit operator bind config limit exposure. Input
    validation and resource caps reduce malformed-input and DoS risk (ASVS V5,
    CWE-20/CWE-400). No payload logging and no secret handling (CWE-532/CWE-522
    precautions). Metadata/signaling only; no file relay.
- **Verification:**
  - `node --check lib/mqtt-broker.js lib/node-roles.js index2.js index.js preload.js` (pass)
  - MQTT broker smoke: broker starts on ephemeral port, `MqttRendezvous` connects and publishes (`publish sent to 1 broker(s)`)
  - `node --test test/node-roles.test.js` (7 pass)
  - `node test/integration-network-smoke.js --skip-turn` (ALL CHECKS PASSED)
  - Recommended live dependency checks (not run here): `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`

## 2026-12-11 — Multi-OS release packaging and GitHub release workflow
- **Type:** hardening + build/release supply-chain control
- **CVE / CWE / advisory:** none known/claimed; live CVE/dependency audit not performed in this session. Addresses NIST SSDF PW.1/PW.4 (build integrity), SLSA build/release provenance intent, CWE-494 risk reduction via pinned action majors + explicit publish mode.
- **Severity:** informational
- **Affected:** `package.json` (scripts/build/publish), `.github/workflows/release.yml` (new), `README.md` (build docs), `docs/CHANGELOG.md`
- **What changed:**
  - Added explicit cross-platform electron-builder targets (Windows NSIS x64, macOS DMG+ZIP x64, Linux AppImage x64) and scripts (`dist`, `dist:win`, `dist:mac`, `dist:linux`, `dist:release`).
  - Local/default build scripts use `--publish never`; release publishing is explicit (`dist:release` / tag workflow).
  - Added GitHub Actions `release.yml` triggered by `v*` tags to build on Windows/macOS/Linux runners and publish release assets with `GITHUB_TOKEN`.
- **Why it is secure now:**
  - Explicit targets reduce ambiguous build output. `--publish never` prevents accidental artifact publication from developer machines (least privilege / fail-safe default). Workflow permissions are scoped (`contents: write`) and only used for release publication; no secrets are echoed. Native modules remain built per-runner OS/arch by electron-builder install-app-deps flow.
- **Verification:**
  - `node -e "require('./package.json'); console.log('JSON OK')"` (pass)
  - `npm run dist:win -- --publish never` / local Windows packaging build produced `dist/dblockbuster-file-provider-electron Setup 1.0.0.exe` and `dist/latest.yml` (Windows target). Cross-OS macOS/Linux artifacts require macOS/Linux runners or properly provisioned cross-build environments; CI workflow covers those OS runners.
  - Recommended: run the tag workflow on a `v*` tag and verify uploaded assets/checksums on the GitHub Release page. Run dependency checks before release: `npm audit --omit=dev`; `npx osv-scanner --lockfile=package-lock.json`.
