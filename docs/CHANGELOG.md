# Changelog

All notable changes to this project should be documented in this file.

## 2026-12-11
### Added
- Advanced/manual network settings in GUI/config: relay mode, libp2p/MQTT toggles, manual port-forwarding rule (reference), manual tunnel command (stored, not executed), custom STUN servers, custom TURN servers (`turn:host:port|username|credential`), and clarified seed signaling gateways.
- Easy-connect diagnosis now reports configured advanced manual port-forwarding rule / tunnel command (informational only).

### Changed
- Streampal `dblockbuster-hub.js` and `public-ice-servers.json` synced with the newer DBlockbuster decentralized network design (public trackers/MQTT WebSocket mesh/libp2p hooks/gateway discovery).
- Streampal DBlockbuster page copy updated to describe no-port-forwarding/manual-tunnel default and optional advanced gateways/STUN/TURN/port-forward/tunnel support.

### Security
- TURN settings parsing accepts only `turn:` URLs and stores credentials only when explicitly supplied; no secret generation or logging (CWE-330/CWE-522 precautions). Manual tunnel command is not executed by the app.

## 2026-12-11
### Added
- Volunteer WebTorrent tracker role (`lib/tracker-server.js`) as an opt-in
  service: WebSocket tracker for peer rendezvous/SDP exchange, with
  announce/ID validation, per-connection rate limits, and peer/swarm caps.
- Tracker role wired through node roles/status, node-directory validation,
  reachability verification, rendezvous runtime tracker merge, public-network
  discovered-tracker merge, UPnP TCP port mapping, Electron tray/service toggles,
  and GUI settings (tracker enable/port/public URL + custom tracker/MQTT broker
  lists).

### Security
- Tracker accepts only validated WebSocket announce messages and relays SDP
  offer/answer fields only (no file data). URL inputs for trackers/brokers are
  allow-listed to `ws://`/`wss://` (CWE-20). Role is off by default.

### Added
- Opt-in libp2p circuit-relay v2 / DHT node role (`lib/libp2p-relay.js`) joins
  public libp2p bootstrap network and serves bounded relay reservations. Wired
  into node roles (start/stop/status/capabilities), tray/GUI/service toggles,
  service status, `/api/v1/node-roles`, and UPnP TCP mapping.
- Opt-in MQTT-over-WebSocket broker role (`lib/mqtt-broker.js`) provides a
  bounded MQTT 3.1.1 subset for mesh signaling/discovery (CONNECT/SUBSCRIBE/
  PUBLISH QoS0, PING; no persistence/retained/auth). Wired into node roles,
  tray/GUI/service toggles, service status, `/api/v1/node-roles`, and UPnP TCP
  mapping.

## 2026-12-11
### Added
- Multi-OS Electron distributable packaging for release binaries:
  - `npm run dist` builds all configured OS targets (Windows/macOS/Linux, x64) with `--publish never` for local/reproducible builds.
  - Per-OS scripts: `npm run dist:win` (NSIS x64), `npm run dist:mac` (DMG+ZIP x64), `npm run dist:linux` (AppImage x64).
  - `npm run dist:release` builds and publishes via electron-builder when run in a tagged release context with GitHub credentials.
- GitHub Actions release workflow (`.github/workflows/release.yml`) builds Windows/macOS/Linux artifacts on version tags (`v*`) and publishes them to the GitHub Release page.

### Changed
- `package.json` build config now declares explicit cross-platform targets and a GitHub publish provider (`shatoshinakamoto/DBlockbuster-Electron-App`) for release metadata.

### Security
- Release workflow uses official GitHub actions, least-privilege `contents: write` only for the release job context, and does not log secrets. Build scripts default to `--publish never` to avoid accidental publishing from local/dev runs.
