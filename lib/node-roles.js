const { EventEmitter } = require('node:events');
const { StunServer } = require('./stun-server');
const { SignalingGateway } = require('./signaling-gateway');

const DEFAULT_ROLES = {
  stun: { enabled: false, port: 3478 },
  signaling: { enabled: false, port: 8787 },
  turn: { enabled: false, port: 3479 }
};

/**
 * Lets a provider contribute infrastructure to the network: STUN and
 * WebSocket signaling gateway today. TURN relaying is reserved in the config
 * but reports `supported: false` until a relay implementation is added.
 */
class NodeRoles extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      stun: { ...DEFAULT_ROLES.stun, ...(config.stun || {}) },
      signaling: { ...DEFAULT_ROLES.signaling, ...(config.signaling || {}) },
      turn: { ...DEFAULT_ROLES.turn, ...(config.turn || {}) }
    };
    this.stun = null;
    this.signaling = null;
  }

  async start() {
    if (this.config.stun.enabled) {
      this.stun = new StunServer({ port: this.config.stun.port });
      this.stun.on('error', e => this.emit('role-error', { role: 'stun', error: e.message }));
      await this.stun.start();
    }
    if (this.config.signaling.enabled) {
      this.signaling = new SignalingGateway({ port: this.config.signaling.port, maxPeers: this.config.signaling.maxPeers });
      this.signaling.on('error', e => this.emit('role-error', { role: 'signaling', error: e.message }));
      await this.signaling.start();
    }
    if (this.config.turn.enabled) {
      this.emit('role-error', { role: 'turn', error: 'TURN relay role is not implemented yet' });
    }
    return this.getStatus();
  }

  getCapabilities() {
    const caps = [];
    if (this.stun) caps.push('stun-server');
    if (this.signaling) caps.push('signaling-gateway');
    return caps;
  }

  getStatus() {
    return {
      stun: this.stun ? this.stun.getStats() : { running: false },
      signaling: this.signaling ? this.signaling.getStats() : { running: false },
      turn: { running: false, supported: false }
    };
  }

  async stop() {
    if (this.stun) this.stun.stop();
    if (this.signaling) this.signaling.stop();
    this.stun = null;
    this.signaling = null;
  }
}

module.exports = { NodeRoles, DEFAULT_ROLES };
