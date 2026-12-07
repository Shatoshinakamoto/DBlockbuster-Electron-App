# DBlockbuster Electron App

A desktop application for P2P content providing on the DBlockbuster platform. Providers use this tool to browse the TMDB catalog, attach local video files to movie and TV show metadata, and serve those files over the network via Cloudflare Tunnels and a DBlockbuster gateway relay.

## How It Works

1. **Browse or search** the TMDB catalog for movies and TV shows.
2. **Drag and drop** video files onto a title to associate them, choosing quality (CAM / SD / HD) and, for TV shows, the season and episode.
3. **Start providing** — the app spins up a local Express server, opens a Cloudflare tunnel for a public URL, and registers with the DBlockbuster gateway so consumers can discover and stream your files.

```
                         +-----------+
  Provider's machine     |  Gateway  |    Consumer
  ==================     | (WSS)     |    ========
                         +-----+-----+
  [ Electron App ]             |
  [ Express :2097 ] <--tunnel--+----> Cloudflare Tunnel
  [ SQLite DB     ]                   (random subdomain)
```

## Architecture

| Layer | File(s) | Role |
|-------|---------|------|
| Main process | `index.js` | Electron lifecycle, EULA flow, BrowserWindow, IPC handlers for adding movies/TV shows to SQLite, first-run file setup (`~/DBlockbuster/ElectronApp/`) |
| P2P service | `index2.js` | Express HTTP server on port 2097 with `/video`, `/videoplayer`, and `/providable` endpoints; Cloudflare tunnel creation; WebSocket connection to `wss://gatewaytunnel.dblockbuster.com`; RSA key-pair generation for challenge-response auth with JWT |
| Frontend | `gui/` | TMDB browsing (popular, top rated, newest, collections), search, drag-and-drop file attachment, quality and episode selectors, manage tab, status dashboard |
| Database | `database.sqlite3` | SQLite via better-sqlite3. Tables: `Providable`, `Movies`, `TVShows`, `Broadcasters` |
| Preload | `preload.js`, `eula_preload.js` | Context bridge exposing `electronAPI` and `api` objects to the renderer |
| Security | `lib/utilities/sanitizers.js`, `lib/utilities/tCheck.js` | Input sanitization (SQL keyword stripping, escape sequence removal), file integrity checking |

## Video Endpoints

Once the P2P service is running, two endpoints are available on the tunnel URL:

**`/videoplayer`** — returns an HTML page with a video player.

**`/video`** — returns the raw video stream (use as `<video src="…">`). Requires a `Range` header for chunked streaming.

Both accept these query parameters:

| Parameter | Description |
|-----------|-------------|
| `tmdbId` | TMDB ID of the movie or TV show |
| `type` | `movie` or `tv` |
| `quality` | `hd`, `sd`, or `cam` |
| `fileIndex` | Zero-based index when multiple files are provided for the same title |
| `season` | Season number (TV shows only) |
| `episode` | Episode number (TV shows only) |

## Prerequisites

- Node.js 18+
- npm
- A [TMDB API](https://developer.themoviedb.org/docs/getting-started) read-access Bearer token

## Setup

```bash
git clone https://github.com/Shatoshinakamoto/DBlockbuster-Electron-App.git
cd DBlockbuster-Electron-App
npm install
```

Add your TMDB Bearer token to `config.json`:

```json
{
  "tmdbBearerToken": "your-token-here",
  "providerUsername": "YourUsername",
  "debug": false,
  "websocket": true,
  "websocket_gateway": "wss://gatewaytunnel.dblockbuster.com"
}
```

Then start the app:

```bash
npm start
```

## Configuration

`config.json` lives at the project root and is copied to `~/DBlockbuster/ElectronApp/` on first run.

| Key | Default | Description |
|-----|---------|-------------|
| `tmdbBearerToken` | — | TMDB API read-access Bearer token (required) |
| `providerUsername` | `"Theres-No-Way-Back-Now"` | Display name for this provider on the gateway |
| `debug` | `false` | Enable debug logging and DevTools |
| `websocket` | `false` | Connect to the DBlockbuster gateway on startup |
| `websocket_gateway` | `"ws://localhost:8443"` | Gateway WebSocket URL (production: `wss://gatewaytunnel.dblockbuster.com`) |
| `maximumAmountOfFilesAndFoldersToSearchThroughOnDragAndDrops` | `20` | Max files/folders to scan per drag-and-drop |

## Building

```bash
npm run pack     # package for local testing (unpacked)
npm run dist     # build distributable installer
```

Targets: Windows (NSIS), macOS (DMG), Linux (AppImage).

## Project Status

This is an early-stage provider tool. The DBlockbuster P2P streaming platform was under active development and not fully finalized. Areas for future work include:

- **Moderation system** — admin panel for reviewing reports, banning providers, and managing content
- **STUN-based P2P** — direct peer-to-peer streaming using public STUN servers (currently uses Cloudflare tunnels as a relay)
- **StreamPal integration** — consumer-facing movie browsing website (static HTML/JS, similar to cinejoy.pk)
- **Provider reputation** — trust and rating system for content providers

## Related Repositories

- **dblockbuster** — P2P networking gateway and node relay code
- **dblockbuster-security** — Security and authentication components
- **streampal** — Consumer-facing movie browsing website (static HTML/JS)

## Credits

- **Cloudflared Node Module** — custom fork of [node-cloudflared](https://github.com/JacobLinCool/node-cloudflared) for Electron compatibility. The upstream module now supports specifying a binary path via `process.env.CLOUDFLARED_BIN`.
- **Vampeyer** ([GitHub](https://github.com/vampeyer/)) — helped build StreamPal and taught the HTML/CSS fundamentals behind the GUI.
- **NullPixels** ([GitHub](https://github.com/nullpixels)) — early mentor who provided the first computer and introduction to programming.
- **[TMDB](https://www.themoviedb.org/)** — movie and TV show metadata API.
- **[Electron](https://www.electronjs.org/)** and **[electron-builder](https://github.com/electron-userland/electron-builder)** — application framework and build tooling.

## License

[GPL-3.0](LICENSE)
