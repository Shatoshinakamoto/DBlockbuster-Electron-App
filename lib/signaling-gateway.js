const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');
const { NodeDirectory } = require('./node-directory');

const MAX_PAYLOAD = 64 * 1024;

/**
 * Lightweight WebSocket signaling gateway. Any provider can run one so viewers
 * and providers can exchange WebRTC offers/answers/ICE candidates without any
 * centrally hosted server.
 *
 * Protocol (JSON):
 *   -> {type:'register', peerId?, role:'provider'|'viewer', meta?}   <- {type:'registered', peerId}
 *   -> {type:'list-providers'}                                       <- {type:'providers', providers:[{peerId,meta}]}
 *   -> {type:'signal', to, payload}                                  to peer: {type:'signal', from, payload}
 *   -> {type:'announce', nodes:[{kind,url,username?,credential?}]}
 *   -> {type:'list-nodes'}                                           <- {type:'nodes', nodes}
 */
class SignalingGateway extends EventEmitter {
  constructor(config = {}) {
    super();
    this.port = config.port === undefined ? 8787 : config.port;
    this.host = config.host || '0.0.0.0';
    this.maxPeers = config.maxPeers || 200;
    this.maxMessagesPerSecond = config.maxMessagesPerSecond || 50;
    this.peers = new Map();
    this.directory = config.directory || new NodeDirectory();
    this.moderation = config.moderation || null;
    this.wss = null;
    this.messages = 0;
  }

  start() {
    return new Promise((resolve, reject) => {
      this.wss = new WebSocketServer({ port: this.port, host: this.host, maxPayload: MAX_PAYLOAD });
      this.wss.once('error', reject);
      this.wss.on('listening', () => {
        this.wss.removeListener('error', reject);
        this.wss.on('error', err => this.emit('error', err));
        this.port = this.wss.address().port;
        this.emit('listening', { port: this.port });
        resolve(this.port);
      });
      this.wss.on('connection', ws => this._onConnection(ws));
    });
  }

  _onConnection(ws) {
    let peerId = null;
    let windowStart = Date.now();
    let count = 0;
    ws.on('message', raw => {
      const now = Date.now();
      if (now - windowStart > 1000) { windowStart = now; count = 0; }
      if (++count > this.maxMessagesPerSecond) return ws.close(1008, 'rate limit');
      this.messages++;
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
      if (!msg || typeof msg !== 'object') return;
      const send = o => ws.readyState === ws.OPEN && ws.send(JSON.stringify(o));

      if (msg.type === 'register') {
        if (peerId) return;
        if (this.peers.size >= this.maxPeers) return ws.close(1013, 'full');
        let id = typeof msg.peerId === 'string' && /^[\w.:-]{1,64}$/.test(msg.peerId) ? msg.peerId : crypto.randomUUID();
        if (this.moderation && this.moderation.isPeerBanned(id)) {
          send({ type: 'error', error: 'peer-banned' });
          return ws.close(1008, 'banned');
        }
        if (this.peers.has(id)) id = crypto.randomUUID();
        peerId = id;
        const role = msg.role === 'provider' ? 'provider' : msg.role === 'node' ? 'node' : 'viewer';
        this.peers.set(id, { ws, role, meta: sanitizeMeta(msg.meta) });
        send({ type: 'registered', peerId: id });
        this.emit('peer-joined', { peerId: id, role });
      } else if (!peerId) {
        send({ type: 'error', error: 'register first' });
      } else if (this.moderation && this.moderation.isPeerBanned(peerId)) {
        send({ type: 'error', error: 'peer-banned' });
        ws.close(1008, 'banned');
      } else if (msg.type === 'list-providers') {
        const providers = [];
        for (const [id, p] of this.peers) {
          if (p.role === 'provider' && !(this.moderation && this.moderation.isPeerBanned(id))) {
            providers.push({ peerId: id, meta: p.meta });
          }
        }
        send({ type: 'providers', providers });
      } else if (msg.type === 'announce') {
        this.directory.add(msg.nodes);
      } else if (msg.type === 'list-nodes') {
        send({ type: 'nodes', nodes: this.directory.list() });
      } else if (msg.type === 'announce-mod' && this.moderation && Array.isArray(msg.records)) {
        const result = this.moderation.ingestRecords(msg.records);
        send({ type: 'mod-ack', ...result });
      } else if (msg.type === 'list-mod') {
        const since = typeof msg.since === 'number' ? msg.since : 0;
        const records = this.moderation ? this.moderation.getRecordsSince(since) : [];
        send({ type: 'mod-records', records });
      } else if (msg.type === 'report' && this.moderation && msg.report) {
        const saved = this.moderation.submitReport({ ...msg.report, reporterId: msg.report.reporterId || peerId });
        send({ type: 'report-ack', ok: !!saved, id: saved ? saved.id : null });
      } else if (msg.type === 'signal') {
        const target = this.peers.get(msg.to);
        if (!target || target.ws.readyState !== target.ws.OPEN) return send({ type: 'error', error: 'peer-not-found', to: msg.to });
        if (this.moderation && this.moderation.isPeerBanned(msg.to)) return send({ type: 'error', error: 'peer-banned', to: msg.to });
        target.ws.send(JSON.stringify({ type: 'signal', from: peerId, payload: msg.payload }));
      }
    });
    ws.on('close', () => {
      if (peerId && this.peers.get(peerId) && this.peers.get(peerId).ws === ws) {
        this.peers.delete(peerId);
        this.emit('peer-left', { peerId });
      }
    });
    ws.on('error', () => {});
  }

  getStats() {
    let providers = 0;
    for (const p of this.peers.values()) if (p.role === 'provider') providers++;
    return { running: !!this.wss, port: this.port, peers: this.peers.size, providers, messages: this.messages };
  }

  stop() {
    if (this.wss) {
      for (const p of this.peers.values()) p.ws.terminate();
      this.peers.clear();
      this.wss.close();
      this.wss = null;
    }
  }
}

function sanitizeMeta(meta) {
  if (!meta || typeof meta !== 'object') return {};
  const out = {};
  for (const k of ['name', 'version']) if (typeof meta[k] === 'string') out[k] = meta[k].slice(0, 64);
  if (Array.isArray(meta.capabilities)) out.capabilities = meta.capabilities.filter(c => typeof c === 'string').slice(0, 16).map(c => c.slice(0, 32));
  return out;
}

module.exports = { SignalingGateway };
