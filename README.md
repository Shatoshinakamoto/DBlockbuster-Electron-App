# DBlockbuster Electron App

A cross-platform Electron desktop application for providing movies and TV shows over a peer-to-peer network. Users drag and drop video files, associate them with TMDB metadata, and serve them publicly through Cloudflare Tunnels. The app connects to a DBlockbuster gateway server via WebSocket so the network can discover what each node provides.

## Features

- **TMDB Integration** — Browse popular, top-rated, and newest movies and TV shows. Search by title and associate local video files with TMDB metadata.
- **Drag-and-Drop Upload** — Drag video files onto the app to register them as providable content.
- **P2P Video Serving** — An embedded Express server streams video files with range-request support. A Cloudflare Tunnel gives each node a public URL.
- **Gateway Connection** — Authenticates with the DBlockbuster gateway using RSA key pairs and JWT challenge-response, then announces providable content over WebSocket.
- **Local SQLite Database** — Tracks all registered movies and TV episodes in `~/DBlockbuster/ElectronApp/database.sqlite3`.
- **System Tray** — Minimises to the system tray so the provider keeps running in the background.

## Prerequisites

- [Node.js](https://nodejs.org/) v18+
- [npm](https://www.npmjs.com/)
- A [TMDB API](https://www.themoviedb.org/settings/api) Bearer token

## Setup

```bash
git clone https://github.com/shatoshinakamoto/dblockbuster-electron-app.git
cd dblockbuster-electron-app
npm install
```

Download [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) for your platform and place the binary in `cloudflared/bin/` (`cloudflared/bin/cloudflared` on Linux/macOS, `cloudflared/bin/cloudflared.exe` on Windows).

On first launch the app copies `config.json` to `~/DBlockbuster/ElectronApp/config.json`. Edit that file and set your TMDB API token:

```json
{
  "tmdbApiToken": "YOUR_TMDB_BEARER_TOKEN"
}
```

## Usage

```bash
npm start
```

1. Accept the EULA on first launch.
2. Browse or search for a movie/TV show in the app.
3. Click a title to open the Upload tab, then drag and drop the video file.
4. The app starts an Express server on port 2097 and opens a Cloudflare Tunnel to make it publicly reachable.
5. Connect to the gateway to announce your content to the DBlockbuster network.

### Video Endpoints

Once the tunnel is running, the app exposes two endpoints:

| Endpoint | Description |
|---|---|
| `/videoplayer?tmdbId=&type=movie\|tv&quality=hd\|cam\|sd&fileIndex=0` | HTML video player |
| `/video?tmdbId=&type=movie\|tv&quality=hd\|cam\|sd&fileIndex=0` | Raw video stream (supports `Range` headers) |

For TV shows, add `&season=` and `&episode=` query parameters.

## Building

```bash
npm run pack    # unpacked build
npm run dist    # distributable installer
```

Supported targets: Windows (NSIS), macOS (DMG), Linux (AppImage).

## Project Structure

```
index.js          — Electron main process (window, IPC, TMDB lookups)
index2.js         — P2P service (Express server, Cloudflare tunnel, gateway WebSocket)
preload.js        — Context bridge for the renderer
gui/              — Frontend HTML, CSS, and scripts
lib/              — Database helpers, utilities, sanitisers, status display
cloudflared/      — Bundled Cloudflare tunnel wrapper for Electron
build/            — App icons and installer assets
```

## Credits

- **Cloudflared Node Module** — Based on [JacobLinCool/node-cloudflared](https://github.com/JacobLinCool/node-cloudflared), modified for Electron compatibility.
- **Vampeyer** — Helped build the StreamPal UI that this app's frontend is based on. [GitHub](https://github.com/vampeyer/)
- **NullPixels** — [GitHub](https://github.com/nullpixels)
- **TMDB** — Movie and TV metadata from [The Movie Database](https://www.themoviedb.org/).
- **Electron Builder** — [electron-userland/electron-builder](https://github.com/electron-userland/electron-builder)

## Related Repositories

- [dblockbuster-security](https://github.com/shatoshinakamoto/dblockbuster-security) — Security and gateway components
- [dblockbuster-old-private](https://github.com/shatoshinakamoto/dblockbuster-old-private) — Legacy DBlockbuster codebase
- [streampal](https://github.com/shatoshinakamoto/streampal) — StreamPal movie streaming website

## License

[MIT](LICENSE)
