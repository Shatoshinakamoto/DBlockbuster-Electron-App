/**
 * This machine's presence on the open network: findable through public
 * trackers with no ports open, handing out the nodes it knows, and picking up
 * volunteers' relays and gateways as they appear.
 */
const { EventEmitter } = require('node:events');
const { WebRTCRelay } = require('./webrtc');
const { Rendezvous } = require('./rendezvous');
const { verifyNode } = require('./reachability');

const MAX_GATEWAYS = 3;

/** movie:603:HD:1 -> movie:603, tv:1399:1:2:HD:1 -> tv:1399:1:2 */
const titleOf = key => key.split(':').slice(0, key.startsWith('tv:') ? 4 : 2).join(':');

class PublicNetwork extends EventEmitter {
  /**
   * options: { directory, trackers, namespace, ice, maxPeers, allowPrivate,
   *            backend, seekInterval, spacing }
   */
  constructor(options) {
    super();
    this.directory = options.directory;
    this.allowPrivate = !!options.allowPrivate;
    this.seekInterval = options.seekInterval || 5 * 60 * 1000;
    this.relay = new WebRTCRelay({ ...(options.ice || {}), backend: options.backend, maxPeers: options.maxPeers || 20 });
    this.relay.nodeSource = () => this.directory.list();
    this.relay.on('nodes-received', ({ nodes }) => this.learn(nodes));
    this.relay.on('channel-open', ({ peerId }) => {
      if (this.seekers.has(peerId)) this.relay.sendData(peerId, JSON.stringify({ type: 'nodes' }));
    });
    this.seekers = new Set();
    this.rendezvous = new Rendezvous(this.relay, {
      trackers: options.trackers, namespace: options.namespace, spacing: options.spacing
    });
    this.rendezvous.on('tracker-error', e => this.emit('tracker-error', e));
    this.content = null;
    this.volunteer = false;
    this.checked = new Map();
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
  }

  start() {
    this.rendezvous.start();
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
  }

  async learn(nodes) {
    const now = Date.now();
    const fresh = nodes.slice(0, 20).filter(n => n && typeof n.url === 'string' && (this.checked.get(n.url) || 0) < now);
    await Promise.all(fresh.map(async node => {
      if (this.checked.size > 500) this.checked.clear();
      this.checked.set(node.url, now + 60000);
      if (await verifyNode(node, { allowPrivate: this.allowPrivate })) {
        this.directory.add([{ ...node, hops: 1 }]);
        this.emit('node-found', { kind: node.kind, url: node.url });
      }
    }));
    this.relay.setExtraIceServers(this.iceServers());
  }

  /** Volunteer relays to fall back on. */
  iceServers() {
    return this.directory.list()
      .filter(n => n.kind === 'turn')
      .slice(0, 2)
      .map(n => ({ urls: n.url, username: n.username, credential: n.credential }));
  }

  gateways() {
    return this.directory.list().filter(n => n.kind === 'gateway').slice(0, MAX_GATEWAYS).map(n => n.url);
  }

  getStatus() {
    return { trackers: this.rendezvous.connected(), topics: this.rendezvous.topics.size, peers: this.relay.peers.size };
  }

  stop() {
    clearInterval(this.refresh);
    clearInterval(this.search);
    clearTimeout(this.first);
    this.rendezvous.stop();
    this.relay.destroy();
  }
}

module.exports = { PublicNetwork, titleOf };
