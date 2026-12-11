/**
 * This machine's presence on the open network: findable through public
 * trackers with no ports open, handing out the nodes it knows, and picking up
 * volunteers' relays and gateways as they appear.
 */
const { EventEmitter } = require('node:events');
const { WebRTCRelay } = require('./webrtc');
const { Rendezvous } = require('./rendezvous');
const { verifyNode } = require('./reachability');
const { Libp2pNetwork } = require('./libp2p-network');
const { MqttRendezvous } = require('./mqtt-rendezvous');

const MAX_GATEWAYS = 3;

/** movie:603:HD:1 -> movie:603, tv:1399:1:2:HD:1 -> tv:1399:1:2 */
const titleOf = key => key.split(':').slice(0, key.startsWith('tv:') ? 4 : 2).join(':');

class PublicNetwork extends EventEmitter {
  /**
   * options: { directory, trackers, namespace, ice, maxPeers, allowPrivate,
   *            backend, seekInterval, spacing, libp2p, mqtt, mqttBrokers, meta }
   */
  constructor(options) {
    super();
    this.directory = options.directory;
    this.moderation = options.moderation || null;
    this.allowPrivate = !!options.allowPrivate;
    this.seekInterval = options.seekInterval || 5 * 60 * 1000;
    this.relay = new WebRTCRelay({
      ...(options.ice || {}),
      backend: options.backend,
      maxPeers: options.maxPeers || 20,
      moderation: this.moderation
    });
    this.relay.nodeSource = () => this.directory.list();
    this.relay.on('nodes-received', ({ nodes }) => this.learn(nodes));
    this.relay.on('channel-open', ({ peerId }) => {
      if (this.seekers.has(peerId)) {
        this.relay.sendData(peerId, JSON.stringify({ type: 'nodes' }));
        if (this.moderation) {
          this.relay.sendData(peerId, JSON.stringify({ type: 'mod-sync', since: 0 }));
          const ownRecords = this.moderation.getRecordsSince(0, 50);
          if (ownRecords.length) {
            this.relay.sendData(peerId, JSON.stringify({ type: 'mod-records', records: ownRecords }));
          }
        }
      }
    });
    this.seekers = new Set();
    this.rendezvous = new Rendezvous(this.relay, {
      trackers: options.trackers, namespace: options.namespace, spacing: options.spacing
    });
    this.rendezvous.on('tracker-error', e => this.emit('tracker-error', e));
    // The same id on all decentralized routes, so a viewer lists this provider once.
    this.libp2p = options.libp2p
      ? new Libp2pNetwork(this.relay, { instanceId: this.rendezvous.peerId, namespace: options.namespace })
      : null;
    // Public MQTT-over-WebSocket mesh (enabled by default unless mqtt === false or empty trackers test mode)
    const enableMqtt = options.mqtt !== undefined ? !!options.mqtt : (!options.trackers || options.trackers.length > 0);
    this.mqtt = enableMqtt
      ? new MqttRendezvous(this.relay, {
        peerId: this.rendezvous.peerId,
        namespace: options.namespace,
        brokers: options.mqttBrokers,
        meta: options.meta || {},
        moderation: this.moderation,
        nodeSource: () => this.directory.list()
      })
      : null;
    if (this.mqtt) {
      this.mqtt.on('nodes-received', ({ nodes }) => this.learn(nodes));
      this.mqtt.on('broker-error', e => this.emit('mqtt-error', e));
    }
    this.content = null;
    this.volunteer = false;
    this.checked = new Map();
    const initialIce = this.iceServers();
    if (initialIce.length) this.relay.setExtraIceServers(initialIce);
  }

  /** content: a ContentServer while the media provider runs, else null. volunteer: running infrastructure. */
  update({ content = null, volunteer = false } = {}) {
    this.content = content;
    this.volunteer = volunteer;
    this.relay.setContentServer(content);
    const topics = [];
    if (content) topics.push('providers', ...content.getContentList().map(c => titleOf(c.key)));
    if (volunteer) topics.push('nodes');
    this.rendezvous.setTopics(topics);
    if (this.libp2p) this.libp2p.setTopics(content ? topics.filter(t => t !== 'nodes') : []);
    if (this.mqtt) this.mqtt.setTopics(topics);
  }

  start() {
    this.rendezvous.start();
    if (this.libp2p) this.libp2p.start().catch(err => this.libp2p.emit('peer-error', { error: err.message }));
    if (this.mqtt) this.mqtt.start();
    // New files become findable, and new volunteers are picked up.
    this.refresh = setInterval(() => this.update({ content: this.content, volunteer: this.volunteer }), 60000);
    this.search = setInterval(() => this.findNodes(), this.seekInterval);
    this.first = setTimeout(() => this.findNodes(), 5000);
    for (const t of [this.refresh, this.search, this.first]) if (t.unref) t.unref();
  }

  async findNodes() {
    const before = new Set(this.rendezvous.seeking.keys());
    await this.rendezvous.seek('nodes', 3);
    for (const id of this.rendezvous.seeking.keys()) if (!before.has(id)) this.seekers.add(`rv-${id}`);
    if (this.mqtt) this.mqtt.seekNodes();
  }

  async learn(nodes) {
    const now = Date.now();
    const fresh = nodes.slice(0, 20).filter(n =>
      n && typeof n.url === 'string' &&
      (this.checked.get(n.url) || 0) < now &&
      !(this.moderation && this.moderation.isNodeBlocked(n.url))
    );
    await Promise.all(fresh.map(async node => {
      if (this.checked.size > 500) this.checked.clear();
      this.checked.set(node.url, now + 60000);
      if (await verifyNode(node, { allowPrivate: this.allowPrivate })) {
        this.directory.add([{ ...node, hops: 1 }]);
        this.emit('node-found', { kind: node.kind, url: node.url });
      }
    }));
    // Volunteered trackers keep discovery alive even if public ones go away;
    // only verified, public WebSocket endpoints reach this point.
    this.rendezvous.addTrackers(this.directory.list().filter(n => n.kind === 'tracker').map(n => n.url));
    const ice = this.iceServers();
    this.relay.setExtraIceServers(ice);
    this.emit('ice-servers-updated', ice);
  }

  /** Volunteer STUN and TURN servers discovered on the decentralized network. */
  iceServers() {
    const nodes = this.directory.list();
    const stun = nodes
      .filter(n => n.kind === 'stun')
      .slice(0, 4)
      .map(n => ({ urls: n.url }));
    const turn = nodes
      .filter(n => n.kind === 'turn')
      .slice(0, 4)
      .map(n => ({ urls: n.url, username: n.username, credential: n.credential }));
    return [...stun, ...turn];
  }

  gateways() {
    return this.directory.list().filter(n => n.kind === 'gateway').slice(0, MAX_GATEWAYS).map(n => n.url);
  }

  /** Volunteer WebTorrent-style trackers discovered on the network. */
  trackers() {
    return this.directory.list().filter(n => n.kind === 'tracker').slice(0, 10).map(n => n.url);
  }

  getStatus() {
    return {
      trackers: this.rendezvous.connected(),
      mqttBrokers: this.mqtt ? this.mqtt.connected() : 0,
      topics: this.rendezvous.topics.size,
      peers: this.relay.peers.size,
      libp2p: this.libp2p ? this.libp2p.getStatus() : null
    };
  }

  stop() {
    clearInterval(this.refresh);
    clearInterval(this.search);
    clearTimeout(this.first);
    this.rendezvous.stop();
    if (this.mqtt) this.mqtt.stop();
    if (this.libp2p) this.libp2p.stop().catch(() => {});
    this.relay.destroy();
  }
}

module.exports = { PublicNetwork, titleOf };
