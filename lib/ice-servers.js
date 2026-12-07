const { EventEmitter } = require('node:events');

const PREBUNDLED_STUN_SERVERS = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
  'stun:stun2.l.google.com:19302',
  'stun:stun3.l.google.com:19302',
  'stun:stun4.l.google.com:19302',
  'stun:stun.stunprotocol.org:3478',
  'stun:stun.voip.blackberry.com:3478',
  'stun:stun.nextcloud.com:443'
];

const PREBUNDLED_TURN_SERVERS = [
  {
    urls: 'turn:turn.dblockbuster.net:3478',
    username: 'dblockbuster',
    credential: 'public'
  },
  {
    urls: 'turn:turn.dblockbuster.net:5349',
    username: 'dblockbuster',
    credential: 'public'
  }
];

const ICE_MODES = {
  P2P: 'p2p',
  STUN: 'stun',
  TURN: 'turn',
  AUTO: 'auto'
};

class IceServerRegistry extends EventEmitter {
  constructor(config = {}) {
    super();
    this.stunServers = config.stun_servers && config.stun_servers.length > 0
      ? config.stun_servers
      : PREBUNDLED_STUN_SERVERS;
    this.turnServers = config.turn_servers && config.turn_servers.length > 0
      ? config.turn_servers
      : PREBUNDLED_TURN_SERVERS;
    this.mode = config.ice_mode || ICE_MODES.AUTO;
    this.checkInterval = config.ice_check_interval || 300000;
    this.serverHealth = new Map();
    this._checkTimer = null;
  }

  getServersForMode(mode) {
    const resolvedMode = mode || this.mode;
    switch (resolvedMode) {
      case ICE_MODES.P2P:
        return [];
      case ICE_MODES.STUN:
        return this.stunServers.map(url => ({ urls: url }));
      case ICE_MODES.TURN:
        return this.turnServers.map(t => ({
          urls: t.urls || t.url,
          username: t.username,
          credential: t.credential
        }));
      case ICE_MODES.AUTO:
      default:
        return [
          ...this.stunServers.map(url => ({ urls: url })),
          ...this.turnServers.map(t => ({
            urls: t.urls || t.url,
            username: t.username,
            credential: t.credential
          }))
        ];
    }
  }

  getRTCConfiguration(mode) {
    return {
      iceServers: this.getServersForMode(mode),
      iceCandidatePoolSize: 10,
      iceTransportPolicy: mode === ICE_MODES.TURN ? 'relay' : 'all'
    };
  }

  getHealthStatus() {
    const result = {};
    for (const [url, health] of this.serverHealth) {
      result[url] = {
        reachable: health.reachable,
        lastChecked: health.lastChecked,
        latencyMs: health.latencyMs
      };
    }
    return result;
  }

  async testServer(serverUrl) {
    const start = Date.now();
    try {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('timeout')), 5000);
        const dgram = require('node:dgram');
        const url = serverUrl.replace(/^(stun|turn):/, '');
        const [host, port] = url.split(':');
        const socket = dgram.createSocket('udp4');
        const stunRequest = Buffer.alloc(20);
        stunRequest.writeUInt16BE(0x0001, 0);
        stunRequest.writeUInt16BE(0, 2);
        stunRequest.writeUInt32BE(0x2112A442, 4);
        socket.send(stunRequest, 0, stunRequest.length, parseInt(port) || 3478, host, (err) => {
          if (err) { clearTimeout(timeout); socket.close(); reject(err); return; }
          socket.once('message', () => { clearTimeout(timeout); socket.close(); resolve(); });
        });
        socket.on('error', () => { clearTimeout(timeout); socket.close(); reject(new Error('socket error')); });
      });
      const latency = Date.now() - start;
      this.serverHealth.set(serverUrl, { reachable: true, lastChecked: Date.now(), latencyMs: latency });
      return { reachable: true, latencyMs: latency };
    } catch {
      this.serverHealth.set(serverUrl, { reachable: false, lastChecked: Date.now(), latencyMs: -1 });
      return { reachable: false, latencyMs: -1 };
    }
  }

  async testAllServers() {
    const results = { stun: {}, turn: {} };
    const tasks = [];
    for (const url of this.stunServers) {
      tasks.push(this.testServer(url).then(r => { results.stun[url] = r; }));
    }
    for (const t of this.turnServers) {
      const url = t.urls || t.url;
      tasks.push(this.testServer(url).then(r => { results.turn[url] = r; }));
    }
    await Promise.allSettled(tasks);
    this.emit('health-check', results);
    return results;
  }

  startHealthChecks() {
    this.stopHealthChecks();
    this.testAllServers();
    this._checkTimer = setInterval(() => this.testAllServers(), this.checkInterval);
  }

  stopHealthChecks() {
    if (this._checkTimer) {
      clearInterval(this._checkTimer);
      this._checkTimer = null;
    }
  }

  getAvailableStunServers() {
    return this.stunServers.filter(url => {
      const health = this.serverHealth.get(url);
      return !health || health.reachable;
    });
  }

  getAvailableTurnServers() {
    return this.turnServers.filter(t => {
      const url = t.urls || t.url;
      const health = this.serverHealth.get(url);
      return !health || health.reachable;
    });
  }

  getSummary() {
    return {
      mode: this.mode,
      stunCount: this.stunServers.length,
      turnCount: this.turnServers.length,
      healthChecked: this.serverHealth.size,
      reachable: [...this.serverHealth.values()].filter(h => h.reachable).length,
      unreachable: [...this.serverHealth.values()].filter(h => !h.reachable).length
    };
  }

  destroy() {
    this.stopHealthChecks();
    this.removeAllListeners();
  }
}

module.exports = { IceServerRegistry, PREBUNDLED_STUN_SERVERS, PREBUNDLED_TURN_SERVERS, ICE_MODES };
