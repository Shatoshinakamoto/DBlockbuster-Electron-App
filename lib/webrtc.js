const { EventEmitter } = require('node:events');
const { IceServerRegistry, PREBUNDLED_STUN_SERVERS, PREBUNDLED_TURN_SERVERS, ICE_MODES } = require('./ice-servers');

const DEFAULT_STUN_SERVERS = PREBUNDLED_STUN_SERVERS;

class WebRTCRelay extends EventEmitter {
  constructor(config = {}) {
    super();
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
    this.localDescription = null;
    this.mode = config.ice_mode || ICE_MODES.AUTO;
  }

  getIceServers(mode) {
    return this.iceRegistry.getServersForMode(mode || this.mode);
  }

  getRTCConfiguration(mode) {
    return this.iceRegistry.getRTCConfiguration(mode || this.mode);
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
    this.dataChannels.delete(peerId);
    this.connections.delete(peerId);
    this.emit('connection-closed', { peerId });
  }

  closeAll() {
    this.iceRegistry.destroy();
    for (const peerId of this.connections.keys()) {
      this.closeConnection(peerId);
    }
  }
}

module.exports = { WebRTCRelay, DEFAULT_STUN_SERVERS, ICE_MODES };
