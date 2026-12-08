# DBlockbuster Electron App

A cross-platform Electron desktop application for providing movies and TV shows over the DBlockbuster decentralized network. Providers drag and drop video files, associate them with TMDB metadata, and serve them to the network through configurable relay methods including Cloudflare Tunnels and WebRTC STUN/TURN servers.

## Architecture

DBlockbuster is a decentralized movie and TV show providing network. The system consists of three repositories:

```
┌─────────────────────────────────────────────────────────────┐
│                    DBlockbuster Network                      │
│                                                              │
│  ┌──────────────┐    ┌──────────────┐    ┌───────────────┐  │
│  │  Electron App │◄──►│   Gateway    │◄──►│  Relay Nodes  │  │
│  │  (Provider)   │    │   Server     │    │               │  │
│  │              │    │              │    │               │  │
│  │  This repo   │    │  old-private │    │  old-private  │  │
│  └──────┬───────┘    └──────┬───────┘    └───────┬───────┘  │
│         │                   │                    │          │
│         │            ┌──────┴───────┐            │          │
│         │            │  Admin Panel │            │          │
│         │            │  (Moderation)│            │          │
│         │            └──────────────┘            │          │
│         │                                        │          │
│         └───────────┬────────────────────────────┘          │
│                     │                                        │
│              ┌──────┴───────┐                               │
│              │   Security   │                               │
│              │    Library   │                               │
│              │(@dblockbuster│                               │
│              │  /security)  │                               │
│              └──────────────┘                               │
└─────────────────────────────────────────────────────────────┘
```

| Repository | Visibility | Purpose |
|---|---|---|
| [DBlockbuster-Electron-App](https://github.com/shatoshinakamoto/dblockbuster-electron-app) | **Public** | Provider desktop app — this repo |
| [dblockbuster-old-private](https://github.com/shatoshinakamoto/dblockbuster-old-private) | Private | Gateway server, relay nodes, admin/moderation panel |
| [Streampal](https://github.com/shatoshinakamoto/streampal) | **Public** | Viewer PWA — browse, search and watch from the network |
| [dblockbuster-security](https://github.com/shatoshinakamoto/dblockbuster-security) | Private | General security library (`@dblockbuster/security`): tamper detection, Merkle verification, WebRTC/STUN/TURN hardening, chunk/content hashing, peer auth, rate limiting, audit, threat detection, encryption |

## Features

- **TMDB Integration** — Browse popular, top-rated, and newest movies and TV shows. Search by title and associate local video files with TMDB metadata.
- **Drag-and-Drop Upload** — Drag video files onto the app to register them as providable content.
- **P2P Video Serving** — An embedded Express server streams video files with range-request support.
- **Multiple Relay Modes** — Connect via Cloudflare Tunnels, WebRTC with STUN/TURN servers (no port forwarding needed), or both.
- **HTTP API** — REST API client for gateway communication alongside WebSocket.
- **Gateway Connection** — Authenticates with the DBlockbuster gateway using RSA key pairs and JWT challenge-response, then announces providable content.
- **Local SQLite Database** — Tracks all registered movies and TV episodes in `~/DBlockbuster/ElectronApp/database.sqlite3`.
- **System Tray** — Minimises to the system tray so the provider keeps running in the background.
- **Security Integration** — Uses `@dblockbuster/security` for content chunk hashing and audit logging. The app checks its own files (`lib/utilities/tCheck.js`) when answering gateway challenges. Falls back to built-in crypto when the security package is unavailable.
- **libp2p Peer Discovery** — Finds providers through libp2p alongside WebTorrent trackers and WebSocket gateways.
- **Node Roles** — Optionally run a STUN server, TURN relay, or WebSocket signaling gateway to help others on the network.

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
  "api_enabled": true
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

## Usage

```bash
npm start
```

1. Accept the EULA on first launch.
2. Browse or search for a movie/TV show in the app.
3. Click a title to open the Upload tab, then drag and drop the video file.
4. The app starts an Express server on port 2097 and establishes the relay connection.
5. Connect to the gateway to announce your content to the DBlockbuster network.

### Provider API Endpoints

The app exposes these local HTTP endpoints:

| Endpoint | Method | Description |
|---|---|---|
| `/` | GET | Health check |
| `/providable` | GET | List all providable content |
| `/video?tmdbId=&type=&quality=` | GET | Raw video stream (supports `Range` headers) |
| `/videoplayer?tmdbId=&type=&quality=` | GET | HTML video player |
| `/api/v1/status` | GET | Provider status and stats |
| `/api/v1/webrtc/offer` | POST | WebRTC signaling offer |
| `/api/v1/webrtc/ice-candidate` | POST | WebRTC ICE candidate exchange |
| `/api/v1/security` | GET | Security package status and recent audit log |

For TV shows, add `&season=` and `&episode=` query parameters to video endpoints.

### Gateway HTTP API

When `api_base_url` is configured, the app communicates with the gateway via REST:

| Endpoint | Method | Description |
|---|---|---|
| `/api/v1/providers/register` | POST | Register as a content provider |
| `/api/v1/providers/content` | POST | Announce providable content |
| `/api/v1/providers/heartbeat` | POST | Keep-alive heartbeat |
| `/api/v1/providers/disconnect` | POST | Graceful disconnect |
| `/api/v1/network/status` | GET | Network status overview |
| `/api/v1/network/providers` | GET | Search for content providers |

## Building

```bash
npm run pack    # unpacked build
npm run dist    # distributable installer
```

Supported targets: Windows (NSIS), macOS (DMG), Linux (AppImage).

## Project Structure

```
index.js              — Electron main process (window, IPC, TMDB lookups)
index2.js             — P2P service (Express server, relay, gateway WebSocket)
preload.js            — Context bridge for the renderer
config.json           — Default configuration
gui/                  — Frontend HTML, CSS, and scripts
lib/
  api-client.js       — Gateway HTTP API client
  content-server.js   — P2P content streaming with chunk hashing
  db.js               — SQLite database helpers
  ice-registry.js     — ICE server discovery and health checks
  node-roles.js       — STUN/TURN/signaling node role manager
  public-ice-servers.json — Shared fallback ICE server list
  signaling-gateway.js — WebSocket signaling for WebRTC peers
  status.js           — Status display for renderer
  stun-server.js      — STUN server (RFC 5389)
  turn-server.js      — TURN relay (RFC 8656)
  utils.js            — GUI utility functions
  webrtc.js           — WebRTC STUN/TURN relay module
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
```

## Credits

- **Cloudflared Node Module** — Based on [JacobLinCool/node-cloudflared](https://github.com/JacobLinCool/node-cloudflared), modified for Electron compatibility.
- **Vampeyer** — Helped build the StreamPal UI that this app's frontend is based on. [GitHub](https://github.com/vampeyer/)
- **NullPixels** — [GitHub](https://github.com/nullpixels)
- **TMDB** — Movie and TV metadata from [The Movie Database](https://www.themoviedb.org/).
- **Electron Builder** — [electron-userland/electron-builder](https://github.com/electron-userland/electron-builder)

## Related Repositories

- [dblockbuster-old-private](https://github.com/shatoshinakamoto/dblockbuster-old-private) — Gateway server, relay nodes, and admin/moderation panel
- [dblockbuster-security](https://github.com/shatoshinakamoto/dblockbuster-security) — Shared security library: tamper detection, Merkle verification, WebRTC hardening, peer auth, content verification, rate limiting, audit and threat detection
- [StreamPal](https://github.com/shatoshinakamoto/streampal) — StreamPal movie streaming website (consumer-facing frontend)

## License

[GPL-3.0](LICENSE)


## Running as a network provider

Besides serving media, the app can run network infrastructure. Each service has its own switch in **Settings → Providing now** and in the tray menu under **Network provider**. All infrastructure is off by default.

| Service | Default port | What it does |
|---|---|---|
| WebSocket gateway | TCP 8787 | Introduces viewers to providers and lists the nodes it knows |
| STUN server | UDP 3478 | Tells peers their public address |
| TURN relay | UDP 3479 (relay ports 49160-49200) | Carries traffic for peers that cannot connect directly |

Enable roles in `config.json`:

```json
"node_roles": {
  "stun":      { "enabled": true,  "port": 3478 },
  "signaling": { "enabled": true,  "port": 8787 },
  "turn":      { "enabled": false, "port": 3479 }
},
"signaling_gateways": ["wss://my-friend.example/signal"]
```

- **STUN node** — RFC 5389 Binding server over UDP with per-IP rate limiting.
- **Signaling gateway** — WebSocket gateway that relays WebRTC offers/answers/ICE candidates between viewers and providers (`register`, `list-providers`, `signal`).
- **WebRTC provider** — answers viewer offers and streams content over a data channel (`list`, `request`, `cancel`; chunks carry SHA-256 hashes). The native peer connection comes from the optional [`node-datachannel`](https://www.npmjs.com/package/node-datachannel) package; run `npm install node-datachannel` to enable it. Without it, `/api/v1/status` reports `webrtc.backend: null` and offers are rejected.
- **TURN node** — config key reserved, not implemented yet.

**Providing movies and TV needs no open ports.** While the media provider runs, your titles are findable through public WebTorrent trackers and peers connect using public STUN servers. Anyone can see which IP addresses offer a title, as with BitTorrent; untick **Findable on the public network** to opt out.

**Open router ports automatically (UPnP)** in Settings (off by default) opens them for you where the router allows it.

**Running infrastructure for others** does need an open path: forward the ports above (or tunnel the gateway and enter its `wss://` address). Your public address is detected automatically, and nodes that others cannot reach are ignored.

**TURN uses your bandwidth.** A listed relay can be used by anyone. It requires a password (generated for you), refuses to reach private or local addresses, and limits connections and speed. Untick **List my TURN relay** to keep it to people you give the password to. Because listed gateways, STUN and TURN servers are announced by other people's machines, treat them as untrusted.

The local HTTP API/streaming server listens on `127.0.0.1:2097` by default (set `http_port` / `http_host`). Endpoints: `GET /api/v1/node-roles`, `GET /api/v1/security`, `POST /api/v1/webrtc/offer`.

### Browser hub

`web/dblockbuster-hub.js` is a dependency-free browser library (for sites such as Streampal). Starting from one gateway it finds the others, collects their providers and STUN/TURN servers, and fetches files directly over WebRTC. `web/hub.html` is a demo page.

```js
const hub = new DBlockbusterHub(); // public trackers; seeds: ['wss://...'] adds gateways
await hub.connect();
const [{ provider, item }] = await hub.find('movie:603');
const session = await hub.open(provider);
const blob = await session.fetch(item.key);
```

**Watching while downloading:** serve `web/dblockbuster-sw.js` beside your page (https or localhost) and call `await hub.play(videoElement, provider, item)`.

**libp2p route:** also load `web/dblockbuster-libp2p.js` before the hub. It is built from `web/src/` with `npm run build:web`.

A page served over `https` can reach the trackers as it is, but only `wss://` gateways, so give a gateway a tunnel or TLS proxy address if websites should use it.
