const { EventEmitter } = require('node:events');
const { StunServer } = require('./stun-server');
const { SignalingGateway } = require('./signaling-gateway');
const { TurnServer } = require('./turn-server');
const { TrackerServer } = require('./tracker-server');
const { NodeDirectory } = require('./node-directory');
const { GatewayLink } = require('./gateway-link');

let Libp2pRelayService = null;
try {
  // SECURITY: optional role; missing/broken dependency must not crash the app.
  ({ Libp2pRelayService } = require('./libp2p-relay'));
} catch (_) {
  Libp2pRelayService = null;
}

let MqttBroker = null;
try {
  // SECURITY: optional role; missing/broken dependency must not crash the app.
  ({ MqttBroker } = require('./mqtt-broker'));
} catch (_) {
  MqttBroker = null;
}

// Every role a provider can volunteer for this build. Gateways/signaling/trackers
// only carry SDP and node gossip; STUN/TURN carry address discovery and relayed media.
// libp2p-relay participates in the libp2p DHT and serves circuit-relay v2 reservations.
// mqtt_broker serves MQTT-over-WebSocket mesh signaling (metadata only).
const ROLE_NAMES = ['signaling', 'stun', 'turn', 'tracker', 'libp2p_relay', 'mqtt_broker'];

const DEFAULT_ROLES = {
  stun: { enabled: false, port: 3478 },
  signaling: { enabled: false, port: 8787 },
  turn: { enabled: false, port: 3479, advertise: true },
  tracker: { enabled: false, port: 8000 },
  // SECURITY: opt-in; bounded reservations. Off by default (CWE-284).
  libp2p_relay: { enabled: false, port: 9090, maxReservations: 15 },
  // SECURITY: opt-in MQTT-over-WebSocket broker for mesh signaling; bounded. (CWE-284/CWE-400)
  mqtt_broker: { enabled: false, port: 8083, maxConnections: 100 }
};

/**
 * Lets a provider contribute infrastructure to the network: a WebSocket
 * signaling gateway, a STUN server, a TURN relay and a BitTorrent tracker, each
 * started and stopped on its own. Running roles are listed on the seed gateways
 * (and on the local gateway) when a public address is configured.
 *
 * options: { publicAddress, seedGateways, bindHost, allowPrivatePeers }
 */
class NodeRoles extends EventEmitter {
  constructor(config = {}, options = {}) {
    super();
    this.config = {};
    for (const role of ROLE_NAMES) this.config[role] = { ...DEFAULT_ROLES[role], ...(config[role] || {}) };
    this.options = options;
    this.directory = options.directory || new NodeDirectory();
    this.link = null;
    for (const role of ROLE_NAMES) this[role] = null;
  }

  /** Starts every role marked enabled. A role that fails is reported and skipped. */
  async start() {
    for (const role of ROLE_NAMES) {
      if (this.config[role].enabled) await this.startRole(role);
    }
    return this.getStatus();
  }

  async startRole(role) {
    if (!ROLE_NAMES.includes(role)) throw new Error(`Unknown role ${role}`);
    if (this[role]) return true;
    try {
      const server = this._create(role);
      server.on('error', e => this.emit('role-error', { role, error: e.message }));
      await server.start();
      this[role] = server;
    } catch (err) {
      this.emit('role-error', { role, error: err.message });
      return false;
    }
    this._publish();
    return true;
  }

  stopRole(role) {
    if (!ROLE_NAMES.includes(role) || !this[role]) return;
    this[role].stop();
    this[role] = null;
    this._publish();
  }

  _create(role) {
    const config = this.config[role];
    const host = this.options.bindHost;
    if (role === 'stun') return new StunServer({ port: config.port, host });
    if (role === 'signaling') {
      return new SignalingGateway({
        port: config.port,
        host,
        maxPeers: config.maxPeers,
        directory: this.directory,
        moderation: this.options.moderation
      });
    }
    if (role === 'tracker') {
      return new TrackerServer({ port: config.port, host, maxPeers: config.maxPeers });
    }
    if (role === 'libp2p_relay') {
      if (!Libp2pRelayService) throw new Error('libp2p relay service unavailable');
      // SECURITY: pass only validated numeric limits; host/port come from operator config.
      return new Libp2pRelayService({ port: config.port, host, maxReservations: config.maxReservations });
    }
    if (role === 'mqtt_broker') {
      if (!MqttBroker) throw new Error('MQTT broker service unavailable');
      // SECURITY: bounded broker; host/port are operator-configured. (CWE-1327/CWE-400)
      return new MqttBroker({ port: config.port, host, maxConnections: config.maxConnections });
    }
    return new TurnServer({
      port: config.port,
      host,
      externalAddress: this.options.publicAddress,
      allowPrivatePeers: this.options.allowPrivatePeers,
      username: config.username,
      password: config.password,
      maxAllocations: config.max_allocations,
      maxBytesPerSecond: config.max_bytes_per_second,
      minPort: config.min_port,
      maxPort: config.max_port
    });
  }

  /** What this machine offers, as the rest of the network should address it. */
  getPublicNodes() {
    const address = this.options.publicAddress;
    const nodes = [];
    const gatewayUrl = this.config.signaling.public_url || (address && this.signaling && `ws://${address}:${this.signaling.port}`);
    if (this.signaling && gatewayUrl) nodes.push({ kind: 'gateway', url: gatewayUrl });
    const trackerUrl = this.config.tracker.public_url || (address && this.tracker && `ws://${address}:${this.tracker.port}`);
    if (this.tracker && trackerUrl) nodes.push({ kind: 'tracker', url: trackerUrl });
    if (!address) return nodes;
    if (this.stun) nodes.push({ kind: 'stun', url: `stun:${address}:${this.stun.port}` });
    if (this.turn && this.config.turn.advertise !== false) {
      nodes.push({ kind: 'turn', url: `turn:${address}:${this.turn.port}`, username: this.config.turn.username, credential: this.config.turn.password });
    }
    return nodes;
  }

  _publish() {
    this.directory.setOwn(this.getPublicNodes());
    if (this.link) this.link.stop();
    this.link = null;
    const running = ROLE_NAMES.some(role => this[role]);
    const seeds = this.options.seedGateways || [];
    if (running && seeds.length) {
      this.link = new GatewayLink(this.directory, seeds, { moderation: this.options.moderation });
      this.link.on('link-error', e => this.emit('link-error', e));
      this.link.start();
    }
    this.emit('changed', this.getStatus());
  }

  /**
   * Links with further gateways as they are discovered. No-op when nothing is
   * running or already seeded: a plain viewer node has no infrastructure of
   * its own to advertise, so there is nothing to link with.
   */
  addSeedGateways(urls) {
    const running = ROLE_NAMES.some(role => this[role]);
    if (!running) return;
    const own = this.getPublicNodes().map(n => n.url);
    const before = this.options.seedGateways || [];
    const seeds = [...new Set([...before, ...urls.filter(u => !own.includes(u))])].slice(0, 8);
    if (seeds.length === before.length) return;
    this.options.seedGateways = seeds;
    this._publish();
  }

  getCapabilities() {
    const caps = [];
    if (this.stun) caps.push('stun-server');
    if (this.signaling) caps.push('signaling-gateway');
    if (this.turn) caps.push('turn-server');
    if (this.tracker) caps.push('webtorrent-tracker');
    if (this.libp2p_relay) caps.push('libp2p-circuit-relay');
    if (this.mqtt_broker) caps.push('mqtt-broker');
    return caps;
  }

  getStatus() {
    return {
      stun: this.stun ? this.stun.getStats() : { running: false },
      signaling: this.signaling ? this.signaling.getStats() : { running: false },
      turn: this.turn ? this.turn.getStats() : { running: false, supported: true },
      tracker: this.tracker ? this.tracker.getStats() : { running: false, supported: true },
      libp2p_relay: this.libp2p_relay ? this.libp2p_relay.getStats() : { running: false, supported: !!Libp2pRelayService },
      mqtt_broker: this.mqtt_broker ? this.mqtt_broker.getStats() : { running: false, supported: !!MqttBroker },
      advertised: this.getPublicNodes().map(n => n.url),
      knownNodes: this.directory.list().length
    };
  }

  async stop() {
    for (const role of ROLE_NAMES) this.stopRole(role);
  }
}

module.exports = { NodeRoles, DEFAULT_ROLES, ROLE_NAMES };
