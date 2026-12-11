/**
 * The network's list of infrastructure nodes (gateways, STUN, TURN) that a
 * gateway hands out. Entries come from other peers, so they are validated,
 * capped, expire, and only travel a few gateways from their source.
 */
const MAX_NODES = 200;
const MAX_HOPS = 2;
const TTL_MS = 3 * 60 * 1000;

const URL_BY_KIND = {
  // Gateway/signaling (WebSocket) and tracker (WebSocket) carry SDP/node gossip only.
  gateway: /^wss?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[\w./-]*)?$/,
  tracker: /^wss?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[\w./-]*)?$/,
  stun: /^stuns?:[A-Za-z0-9.-]+(:\d{1,5})?$/,
  turn: /^turns?:[A-Za-z0-9.-]+(:\d{1,5})?$/
};

function cleanNode(node) {
  if (!node || typeof node !== 'object') return null;
  const { kind, url } = node;
  if (!Object.hasOwn(URL_BY_KIND, kind) || typeof url !== 'string' || url.length > 200 || !URL_BY_KIND[kind].test(url)) return null;
  const out = { kind, url };
  if (kind === 'turn') {
    if (typeof node.username !== 'string' || typeof node.credential !== 'string') return null;
    out.username = node.username.slice(0, 64);
    out.credential = node.credential.slice(0, 128);
  }
  return out;
}

const fs = require('node:fs');
const path = require('node:path');

class NodeDirectory {
  constructor(options = {}) {
    this.ttl = options.ttl || TTL_MS;
    this.storagePath = options.storagePath || null;
    this.isBlocked = typeof options.isBlocked === 'function' ? options.isBlocked : null;
    this.own = [];
    this.learned = new Map();
    if (this.storagePath) this.load();
  }

  /** Nodes run by this machine. They never expire. */
  setOwn(nodes) {
    this.own = (nodes || []).map(cleanNode).filter(Boolean);
  }

  setBlocker(fn) {
    this.isBlocked = typeof fn === 'function' ? fn : null;
    if (this.isBlocked) {
      for (const [key, entry] of this.learned) {
        if (this.isBlocked(entry.node.url)) this.learned.delete(key);
      }
    }
  }

  add(nodes, now = Date.now()) {
    if (!Array.isArray(nodes)) return;
    this._expire(now);
    let changed = false;
    for (const raw of nodes.slice(0, MAX_NODES)) {
      const node = cleanNode(raw);
      if (!node) continue;
      if (this.isBlocked && this.isBlocked(node.url)) continue;
      const hops = Number.isInteger(raw.hops) && raw.hops >= 0 ? raw.hops : 0;
      const key = `${node.kind} ${node.url}`;
      const known = this.learned.get(key);
      // A longer route never refreshes an entry, so departed nodes die out.
      if (hops > MAX_HOPS || (known && hops > known.hops)) continue;
      if (!known && this.learned.size >= MAX_NODES) continue;
      this.learned.set(key, { node, hops, expires: now + this.ttl });
      changed = true;
    }
    if (changed && this.storagePath) this.save();
  }

  list(now = Date.now()) {
    this._expire(now);
    const own = this.own.map(n => ({ ...n, hops: 0 }));
    const mine = new Set(own.map(n => `${n.kind} ${n.url}`));
    const others = [...this.learned]
      .filter(([key, e]) => !mine.has(key) && !(this.isBlocked && this.isBlocked(e.node.url)))
      .map(([, e]) => ({ ...e.node, hops: e.hops }));
    return [...own, ...others].slice(0, MAX_NODES);
  }

  save() {
    if (!this.storagePath) return;
    try {
      const dir = path.dirname(this.storagePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const entries = [...this.learned.values()].map(e => ({ ...e.node, hops: e.hops }));
      fs.writeFileSync(this.storagePath, JSON.stringify({ version: 1, savedAt: Date.now(), nodes: entries }, null, 2), 'utf8');
    } catch (_) {
      // ignore disk errors
    }
  }

  load(now = Date.now()) {
    if (!this.storagePath || !fs.existsSync(this.storagePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'));
      if (raw && Array.isArray(raw.nodes)) {
        for (const item of raw.nodes.slice(0, MAX_NODES)) {
          const node = cleanNode(item);
          if (!node) continue;
          if (this.isBlocked && this.isBlocked(node.url)) continue;
          const hops = Number.isInteger(item.hops) && item.hops >= 0 && item.hops <= MAX_HOPS ? item.hops : 1;
          const key = `${node.kind} ${node.url}`;
          if (this.learned.size < MAX_NODES) {
            this.learned.set(key, { node, hops, expires: now + this.ttl });
          }
        }
      }
    } catch (_) {
      // ignore corrupt cache
    }
  }

  _expire(now) {
    for (const [key, entry] of this.learned) if (entry.expires <= now) this.learned.delete(key);
  }
}

module.exports = { NodeDirectory, cleanNode };
