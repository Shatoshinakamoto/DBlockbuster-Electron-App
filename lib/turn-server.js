/**
 * TURN relay (UDP, IPv4) so a provider can carry traffic for peers that cannot
 * reach each other directly. Implements the parts of RFC 8656 that WebRTC
 * uses: Binding, Allocate, Refresh, CreatePermission, ChannelBind, Send/Data
 * indications and ChannelData, with long-term credentials.
 *
 * A publicly listed relay can be used by anyone, so it is limited by design:
 * authentication is required, private and local addresses cannot be reached
 * through it, and allocations and bandwidth are capped.
 */
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const net = require('node:net');
const { EventEmitter } = require('node:events');

const COOKIE = 0x2112a442;
const METHOD = { BINDING: 0x001, ALLOCATE: 0x003, REFRESH: 0x004, SEND: 0x006, DATA: 0x007, CREATE_PERMISSION: 0x008, CHANNEL_BIND: 0x009 };
const CLASS = { REQUEST: 0x000, INDICATION: 0x010, SUCCESS: 0x100, ERROR: 0x110 };
const ATTR = {
  USERNAME: 0x0006, MESSAGE_INTEGRITY: 0x0008, ERROR_CODE: 0x0009, CHANNEL_NUMBER: 0x000c, LIFETIME: 0x000d,
  XOR_PEER_ADDRESS: 0x0012, DATA: 0x0013, REALM: 0x0014, NONCE: 0x0015, XOR_RELAYED_ADDRESS: 0x0016,
  REQUESTED_TRANSPORT: 0x0019, XOR_MAPPED_ADDRESS: 0x0020
};
const PERMISSION_MS = 5 * 60 * 1000;
const CHANNEL_MS = 10 * 60 * 1000;
const DEFAULT_LIFETIME = 600;
const MAX_LIFETIME = 3600;

function parseMessage(buf) {
  if (buf.length < 20 || buf.readUInt32BE(4) !== COOKIE) return null;
  const type = buf.readUInt16BE(0);
  const length = buf.readUInt16BE(2);
  if (type & 0xc000 || length % 4 || 20 + length > buf.length) return null;
  const msg = {
    method: (type & 0x000f) | ((type & 0x00e0) >> 1) | ((type & 0x3e00) >> 2),
    cls: type & 0x0110,
    txId: buf.subarray(8, 20),
    attrs: new Map(),
    peers: [],
    integrityOffset: -1,
    raw: buf
  };
  let off = 20;
  while (off + 4 <= 20 + length) {
    const attr = buf.readUInt16BE(off);
    const len = buf.readUInt16BE(off + 2);
    if (off + 4 + len > 20 + length) return null;
    const value = buf.subarray(off + 4, off + 4 + len);
    if (attr === ATTR.XOR_PEER_ADDRESS) msg.peers.push(value);
    if (!msg.attrs.has(attr)) msg.attrs.set(attr, value);
    if (attr === ATTR.MESSAGE_INTEGRITY) { msg.integrityOffset = off; break; }
    off += 4 + len + ((4 - (len % 4)) % 4);
  }
  return msg;
}

function buildMessage(method, cls, txId, attrs, key) {
  const type = (method & 0x000f) | ((method & 0x0070) << 1) | ((method & 0x0f80) << 2) | cls;
  const parts = [];
  for (const [attr, value] of attrs) {
    const head = Buffer.alloc(4);
    head.writeUInt16BE(attr, 0);
    head.writeUInt16BE(value.length, 2);
    parts.push(head, value, Buffer.alloc((4 - (value.length % 4)) % 4));
  }
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(20);
  header.writeUInt16BE(type, 0);
  header.writeUInt16BE(body.length + (key ? 24 : 0), 2);
  header.writeUInt32BE(COOKIE, 4);
  txId.copy(header, 8);
  const message = Buffer.concat([header, body]);
  if (!key) return message;
  const mi = Buffer.alloc(4);
  mi.writeUInt16BE(ATTR.MESSAGE_INTEGRITY, 0);
  mi.writeUInt16BE(20, 2);
  return Buffer.concat([message, mi, crypto.createHmac('sha1', key).update(message).digest()]);
}

function checkIntegrity(msg, key) {
  if (msg.integrityOffset < 0) return false;
  const signed = Buffer.from(msg.raw.subarray(0, msg.integrityOffset));
  signed.writeUInt16BE(msg.integrityOffset - 20 + 24, 2);
  const expected = crypto.createHmac('sha1', key).update(signed).digest();
  const actual = msg.attrs.get(ATTR.MESSAGE_INTEGRITY);
  return actual.length === 20 && crypto.timingSafeEqual(expected, actual);
}

function xorAddress(address, port) {
  const out = Buffer.alloc(8);
  out.writeUInt8(0x01, 1);
  out.writeUInt16BE(port ^ (COOKIE >>> 16), 2);
  const ip = address.split('.').reduce((n, o) => (n * 256) + Number(o), 0);
  out.writeUInt32BE((ip ^ COOKIE) >>> 0, 4);
  return out;
}

function readXorAddress(value) {
  if (!value || value.length !== 8 || value[1] !== 0x01) return null;
  const port = value.readUInt16BE(2) ^ (COOKIE >>> 16);
  const ip = (value.readUInt32BE(4) ^ COOKIE) >>> 0;
  return { address: [ip >>> 24, (ip >>> 16) & 255, (ip >>> 8) & 255, ip & 255].join('.'), port };
}

const blocked = new net.BlockList();
for (const [subnet, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]
]) blocked.addSubnet(subnet, bits, 'ipv4');

const isPrivateAddress = address => !net.isIPv4(address) || blocked.check(address, 'ipv4');

const uint32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0, 0); return b; };

class TurnServer extends EventEmitter {
  constructor(config = {}) {
    super();
    this.port = config.port === undefined ? 3479 : config.port;
    this.host = config.host || '0.0.0.0';
    this.externalAddress = config.externalAddress || '';
    this.username = config.username;
    this.password = config.password;
    if (!this.username || !this.password) throw new Error('TURN needs a username and password');
    this.realm = config.realm || 'dblockbuster';
    this.allowPrivatePeers = !!config.allowPrivatePeers;
    this.maxAllocations = config.maxAllocations || 20;
    this.maxAllocationsPerIp = config.maxAllocationsPerIp || 8;
    this.maxBytesPerSecond = config.maxBytesPerSecond || 4 * 1024 * 1024;
    this.minPort = config.minPort || 49160;
    this.maxPort = config.maxPort || 49200;
    this.key = crypto.createHash('md5').update(`${this.username}:${this.realm}:${this.password}`).digest();
    this.nonceSecret = crypto.randomBytes(16);
    this.allocations = new Map();
    this.rate = new Map();
    this.socket = null;
    this.relayAddress = '';
    this.relayedBytes = 0;
    this.droppedBytes = 0;
  }

  async start() {
    const advertised = this.externalAddress || (this.host === '0.0.0.0' ? '' : this.host);
    if (!advertised) throw new Error('TURN needs your public address (Settings > Network)');
    this.relayAddress = net.isIPv4(advertised) ? advertised : (await dns.lookup(advertised, { family: 4 })).address;
    await new Promise((resolve, reject) => {
      const socket = dgram.createSocket('udp4');
      socket.once('error', reject);
      socket.bind(this.port, this.host, () => {
        socket.removeListener('error', reject);
        socket.on('error', err => this.emit('error', err));
        socket.on('message', (msg, rinfo) => {
          try { this._onPacket(msg, rinfo); } catch (err) { this.emit('packet-error', err); }
        });
        this.socket = socket;
        this.port = socket.address().port;
        resolve();
      });
    });
    this.sweeper = setInterval(() => this._sweep(), 10000);
    if (this.sweeper.unref) this.sweeper.unref();
    return this.port;
  }

  stop() {
    clearInterval(this.sweeper);
    for (const id of [...this.allocations.keys()]) this._release(id);
    if (this.socket) this.socket.close();
    this.socket = null;
  }

  getStats() {
    return {
      running: !!this.socket, supported: true, port: this.port, allocations: this.allocations.size,
      relayedBytes: this.relayedBytes, droppedBytes: this.droppedBytes
    };
  }

  _send(buf, to) {
    if (this.socket) this.socket.send(buf, to.port, to.address);
  }

  _onPacket(packet, rinfo) {
    const id = `${rinfo.address}:${rinfo.port}`;
    if (packet.length >= 4 && (packet[0] & 0xc0) === 0x40) return this._onChannelData(packet, id);
    const msg = parseMessage(packet);
    if (!msg) return;
    if (msg.cls === CLASS.INDICATION) {
      if (msg.method === METHOD.SEND) this._onSendIndication(msg, id);
      return;
    }
    if (msg.cls !== CLASS.REQUEST) return;

    if (msg.method === METHOD.BINDING) {
      if (!this._allowRequest(rinfo.address)) return;
      return this._send(buildMessage(msg.method, CLASS.SUCCESS, msg.txId, [[ATTR.XOR_MAPPED_ADDRESS, xorAddress(rinfo.address, rinfo.port)]]), rinfo);
    }
    if (!this._authenticate(msg, rinfo)) return;

    const allocation = this.allocations.get(id);
    if (msg.method === METHOD.ALLOCATE) return this._allocate(msg, rinfo, id, allocation);
    if (!allocation) return this._error(msg, rinfo, 437, 'Allocation Mismatch', this.key);
    if (msg.method === METHOD.REFRESH) return this._refresh(msg, rinfo, id, allocation);
    if (msg.method === METHOD.CREATE_PERMISSION) return this._createPermission(msg, rinfo, allocation);
    if (msg.method === METHOD.CHANNEL_BIND) return this._channelBind(msg, rinfo, allocation);
    this._error(msg, rinfo, 400, 'Bad Request', this.key);
  }

  /** Limits unauthenticated replies per source so the server is no use for amplification. */
  _allowRequest(address) {
    const now = Date.now();
    let slot = this.rate.get(address);
    if (!slot || now - slot.start > 1000) {
      if (this.rate.size > 5000) this.rate.clear();
      this.rate.set(address, (slot = { start: now, count: 0 }));
    }
    return ++slot.count <= 30;
  }

  _nonce(time = Date.now()) {
    const stamp = Math.floor(time / 1000).toString(16);
    return `${stamp}.${crypto.createHmac('sha1', this.nonceSecret).update(stamp).digest('hex').slice(0, 20)}`;
  }

  _nonceValid(nonce) {
    const issued = parseInt(nonce.split('.')[0], 16) * 1000;
    return Date.now() - issued < 3600 * 1000 && nonce === this._nonce(issued);
  }

  _error(msg, rinfo, code, reason, key) {
    const value = Buffer.concat([Buffer.from([0, 0, Math.floor(code / 100), code % 100]), Buffer.from(reason)]);
    const attrs = [[ATTR.ERROR_CODE, value]];
    if (code === 401 || code === 438) {
      attrs.push([ATTR.REALM, Buffer.from(this.realm)], [ATTR.NONCE, Buffer.from(this._nonce())]);
    }
    this._send(buildMessage(msg.method, CLASS.ERROR, msg.txId, attrs, key), rinfo);
  }

  _reply(msg, rinfo, attrs) {
    this._send(buildMessage(msg.method, CLASS.SUCCESS, msg.txId, attrs, this.key), rinfo);
  }

  _authenticate(msg, rinfo) {
    const username = msg.attrs.get(ATTR.USERNAME);
    const nonce = msg.attrs.get(ATTR.NONCE);
    if (msg.integrityOffset < 0 || !username || !nonce) {
      if (this._allowRequest(rinfo.address)) this._error(msg, rinfo, 401, 'Unauthorized');
      return false;
    }
    if (!this._nonceValid(nonce.toString())) {
      if (this._allowRequest(rinfo.address)) this._error(msg, rinfo, 438, 'Stale Nonce');
      return false;
    }
    if (username.toString() !== this.username || !checkIntegrity(msg, this.key)) {
      if (this._allowRequest(rinfo.address)) this._error(msg, rinfo, 401, 'Unauthorized');
      return false;
    }
    return true;
  }

  _lifetime(msg) {
    const value = msg.attrs.get(ATTR.LIFETIME);
    if (!value || value.length !== 4) return DEFAULT_LIFETIME;
    const asked = value.readUInt32BE(0);
    return asked === 0 ? 0 : Math.min(Math.max(asked, 60), MAX_LIFETIME);
  }

  _allocationReply(msg, rinfo, allocation) {
    this._reply(msg, rinfo, [
      [ATTR.XOR_RELAYED_ADDRESS, xorAddress(this.relayAddress, allocation.port)],
      [ATTR.LIFETIME, uint32(Math.round((allocation.expires - Date.now()) / 1000))],
      [ATTR.XOR_MAPPED_ADDRESS, xorAddress(rinfo.address, rinfo.port)]
    ]);
  }

  _allocate(msg, rinfo, id, existing) {
    if (existing) {
      // A retransmitted request gets the same answer; a new one is a mismatch.
      if (existing.txId.equals(msg.txId)) {
        if (existing.port) this._allocationReply(msg, rinfo, existing);
        return;
      }
      return this._error(msg, rinfo, 437, 'Allocation Mismatch', this.key);
    }
    const transport = msg.attrs.get(ATTR.REQUESTED_TRANSPORT);
    if (!transport || transport[0] !== 17) return this._error(msg, rinfo, 442, 'Unsupported Transport Protocol', this.key);
    const fromSameIp = [...this.allocations.values()].filter(a => a.client.address === rinfo.address).length;
    if (this.allocations.size >= this.maxAllocations || fromSameIp >= this.maxAllocationsPerIp) {
      return this._error(msg, rinfo, 486, 'Allocation Quota Reached', this.key);
    }
    const allocation = {
      client: { address: rinfo.address, port: rinfo.port },
      txId: Buffer.from(msg.txId),
      permissions: new Map(),
      channels: new Map(),
      peerChannels: new Map(),
      expires: Date.now() + (this._lifetime(msg) || DEFAULT_LIFETIME) * 1000,
      tokens: this.maxBytesPerSecond,
      refilled: Date.now(),
      port: 0,
      socket: null
    };
    this.allocations.set(id, allocation);
    this._bindRelay(allocation, 0, err => {
      if (err) {
        this.allocations.delete(id);
        return this._error(msg, rinfo, 508, 'Insufficient Capacity', this.key);
      }
      if (this.allocations.get(id) !== allocation) return allocation.socket.close();
      allocation.socket.on('message', (data, peer) => this._onPeerData(allocation, data, peer));
      this._allocationReply(msg, rinfo, allocation);
    });
  }

  _bindRelay(allocation, attempt, done) {
    const span = this.maxPort - this.minPort + 1;
    if (attempt >= Math.min(span, 50)) return done(new Error('no free relay port'));
    const port = this.minPort + crypto.randomInt(span);
    const socket = dgram.createSocket('udp4');
    socket.once('error', () => { socket.close(); this._bindRelay(allocation, attempt + 1, done); });
    socket.bind(port, this.host, () => {
      socket.removeAllListeners('error');
      socket.on('error', err => this.emit('packet-error', err));
      allocation.socket = socket;
      allocation.port = port;
      done();
    });
  }

  _refresh(msg, rinfo, id, allocation) {
    const lifetime = this._lifetime(msg);
    if (lifetime === 0) this._release(id);
    else allocation.expires = Date.now() + lifetime * 1000;
    this._reply(msg, rinfo, [[ATTR.LIFETIME, uint32(lifetime)]]);
  }

  _peerAllowed(peer) {
    if (!peer || !peer.port) return false;
    // Peers using this same relay reach each other at its own address, on relay ports only.
    if (peer.address === this.relayAddress && peer.port >= this.minPort && peer.port <= this.maxPort) return true;
    if (this.allowPrivatePeers) return true;
    return peer.address !== this.relayAddress && !isPrivateAddress(peer.address);
  }

  _addressAllowed(address) {
    return address === this.relayAddress || this.allowPrivatePeers || !isPrivateAddress(address);
  }

  _createPermission(msg, rinfo, allocation) {
    const peers = msg.peers.map(readXorAddress);
    if (!peers.length || peers.some(p => !p)) return this._error(msg, rinfo, 400, 'Bad Request', this.key);
    if (peers.some(p => !this._addressAllowed(p.address))) return this._error(msg, rinfo, 403, 'Forbidden', this.key);
    if (allocation.permissions.size + peers.length > 64) return this._error(msg, rinfo, 508, 'Insufficient Capacity', this.key);
    for (const p of peers) allocation.permissions.set(p.address, Date.now() + PERMISSION_MS);
    this._reply(msg, rinfo, []);
  }

  _channelBind(msg, rinfo, allocation) {
    const number = msg.attrs.get(ATTR.CHANNEL_NUMBER);
    const peer = readXorAddress(msg.attrs.get(ATTR.XOR_PEER_ADDRESS));
    if (!number || number.length !== 4 || !peer) return this._error(msg, rinfo, 400, 'Bad Request', this.key);
    const channel = number.readUInt16BE(0);
    const key = `${peer.address}:${peer.port}`;
    const bound = allocation.channels.get(channel);
    const peerChannel = allocation.peerChannels.get(key);
    if (channel < 0x4000 || channel > 0x7fff || (bound && bound.key !== key) || (peerChannel && peerChannel !== channel)) {
      return this._error(msg, rinfo, 400, 'Bad Request', this.key);
    }
    if (!this._peerAllowed(peer)) return this._error(msg, rinfo, 403, 'Forbidden', this.key);
    if (!bound && allocation.channels.size >= 64) return this._error(msg, rinfo, 508, 'Insufficient Capacity', this.key);
    allocation.channels.set(channel, { ...peer, key, expires: Date.now() + CHANNEL_MS });
    allocation.peerChannels.set(key, channel);
    allocation.permissions.set(peer.address, Date.now() + PERMISSION_MS);
    this._reply(msg, rinfo, []);
  }

  _spend(allocation, bytes) {
    const now = Date.now();
    allocation.tokens = Math.min(this.maxBytesPerSecond, allocation.tokens + (now - allocation.refilled) / 1000 * this.maxBytesPerSecond);
    allocation.refilled = now;
    if (allocation.tokens < bytes) { this.droppedBytes += bytes; return false; }
    allocation.tokens -= bytes;
    this.relayedBytes += bytes;
    return true;
  }

  _toPeer(allocation, data, peer) {
    const permitted = (allocation.permissions.get(peer.address) || 0) > Date.now();
    if (allocation.socket && permitted && this._peerAllowed(peer) && this._spend(allocation, data.length)) {
      allocation.socket.send(data, peer.port, peer.address);
    }
  }

  _onSendIndication(msg, id) {
    const allocation = this.allocations.get(id);
    const peer = readXorAddress(msg.attrs.get(ATTR.XOR_PEER_ADDRESS));
    const data = msg.attrs.get(ATTR.DATA);
    if (allocation && peer && data) this._toPeer(allocation, data, peer);
  }

  _onChannelData(packet, id) {
    const allocation = this.allocations.get(id);
    if (!allocation) return;
    const peer = allocation.channels.get(packet.readUInt16BE(0));
    const length = packet.readUInt16BE(2);
    if (peer && 4 + length <= packet.length) this._toPeer(allocation, packet.subarray(4, 4 + length), peer);
  }

  _onPeerData(allocation, data, peer) {
    if ((allocation.permissions.get(peer.address) || 0) <= Date.now()) return;
    if (!this._spend(allocation, data.length)) return;
    const channel = allocation.peerChannels.get(`${peer.address}:${peer.port}`);
    if (channel) {
      const head = Buffer.alloc(4);
      head.writeUInt16BE(channel, 0);
      head.writeUInt16BE(data.length, 2);
      return this._send(Buffer.concat([head, data]), allocation.client);
    }
    this._send(buildMessage(METHOD.DATA, CLASS.INDICATION, crypto.randomBytes(12), [
      [ATTR.XOR_PEER_ADDRESS, xorAddress(peer.address, peer.port)],
      [ATTR.DATA, data]
    ]), allocation.client);
  }

  _release(id) {
    const allocation = this.allocations.get(id);
    if (!allocation) return;
    this.allocations.delete(id);
    if (allocation.port) allocation.socket.close();
  }

  _sweep() {
    const now = Date.now();
    for (const [id, a] of this.allocations) {
      if (a.expires <= now) { this._release(id); continue; }
      for (const [address, expires] of a.permissions) if (expires <= now) a.permissions.delete(address);
      for (const [channel, c] of a.channels) {
        if (c.expires <= now) { a.channels.delete(channel); a.peerChannels.delete(c.key); }
      }
    }
  }
}

module.exports = { TurnServer, isPrivateAddress, parseMessage, buildMessage, xorAddress, readXorAddress, METHOD, CLASS, ATTR };
