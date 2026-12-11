'use strict';

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');

const DEFAULT_MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt'
];

const MAX_PACKET_BYTES = 64 * 1024;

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

function buildConnectPacket(clientId, keepAliveSec = 45) {
  const protoName = encodeUtf8('MQTT');
  const vh = Buffer.alloc(6);
  vh[0] = 0x04; // MQTT 3.1.1
  vh[1] = 0x02; // Clean session
  vh.writeUInt16BE(keepAliveSec, 2);
  const variableHeader = Buffer.concat([protoName, vh.subarray(0, 4)]);
  const payload = encodeUtf8(clientId);
  const body = Buffer.concat([variableHeader, payload]);
  return Buffer.concat([Buffer.from([0x10]), encodeVarLen(body.length), body]);
}

function buildSubscribePacket(packetId, topics) {
  const idBuf = Buffer.alloc(2);
  idBuf.writeUInt16BE(packetId & 0xffff, 0);
  const items = topics.map(t => Buffer.concat([encodeUtf8(t), Buffer.from([0x00])])); // QoS 0
  const body = Buffer.concat([idBuf, ...items]);
  return Buffer.concat([Buffer.from([0x82]), encodeVarLen(body.length), body]);
}

function buildUnsubscribePacket(packetId, topics) {
  const idBuf = Buffer.alloc(2);
  idBuf.writeUInt16BE(packetId & 0xffff, 0);
  const items = topics.map(t => encodeUtf8(t));
  const body = Buffer.concat([idBuf, ...items]);
  return Buffer.concat([Buffer.from([0xa2]), encodeVarLen(body.length), body]);
}

function buildPublishPacket(topic, messageStr) {
  const t = encodeUtf8(topic);
  const m = Buffer.from(String(messageStr), 'utf8');
  const body = Buffer.concat([t, m]);
  return Buffer.concat([Buffer.from([0x30]), encodeVarLen(body.length), body]);
}

const PINGREQ_PACKET = Buffer.from([0xc0, 0x00]);

function parseMqttPackets(buffer) {
  const packets = [];
  let offset = 0;
  while (offset < buffer.length) {
    if (offset + 2 > buffer.length) break;
    const header = buffer[offset];
    const type = header >> 4;
    const flags = header & 0x0f;
    const rem = decodeVarLen(buffer, offset + 1);
    if (!rem) break;
    const packetEnd = rem.nextOffset + rem.value;
    if (packetEnd > buffer.length) break;
    const body = buffer.subarray(rem.nextOffset, packetEnd);
    offset = packetEnd;

    if (type === 2 && body.length >= 2) {
      packets.push({ type: 'connack', returnCode: body[1] });
    } else if (type === 3 && body.length >= 2) {
      const topicLen = body.readUInt16BE(0);
      let pos = 2 + topicLen;
      if (pos <= body.length) {
        const topic = body.subarray(2, pos).toString('utf8');
        const qos = (flags >> 1) & 0x03;
        if (qos > 0) pos += 2; // packet identifier
        const payload = body.subarray(pos).toString('utf8');
        packets.push({ type: 'publish', topic, payload });
      }
    } else if (type === 9) {
      packets.push({ type: 'suback' });
    } else if (type === 13) {
      packets.push({ type: 'pingresp' });
    }
  }
  return { packets, remaining: buffer.subarray(offset) };
}

const shortHash = (ns, topic) =>
  crypto.createHash('sha256').update(`${ns}:${topic}`).digest('hex').slice(0, 24);

/**
 * Zero-port-forwarding decentralized signaling & discovery mesh over public
 * MQTT-over-WebSocket brokers. Lets providers and browser viewers behind NAT
 * or CGNAT discover titles, exchange Trickle-ICE WebRTC offers/answers/candidates,
 * and gossip volunteer STUN/TURN/gateway nodes without any central DBlockbuster server.
 */
class MqttRendezvous extends EventEmitter {
  constructor(relay, options = {}) {
    super();
    this.relay = relay;
    this.brokers = options.brokers || DEFAULT_MQTT_BROKERS;
    this.namespace = options.namespace || 'dblockbuster:v1';
    this.nsPrefix = `dbb/${shortHash('ns', this.namespace).slice(0, 12)}`;
    this.peerId = options.peerId || crypto.randomBytes(10).toString('hex');
    this.meta = options.meta || {};
    this.moderation = options.moderation || null;
    this.nodeSource = options.nodeSource || null;
    this.sockets = new Map(); // url -> { ws, ready, buf, pingTimer }
    this.topics = new Map();  // mqttTopic -> logicalTopic
    this.running = false;
    this.packetId = 1;
    this.timers = new Set();
    this.seenMsgIds = new Set();
  }

  inboxTopic(targetPeerId = this.peerId) {
    return `${this.nsPrefix}/inbox/${targetPeerId}`;
  }

  seekTopic(logicalTopic) {
    return `${this.nsPrefix}/seek/${shortHash(this.namespace, logicalTopic)}`;
  }

  setTopics(logicalTopics = []) {
    const next = new Map();
    for (const t of [...new Set(logicalTopics)].slice(0, 250)) {
      next.set(this.seekTopic(t), t);
    }
    const removed = [...this.topics.keys()].filter(k => !next.has(k));
    const added = [...next.keys()].filter(k => !this.topics.has(k));
    this.topics = next;

    if (!this.running) return;
    for (const conn of this.sockets.values()) {
      if (!conn.ready || conn.ws.readyState !== WebSocket.OPEN) continue;
      if (removed.length) conn.ws.send(buildUnsubscribePacket(this._nextId(), removed));
      if (added.length) this._subscribeBatched(conn.ws, added);
    }
  }

  _nextId() {
    this.packetId = (this.packetId % 65000) + 1;
    return this.packetId;
  }

  _subscribeBatched(ws, topicList) {
    for (let i = 0; i < topicList.length; i += 25) {
      const slice = topicList.slice(i, i + 25);
      if (slice.length && ws.readyState === WebSocket.OPEN) {
        ws.send(buildSubscribePacket(this._nextId(), slice));
      }
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    for (const url of this.brokers) this._connectBroker(url);
  }

  stop() {
    this.running = false;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const conn of this.sockets.values()) {
      clearInterval(conn.pingTimer);
      try { conn.ws.terminate(); } catch (_) {}
    }
    this.sockets.clear();
  }

  connected() {
    let count = 0;
    for (const conn of this.sockets.values()) {
      if (conn.ready && conn.ws.readyState === WebSocket.OPEN) count++;
    }
    return count;
  }

  _later(fn, ms) {
    const timer = setTimeout(() => { this.timers.delete(timer); fn(); }, ms);
    if (timer.unref) timer.unref();
    this.timers.add(timer);
  }

  _connectBroker(url) {
    if (!this.running) return;
    let ws;
    try {
      ws = new WebSocket(url, ['mqtt'], { maxPayload: MAX_PACKET_BYTES * 2, handshakeTimeout: 8000 });
    } catch (err) {
      this.emit('broker-error', { url, error: err.message });
      return;
    }

    const conn = { ws, ready: false, buf: Buffer.alloc(0), pingTimer: null };
    this.sockets.set(url, conn);

    ws.on('open', () => {
      const clientId = `dbb-${this.peerId.slice(0, 12)}-${crypto.randomBytes(3).toString('hex')}`;
      ws.send(buildConnectPacket(clientId, 45));
    });

    ws.on('message', data => {
      const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (conn.buf.length + chunk.length > MAX_PACKET_BYTES * 4) {
        conn.buf = Buffer.alloc(0);
        return;
      }
      conn.buf = Buffer.concat([conn.buf, chunk]);
      const parsed = parseMqttPackets(conn.buf);
      conn.buf = parsed.remaining;
      for (const pkt of parsed.packets) {
        this._handlePacket(url, conn, pkt);
      }
    });

    ws.on('error', err => this.emit('broker-error', { url, error: err.message }));

    ws.on('close', () => {
      clearInterval(conn.pingTimer);
      this.sockets.delete(url);
      if (this.running) this._later(() => this._connectBroker(url), 20000);
    });
  }

  _handlePacket(url, conn, pkt) {
    if (pkt.type === 'connack') {
      if (pkt.returnCode !== 0) {
        conn.ws.close();
        return;
      }
      conn.ready = true;
      const subs = [this.inboxTopic(), ...this.topics.keys()];
      this._subscribeBatched(conn.ws, subs);
      conn.pingTimer = setInterval(() => {
        if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(PINGREQ_PACKET);
      }, 30000);
      if (conn.pingTimer.unref) conn.pingTimer.unref();
      this.emit('broker-open', { url });
      return;
    }

    if (pkt.type === 'publish') {
      this._onPublish(pkt.topic, pkt.payload);
    }
  }

  publish(topic, obj) {
    const payload = JSON.stringify({
      ...obj,
      _mid: obj._mid || crypto.randomBytes(8).toString('hex')
    });
    if (Buffer.byteLength(payload) > MAX_PACKET_BYTES) return 0;
    const packet = buildPublishPacket(topic, payload);
    let sent = 0;
    for (const conn of this.sockets.values()) {
      if (conn.ready && conn.ws.readyState === WebSocket.OPEN) {
        conn.ws.send(packet);
        sent++;
      }
    }
    return sent;
  }

  /** Broadcasts a discovery probe for volunteer infrastructure nodes across public MQTT brokers. */
  seekNodes() {
    return this.publish(this.seekTopic('nodes'), {
      type: 'seek-nodes',
      from: this.peerId
    });
  }

  async _onPublish(mqttTopic, rawPayload) {
    let msg;
    try { msg = JSON.parse(rawPayload); } catch (_) { return; }
    if (!msg || typeof msg !== 'object' || msg.from === this.peerId) return;
    if (typeof msg.from !== 'string' || !/^[\w.:-]{1,64}$/.test(msg.from)) return;
    if (this.moderation && this.moderation.isPeerBanned(msg.from)) return;

    // Deduplicate identical messages arriving over multiple redundant public brokers
    if (typeof msg._mid === 'string') {
      if (this.seenMsgIds.has(msg._mid)) return;
      if (this.seenMsgIds.size > 2000) this.seenMsgIds.clear();
      this.seenMsgIds.add(msg._mid);
    }

    // 1. Discovery probes on seek topics
    if (this.topics.has(mqttTopic)) {
      const logicalTopic = this.topics.get(mqttTopic);
      if (msg.type === 'WhereAreYou' || msg.type === 'seek') {
        this.publish(this.inboxTopic(msg.from), {
          type: 'here',
          from: this.peerId,
          topic: logicalTopic,
          meta: this.meta,
          nodes: this.nodeSource ? this.nodeSource().slice(0, 10) : []
        });
      } else if (msg.type === 'seek-nodes' && logicalTopic === 'nodes' && this.nodeSource) {
        this.publish(this.inboxTopic(msg.from), {
          type: 'nodes',
          from: this.peerId,
          nodes: this.nodeSource().slice(0, 20)
        });
      }
      return;
    }

    // 2. Direct messages on our inbox topic (WebRTC Trickle-ICE signaling & node gossip)
    if (mqttTopic === this.inboxTopic()) {
      if (msg.type === 'nodes' && Array.isArray(msg.nodes)) {
        this.emit('nodes-received', { from: msg.from, nodes: msg.nodes });
        return;
      }

      if (msg.type === 'signal' && msg.payload && this.relay) {
        const remotePeerId = `mq-${msg.from}`;
        const p = msg.payload;
        const reply = payload => this.publish(this.inboxTopic(msg.from), {
          type: 'signal',
          from: this.peerId,
          payload
        });

        try {
          if (p.type === 'offer') {
            const answer = await this.relay.handleOffer(remotePeerId, p);
            reply({ type: 'answer', sdp: answer.sdp });
            for (const c of answer.candidates || []) {
              reply({ type: 'candidate', candidate: c.candidate, sdpMid: c.sdpMid });
            }
            const onCand = ({ peerId, candidate }) => {
              if (peerId === remotePeerId) {
                reply({ type: 'candidate', candidate: candidate.candidate, sdpMid: candidate.sdpMid });
              }
            };
            this.relay.on('local-candidate', onCand);
            this.relay.once('connection-closed', ({ peerId }) => {
              if (peerId === remotePeerId) this.relay.removeListener('local-candidate', onCand);
            });
            this.emit('answered', { peer: remotePeerId });
          } else if (p.type === 'candidate') {
            await this.relay.handleIceCandidate(remotePeerId, {
              candidate: p.candidate,
              sdpMid: p.sdpMid
            });
          }
        } catch (err) {
          reply({ type: 'error', error: err.message });
        }
      }
    }
  }
}

module.exports = {
  MqttRendezvous,
  DEFAULT_MQTT_BROKERS,
  buildConnectPacket,
  buildSubscribePacket,
  buildPublishPacket,
  parseMqttPackets,
  encodeVarLen,
  decodeVarLen
};
