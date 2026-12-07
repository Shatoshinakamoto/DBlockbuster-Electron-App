const { EventEmitter } = require('node:events');

const DEFAULT_STUN_SERVERS = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
  'stun:stun2.l.google.com:19302',
  'stun:stun3.l.google.com:19302'
];

class WebRTCRelay extends EventEmitter {
  constructor(config = {}) {
    super();
    this.stunServers = config.stun_servers || DEFAULT_STUN_SERVERS;
    this.turnServers = config.turn_servers || [];
    this.connections = new Map();
    this.dataChannels = new Map();
    this.localDescription = null;
  }

  getIceServers() {
    const servers = this.stunServers.map(url => ({ urls: url }));
    for (const turn of this.turnServers) {
      servers.push({
        urls: turn.url,
        username: turn.username,
        credential: turn.credential
      });
    }
    return servers;
  }

  getRTCConfiguration() {
    return {
      iceServers: this.getIceServers(),
      iceCandidatePoolSize: 10
    };
  }

  async createOffer(peerId) {
    const config = this.getRTCConfiguration();
    this.emit('offer-created', { peerId, config });
    return { peerId, iceServers: config.iceServers, type: 'offer' };
  }

  async handleAnswer(peerId, answer) {
    this.emit('answer-received', { peerId, answer });
    this.connections.set(peerId, { state: 'connected', connectedAt: Date.now() });
    return true;
  }

  async handleIceCandidate(peerId, candidate) {
    this.emit('ice-candidate', { peerId, candidate });
    return true;
  }

  sendData(peerId, data) {
    const channel = this.dataChannels.get(peerId);
    if (!channel) {
      this.emit('error', new Error(`No data channel for peer ${peerId}`));
      return false;
    }
    this.emit('data-sent', { peerId, size: data.length });
    return true;
  }

  getConnectionState(peerId) {
    const conn = this.connections.get(peerId);
    return conn ? conn.state : 'disconnected';
  }

  getStats() {
    return {
      totalConnections: this.connections.size,
      activeChannels: this.dataChannels.size,
      stunServers: this.stunServers.length,
      turnServers: this.turnServers.length
    };
  }

  closeConnection(peerId) {
    this.dataChannels.delete(peerId);
    this.connections.delete(peerId);
    this.emit('connection-closed', { peerId });
  }

  closeAll() {
    for (const peerId of this.connections.keys()) {
      this.closeConnection(peerId);
    }
  }
}

module.exports = { WebRTCRelay, DEFAULT_STUN_SERVERS };
