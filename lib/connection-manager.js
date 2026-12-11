const { EventEmitter } = require('node:events');
const { ICE_MODES } = require('./ice-servers');

const FALLBACK_ORDER = [ICE_MODES.P2P, ICE_MODES.STUN, ICE_MODES.TURN];

class ConnectionManager extends EventEmitter {
  constructor(webrtcRelay, iceRegistry, config = {}) {
    super();
    this.relay = webrtcRelay;
    this.registry = iceRegistry;
    this.autoFallback = config.auto_fallback !== false;
    this.reconnectDelay = config.reconnect_delay || 3000;
    this.maxReconnects = config.max_reconnects || 3;
    this.peers = new Map();
    this.qualityHistory = new Map();
    this.qualityInterval = setInterval(() => this._sampleQuality(), config.quality_sample_interval || 10000);
  }

  _getPeerState(peerId) {
    if (!this.peers.has(peerId)) {
      this.peers.set(peerId, {
        mode: this.registry.mode === ICE_MODES.AUTO ? ICE_MODES.P2P : this.registry.mode,
        fallbackIndex: 0,
        reconnects: 0,
        connectedAt: null,
        lastError: null
      });
    }
    return this.peers.get(peerId);
  }

  async connect(peerId, preferredMode) {
    const state = this._getPeerState(peerId);
    const mode = preferredMode || state.mode;
    state.mode = mode;

    const rtcConfig = this.registry.getRTCConfiguration(mode);
    try {
      const offer = await this.relay.createOffer(peerId, mode);
      state.connectedAt = Date.now();
      state.lastError = null;
      this.emit('connected', { peerId, mode, iceServers: rtcConfig.iceServers.length });
      return { success: true, peerId, mode, offer };
    } catch (err) {
      state.lastError = err.message;
      this.emit('connection-failed', { peerId, mode, error: err.message });

      if (this.autoFallback) {
        return this._tryFallback(peerId, state);
      }
      return { success: false, peerId, mode, error: err.message };
    }
  }

  async _tryFallback(peerId, state) {
    const currentIndex = FALLBACK_ORDER.indexOf(state.mode);
    for (let i = currentIndex + 1; i < FALLBACK_ORDER.length; i++) {
      const nextMode = FALLBACK_ORDER[i];
      this.emit('fallback', { peerId, from: state.mode, to: nextMode });
      state.mode = nextMode;
      state.fallbackIndex = i;

      const rtcConfig = this.registry.getRTCConfiguration(nextMode);
      try {
        const offer = await this.relay.createOffer(peerId, nextMode);
        state.connectedAt = Date.now();
        state.lastError = null;
        this.emit('connected', { peerId, mode: nextMode, fallback: true });
        return { success: true, peerId, mode: nextMode, fallback: true, offer };
      } catch (err) {
        state.lastError = err.message;
        this.emit('connection-failed', { peerId, mode: nextMode, error: err.message });
      }
    }
    return { success: false, peerId, mode: state.mode, error: 'All connection modes exhausted' };
  }

  async reconnect(peerId) {
    const state = this._getPeerState(peerId);
    if (state.reconnects >= this.maxReconnects) {
      this.emit('max-reconnects', { peerId, attempts: state.reconnects });
      return { success: false, peerId, error: 'Max reconnection attempts reached' };
    }
    state.reconnects++;
    this.relay.closeConnection(peerId);
    this.emit('reconnecting', { peerId, attempt: state.reconnects, mode: state.mode });
    await new Promise(r => setTimeout(r, this.reconnectDelay));
    return this.connect(peerId, state.mode);
  }

  disconnect(peerId) {
    this.relay.closeConnection(peerId);
    this.peers.delete(peerId);
    this.emit('disconnected', { peerId });
  }

  disconnectAll() {
    for (const peerId of this.peers.keys()) {
      this.disconnect(peerId);
    }
  }

  _sampleQuality() {
    for (const [peerId, state] of this.peers) {
      if (!state.connectedAt) continue;
      const uptime = Date.now() - state.connectedAt;
      const sample = {
        timestamp: Date.now(),
        mode: state.mode,
        uptime,
        reconnects: state.reconnects,
        fallbackIndex: state.fallbackIndex
      };
      if (!this.qualityHistory.has(peerId)) {
        this.qualityHistory.set(peerId, []);
      }
      const history = this.qualityHistory.get(peerId);
      history.push(sample);
      if (history.length > 360) history.shift();
    }
  }

  getConnectionQuality(peerId) {
    const state = this.peers.get(peerId);
    if (!state || !state.connectedAt) return null;
    const history = this.qualityHistory.get(peerId) || [];
    const uptime = Date.now() - state.connectedAt;
    const stability = Math.max(0, 1 - (state.reconnects / this.maxReconnects));
    const modeScore = state.mode === ICE_MODES.P2P ? 1.0 : state.mode === ICE_MODES.STUN ? 0.7 : 0.4;
    const score = Math.round((stability * 0.6 + modeScore * 0.4) * 100);
    return {
      peerId,
      score,
      rating: score >= 80 ? 'excellent' : score >= 60 ? 'good' : score >= 40 ? 'fair' : 'poor',
      uptime,
      stability,
      mode: state.mode,
      reconnects: state.reconnects,
      samples: history.length
    };
  }

  getAllQuality() {
    const result = [];
    for (const peerId of this.peers.keys()) {
      const q = this.getConnectionQuality(peerId);
      if (q) result.push(q);
    }
    return result;
  }

  getPeerInfo(peerId) {
    const state = this.peers.get(peerId);
    if (!state) return null;
    const quality = this.getConnectionQuality(peerId);
    return {
      peerId,
      mode: state.mode,
      connectedAt: state.connectedAt,
      reconnects: state.reconnects,
      lastError: state.lastError,
      connectionState: this.relay.getConnectionState(peerId),
      quality
    };
  }

  getAllPeers() {
    const result = [];
    for (const peerId of this.peers.keys()) {
      result.push(this.getPeerInfo(peerId));
    }
    return result;
  }

  getStats() {
    const modes = { p2p: 0, stun: 0, turn: 0 };
    for (const state of this.peers.values()) {
      if (modes[state.mode] !== undefined) modes[state.mode]++;
    }
    return {
      totalPeers: this.peers.size,
      byMode: modes,
      autoFallback: this.autoFallback,
      registryMode: this.registry.mode
    };
  }

  destroy() {
    clearInterval(this.qualityInterval);
    this.disconnectAll();
    this.qualityHistory.clear();
    this.removeAllListeners();
  }
}

module.exports = { ConnectionManager, FALLBACK_ORDER };
