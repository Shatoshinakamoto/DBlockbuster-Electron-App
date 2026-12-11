/**
 * Keeps this machine's nodes listed on the gateways the user chose, and learns
 * the nodes those gateways know about. It only ever dials the configured URLs,
 * never ones learned from the network.
 */
const WebSocket = require('ws');
const { EventEmitter } = require('node:events');

class GatewayLink extends EventEmitter {
  constructor(directory, urls = [], options = {}) {
    super();
    this.directory = directory;
    this.moderation = options.moderation || null;
    this.urls = [...new Set(urls)];
    this.interval = options.interval || 60000;
    this.sockets = new Map();
    this.timer = null;
  }

  start() {
    this._tick();
    this.timer = setInterval(() => this._tick(), this.interval);
    if (this.timer.unref) this.timer.unref();
  }

  _tick() {
    for (const url of this.urls) {
      const ws = this.sockets.get(url);
      if (!ws) this._connect(url);
      else if (ws.readyState === WebSocket.OPEN) this._exchange(ws);
    }
  }

  _connect(url) {
    let ws;
    try {
      ws = new WebSocket(url, { maxPayload: 64 * 1024 });
    } catch (err) {
      return this.emit('link-error', { url, error: err.message });
    }
    this.sockets.set(url, ws);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'register', role: 'node' })));
    ws.on('message', raw => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
      if (msg.type === 'registered') this._exchange(ws);
      if (msg.type === 'nodes' && Array.isArray(msg.nodes)) {
        this.directory.add(msg.nodes.map(n => ({ ...n, hops: (n && n.hops || 0) + 1 })));
        this.emit('nodes', { url, count: msg.nodes.length });
      }
      if (msg.type === 'mod-records' && this.moderation && Array.isArray(msg.records)) {
        const res = this.moderation.ingestRecords(msg.records);
        if (res.accepted > 0) this.emit('moderation-synced', { url, accepted: res.accepted });
      }
    });
    ws.on('close', () => this.sockets.delete(url));
    ws.on('error', err => this.emit('link-error', { url, error: err.message }));
  }

  _exchange(ws) {
    ws.send(JSON.stringify({ type: 'announce', nodes: this.directory.list() }));
    ws.send(JSON.stringify({ type: 'list-nodes' }));
    if (this.moderation) {
      const records = this.moderation.getRecordsSince(0, 100);
      if (records.length) ws.send(JSON.stringify({ type: 'announce-mod', records }));
      ws.send(JSON.stringify({ type: 'list-mod', since: 0 }));
    }
  }

  stop() {
    clearInterval(this.timer);
    for (const ws of this.sockets.values()) ws.terminate();
    this.sockets.clear();
  }
}

module.exports = { GatewayLink };
