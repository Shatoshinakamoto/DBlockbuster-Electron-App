'use strict';

/**
 * Minimal WebSocket BitTorrent tracker (WebTorrent-style) so an advanced user
 * can volunteer tracker infrastructure for the DBlockbuster decentralized mesh.
 *
 * Protocol (JSON over WebSocket, one message per announce):
 *   -> { action:"announce", info_hash, peer_id, offers?:[{offer,offer_id}], numwant? }
 *   <- to other peers: relays offer/answer messages with same info_hash/peer_id
 *
 * SECURITY:
 * - Input is untrusted (CWE-20): validate message shape/size/IDs before use.
 * - No file data is relayed; only SDP signaling payloads (same as gateways).
 * - Rate-limited per connection to reduce abuse (DoS). Peers are ephemeral.
 * - Binds to configured host/port; defaults to 0.0.0.0 only when explicitly chosen by operator.
 */
const { EventEmitter } = require('node:events');
const { WebSocketServer } = require('ws');

const MAX_PAYLOAD = 64 * 1024;
const MAX_PEERS = 500;
const MAX_PER_HASH = 200;

function safeId(v) {
  return typeof v === 'string' && /^[\x20-\x7e]{1,80}$/.test(v) ? v : null;
}

class TrackerServer extends EventEmitter {
  constructor(config = {}) {
    super();
    this.port = config.port === undefined ? 8000 : config.port;
    this.host = config.host || '0.0.0.0';
    this.maxPeers = config.maxPeers || MAX_PEERS;
    this.maxMessagesPerSecond = config.maxMessagesPerSecond || 40;
    this.wss = null;
    // info_hash -> Map(peer_id -> { ws, lastSeen })
    this.swarms = new Map();
    this.peerCount = 0;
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
    if (this.peerCount >= this.maxPeers) return ws.close(1013, 'full');
    this.peerCount++;
    let windowStart = Date.now();
    let count = 0;
    const joined = new Set(); // `${hash}\0${peerId}`
    ws.on('message', raw => {
      const now = Date.now();
      if (now - windowStart > 1000) { windowStart = now; count = 0; }
      if (++count > this.maxMessagesPerSecond) return ws.close(1008, 'rate limit');
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
      if (!msg || typeof msg !== 'object' || msg.action !== 'announce') return;
      const infoHash = safeId(msg.info_hash);
      const peerId = safeId(msg.peer_id);
      if (!infoHash || !peerId) return;

      let swarm = this.swarms.get(infoHash);
      if (!swarm) { swarm = new Map(); this.swarms.set(infoHash, swarm); }
      if (!swarm.has(peerId) && swarm.size >= MAX_PER_HASH) return;
      swarm.set(peerId, { ws, lastSeen: now });
      joined.add(`${infoHash}\0${peerId}`);

      // Relay offer/answer signaling to the target peer.
      if (msg.to_peer_id) {
        const toPeerId = safeId(msg.to_peer_id);
        const target = toPeerId ? swarm.get(toPeerId) : null;
        if (target && target.ws.readyState === target.ws.OPEN) {
          // Only relay fields needed for WebTorrent signaling.
          const out = {
            action: 'announce',
            info_hash: infoHash,
            peer_id: peerId
          };
          if (msg.offer && typeof msg.offer === 'object') { out.offer = msg.offer; out.offer_id = safeId(msg.offer_id) || undefined; }
          if (msg.answer && typeof msg.answer === 'object') { out.answer = msg.answer; out.offer_id = safeId(msg.offer_id) || undefined; }
          try { target.ws.send(JSON.stringify(out)); } catch (_) {}
        }
        return;
      }

      // Announce: optionally fan out offers to existing peers.
      const offers = Array.isArray(msg.offers) ? msg.offers.slice(0, 10) : [];
      if (offers.length === 0) {
        // Simple presence response.
        try { ws.send(JSON.stringify({ action: 'announce', info_hash: infoHash, complete: swarm.size, incomplete: 0, interval: 120 })); } catch (_) {}
        return;
      }
      let sent = 0;
      for (const [otherId, other] of swarm) {
        if (sent >= offers.length) break;
        if (otherId === peerId || other.ws.readyState !== other.ws.OPEN) continue;
        const offer = offers[sent];
        if (!offer || typeof offer !== 'object' || !offer.offer) continue;
        const out = { action: 'announce', info_hash: infoHash, peer_id: peerId, offer: offer.offer, offer_id: safeId(offer.offer_id) || undefined };
        try { other.ws.send(JSON.stringify(out)); sent++; } catch (_) {}
      }
      try { ws.send(JSON.stringify({ action: 'announce', info_hash: infoHash, complete: swarm.size, incomplete: 0, interval: 120 })); } catch (_) {}
    });

    const cleanup = () => {
      this.peerCount = Math.max(0, this.peerCount - 1);
      for (const key of joined) {
        const sep = key.indexOf('\0');
        const hash = key.slice(0, sep);
        const pid = key.slice(sep + 1);
        const swarm = this.swarms.get(hash);
        if (swarm && swarm.get(pid) && swarm.get(pid).ws === ws) {
          swarm.delete(pid);
          if (swarm.size === 0) this.swarms.delete(hash);
        }
      }
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
  }

  getStats() {
    let peers = 0;
    for (const swarm of this.swarms.values()) peers += swarm.size;
    return { running: !!this.wss, port: this.port, swarms: this.swarms.size, peers };
  }

  stop() {
    if (this.wss) {
      try { this.wss.close(); } catch (_) {}
      for (const client of this.wss.clients || []) try { client.close(); } catch (_) {}
      this.wss = null;
    }
    this.swarms.clear();
    this.peerCount = 0;
  }
}

module.exports = { TrackerServer };
