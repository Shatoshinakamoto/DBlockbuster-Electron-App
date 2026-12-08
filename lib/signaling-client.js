const { EventEmitter } = require('node:events');
const WebSocket = require('ws');

/**
 * Connects a provider to one or more signaling gateways (public fallbacks or
 * peer-run) and answers viewer offers through the WebRTCRelay.
 */
class SignalingClient extends EventEmitter {
  constructor(relay, config = {}) {
    super();
    this.relay = relay;
    this.urls = config.urls || [];
    this.peerId = config.peerId;
    this.meta = config.meta || {};
    this.reconnectDelay = config.reconnectDelay || 5000;
    this.sockets = new Map();
    this.timers = new Map();
    this.stopped = false;
  }

  start() {
    this.stopped = false;
    for (const url of this.urls) this._connect(url);
  }

  _connect(url) {
    if (this.stopped) return;
    let ws;
    try { ws = new WebSocket(url); } catch (err) { return this._retry(url); }
    this.sockets.set(url, ws);
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'register', peerId: this.peerId, role: 'provider', meta: this.meta }));
    });
    ws.on('message', async raw => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
      if (msg.type === 'registered') this.emit('registered', { url, peerId: msg.peerId });
      if (msg.type === 'signal') await this._onSignal(ws, msg);
    });
    ws.on('close', () => { this.sockets.delete(url); this._retry(url); });
    ws.on('error', err => this.emit('gateway-error', { url, error: err.message }));
  }

  async _onSignal(ws, msg) {
    const from = msg.from;
    const p = msg.payload || {};
    const reply = payload => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ type: 'signal', to: from, payload }));
    try {
      if (p.type === 'offer') {
        const answer = await this.relay.handleOffer(from, p);
        reply({ type: 'answer', sdp: answer.sdp });
        for (const c of answer.candidates || []) reply({ type: 'candidate', ...c });
        const onCand = ({ peerId, candidate }) => { if (peerId === from) reply({ type: 'candidate', ...candidate }); };
        this.relay.on('local-candidate', onCand);
        this.relay.once('connection-closed', () => this.relay.removeListener('local-candidate', onCand));
      } else if (p.type === 'candidate') {
        await this.relay.handleIceCandidate(from, { candidate: p.candidate, sdpMid: p.sdpMid });
      }
    } catch (err) {
      reply({ type: 'error', error: err.message });
    }
  }

  _retry(url) {
    if (this.stopped) return;
    clearTimeout(this.timers.get(url));
    const t = setTimeout(() => this._connect(url), this.reconnectDelay);
    if (t.unref) t.unref();
    this.timers.set(url, t);
  }

  getStats() {
    return { gateways: this.urls.length, connected: [...this.sockets.values()].filter(s => s.readyState === WebSocket.OPEN).length };
  }

  stop() {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const ws of this.sockets.values()) ws.terminate();
    this.sockets.clear();
  }
}

module.exports = { SignalingClient };
