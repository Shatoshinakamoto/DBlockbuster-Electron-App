'use strict';

const { EventEmitter } = require('node:events');

class BandwidthThrottle extends EventEmitter {
  constructor(config = {}) {
    super();
    this.perPeerLimit = config.perPeerLimit || 5 * 1024 * 1024;
    this.totalLimit = config.totalLimit || 50 * 1024 * 1024;
    this.windowMs = config.windowMs || 1000;
    this.maxPeers = config.maxPeers || 10;
    this.queueSize = config.queueSize || 5;
    this._peers = new Map();
    this._totalBuckets = [];
    this._queue = [];
  }

  _now() {
    return Date.now();
  }

  _pruneOld(buckets) {
    const cutoff = this._now() - this.windowMs;
    while (buckets.length > 0 && buckets[0].time < cutoff) {
      buckets.shift();
    }
  }

  _sumBytes(buckets) {
    this._pruneOld(buckets);
    let total = 0;
    for (const b of buckets) total += b.bytes;
    return total;
  }

  _getPeer(peerId) {
    if (!this._peers.has(peerId)) {
      this._peers.set(peerId, {
        buckets: [],
        totalBytes: 0,
        connectedAt: this._now()
      });
    }
    return this._peers.get(peerId);
  }

  canSend(peerId, bytes) {
    const peer = this._getPeer(peerId);
    const peerRate = this._sumBytes(peer.buckets) + bytes;
    if (peerRate > this.perPeerLimit) {
      this.emit('peer-limit', { peerId, currentRate: peerRate - bytes, limit: this.perPeerLimit });
      return false;
    }
    const totalRate = this._sumBytes(this._totalBuckets) + bytes;
    if (totalRate > this.totalLimit) {
      this.emit('total-limit', { currentRate: totalRate - bytes, limit: this.totalLimit });
      return false;
    }
    return true;
  }

  recordSend(peerId, bytes) {
    const peer = this._getPeer(peerId);
    const now = this._now();
    peer.buckets.push({ time: now, bytes });
    peer.totalBytes += bytes;
    this._totalBuckets.push({ time: now, bytes });
  }

  canConnect(peerId) {
    if (this._peers.has(peerId)) return true;
    if (this._peers.size >= this.maxPeers) {
      if (this._queue.length >= this.queueSize) {
        this.emit('connection-rejected', { peerId, reason: 'queue-full' });
        return false;
      }
      this._queue.push(peerId);
      this.emit('connection-queued', { peerId, position: this._queue.length });
      return false;
    }
    return true;
  }

  removePeer(peerId) {
    this._peers.delete(peerId);
    this._queue = this._queue.filter(id => id !== peerId);
    if (this._queue.length > 0 && this._peers.size < this.maxPeers) {
      const next = this._queue.shift();
      this.emit('connection-dequeued', { peerId: next });
    }
  }

  getPeerStats(peerId) {
    const peer = this._peers.get(peerId);
    if (!peer) return null;
    return {
      peerId,
      currentRate: this._sumBytes(peer.buckets),
      totalBytes: peer.totalBytes,
      connectedAt: peer.connectedAt,
      duration: this._now() - peer.connectedAt
    };
  }

  getStats() {
    const peerStats = {};
    for (const [id] of this._peers) {
      peerStats[id] = this.getPeerStats(id);
    }
    return {
      totalRate: this._sumBytes(this._totalBuckets),
      totalLimit: this.totalLimit,
      perPeerLimit: this.perPeerLimit,
      activePeers: this._peers.size,
      maxPeers: this.maxPeers,
      queuedPeers: this._queue.length,
      queueSize: this.queueSize,
      peers: peerStats
    };
  }

  destroy() {
    this._peers.clear();
    this._totalBuckets = [];
    this._queue = [];
    this.removeAllListeners();
  }
}

module.exports = { BandwidthThrottle };
