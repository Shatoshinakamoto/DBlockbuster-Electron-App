const { EventEmitter } = require('node:events');

class PeerAnalytics extends EventEmitter {
  constructor(config = {}) {
    super();
    this.peers = new Map();
    this.sessionStart = Date.now();
    this.totalBytesServed = 0;
    this.totalBytesReceived = 0;
    this.totalConnections = 0;
    this.peakConcurrent = 0;
    this.snapshotInterval = config.snapshotInterval || 60000;
    this.snapshots = [];
    this.maxSnapshots = config.maxSnapshots || 1440;
    this._timer = null;
  }

  startTracking() {
    if (this._timer) return;
    this._timer = setInterval(() => this._takeSnapshot(), this.snapshotInterval);
    this._takeSnapshot();
  }

  stopTracking() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  recordConnection(peerId, ip) {
    this.totalConnections++;
    const now = Date.now();

    if (!this.peers.has(peerId)) {
      this.peers.set(peerId, {
        ip,
        connectedAt: now,
        disconnectedAt: null,
        bytesServed: 0,
        bytesReceived: 0,
        streamsServed: 0,
        errors: 0,
        latencyMs: []
      });
    } else {
      const peer = this.peers.get(peerId);
      peer.connectedAt = now;
      peer.disconnectedAt = null;
    }

    const concurrent = this.getActivePeerCount();
    if (concurrent > this.peakConcurrent) {
      this.peakConcurrent = concurrent;
    }

    this.emit('peer-connected', { peerId, ip, concurrent });
  }

  recordDisconnection(peerId) {
    const peer = this.peers.get(peerId);
    if (peer) {
      peer.disconnectedAt = Date.now();
      this.emit('peer-disconnected', { peerId, duration: peer.disconnectedAt - peer.connectedAt });
    }
  }

  recordBytesServed(peerId, bytes) {
    this.totalBytesServed += bytes;
    const peer = this.peers.get(peerId);
    if (peer) peer.bytesServed += bytes;
  }

  recordBytesReceived(peerId, bytes) {
    this.totalBytesReceived += bytes;
    const peer = this.peers.get(peerId);
    if (peer) peer.bytesReceived += bytes;
  }

  recordStreamServed(peerId) {
    const peer = this.peers.get(peerId);
    if (peer) peer.streamsServed++;
  }

  recordError(peerId) {
    const peer = this.peers.get(peerId);
    if (peer) peer.errors++;
  }

  recordLatency(peerId, ms) {
    const peer = this.peers.get(peerId);
    if (peer) {
      peer.latencyMs.push(ms);
      if (peer.latencyMs.length > 100) {
        peer.latencyMs = peer.latencyMs.slice(-100);
      }
    }
  }

  getActivePeerCount() {
    let count = 0;
    for (const [, peer] of this.peers) {
      if (!peer.disconnectedAt) count++;
    }
    return count;
  }

  getPeerStats(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return null;

    const latencies = peer.latencyMs;
    const avgLatency = latencies.length > 0
      ? latencies.reduce((a, b) => a + b, 0) / latencies.length
      : 0;

    return {
      peerId,
      ip: peer.ip,
      connected: !peer.disconnectedAt,
      connectedAt: peer.connectedAt,
      duration: (peer.disconnectedAt || Date.now()) - peer.connectedAt,
      bytesServed: peer.bytesServed,
      bytesReceived: peer.bytesReceived,
      streamsServed: peer.streamsServed,
      errors: peer.errors,
      avgLatencyMs: Math.round(avgLatency)
    };
  }

  getSummary() {
    const uptime = Date.now() - this.sessionStart;
    const activePeers = this.getActivePeerCount();

    return {
      uptime,
      uptimeHours: Math.round(uptime / 3600000 * 10) / 10,
      activePeers,
      totalConnections: this.totalConnections,
      peakConcurrent: this.peakConcurrent,
      totalBytesServed: this.totalBytesServed,
      totalBytesReceived: this.totalBytesReceived,
      totalBytesServedGB: Math.round(this.totalBytesServed / (1024 * 1024 * 1024) * 100) / 100,
      avgBytesPerConnection: this.totalConnections > 0
        ? Math.round(this.totalBytesServed / this.totalConnections)
        : 0,
      snapshotCount: this.snapshots.length
    };
  }

  _takeSnapshot() {
    const snapshot = {
      timestamp: Date.now(),
      activePeers: this.getActivePeerCount(),
      totalBytesServed: this.totalBytesServed,
      totalBytesReceived: this.totalBytesReceived,
      totalConnections: this.totalConnections
    };

    this.snapshots.push(snapshot);
    if (this.snapshots.length > this.maxSnapshots) {
      this.snapshots = this.snapshots.slice(-this.maxSnapshots);
    }

    this.emit('snapshot', snapshot);
  }

  getSnapshots(since) {
    if (!since) return this.snapshots;
    return this.snapshots.filter(s => s.timestamp >= since);
  }

  getTopPeers(limit = 10, sortBy = 'bytesServed') {
    return [...this.peers.entries()]
      .map(([id, p]) => ({ peerId: id, ...p }))
      .sort((a, b) => (b[sortBy] || 0) - (a[sortBy] || 0))
      .slice(0, limit)
      .map(p => ({
        peerId: p.peerId,
        bytesServed: p.bytesServed,
        streamsServed: p.streamsServed,
        connected: !p.disconnectedAt
      }));
  }

  reset() {
    this.peers.clear();
    this.snapshots = [];
    this.totalBytesServed = 0;
    this.totalBytesReceived = 0;
    this.totalConnections = 0;
    this.peakConcurrent = 0;
    this.sessionStart = Date.now();
  }
}

module.exports = { PeerAnalytics };
