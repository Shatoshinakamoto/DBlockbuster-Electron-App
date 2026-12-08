# DBlockbuster network architecture

Goal: a network that keeps working with no server that anyone in particular has to host. Every participant can take on any role.

## Roles

| Role | Run by | Job |
|---|---|---|
| Media provider | Electron app | Serves movies and TV episodes, identified by TMDB id, over WebRTC and local HTTP |
| Gateway | Any app user | WebSocket meeting point: passes WebRTC offers and answers, lists providers and nodes |
| STUN node | Any app user | Tells a peer its public address |
| TURN node | Any app user | Relays traffic when two peers cannot connect directly |
| Hub | A web page (for example Streampal) | Collects providers from many gateways and downloads from them |

## No open ports needed

A provider only makes outbound connections:

1. It lists each title it has on public WebTorrent trackers (`wss://tracker.openwebtorrent.com`, `wss://tracker.webtorrent.dev`).
2. A viewer asks a tracker for that title and hands it a WebRTC offer; the tracker passes it to a provider, which answers.
3. Public STUN servers let both sides punch through their routers, and the file flows directly between them.

When two routers will not allow a direct path, traffic needs a TURN relay. There is no dependable free public TURN service (the ones previously configured do not answer), so relays come from users who volunteer: others discover them automatically, check that they answer, and use them as a fallback. With no volunteer reachable, those pairs cannot connect.

## Volunteers with open ports or tunnels

Switching on a gateway, STUN or TURN service is enough. The public address is detected automatically, the node is listed under the `nodes` topic on the trackers, and gateways link to each other as they are found. Nodes that do not answer (ports closed) are ignored by everyone else. A gateway behind a Cloudflare Tunnel gives its `wss://` address in Settings.

## How a viewer reaches a file

1. The hub looks the title up on the trackers, and on any gateways it was given or has learned.
2. It opens a WebRTC connection to each provider that answers, using public STUN plus discovered STUN and TURN nodes.
3. File pieces travel over the WebRTC data channel, each with a SHA-256 hash. Trackers and gateways never carry file data.
4. To watch, a service worker turns the video element's byte-range requests into ranged requests to the provider, so playback starts at once and seeking works. The browser has to decode the format: MP4 (H.264) and WebM are safe; AVI will not play and MKV depends on the browser.

## Why not Tor or I2P

A web page cannot open connections into Tor or I2P: browsers have no such transport, and `.onion` addresses do not resolve outside Tor Browser. A provider reachable only that way could not be watched on a website. WebRTC (direct or through TURN) is the path that needs no port forwarding and works in an ordinary browser.

## Privacy

Titles are listed as hashes of their TMDB ids, which anyone can recompute. Anyone can therefore find out which IP addresses offer a given title, as with BitTorrent. Settings has a switch to stay off the public network.

## Where it still depends on something outside

| Dependency | Today | Planned change |
|---|---|---|
| Meeting peers | Two public trackers run by third parties | More trackers, plus volunteer gateways as they appear |
| Relaying | Volunteer TURN nodes only | More volunteers; users may add their own TURN account in the config |
| Trust | Anyone can announce any title or node | Signed node identities, using `@dblockbuster/security` peer authentication |
| TURN abuse | One long-lived password per relay | Short-lived credentials |
| Volunteers' routers | Ports must be forwarded by hand | Automatic port mapping (UPnP / PCP) where the router allows it |
| Playback | One provider per viewing; if it goes offline, playback stops | Switch to another provider holding the same file |

Outside the network itself, TMDB supplies titles and artwork and public STUN servers are used by default. The configuration still names `gateway.dblockbuster.com`, which does not currently resolve and is only contacted when that gateway connection is switched on.

## Suggested order

1. Test between two different networks, including a mobile connection.
2. Signed identities, then short-lived TURN credentials, before strangers use relays widely.
3. Remember nodes between restarts.
4. Port mapping, and switching providers during playback.
