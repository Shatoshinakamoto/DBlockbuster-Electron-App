const path = require('path');
const os = require('os');

const config = {
  port: parseInt(process.env.DBLOCKBUSTER_PORT || '3000', 10),
  httpPort: parseInt(process.env.HTTP_PORT || '2097', 10),
  httpHost: process.env.HTTP_HOST || '127.0.0.1',
  gatewayUrl: process.env.DBLOCKBUSTER_GATEWAY_URL || 'http://localhost:3000',
  maxConnections: parseInt(process.env.DBLOCKBUSTER_MAX_CONNECTIONS || '50', 10),
  logLevel: process.env.DBLOCKBUSTER_LOG_LEVEL || 'info',
  dataDir: process.env.DBLOCKBUSTER_DATA_DIR || path.join(os.homedir(), '.dblockbuster'),
  enableMetrics: process.env.DBLOCKBUSTER_METRICS === 'true',
  stunServers: (process.env.DBLOCKBUSTER_STUN_SERVERS || 'stun:stun.l.google.com:19302').split(','),
  turnServer: process.env.DBLOCKBUSTER_TURN_SERVER || '',
  turnUsername: process.env.DBLOCKBUSTER_TURN_USERNAME || '',
  turnCredential: process.env.DBLOCKBUSTER_TURN_CREDENTIAL || '',
  rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000', 10),
  rateLimitMax: parseInt(process.env.RATE_LIMIT_MAX || '100', 10),
  auditMaxEntries: parseInt(process.env.AUDIT_MAX_ENTRIES || '5000', 10),
};

module.exports = config;
