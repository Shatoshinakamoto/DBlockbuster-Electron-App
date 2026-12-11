/**
 * Meets peers through public WebTorrent trackers, so nobody needs an open port
 * or a server of their own. A tracker only passes a WebRTC offer and answer
 * between two outbound WebSocket connections; no file data goes through it.
 *
 * A "topic" is a title (movie:603, tv:1399:1:1), "providers" or "nodes".
 * Anyone who knows a topic can look it up, and a direct connection shows each
 * side the other's IP address.
 */
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');

const DEFAULT_TRACKERS = [
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.webtorrent.dev',
  'wss://tracker.btorrent.xyz',
  'wss://tracker.files.fm:7073/announce'
];
const DEFAULT_NAMESPACE = 'dblockbuster:v1';

const topicHash = (namespace, topic) => crypto.createHash('sha1').update(`${namespace}:${topic}`).digest('latin1');
const newId = () => crypto.randomBytes(10).toString('hex'); // 20 characters, as trackers expect

class Rendezvous extends EventEmitter {
  constructor(relay, options = {}) {
    super();
    this.relay = relay;
    this.trackers = options.trackers || DEFAULT_TRACKERS;
    this.namespace = options.namespace || DEFAULT_NAMESPACE;
    this.interval = options.interval || 120000;
    this.spacing = options.spacing === undefined ? 100 : options.spacing;
    this.peerId = newId();
    this.topics = new Map(); // hash -> topic
    this.sockets = new Map();
    this.seeking = new Map(); // offer id -> { peer, hash }
    this.seen = new Set(); // offers already answered
    this.timers = new Set();
    this.running = false;
  }

  /** The topics this machine answers for. */
  setTopics(topics) {
    const next = new Map([...new Set(topics)].slice(0, 300).map(t => [topicHash(this.namespace, t), t]));
    const changed = next.size !== this.topics.size || [...next.keys()].some(h => !this.topics.has(h));
    this.topics = next;
    if (changed && this.running) this._announceAll();
  }

  /**
   * Add discovered/volunteered tracker URLs at runtime.
   * SECURITY: only ws/wss URLs are accepted; callers should pass validated nodes.
   */
  addTrackers(urls) {
    const before = this.trackers.length;
    for (const u of urls || []) {
      if (typeof u !== 'string') continue;
      if (!/^wss?:\/\//.test(u)) continue;
      if (this.trackers.includes(u)) continue;
      this.trackers.push(u);
    }
    // Cap to avoid unbounded growth from gossip.
    if (this.trackers.length > 20) this.trackers = this.trackers.slice(0, 20);
    if (this.running && this.trackers.length > before) {
      for (const url of this.trackers.slice(before)) this._connect(url);
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    for (const url of this.trackers) this._connect(url);
    this.repeat = setInterval(() => this._announceAll(), this.interval);
    if (this.repeat.unref) this.repeat.unref();
  }

  stop() {
    this.running = false;
    clearInterval(this.repeat);
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const ws of this.sockets.values()) ws.terminate();
    this.sockets.clear();
    this.seeking.clear();
  }

  connected() {
    return [...this.sockets.values()].filter(ws => ws.readyState === WebSocket.OPEN).length;
  }

  _later(fn, ms) {
    const timer = setTimeout(() => { this.timers.delete(timer); fn(); }, ms);
    if (timer.unref) timer.unref();
    this.timers.add(timer);
  }

  _connect(url) {
    if (!this.running) return;
    let ws;
    try {
      ws = new WebSocket(url, { maxPayload: 256 * 1024 });
    } catch (err) {
      return this.emit('tracker-error', { url, error: err.message });
    }
    this.sockets.set(url, ws);
    ws.on('open', () => { this._announce(ws); this.emit('tracker-open', { url }); });
    ws.on('message', raw => this._onMessage(ws, raw));
    ws.on('error', err => this.emit('tracker-error', { url, error: err.message }));
    ws.on('close', () => {
      this.sockets.delete(url);
      if (this.running) this._later(() => this._connect(url), 15000);
    });
  }

  _send(ws, message) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ action: 'announce', peer_id: this.peerId, uploaded: 0, downloaded: 0, ...message }));
    }
  }

  _announce(ws) {
    [...this.topics.keys()].forEach((hash, i) => {
      this._later(() => this._send(ws, { info_hash: hash, numwant: 0 }), i * this.spacing);
    });
  }

  _announceAll() {
    for (const ws of this.sockets.values()) this._announce(ws);
  }

  async _onMessage(ws, raw) {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
    if (msg['failure reason']) return this.emit('tracker-error', { url: ws.url, error: String(msg['failure reason']) });
    if (typeof msg.offer_id !== 'string' || typeof msg.peer_id !== 'string') return;
    try {
      if (msg.offer && this.topics.has(msg.info_hash)) {
        // The same offer arrives once per tracker. Answering it twice breaks the connection.
        const key = `${msg.peer_id} ${msg.offer_id}`;
        if (this.seen.has(key)) return;
        if (this.seen.size > 1000) this.seen.clear();
        this.seen.add(key);
        // The remote picks its own id, so it never names a local connection by itself.
        const local = `rv-${newId()}`;
        const sdp = await this.relay.answerComplete(local, msg.offer);
        this._send(ws, { info_hash: msg.info_hash, to_peer_id: msg.peer_id, offer_id: msg.offer_id, answer: { type: 'answer', sdp } });
        this.emit('answered', { topic: this.topics.get(msg.info_hash), peer: local });
      } else if (msg.answer && this.seeking.has(msg.offer_id)) {
        const { peer } = this.seeking.get(msg.offer_id);
        this.seeking.delete(msg.offer_id);
        await this.relay.handleAnswer(peer, msg.answer);
      }
    } catch (err) {
      this.emit('peer-error', { error: err.message });
    }
  }

  /** Offers connections to whoever answers for a topic. */
  async seek(topic, count = 3) {
    const hash = topicHash(this.namespace, topic);
    const offers = [];
    for (let i = 0; i < count; i++) {
      const offerId = newId();
      const peer = `rv-${offerId}`;
      try {
        const sdp = await this.relay.offerComplete(peer);
        this.seeking.set(offerId, { peer, hash });
        offers.push({ offer_id: offerId, offer: { type: 'offer', sdp } });
        this._later(() => {
          if (this.seeking.delete(offerId)) this.relay.closeConnection(peer);
        }, 30000);
      } catch (err) {
        this.emit('peer-error', { error: err.message });
      }
    }
    for (const ws of this.sockets.values()) this._send(ws, { info_hash: hash, numwant: count, offers });
    return offers.length;
  }
}

module.exports = { Rendezvous, DEFAULT_TRACKERS, DEFAULT_NAMESPACE, topicHash };
