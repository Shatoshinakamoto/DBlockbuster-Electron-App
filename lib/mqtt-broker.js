/**
 * Minimal MQTT 3.1.1-over-WebSocket broker for the DBlockbuster mesh.
 *
 * Advanced users can volunteer a WebSocket MQTT broker so providers/viewers
 * can use this machine as mesh infrastructure (discovery + WebRTC signaling over
 * MQTT topics). This is deliberately small and bounded:
 *  - MQTT 3.1.1 over WebSocket: CONNECT/CONNACK, SUBSCRIBE/SUBACK,
 *    UNSUBSCRIBE/UNSUBACK, PUBLISH QoS 0 (and PUBACK for QoS 1 publishes),
 *    PINGREQ/PINGRESP, DISCONNECT.
 *  - No auth, no persistence, no retained messages, no shared sessions.
 *    Same trust model as public brokers used by the mesh; payloads are
 *    application-level signaling messages, not trusted commands.
 *
 * SECURITY:
 * - Opt-in role only (wired disabled by default in NodeRoles). (CWE-284)
 * - Binds only to configured host/port. (CWE-1327)
 * - Validates packet sizes/types/lengths; caps connections, subscriptions,
 *   topic/payload sizes, and per-connection message rate. (CWE-20, CWE-400)
 * - Never logs message payloads or credentials. (CWE-532)
 * - Metadata/signaling only; no file/media payload relay.
 * - No new dependencies; uses existing `ws`.
 */
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');

const MAX_PACKET_BYTES = 64 * 1024;
const MAX_TOPIC_BYTES = 1024;
const DEFAULT_MAX_CONNECTIONS = 100;
const RATE_BURST = 100;

function encodeVarLen(len) {
  const bytes = [];
  do {
    let digit = len % 128;
    len = Math.floor(len / 128);
    if (len > 0) digit |= 0x80;
    bytes.push(digit);
  } while (len > 0);
  return Buffer.from(bytes);
}

function decodeVarLen(buf, offset) {
  let multiplier = 1;
  let value = 0;
  let idx = offset;
  while (idx < buf.length) {
    const encodedByte = buf[idx++];
    value += (encodedByte & 127) * multiplier;
    if ((encodedByte & 128) === 0) return { value, nextOffset: idx };
    multiplier *= 128;
    if (multiplier > 128 * 128 * 128) return null;
  }
  return null;
}

function encodeUtf8(str) {
  const b = Buffer.from(String(str), 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(b.length, 0);
  return Buffer.concat([len, b]);
}

function readUtf8(buf, offset) {
  if (offset + 2 > buf.length) return null;
  const len = buf.readUInt16BE(offset);
  const end = offset + 2 + len;
  if (end > buf.length) return null;
  return { value: buf.subarray(offset + 2, end).toString('utf8'), nextOffset: end };
}

function packet(typeFlags, body) {
  return Buffer.concat([Buffer.from([typeFlags]), encodeVarLen(body.length), body]);
}

function buildConnack() {
  // session present = 0, return code = 0 (accepted)
  return packet(0x20, Buffer.from([0x00, 0x00]));
}

function buildSuback(packetId, granted) {
  const id = Buffer.alloc(2);
  id.writeUInt16BE(packetId & 0xffff, 0);
  return packet(0x90, Buffer.concat([id, Buffer.from(granted)]));
}

function buildUnsuback(packetId) {
  const id = Buffer.alloc(2);
  id.writeUInt16BE(packetId & 0xffff, 0);
  return packet(0xb0, id);
}

function buildPuback(packetId) {
  const id = Buffer.alloc(2);
  id.writeUInt16BE(packetId & 0xffff, 0);
  return packet(0x40, id);
}

const PINGRESP = Buffer.from([0xd0, 0x00]);

class MqttBroker extends EventEmitter {
  constructor(config = {}) {
    super();
    this.port = config.port === undefined ? 8083 : config.port;
    this.host = config.host || '0.0.0.0';
    // SECURITY: bounded defaults (CWE-400).
    this.maxConnections = Math.max(1, Math.min(1000, Number(config.maxConnections) || DEFAULT_MAX_CONNECTIONS));
    this.maxSubscriptionsPerConnection = Math.max(1, Math.min(500, Number(config.maxSubscriptionsPerConnection) || 250));
    this.maxPacketBytes = Math.max(1024, Math.min(256 * 1024, Number(config.maxPacketBytes) || MAX_PACKET_BYTES));
    this.maxTopicBytes = Math.max(64, Math.min(4096, Number(config.maxTopicBytes) || MAX_TOPIC_BYTES));
    this.wss = null;
    this.connections = new Set();
  }

  start() {
    if (this.wss) return Promise.resolve(this.getStats());
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({ host: this.host, port: this.port, maxPayload: this.maxPacketBytes * 2 });
      this.wss = wss;
      wss.on('error', err => {
        this.emit('error', err);
        if (!wss.address()) reject(err);
      });
      wss.on('connection', (ws, req) => this._onConnection(ws, req));
      wss.on('listening', () => {
        // SECURITY: record actual bound port (supports ephemeral port 0 in tests).
        const addr = wss.address();
        if (addr && typeof addr.port === 'number') this.port = addr.port;
        resolve(this.getStats());
      });
    });
  }

  _onConnection(ws, req) {
    // SECURITY: reject when at capacity (CWE-400).
    if (this.connections.size >= this.maxConnections) {
      try { ws.close(1013, 'Server busy'); } catch (_) {}
      return;
    }
    const conn = {
      ws,
      clientId: `conn-${crypto.randomBytes(6).toString('hex')}`,
      subscriptions: new Set(),
      buffer: Buffer.alloc(0),
      connected: false,
      rate: { tokens: RATE_BURST, last: Date.now() }
    };
    this.connections.add(conn);
    this.emit('connection', { clientId: conn.clientId, remote: req && req.socket ? req.socket.remoteAddress : null });

    ws.on('message', data => {
      // SECURITY: accept binary MQTT frames; enforce size/rate limits.
      const chunk = Buffer.isBuffer(data) ? data : (data instanceof ArrayBuffer ? Buffer.from(data) : Buffer.from(String(data)));
      if (chunk.length > this.maxPacketBytes) { this._drop(conn, 1009, 'Message too large'); return; }
      if (!this._consumeRate(conn)) { this._drop(conn, 1008, 'Rate limited'); return; }
      if (conn.buffer.length + chunk.length > this.maxPacketBytes * 4) { this._drop(conn, 1009, 'Buffer overflow'); return; }
      conn.buffer = Buffer.concat([conn.buffer, chunk]);
      this._drain(conn);
    });
    ws.on('error', () => this._cleanup(conn));
    ws.on('close', () => this._cleanup(conn));
  }

  _consumeRate(conn) {
    const now = Date.now();
    if (now - conn.rate.last >= 1000) { conn.rate.tokens = RATE_BURST; conn.rate.last = now; }
    if (conn.rate.tokens <= 0) return false;
    conn.rate.tokens--;
    return true;
  }

  _drain(conn) {
    let offset = 0;
    while (offset < conn.buffer.length) {
      if (offset + 2 > conn.buffer.length) break;
      const first = conn.buffer[offset];
      const rem = decodeVarLen(conn.buffer, offset + 1);
      if (!rem) break;
      const end = rem.nextOffset + rem.value;
      if (rem.value > this.maxPacketBytes) { this._drop(conn, 1009, 'Packet too large'); return; }
      if (end > conn.buffer.length) break; // incomplete
      const body = conn.buffer.subarray(rem.nextOffset, end);
      offset = end;
      this._handlePacket(conn, first, body);
      if (!this.connections.has(conn)) return;
    }
    conn.buffer = offset === 0 ? conn.buffer : (offset >= conn.buffer.length ? Buffer.alloc(0) : conn.buffer.subarray(offset));
  }

  _handlePacket(conn, first, body) {
    const type = first >> 4;
    const flags = first & 0x0f;
    switch (type) {
      case 1: this._handleConnect(conn, body); break; // CONNECT
      case 3: this._handlePublish(conn, flags, body); break; // PUBLISH
      case 8: this._handleSubscribe(conn, body); break; // SUBSCRIBE
      case 10: this._handleUnsubscribe(conn, body); break; // UNSUBSCRIBE
      case 12: this._send(conn, PINGRESP); break; // PINGREQ
      case 14: this._drop(conn, 1000, 'Disconnect'); break; // DISCONNECT
      default:
        // SECURITY: ignore unknown/unsupported packet types (no crash). (CWE-20)
        break;
    }
  }

  _handleConnect(conn, body) {
    // SECURITY: accept CONNECT once; do not process credentials.
    if (conn.connected) { this._drop(conn, 1008, 'Duplicate CONNECT'); return; }
    const clientId = this._extractClientId(body);
    if (clientId) conn.clientId = clientId;
    conn.connected = true;
    this._send(conn, buildConnack());
  }

  _extractClientId(body) {
    if (body.length < 10) return null;
    let offset = 0;
    const proto = readUtf8(body, offset);
    if (!proto) return null;
    offset = proto.nextOffset;
    if (offset + 4 > body.length) return null;
    // level(1), connect flags(1), keepalive(2)
    offset += 4;
    const cid = readUtf8(body, offset);
    if (!cid || !cid.value) return `mqtt-${crypto.randomBytes(4).toString('hex')}`;
    // SECURITY: bound/allow-list client id chars.
    return /^[A-Za-z0-9._:-]{1,128}$/.test(cid.value) ? cid.value : `mqtt-${crypto.randomBytes(4).toString('hex')}`;
  }

  _handleSubscribe(conn, body) {
    if (!conn.connected) { this._drop(conn, 1008, 'Not connected'); return; }
    if (body.length < 2) return;
    const packetId = body.readUInt16BE(0);
    let offset = 2;
    const granted = [];
    while (offset < body.length) {
      const topic = readUtf8(body, offset);
      if (!topic) break;
      offset = topic.nextOffset;
      if (offset >= body.length) break;
      const qos = body[offset++] & 0x03;
      // SECURITY: bound topic length/count.
      if (topic.value.length === 0 || Buffer.byteLength(topic.value, 'utf8') > this.maxTopicBytes) {
        granted.push(0x80); // failure
        continue;
      }
      if (conn.subscriptions.size >= this.maxSubscriptionsPerConnection && !conn.subscriptions.has(topic.value)) {
        granted.push(0x80);
        continue;
      }
      conn.subscriptions.add(topic.value);
      granted.push(Math.min(qos, 0)); // grant QoS 0 only
    }
    this._send(conn, buildSuback(packetId, granted.length ? granted : [0x00]));
  }

  _handleUnsubscribe(conn, body) {
    if (!conn.connected) { this._drop(conn, 1008, 'Not connected'); return; }
    if (body.length < 2) return;
    const packetId = body.readUInt16BE(0);
    let offset = 2;
    while (offset < body.length) {
      const topic = readUtf8(body, offset);
      if (!topic) break;
      offset = topic.nextOffset;
      conn.subscriptions.delete(topic.value);
    }
    this._send(conn, buildUnsuback(packetId));
  }

  _handlePublish(conn, flags, body) {
    if (!conn.connected) { this._drop(conn, 1008, 'Not connected'); return; }
    const topic = readUtf8(body, 0);
    if (!topic) return;
    let offset = topic.nextOffset;
    const qos = (flags >> 1) & 0x03;
    let packetId = null;
    if (qos > 0) {
      if (offset + 2 > body.length) return;
      packetId = body.readUInt16BE(offset);
      offset += 2;
    }
    if (Buffer.byteLength(topic.value, 'utf8') > this.maxTopicBytes) return;
    const payload = body.subarray(offset);
    if (payload.length > this.maxPacketBytes) return;

    // SECURITY: fan out only to connections subscribed to the exact topic.
    // QoS 0 delivery to subscribers (no retained messages).
    const out = packet(0x30, Buffer.concat([encodeUtf8(topic.value), payload]));
    for (const other of this.connections) {
      if (other === conn) continue;
      if (!other.connected || other.ws.readyState !== 1) continue;
      if (!other.subscriptions.has(topic.value)) continue;
      try { other.ws.send(out); } catch (_) {}
    }
    if (qos === 1 && packetId !== null) this._send(conn, buildPuback(packetId));
    // QoS 2 not supported; client should not request (we granted QoS 0).
  }

  _send(conn, buf) {
    if (conn.ws.readyState !== 1) return;
    try { conn.ws.send(buf); } catch (_) {}
  }

  _drop(conn, code, reason) {
    try { conn.ws.close(code, reason); } catch (_) {}
    this._cleanup(conn);
  }

  _cleanup(conn) {
    if (!this.connections.has(conn)) return;
    this.connections.delete(conn);
    this.emit('disconnection', { clientId: conn.clientId });
  }

  getStats() {
    return {
      running: !!this.wss,
      port: this.port,
      host: this.host,
      connections: this.connections.size,
      maxConnections: this.maxConnections
    };
  }

  stop() {
    if (!this.wss) return Promise.resolve();
    const wss = this.wss;
    this.wss = null;
    for (const conn of [...this.connections]) {
      try { conn.ws.close(1001, 'Server shutdown'); } catch (_) {}
    }
    this.connections.clear();
    return new Promise(resolve => {
      try { wss.close(() => resolve()); } catch (_) { resolve(); }
    });
  }
}

module.exports = { MqttBroker };
