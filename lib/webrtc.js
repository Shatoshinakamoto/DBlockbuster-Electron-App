const { EventEmitter } = require('node:events');
const { IceServerRegistry, PREBUNDLED_STUN_SERVERS, ICE_MODES } = require('./ice-servers');

const DEFAULT_STUN_SERVERS = PREBUNDLED_STUN_SERVERS;

/**
 * Loads the native WebRTC backend (node-datachannel) if it is installed.
 * It is optional: without it the relay still works as a signaling/ICE-config
 * provider and reports `backend: null` in its stats.
 */
function loadNativeBackend() {
  try {
    const ndc = require('node-datachannel');
    return {
      name: 'node-datachannel',
      createPeer(peerId, rtcConfig, handlers) {
        const iceUrls = (rtcConfig.iceServers || []).flatMap(s => {
          const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
          return urls.map(u => {
            if (s.username && /^turns?:/.test(u)) {
              return u.replace(/^(turns?):/, `$1:${encodeURIComponent(s.username)}:${encodeURIComponent(s.credential || '')}@`);
            }
            return u;
          });
        });
        const pc = new ndc.PeerConnection(peerId, {
          // One shared UDP port, so a single opening in the router serves every peer.
          ...(rtcConfig.udpPort && { enableIceUdpMux: true, portRangeBegin: rtcConfig.udpPort, portRangeEnd: rtcConfig.udpPort }),
          iceServers: iceUrls,
          iceTransportPolicy: rtcConfig.iceTransportPolicy === 'relay' ? 'relay' : 'all'
        });
        pc.onLocalDescription((sdp, type) => handlers.onLocalDescription(sdp, type));
        pc.onLocalCandidate((candidate, mid) => handlers.onLocalCandidate({ candidate, sdpMid: mid }));
        pc.onStateChange(state => handlers.onState(state));
        pc.onGatheringStateChange(state => { if (state === 'complete' && handlers.onGathered) handlers.onGathered(); });
        let own = null; // an unreferenced channel is closed by garbage collection
        pc.onDataChannel(dc => {
          dc.onMessage(msg => handlers.onMessage(dc, msg));
          dc.onClosed(() => handlers.onChannelClosed(dc));
          handlers.onChannel({
            send: m => (typeof m === 'string' ? dc.sendMessage(m) : dc.sendMessageBinary(m)),
            close: () => dc.close(),
            bufferedAmount: () => dc.bufferedAmount()
          });
        });
        return {
          setRemoteDescription: (sdp, type) => pc.setRemoteDescription(sdp, type),
          addRemoteCandidate: (candidate, mid) => pc.addRemoteCandidate(candidate, mid || '0'),
          createDataChannel: label => {
            const dc = (own = pc.createDataChannel(label));
            dc.onMessage(msg => handlers.onMessage(dc, msg));
            dc.onClosed(() => handlers.onChannelClosed(dc));
            dc.onOpen(() => handlers.onChannel({
              send: m => (typeof m === 'string' ? dc.sendMessage(m) : dc.sendMessageBinary(m)),
              close: () => dc.close(),
              bufferedAmount: () => dc.bufferedAmount()
            }));
          },
          localSdp: () => (pc.localDescription() || {}).sdp,
          close: () => { own = null; pc.close(); }
        };
      }
    };
  } catch (_) {
    return null;
  }
}

/**
 * WebRTCRelay: real peer connections (when a backend is available) that serve
 * content over a data channel. Wire protocol on the channel:
 *   viewer -> {"type":"list"}                       provider -> {"type":"list","content":[...]}
 *   viewer -> {"type":"request","requestId","contentKey", "offset"?, "length"?}
 *   provider -> {"type":"meta","requestId","size","offset","length","chunkSize"}  then per chunk:
 *               {"type":"chunk","requestId","chunkIndex","totalChunks","hash","offset","size"} + binary frame
 *   provider -> {"type":"end","requestId"} | {"type":"error","requestId","error"}
 *   viewer -> {"type":"cancel","requestId"}
 */
class WebRTCRelay extends EventEmitter {
  constructor(config = {}) {
    super();
    this.udpPort = config.udp_port || null;
    this.iceRegistry = new IceServerRegistry({
      stun_servers: config.stun_servers,
      turn_servers: config.turn_servers,
      ice_mode: config.ice_mode || ICE_MODES.AUTO,
      ice_check_interval: config.ice_check_interval
    });
    this.stunServers = this.iceRegistry.stunServers;
    this.turnServers = this.iceRegistry.turnServers;
    this.connections = new Map();
    this.dataChannels = new Map();
    this.peers = new Map();
    this.pendingCandidates = new Map();
    this.localDescription = null;
    this.mode = config.ice_mode || ICE_MODES.AUTO;
    this.backend = config.backend === undefined ? loadNativeBackend() : config.backend;
    this.contentServer = config.contentServer || null;
    this.maxPeers = config.maxPeers || 0; // 0: no limit
    this.connectTimeout = config.connectTimeout || 30000;
    this.extraIceServers = [];
    this.nodeSource = null; // () => nodes to hand to peers who ask
    this.moderation = config.moderation || null;
  }

  setModeration(moderation) {
    this.moderation = moderation || null;
  }

  setExtraIceServers(servers) {
    this.extraIceServers = servers || [];
  }

  setContentServer(contentServer) {
    this.contentServer = contentServer;
  }

  hasNativeBackend() {
    return !!this.backend;
  }

  getIceServers(mode) {
    return this.iceRegistry.getServersForMode(mode || this.mode);
  }

  getRTCConfiguration(mode) {
    const resolvedMode = mode || this.mode;
    const config = this.iceRegistry.getRTCConfiguration(resolvedMode);
    if (resolvedMode !== ICE_MODES.P2P && this.extraIceServers.length) {
      const extra = this.extraIceServers.filter(s => {
        const url = Array.isArray(s.urls) ? s.urls[0] : s.urls;
        if (typeof url !== 'string') return false;
        if (resolvedMode === ICE_MODES.TURN) return /^turns?:/.test(url);
        if (resolvedMode === ICE_MODES.STUN) return /^stuns?:/.test(url);
        return true;
      });
      config.iceServers = [...config.iceServers, ...extra];
    }
    if (this.udpPort) config.udpPort = this.udpPort;
    return config;
  }

  _ensurePeer(peerId, mode) {
    if (this.peers.has(peerId)) return this.peers.get(peerId);
    if (!this.backend) return null;
    if (this.maxPeers && this.peers.size >= this.maxPeers) throw new Error('busy');
    const entry = { description: null, waiters: [], candidates: [], gathered: false, onGathered: [] };
    const handlers = {
      onLocalDescription: (sdp, type) => {
        entry.description = { sdp, type };
        entry.waiters.splice(0).forEach(w => w(entry.description));
        this.emit('local-description', { peerId, sdp, type });
      },
      onGathered: () => {
        entry.gathered = true;
        entry.onGathered.splice(0).forEach(w => w());
      },
      onLocalCandidate: cand => {
        entry.candidates.push(cand);
        this.emit('local-candidate', { peerId, candidate: cand });
      },
      onState: state => {
        const prev = this.connections.get(peerId) || {};
        this.connections.set(peerId, { ...prev, state, connectedAt: state === 'connected' ? Date.now() : prev.connectedAt });
        this.emit('state', { peerId, state });
        if (state === 'closed' || state === 'failed') this.closeConnection(peerId);
      },
      onChannel: channel => {
        clearTimeout(entry.timer);
        this.dataChannels.set(peerId, channel);
        this.emit('channel-open', { peerId });
      },
      onChannelClosed: () => {
        this.dataChannels.delete(peerId);
      },
      onMessage: (dc, msg) => this._handleChannelMessage(peerId, msg)
    };
    const peer = this.backend.createPeer(peerId, this.getRTCConfiguration(mode), handlers);
    entry.peer = peer;
    this.peers.set(peerId, entry);
    this.connections.set(peerId, { state: 'new', connectedAt: null });
    if (this.maxPeers) {
      // A stranger who never finishes connecting must not hold a place.
      entry.timer = setTimeout(() => this.closeConnection(peerId), this.connectTimeout);
      if (entry.timer.unref) entry.timer.unref();
    }
    return entry;
  }

  /** Provider-initiated: returns a real SDP offer when a backend exists. */
  async createOffer(peerId, mode) {
    const config = this.getRTCConfiguration(mode);
    this.emit('offer-created', { peerId, config });
    const entry = this._ensurePeer(peerId, mode);
    if (!entry) return { peerId, iceServers: config.iceServers, type: 'offer' };
    const desc = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timed out creating offer')), 10000);
      entry.waiters.push(d => { clearTimeout(t); resolve(d); });
    });
    entry.peer.createDataChannel('dblockbuster');
    const d = await desc;
    return { peerId, iceServers: config.iceServers, type: 'offer', sdp: d.sdp };
  }

  /** Viewer-initiated (the normal case for a provider): accepts an offer and returns an answer. */
  async handleOffer(peerId, offer, mode) {
    if (this.moderation && this.moderation.isPeerBanned(peerId)) {
      throw new Error('Peer is banned');
    }
    const sdp = typeof offer === 'string' ? offer : offer && offer.sdp;
    if (!sdp) throw new Error('offer sdp required');
    const entry = this._ensurePeer(peerId, mode);
    if (!entry) throw new Error('No WebRTC backend available (install node-datachannel)');
    const desc = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timed out creating answer')), 10000);
      entry.waiters.push(d => { clearTimeout(t); resolve(d); });
    });
    entry.peer.setRemoteDescription(sdp, 'offer');
    await this._flushCandidates(peerId, entry);
    const d = await desc;
    return { peerId, type: 'answer', sdp: d.sdp, candidates: entry.candidates.slice() };
  }

  /** The local description with its candidates included, for one-shot signaling. */
  async _completeSdp(peerId, sdp) {
    const entry = this.peers.get(peerId);
    if (!entry) throw new Error('connection closed');
    if (!entry.gathered) {
      await new Promise(resolve => {
        const t = setTimeout(resolve, 4000);
        entry.onGathered.push(() => { clearTimeout(t); resolve(); });
      });
    }
    const full = entry.peer.localSdp && entry.peer.localSdp();
    if (full) return full;
    return sdp + entry.candidates.map(c => `${c.candidate.startsWith('a=') ? '' : 'a='}${c.candidate}\r\n`).join('');
  }

  async answerComplete(peerId, offer) {
    const answer = await this.handleOffer(peerId, offer);
    return this._completeSdp(peerId, answer.sdp);
  }

  async offerComplete(peerId) {
    const offer = await this.createOffer(peerId);
    if (!offer.sdp) throw new Error('No WebRTC backend available (install node-datachannel)');
    return this._completeSdp(peerId, offer.sdp);
  }

  async handleAnswer(peerId, answer) {
    this.emit('answer-received', { peerId, answer });
    const entry = this.peers.get(peerId);
    const sdp = typeof answer === 'string' ? answer : answer && answer.sdp;
    if (entry && sdp) {
      entry.peer.setRemoteDescription(sdp, 'answer');
      await this._flushCandidates(peerId, entry);
    } else {
      this.connections.set(peerId, { state: 'connected', connectedAt: Date.now() });
    }
    return true;
  }

  async handleIceCandidate(peerId, candidate) {
    this.emit('ice-candidate', { peerId, candidate });
    const entry = this.peers.get(peerId);
    const cand = typeof candidate === 'string' ? { candidate } : candidate;
    if (!entry || !cand || !cand.candidate) return true;
    if (!entry.remoteSet && !this.pendingCandidates.has(peerId)) this.pendingCandidates.set(peerId, []);
    if (this.pendingCandidates.has(peerId)) {
      this.pendingCandidates.get(peerId).push(cand);
    } else {
      entry.peer.addRemoteCandidate(cand.candidate, cand.sdpMid);
    }
    return true;
  }

  async _flushCandidates(peerId, entry) {
    entry.remoteSet = true;
    for (const c of this.pendingCandidates.get(peerId) || []) entry.peer.addRemoteCandidate(c.candidate, c.sdpMid);
    this.pendingCandidates.delete(peerId);
  }

  _handleChannelMessage(peerId, raw) {
    let msg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'));
    } catch (_) {
      return;
    }
    const channel = this.dataChannels.get(peerId);
    if (!channel || !msg || typeof msg !== 'object') return;
    const reply = o => channel.send(JSON.stringify(o));
    if (this.moderation && this.moderation.isPeerBanned(peerId)) {
      reply({ type: 'error', error: 'peer-banned' });
      this.closeConnection(peerId);
      return;
    }
    if (msg.type === 'nodes') {
      if (Array.isArray(msg.nodes)) this.emit('nodes-received', { peerId, nodes: msg.nodes });
      else reply({ type: 'nodes', nodes: this.nodeSource ? this.nodeSource() : [] });
    } else if (msg.type === 'mod-sync') {
      const since = typeof msg.since === 'number' ? msg.since : 0;
      const records = this.moderation ? this.moderation.getRecordsSince(since) : [];
      reply({ type: 'mod-records', records });
    } else if (msg.type === 'mod-records' && Array.isArray(msg.records)) {
      if (this.moderation) this.moderation.ingestRecords(msg.records);
      this.emit('moderation-received', { peerId, count: msg.records.length });
    } else if (msg.type === 'report' && msg.report) {
      const saved = this.moderation
        ? this.moderation.submitReport({ ...msg.report, reporterId: msg.report.reporterId || peerId })
        : null;
      reply({ type: 'report-ack', ok: !!saved, id: saved ? saved.id : null });
      this.emit('report-received', { peerId, report: saved || msg.report });
    } else if (msg.type === 'list') {
      let content = this.contentServer ? this.contentServer.getContentList() : [];
      if (this.moderation) {
        content = content.filter(item => !this.moderation.isContentBlocked(item.key));
      }
      reply({ type: 'list', content });
    } else if (msg.type === 'request') {
      this._serveRequest(peerId, channel, msg);
    } else if (msg.type === 'cancel' && this.contentServer) {
      this.contentServer.stopStream(`${peerId}:${msg.requestId}`);
    }
  }

  _serveRequest(peerId, channel, msg) {
    const requestId = String(msg.requestId || '');
    const reply = o => channel.send(JSON.stringify(o));
    if (this.moderation && this.moderation.isPeerBanned(peerId)) {
      return reply({ type: 'error', requestId, error: 'peer-banned' });
    }
    if (this.moderation && typeof msg.contentKey === 'string' && this.moderation.isContentBlocked(msg.contentKey)) {
      return reply({ type: 'error', requestId, error: 'content-blocked' });
    }
    const cs = this.contentServer;
    if (!cs || typeof msg.contentKey !== 'string' || !cs.hasContent(msg.contentKey)) {
      return reply({ type: 'error', requestId, error: 'not-found' });
    }
    const info = cs.getContent(msg.contentKey);
    // size is the whole file; offset and length say which part follows.
    const offset = Math.min(Math.max(0, Math.floor(msg.offset) || 0), info.size);
    const length = msg.length > 0 ? Math.min(info.size - offset, Math.floor(msg.length)) : info.size - offset;
    reply({ type: 'meta', requestId, size: info.size, offset, length, chunkSize: cs.chunkSize });
    const streamId = `${peerId}:${requestId}`;
    const forget = () => {
      cs.removeListener('stream-complete', onDone);
      cs.removeListener('stream-error', onErr);
      cs.removeListener('stream-stopped', onStop);
    };
    const onDone = ({ streamId: id }) => {
      if (id !== streamId) return;
      forget();
      reply({ type: 'end', requestId });
    };
    const onErr = ({ streamId: id, error }) => {
      if (id !== streamId) return;
      forget();
      reply({ type: 'error', requestId, error });
    };
    const onStop = ({ streamId: id }) => { if (id === streamId) forget(); };
    cs.on('stream-complete', onDone);
    cs.on('stream-error', onErr);
    cs.on('stream-stopped', onStop);
    const ok = cs.startStream(streamId, msg.contentKey, (chunk, meta) => {
      reply({ type: 'chunk', requestId, ...meta });
      channel.send(Buffer.from(chunk));
    }, { offset, length });
    if (!ok) {
      forget();
      reply({ type: 'error', requestId, error: 'busy' });
    }
  }

  sendData(peerId, data) {
    const channel = this.dataChannels.get(peerId);
    if (!channel) {
      this.emit('error', new Error(`No data channel for peer ${peerId}`));
      return false;
    }
    channel.send(data);
    this.emit('data-sent', { peerId, size: data.length });
    return true;
  }

  getConnectionState(peerId) {
    const conn = this.connections.get(peerId);
    return conn ? conn.state : 'disconnected';
  }

  getStats() {
    return {
      backend: this.backend ? this.backend.name : null,
      totalConnections: this.connections.size,
      activeChannels: this.dataChannels.size,
      stunServers: this.stunServers.length,
      turnServers: this.turnServers.length,
      mode: this.mode,
      iceHealth: this.iceRegistry.getSummary()
    };
  }

  async testIceServers() {
    return this.iceRegistry.testAllServers();
  }

  startHealthChecks() {
    this.iceRegistry.startHealthChecks();
  }

  stopHealthChecks() {
    this.iceRegistry.stopHealthChecks();
  }

  closeConnection(peerId) {
    const entry = this.peers.get(peerId);
    if (entry) {
      clearTimeout(entry.timer);
      try { entry.peer.close(); } catch (_) { /* already closed */ }
      this.peers.delete(peerId);
    }
    this.pendingCandidates.delete(peerId);
    this.dataChannels.delete(peerId);
    if (this.connections.delete(peerId)) this.emit('connection-closed', { peerId });
  }

  closeAll() {
    this.iceRegistry.destroy();
    for (const peerId of [...this.connections.keys()]) {
      this.closeConnection(peerId);
    }
  }

  destroy() {
    this.closeAll();
    this.removeAllListeners();
  }
}

module.exports = { WebRTCRelay, DEFAULT_STUN_SERVERS, ICE_MODES };
