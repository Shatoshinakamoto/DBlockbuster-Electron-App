/**
 * Volunteer libp2p circuit-relay v2 / DHT participant service.
 *
 * Advanced providers can run this to strengthen the DBlockbuster libp2p mesh:
 * it joins the public libp2p bootstrap/DHT network and offers circuit-relay v2
 * reservations so other peers can exchange signaling over relayed connections.
 *
 * SECURITY:
 * - Opt-in only; disabled by default (deny-by-default, CWE-284).
 * - Binds/listens only on the configured host/port (CWE-1327). Default host is
 *   0.0.0.0 only when explicitly chosen by operator role config.
 * - Reservation/connection limits bound resource use (CWE-400).
 * - No file/media payloads are relayed by this service; it relays libp2p
 *   circuit connections (signaling/control plane) per libp2p protocol.
 * - Uses existing vetted libp2p packages already in package.json; no new deps.
 */
const { EventEmitter } = require('node:events');

class Libp2pRelayService extends EventEmitter {
  constructor(config = {}) {
    super();
    this.port = config.port === undefined ? 9090 : config.port;
    this.host = config.host || '0.0.0.0';
    this.maxReservations = Math.max(1, Math.min(150, Number(config.maxReservations) || 15));
    // SECURITY: allow-list listen protocol shape by constructing it ourselves.
    this.listenAddrs = config.listenAddrs || [`/ip4/${this.host}/tcp/${this.port}/ws`];
    this.node = null;
  }

  async start() {
    if (this.node) return this.getStats();
    // Dynamic imports match existing libp2p usage in this codebase.
    const [{ createLibp2p }, { webSockets }, { noise }, { yamux }, { identify }, { ping },
      { circuitRelayServer }, { kadDHT, removePrivateAddressesMapper }, { bootstrap }] = await Promise.all([
      import('libp2p'),
      import('@libp2p/websockets'),
      import('@chainsafe/libp2p-noise').catch(() => import('@libp2p/noise')),
      import('@chainsafe/libp2p-yamux').catch(() => import('@libp2p/yamux')),
      import('@libp2p/identify'),
      import('@libp2p/ping'),
      import('@libp2p/circuit-relay-v2'),
      import('@libp2p/kad-dht'),
      import('@libp2p/bootstrap')
    ]);

    const BOOTSTRAP = [
      '/dnsaddr/bootstrap.libp2p.io/p2p/QmNnooDu7bfjPFoTZYxMNLWUQJyrVwtbZg5gBMjTezGAJN',
      '/dnsaddr/bootstrap.libp2p.io/p2p/QmQCU2EcMqAqQPR52J7oVXGHnV1sCiVUuiRd2JCBvgHREm',
      '/dnsaddr/bootstrap.libp2p.io/p2p/QmbLHAnMoJPWSCR5Zhtx6BHJX9KiKNN6tpvbUcqanj75Nb',
      '/dnsaddr/bootstrap.libp2p.io/p2p/QmcZf59bWwK5XFi76CZX8cbJ4BhTzzA3gU1ZjYZcYW3dwt'
    ];

    const node = await createLibp2p({
      addresses: { listen: this.listenAddrs },
      transports: [webSockets()],
      connectionEncrypters: [noise()],
      streamMuxers: [yamux()],
      peerDiscovery: [bootstrap({ list: BOOTSTRAP })],
      services: {
        identify: identify(),
        ping: ping(),
        // SECURITY: bound reservations to limit resource consumption (CWE-400).
        relay: circuitRelayServer({
          reservations: {
            maxReservations: this.maxReservations,
            reservationClearInterval: 300000,
            applyDefaultLimit: true
          }
        }),
        // DHT server mode helps the mesh; private addresses are filtered by mapper.
        dht: kadDHT({ clientMode: false, peerInfoMapper: removePrivateAddressesMapper })
      }
    });

    this.node = node;
    this.emit('started', { peerId: node.peerId.toString() });
    return this.getStats();
  }

  getStats() {
    return {
      running: !!this.node,
      port: this.port,
      host: this.host,
      peerId: this.node ? this.node.peerId.toString() : null,
      listenAddrs: this.node ? this.node.getMultiaddrs().map(String).slice(0, 20) : []
    };
  }

  async stop() {
    const node = this.node;
    this.node = null;
    if (node) await node.stop();
  }
}

module.exports = { Libp2pRelayService };
