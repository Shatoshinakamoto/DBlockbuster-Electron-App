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

## How a viewer reaches a file

1. The hub connects to a seed gateway and asks for the nodes it knows (`list-nodes`).
2. It connects to the gateways in that list, up to 20 in total.
3. It asks each gateway for its providers (`list-providers`).
4. It opens a WebRTC connection to a provider, exchanging the offer and answer through that gateway, using public STUN plus any listed STUN and TURN nodes.
5. File pieces travel over the WebRTC data channel, each with a SHA-256 hash. Gateways never carry file data.

Nodes announce themselves to the gateways their owner configured. Gateways pass entries on to a limited distance and drop them when they stop being refreshed.

## Where it still depends on something central or manual

| Dependency | Today | Planned change |
|---|---|---|
| Finding the first gateway | The user types one in; none are built in | Ship a list of community gateways and cache every gateway seen |
| Provider visibility | A provider is only on gateways it was given | Register automatically with several discovered gateways |
| Finding a title | The hub asks every provider in turn, which will not scale | Gateways keep a title-to-provider index; later a distributed hash table |
| Trust | Anyone can announce any name or node | Signed node identities, using `@dblockbuster/security` peer authentication |
| TURN abuse | One long-lived password per relay | Short-lived credentials issued through the gateway |
| Home routers | Gateway, STUN and TURN need forwarded ports | Automatic port mapping (UPnP / PCP) where the router allows it |
| `https` websites | Need `wss://` gateways | A tunnel or TLS proxy option built into the gateway role |
| Large files | The hub holds the whole file before playing | Play while downloading |

Outside the network itself, TMDB supplies titles and artwork, public STUN servers are the fallback, and the default configuration still names `turn.dblockbuster.net` and `gateway.dblockbuster.com` (the latter is only contacted when the gateway connection is switched on).

## Suggested order

1. Built-in and cached gateways, plus automatic provider registration. This removes the manual setup.
2. Signed identities, then short-lived TURN credentials. Do this before inviting strangers to run or use relays.
3. Title index on gateways.
4. Port mapping, `wss://` support and playback while downloading.
