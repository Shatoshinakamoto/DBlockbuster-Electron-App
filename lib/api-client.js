const http = require('node:http');
const https = require('node:https');
const { EventEmitter } = require('node:events');

class GatewayAPIClient extends EventEmitter {
  constructor(config = {}) {
    super();
    this.baseUrl = config.api_base_url || '';
    this.enabled = config.api_enabled !== false;
    this.providerId = null;
    this.authToken = null;
    this.heartbeatInterval = null;
    this.retryCount = 0;
    this.maxRetries = 5;
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      if (!this.baseUrl) {
        reject(new Error('API base URL not configured'));
        return;
      }

      const url = new URL(path, this.baseUrl);
      const isHttps = url.protocol === 'https:';
      const transport = isHttps ? https : http;

      const headers = { 'Content-Type': 'application/json' };
      if (this.authToken) {
        headers['Authorization'] = `Bearer ${this.authToken}`;
      }

      let bodyStr = null;
      if (body) {
        bodyStr = JSON.stringify(body);
        headers['Content-Length'] = Buffer.byteLength(bodyStr);
      }

      const options = {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method,
        headers,
        timeout: 15000
      };

      const req = transport.request(options, (res) => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          try {
            const parsed = data ? JSON.parse(data) : {};
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve(parsed);
            } else {
              reject(new Error(`HTTP ${res.statusCode}: ${parsed.error || data}`));
            }
          } catch {
            reject(new Error(`Invalid response: ${data.substring(0, 200)}`));
          }
        });
      });

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Request timeout'));
      });

      if (bodyStr) req.write(bodyStr);
      req.end();
    });
  }

  async register(providerInfo) {
    if (!this.enabled || !this.baseUrl) return null;
    try {
      const result = await this._request('POST', '/api/v1/providers/register', {
        username: providerInfo.username,
        domain: providerInfo.domain,
        port: providerInfo.port,
        publicKey: providerInfo.publicKey,
        capabilities: providerInfo.capabilities || ['video-stream']
      });
      this.providerId = result.providerId;
      this.authToken = result.token;
      this.emit('registered', result);
      return result;
    } catch (err) {
      this.emit('error', err);
      return null;
    }
  }

  async announceContent(contentList) {
    if (!this.enabled || !this.authToken) return null;
    try {
      return await this._request('POST', '/api/v1/providers/content', {
        providerId: this.providerId,
        content: contentList
      });
    } catch (err) {
      this.emit('error', err);
      return null;
    }
  }

  async sendHeartbeat() {
    if (!this.enabled || !this.authToken) return null;
    try {
      return await this._request('POST', '/api/v1/providers/heartbeat', {
        providerId: this.providerId,
        timestamp: Date.now()
      });
    } catch (err) {
      this.emit('error', err);
      return null;
    }
  }

  async getNetworkStatus() {
    if (!this.enabled) return null;
    try {
      return await this._request('GET', '/api/v1/network/status');
    } catch (err) {
      this.emit('error', err);
      return null;
    }
  }

  async getProviders(tmdbId, type, quality) {
    if (!this.enabled) return null;
    try {
      const params = new URLSearchParams({ tmdbId, type, quality });
      return await this._request('GET', `/api/v1/network/providers?${params}`);
    } catch (err) {
      this.emit('error', err);
      return null;
    }
  }

  async getIceServers() {
    if (!this.enabled) return null;
    try {
      return await this._request('GET', '/api/v1/network/ice-servers');
    } catch (err) {
      this.emit('error', err);
      return null;
    }
  }

  async reportIceStatus(iceStatus) {
    if (!this.enabled || !this.authToken) return null;
    try {
      return await this._request('POST', '/api/v1/providers/ice-status', {
        providerId: this.providerId,
        iceMode: iceStatus.mode,
        stunAvailable: iceStatus.stunAvailable,
        turnAvailable: iceStatus.turnAvailable,
        serverHealth: iceStatus.serverHealth,
        timestamp: Date.now()
      });
    } catch (err) {
      this.emit('error', err);
      return null;
    }
  }

  startHeartbeatLoop(intervalMs = 30000) {
    this.stopHeartbeatLoop();
    this.heartbeatInterval = setInterval(() => this.sendHeartbeat(), intervalMs);
  }

  stopHeartbeatLoop() {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  async disconnect() {
    this.stopHeartbeatLoop();
    if (this.enabled && this.authToken) {
      try {
        await this._request('POST', '/api/v1/providers/disconnect', {
          providerId: this.providerId
        });
      } catch {
        // best-effort disconnect
      }
    }
    this.authToken = null;
    this.providerId = null;
    this.emit('disconnected');
  }
}

module.exports = { GatewayAPIClient };
