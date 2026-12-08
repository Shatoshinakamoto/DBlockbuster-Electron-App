const dgram = require('node:dgram');
const { EventEmitter } = require('node:events');

const MAGIC_COOKIE = 0x2112a442;
const BINDING_REQUEST = 0x0001;
const BINDING_SUCCESS = 0x0101;
const ATTR_XOR_MAPPED_ADDRESS = 0x0020;

/** Builds an RFC 5389 Binding success response for the given transaction. */
function buildBindingResponse(txId, address, port, family) {
  const isV6 = family === 'IPv6';
  const addrBytes = isV6 ? ipv6ToBytes(address) : address.split('.').map(Number);
  const attrLen = 4 + addrBytes.length;
  const buf = Buffer.alloc(20 + 4 + attrLen);
  buf.writeUInt16BE(BINDING_SUCCESS, 0);
  buf.writeUInt16BE(4 + attrLen, 2);
  buf.writeUInt32BE(MAGIC_COOKIE, 4);
  txId.copy(buf, 8);
  buf.writeUInt16BE(ATTR_XOR_MAPPED_ADDRESS, 20);
  buf.writeUInt16BE(attrLen, 22);
  buf.writeUInt8(0, 24);
  buf.writeUInt8(isV6 ? 0x02 : 0x01, 25);
  buf.writeUInt16BE(port ^ (MAGIC_COOKIE >>> 16), 26);
  const mask = Buffer.alloc(16);
  mask.writeUInt32BE(MAGIC_COOKIE, 0);
  txId.copy(mask, 4);
  for (let i = 0; i < addrBytes.length; i++) buf[28 + i] = addrBytes[i] ^ mask[i];
  return buf;
}

function ipv6ToBytes(addr) {
  const [head, tail = ''] = addr.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = addr.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  const out = [];
  for (const g of groups) {
    const v = parseInt(g || '0', 16);
    out.push(v >> 8, v & 0xff);
  }
  return out;
}

/**
 * Minimal STUN (Binding only) server so any provider can act as a public STUN
 * node for the network. Includes a per-IP rate limit to avoid amplification abuse.
 */
class StunServer extends EventEmitter {
  constructor(config = {}) {
    super();
    this.port = config.port === undefined ? 3478 : config.port;
    this.host = config.host || '0.0.0.0';
    this.maxRequestsPerSecond = config.maxRequestsPerSecond || 20;
    this.socket = null;
    this.requests = 0;
    this.dropped = 0;
    this.rate = new Map();
    this.cleanup = null;
  }

  start() {
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket('udp4');
      this.socket = socket;
      socket.on('message', (msg, rinfo) => this._onMessage(msg, rinfo));
      socket.once('error', reject);
      socket.bind(this.port, this.host, () => {
        socket.removeListener('error', reject);
        socket.on('error', err => this.emit('error', err));
        this.port = socket.address().port;
        this.cleanup = setInterval(() => this.rate.clear(), 1000);
        this.cleanup.unref();
        this.emit('listening', { port: this.port });
        resolve(this.port);
      });
    });
  }

  _onMessage(msg, rinfo) {
    if (msg.length < 20 || msg.readUInt32BE(4) !== MAGIC_COOKIE) return;
    if (msg.readUInt16BE(0) !== BINDING_REQUEST) return;
    if (msg.readUInt16BE(2) !== msg.length - 20) return;
    const count = (this.rate.get(rinfo.address) || 0) + 1;
    this.rate.set(rinfo.address, count);
    if (count > this.maxRequestsPerSecond) {
      this.dropped++;
      return;
    }
    this.requests++;
    const res = buildBindingResponse(msg.subarray(8, 20), rinfo.address, rinfo.port, rinfo.family);
    this.socket.send(res, rinfo.port, rinfo.address);
  }

  getStats() {
    return { running: !!this.socket, port: this.port, requests: this.requests, dropped: this.dropped };
  }

  stop() {
    if (this.cleanup) clearInterval(this.cleanup);
    this.cleanup = null;
    if (this.socket) {
      try { this.socket.close(); } catch (_) { /* already closed */ }
      this.socket = null;
    }
  }
}

module.exports = { StunServer, buildBindingResponse };
