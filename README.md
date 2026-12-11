# DBlockbuster Electron App

A cross-platform Electron desktop application for providing movies and TV shows over the DBlockbuster decentralized network. Providers drag and drop video files, associate them with TMDB metadata, and serve them to the network through configurable relay methods including Cloudflare Tunnels and WebRTC STUN/TURN servers.

## Architecture

DBlockbuster is a decentralized movie and TV show providing network. The system consists of four repositories:

```
┌──────────────────────────────────────────────────────────────────┐
│                      DBlockbuster Network                        │
│                                                                  │
│  ┌──────────────┐    ┌──────────────┐    ┌───────────────┐      │
│  │  Electron App │◄──►│   Gateway    │◄──►│  Relay Nodes  │      │
│  │  (Provider)   │    │   Server     │    │               │      │
│  │  This repo    │    │  old-private │    │  old-private  │      │
│  └──────┬───────┘    └──────┬───────┘    └───────────────┘      │
│         │                   │                                    │
│         │   ┌───────────────┼───────────────┐                   │
│         │   │               │               │                   │
│  ┌──────┴───┴──┐    ┌──────┴───────┐  ┌────┴─────────┐         │
│  │  Security   │    │  Admin Panel │  │  Streampal   │         │
│  │  Library    │    │  (Moderation)│  │  (Viewer PWA)│         │
│  │(@dblockbuster│   └──────────────┘  └──────────────┘         │
│  │  /security) │                                                │
│  └─────────────┘                                                │
└──────────────────────────────────────────────────────────────────┘
```

| Repository | Visibility | Purpose |
|---|---|---|
| [DBlockbuster-Electron-App](https://github.com/shatoshinakamoto/dblockbuster-electron-app) | **Public** | Provider desktop app — this repo |
| [dblockbuster-old-private](https://github.com/shatoshinakamoto/dblockbuster-old-private) | Private | Gateway server, relay nodes, admin/moderation panel |
| [Streampal](https://github.com/shatoshinakamoto/streampal) | **Public** | Viewer PWA — browse, search and watch from the network |
| [dblockbuster-security](https://github.com/shatoshinakamoto/dblockbuster-security) | Private | General security library (`@dblockbuster/security`) |

## Features

- **TMDB Integration** — Browse popular, top-rated, and newest movies and TV shows. Search by title and associate local video files with TMDB metadata.
- **Drag-and-Drop Upload** — Drag video files onto the app to register them as providable content.
- **P2P Video Serving** — Embedded Express server streams video files with range-request support and chunk hashing.
- **Multiple Relay Modes** — Connect via Cloudflare Tunnels, WebRTC with STUN/TURN servers (no port forwarding needed), or both.
- **Gateway Connection** — Authenticates with gateways using RSA key pairs and JWT challenge-response, then announces providable content.
- **Content Announcement** — Automatically broadcasts a content manifest to connected gateways. Sends incremental updates when files are added or removed.
- **File Integrity Scanner** — Background scanner validates video container headers (magic bytes for mp4/mkv/avi/mov/flv/webm/ts/ogv), detects HTML error pages, and auto-removes malformed files from the providing database. Runs every 30 minutes.
- **Peer Authentication** — RSA key pair generation and storage, mutual challenge-response handshake, AES-256-GCM encrypted channels between peers.
- **Network Node Roles** — Optionally run a STUN server (RFC 5389), TURN relay (RFC 8656), or WebSocket signaling gateway to help others on the network.
- **Bandwidth Throttling** — Configurable upload speed limits per connection and globally.
- **Dashboard** — Network (peers, connections, node role), Content (provided files with details), Connections (WebSocket/WebRTC log), Security (audit log, peer auth, file integrity stats).
- **Auto-Updater** — Checks for updates via electron-updater with configurable interval.
- **Local SQLite Database** — Tracks all registered movies and TV episodes in `~/DBlockbuster/ElectronApp/database.sqlite3`.
- **System Tray** — Minimises to the system tray so the provider keeps running in the background.
- **Security Integration** — Uses `@dblockbuster/security` for content hashing, audit logging, peer handshake, and threat detection. Falls back to built-in crypto when the security package is unavailable.
- **libp2p Peer Discovery** — Finds providers through libp2p alongside WebTorrent trackers and WebSocket gateways.
- **Cross-Platform** — Windows (NSIS installer), macOS (zip from Windows / DMG on native macOS), Linux (tar.gz).

## Prerequisites

- [Node.js](https://nodejs.org/) v18+
- [npm](https://www.npmjs.com/)
- Optional: your own [TMDB API](https://www.themoviedb.org/settings/api) Bearer token (the app ships with a public one)

## Setup

```bash
git clone https://github.com/shatoshinakamoto/dblockbuster-electron-app.git
cd dblockbuster-electron-app
npm install
```

If using Cloudflare Tunnel relay mode, download [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) for your platform and place the binary in `cloudflared/bin/`.

On first launch the app copies `config.json` to `~/DBlockbuster/ElectronApp/config.json`. Edit that file to configure your setup.

## Configuration

```json
{
  "debug": false,
  "providerUsername": "Provider",
  "websocket": false,
  "websocket_gateway": "wss://gateway.dblockbuster.com",
  "tmdbApiToken": "YOUR_TMDB_API_TOKEN_HERE",
  "maximumAmountOfFilesAndFoldersToSearchThroughOnDragAndDrops": 20,
  "relay_mode": "auto",
  "stun_servers": [
    "stun:stun.l.google.com:19302",
    "stun:stun1.l.google.com:19302"
  ],
  "turn_servers": [],
  "api_base_url": "",
  "api_enabled": true,
  "node_roles": {
    "stun":      { "enabled": false, "port": 3478 },
    "signaling": { "enabled": false, "port": 8787 },
    "turn":      { "enabled": false, "port": 3479 }
  }
}
```

| Option | Description |
|---|---|
| `tmdbApiToken` | TMDB API Bearer token. Defaults to the app's public token |
| `websocket` | Enable WebSocket connection to gateway |
| `websocket_gateway` | Gateway WebSocket URL |
| `relay_mode` | `"auto"` (try WebRTC then tunnel), `"webrtc"` (STUN/TURN only), or `"tunnel"` (Cloudflare only) |
| `stun_servers` | List of STUN server URLs for WebRTC NAT traversal |
| `turn_servers` | List of TURN server configs `[{ "url": "...", "username": "...", "credential": "..." }]` |
| `api_base_url` | Gateway HTTP API base URL (empty to disable) |
| `api_enabled` | Enable HTTP API client alongside WebSocket |
| `node_roles` | Enable/disable STUN, TURN, or signaling gateway roles with port config |
| `bandwidth_limit` | Max upload speed in bytes/sec (null for unlimited) |

Environment variables can also override settings — see `.env.example`.

## Usage

```bash
npm start
```

1. Accept the EULA on first launch.
2. Browse or search for a movie/TV show in the app.
3. Click a title to open the Upload tab, then drag and drop the video file.
4. The app starts an Express server on port 2097 and establishes the relay connection.
5. Connect to the gateway to announce your content to the DBlockbuster network.

## Testing

```bash
node --test 'test/*.test.js'
```

164 tests covering file integrity scanning, STUN/TURN servers, node roles, peer auth, content announcer, bandwidth throttling, auto-updater, WebRTC, schema validation, and more.

## API Endpoints

The app exposes local HTTP endpoints on `127.0.0.1:2097`:

| Endpoint | Method | Description |
|---|---|---|
| `/health` | GET | Health check |
| `/providable` | GET | List all providable content |
| `/video?tmdbId=&type=&quality=` | GET | Raw video stream (supports `Range` headers) |
| `/videoplayer?tmdbId=&type=&quality=` | GET | HTML video player |
| `/api/v1/status` | GET | Provider status and stats |
| `/api/v1/node-roles` | GET | Current node roles and their status |
| `/api/v1/ice-servers` | GET | Available ICE (STUN/TURN) servers |
| `/api/v1/connections` | GET | Active WebRTC/WebSocket connections |
| `/api/v1/content` | GET | Provided content summary |
| `/api/v1/content/manifest` | GET | Full content manifest for gateway announcement |
| `/api/v1/content/rescan` | POST | Re-scan content directories |
| `/api/v1/file-integrity` | GET | File integrity scanner stats |
| `/api/v1/file-integrity/scan` | POST | Trigger manual integrity scan |
| `/api/v1/security` | GET | Security package status and audit log |
| `/api/v1/auth/status` | GET | Peer authentication status |
| `/api/v1/auth/keypair/generate` | POST | Generate new RSA key pair |
| `/api/v1/settings` | GET | Current configuration |
| `/api/v1/updates` | GET | Auto-updater status |
| `/api/v1/updates/check` | POST | Check for updates |
| `/api/v1/webrtc/offer` | POST | WebRTC signaling offer |
| `/api/v1/webrtc/ice-candidate` | POST | WebRTC ICE candidate exchange |

For TV shows, add `&season=` and `&episode=` query parameters to video endpoints.

## Building

```bash
npm run pack     # unpacked build (no installer)
npm run dist     # build distributable targets (Windows/macOS/Linux, x64) without publishing
```

Supported targets (x64): Windows NSIS installer + zip, macOS app zip (Windows cross-build) / DMG + zip (native macOS host), Linux tar.gz.

From Windows, `npm run dist` builds all three OS targets locally:

```bash
# Build all supported OS targets locally from Windows (no publishing)
npm run dist

# Build one OS at a time
npm run dist:win     # dist/* Setup *.exe + dist/*.zip
npm run dist:mac     # dist/*-mac-x64.zip (packaged on Windows, darwin-x64 native modules injected)
npm run dist:linux   # dist/*.tar.gz (built on Windows, linux-x64 native modules injected)

# Build + publish to GitHub Releases (requires GitHub credentials / repo context)
npm run dist:release
```

**Cross-platform note (electron-builder constraint):** macOS code-signed DMG/zip targets require a macOS host (`electron.build/multi-platform-build` documents this limitation). On Windows this project uses `@electron/packager` to assemble the macOS `.app` and then injects the correct darwin-x64 prebuilt native modules (`better-sqlite3`, `node-datachannel`) into `app.asar`/`app.asar.unpacked` before zipping (symlinks preserved). Linux tar.gz is built on Windows and the linux-x64 native prebuilds are injected the same way. Windows builds use electron-builder NSIS+zip.

The GitHub Actions workflow `.github/workflows/release.yml` builds on native runners for each OS on version tags (`v*`) and uploads the binaries to the GitHub Release page. Expected artifacts land in `dist/` (gitignored; produced on demand and uploaded by the release workflow).

## Running as a Network Node

Besides serving media, the app can run network infrastructure. Each service has its own switch in **Settings** and in the tray menu.

| Service | Default port | What it does |
|---|---|---|
| WebSocket gateway | TCP 8787 | Introduces viewers to providers and lists the nodes it knows |
| STUN server | UDP 3478 | Tells peers their public address (RFC 5389) |
| TURN relay | UDP 3479 (relay ports 49160-49200) | Carries traffic for peers that cannot connect directly (RFC 8656) |

**Providing movies and TV needs no open ports.** Your titles are findable through public WebTorrent trackers and peers connect using public STUN servers.

**Running infrastructure for others** does need an open path: forward the ports above or use a tunnel. Your public address is detected automatically.

**TURN uses your bandwidth.** A listed relay can be used by anyone. It requires a password, refuses to reach private addresses, and limits connections and speed.

## Project Structure

```
index.js              — Electron main process (window, IPC, TMDB lookups)
index2.js             — P2P service (Express server, relay, gateway WebSocket)
preload.js            — Context bridge for the renderer
config.json           — Default configuration
gui/                  — Frontend HTML, CSS, and scripts
lib/
  api-client.js       — Gateway HTTP API client
  bandwidth-throttle.js — Upload speed limiting
  content-announcer.js — Automatic content manifest broadcasting
  content-server.js   — P2P content streaming with chunk hashing
  db.js               — SQLite database helpers
  file-integrity.js   — Background malformed file scanner
  ice-servers.js      — ICE server discovery and health checks
  node-roles.js       — STUN/TURN/signaling node role manager
  peer-auth.js        — RSA peer authentication and encrypted channels
  stun-server.js      — STUN server (RFC 5389)
  turn-server.js      — TURN relay (RFC 8656)
  webrtc.js           — WebRTC STUN/TURN relay module
  auto-updater.js     — Electron auto-update integration
  utilities/
    sanitizers.js     — Input sanitisation functions
    s.js              — Security environment setup
    tCheck.js         — Tamper detection (Merkle hash verification)
    utility.js        — Crypto, WebSocket, and helper utilities
web/
  dblockbuster-hub.js — Browser library for viewers (Streampal)
  dblockbuster-libp2p.js — libp2p browser bundle
  dblockbuster-sw.js  — Service worker for range-request streaming
cloudflared/          — Bundled Cloudflare tunnel wrapper for Electron
build/                — App icons and installer assets
test/                 — 164 tests (node:test runner)
```

### Browser Hub

`web/dblockbuster-hub.js` is a dependency-free browser library (for sites such as Streampal). Starting from one gateway it finds the others, collects their providers and STUN/TURN servers, and fetches files directly over WebRTC.

```js
const hub = new DBlockbusterHub();
await hub.connect();
const [{ provider, item }] = await hub.find('movie:603');
const session = await hub.open(provider);
const blob = await session.fetch(item.key);
```

## Credits

- **Cloudflared Node Module** — Based on [JacobLinCool/node-cloudflared](https://github.com/JacobLinCool/node-cloudflared), modified for Electron compatibility.
- **Vampeyer** — Helped build the StreamPal UI that this app's frontend is based on. [GitHub](https://github.com/vampeyer/)
- **TMDB** — Movie and TV metadata from [The Movie Database](https://www.themoviedb.org/).
- **Electron Builder** — [electron-userland/electron-builder](https://github.com/electron-userland/electron-builder)

## Related Repositories

- [dblockbuster-old-private](https://github.com/shatoshinakamoto/dblockbuster-old-private) — Gateway server, relay nodes, and admin/moderation panel
- [dblockbuster-security](https://github.com/shatoshinakamoto/dblockbuster-security) — Shared security library: tamper detection, Merkle verification, WebRTC hardening, peer auth, content verification, rate limiting, audit and threat detection
- [StreamPal](https://github.com/shatoshinakamoto/streampal) — StreamPal movie streaming website (consumer-facing frontend)

## License

[GPL-3.0](LICENSE)
