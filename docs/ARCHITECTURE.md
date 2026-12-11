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

### Second route: libp2p

Providers also list their titles on the public libp2p network (the one IPFS uses) and take a slot on its volunteer relays. A web page looks the title up on the distributed hash table, passes its WebRTC offer to the provider through a relay, and then connects directly. This keeps discovery working if the trackers disappear. libp2p relays carry only the offer and answer, and cannot replace a TURN relay for video. Set `"libp2p": false` in the config to switch it off.

## Volunteers with open ports or tunnels

Switching on a gateway, STUN or TURN service is enough. The public address is detected automatically, the node is listed under the `nodes` topic on the trackers, and gateways link to each other as they are found. Nodes that do not answer (ports closed) are ignored by everyone else. A gateway behind a Cloudflare Tunnel gives its `wss://` address in Settings.

Advanced/manual support is available for operators who want direct control: custom STUN/TURN servers and seed signaling gateways can be configured in Settings (`config.json` fields `stun_servers`, `turn_servers`, `signaling_gateways`), custom WebTorrent trackers (`trackers`) and MQTT WebSocket brokers (`mqtt_brokers`), relay mode (`relay_mode` auto/stun/turn), and libp2p/MQTT toggles (`libp2p`, `mqtt_discovery`). UPnP/NAT-PMP port mapping can be enabled, and a manual port-forwarding rule/tunnel command can be recorded for reference. Manual tunnel commands are stored as operator-provided text and are not executed by the app; media sharing itself remains outbound-first and does not require port forwarding/manual tunneling.

## Volunteer network roles (full-stack)

Advanced providers can volunteer infrastructure directly from the app (each role
is opt-in, off by default, and can be bound/configured explicitly):

| Role | Service | Purpose | Security boundary |
|---|---|---|---|
| Signaling gateway | `SignalingGateway` (WebSocket) | Registers providers/viewers and relays SDP/ICE signals; distributes node directory | Validates peer IDs/messages; carries signaling/node gossip only, never file data |
| STUN | `StunServer` (UDP) | NAT/public-address discovery (STUN binding) | Responds only to valid STUN binding requests; no media relay |
| TURN | `TurnServer` (UDP relay) | Relay fallback for strict NAT/CGNAT | Credentialed allocations; allocation/rate limits; relay targets validated (private targets blocked by default) |
| WebTorrent tracker | `TrackerServer` (WebSocket) | Tracker-style rendezvous for announcing/discovering peers | Validates announces/IDs, rate-limits, caps peers/swarms; relays SDP offer/answer fields only, never file data |
| libp2p relay / DHT node | `Libp2pRelayService` (libp2p circuit-relay v2) | Joins libp2p bootstrap/DHT and serves circuit-relay reservations for signaling rendezvous | Opt-in; bounded reservations; listens only on configured port; no file/media relay |
| MQTT WebSocket broker | `MqttBroker` (WebSocket MQTT 3.1.1 subset) | Hosts MQTT-over-WebSocket mesh signaling/discovery for peers that use it as a broker | Opt-in; bounded connections/subscriptions/rates/payloads; no auth/persistence/retained messages; no file data |

Running roles are advertised through the node directory/gateway link (with
operator-configured public URL/address when provided). UPnP/NAT-PMP port mapping
is attempted for enabled TCP/UDP role ports as a convenience; it is not required
for normal outbound-only provider/viewer operation.

Client-side mesh participation (configurable): public WebTorrent trackers (and
learned volunteer trackers), MQTT-over-WebSocket brokers/mesh rendezvous, and
libp2p DHT/circuit-relay transports where the libp2p dependency is available.
The app can be configured to use custom brokers/trackers and can host tracker/
gateway/STUN/TURN/libp2p-relay/MQTT-broker roles. MQTT broker role is a small
bounded mesh broker (metadata/signaling only), not a general-purpose broker.

## What the gateway carries and does not

A gateway only passes WebRTC SDP (offer, answer, ICE candidates) and the node list. It never carries file data. Nodes a gateway hands out are validated before use: STUN and TURN entries must answer a Binding/Allocate request and must resolve to a public address (local addresses are refused), and a peer that disconnects drops out after a short TTL. If a gateway is the only meeting point and has no STUN/TURN node to hand out, direct paths are the only way to connect.

The MQTT mesh and libp2p carry offers the same way, from a peer's inbox or a relay, so a viewer can be reached without a gateway at all.

## How a viewer reaches a file

1. The hub looks the title up on the trackers, and on any gateways it was given or has learned.
2. It opens a WebRTC connection to each provider that answers, using public STUN plus discovered STUN and TURN nodes.
3. File pieces travel over the WebRTC data channel, each with a SHA-256 hash. Trackers and gateways never carry file data.
4. To watch, a service worker turns the video element's byte-range requests into ranged requests to the provider, so playback starts at once and seeking works. The browser has to decode the format: MP4 (H.264) and WebM are safe; AVI will not play and MKV depends on the browser.

## Opening ports without doing it by hand

An off-by-default setting asks the router (UPnP) to open the ports in use. For a media provider that is one shared UDP port, which lets viewers behind strict routers connect directly. For volunteers it opens their gateway, STUN and TURN ports. It does nothing where the internet provider shares one public address between customers, or where UPnP is switched off.

## Other open-source options

| Option | Why it is or is not used |
|---|---|
| WebRTC with WebTorrent trackers | Used: runs in every browser |
| coturn | A mature open-source TURN server for anyone with a public host; add it under `turn_servers` |
| libp2p | Used as a second way to find providers and exchange offers; its public relays are too limited to carry video |
| Yggdrasil, Tailscale/Headscale, ZeroTier | Every viewer would have to install software |

No software can join two strictly firewalled machines without some third machine that is publicly reachable.

## Why not Tor or I2P

A web page cannot open connections into Tor or I2P: browsers have no such transport, and `.onion` addresses do not resolve outside Tor Browser. A provider reachable only that way could not be watched on a website. WebRTC (direct or through TURN) is the path that needs no port forwarding and works in an ordinary browser.

## Privacy

Titles are listed as hashes of their TMDB ids, which anyone can recompute. Anyone can therefore find out which IP addresses offer a given title, as with BitTorrent. Settings has a switch to stay off the public network.

## Where it still depends on something outside

| Dependency | Today | Planned change |
|---|---|---|
| Meeting peers | Two public trackers, and the public libp2p network, all run by third parties | Volunteer gateways as they appear |
| Relaying | Volunteer TURN nodes only | More volunteers; users may add their own TURN account in the config |
| Trust | Anyone can announce any title or node | Signed node identities, using `@dblockbuster/security` peer authentication |
| TURN abuse | One long-lived password per relay | Short-lived credentials |
| Routers | UPnP where switched on, otherwise by hand | PCP / NAT-PMP |
| Playback | One provider per viewing; if it goes offline, playback stops | Switch to another provider holding the same file |

Outside the network itself, TMDB supplies titles and artwork and public STUN servers are used by default. The configuration still names `gateway.dblockbuster.com`, which does not currently resolve and is only contacted when that gateway connection is switched on.

## Suggested order

1. Test between two different networks, including a mobile connection.
2. Signed identities, then short-lived TURN credentials, before strangers use relays widely.
3. Remember nodes between restarts.
4. Switching providers during playback.
