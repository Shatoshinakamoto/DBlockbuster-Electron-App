const path = require('node:path');
const baseDir = __dirname;
const userDir = baseDir.includes('app.asar') ? path.dirname(process.execPath) : baseDir;
const { calculateCombinedHash, calculateCombinedHashScrambled } = require(path.join(baseDir, '/lib/utilities/tCheck.js'));
const { crypto, WebSocket, s, ss, fs, generateMD5Checksum, homeDirectory} = require(path.join(baseDir, '/lib/utilities/utility.js'));
const { getDB, getDBr, checkProvidable } = require(path.join(baseDir, 'lib/db.js'));
const { WebRTCRelay, ICE_MODES } = require(path.join(baseDir, 'lib/webrtc.js'));
const { GatewayAPIClient } = require(path.join(baseDir, 'lib/api-client.js'));
const { IceServerRegistry } = require(path.join(baseDir, 'lib/ice-servers.js'));
const { ConnectionManager } = require(path.join(baseDir, 'lib/connection-manager.js'));
const { ContentServer } = require(path.join(baseDir, 'lib/content-server.js'));
const { libraryEntries } = require(path.join(baseDir, 'lib/library.js'));
const { PublicNetwork } = require(path.join(baseDir, 'lib/public-network.js'));
const { NodeDirectory } = require(path.join(baseDir, 'lib/node-directory.js'));
const { detectPublicAddress } = require(path.join(baseDir, 'lib/reachability.js'));
const { PREBUNDLED_STUN_SERVERS } = require(path.join(baseDir, 'lib/ice-servers.js'));
const { NodeRoles, ROLE_NAMES } = require(path.join(baseDir, 'lib/node-roles.js'));
const { PortMapper } = require(path.join(baseDir, 'lib/port-mapper.js'));
const { SignalingClient } = require(path.join(baseDir, 'lib/signaling-client.js'));
const express = require('express');
const { readConfig, updateConfig, setRoleEnabled, quietable } = require(path.join(baseDir, 'lib/settings.js'));
const Notification = quietable(require('electron').Notification || class { show() {} });
const jwt = require('jsonwebtoken');
const getmac = require('getmac');
const { isEqual } = require('lodash');
const { FileIntegrityScanner } = require(path.join(baseDir, 'lib/file-integrity.js'));
const { AutoUpdater } = require(path.join(baseDir, 'lib/auto-updater.js'));
const { ContentAnnouncer } = require(path.join(baseDir, 'lib/content-announcer.js'));

const { PeerAuthManager } = require(path.join(baseDir, 'lib/peer-auth.js'));
const { DecentralizedModeration } = require(path.join(baseDir, 'lib/decentralized-moderation.js'));
const { loadSecuritySuite } = require(path.join(baseDir, 'lib/security-loader.js'));
const { SecurityAdvisor } = require(path.join(baseDir, 'lib/security-advisor.js'));
const { EasyConnectAssistant } = require(path.join(baseDir, 'lib/easy-connect.js'));
const helmet = require('helmet');
const cors = require('cors');

const dataDir = path.join(userDir, '.dblockbuster');
const securitySuite = loadSecuritySuite({ baseDir, dataDir });
const security = securitySuite.security;
const auditLog = securitySuite.auditLog;
const threatDetector = securitySuite.threatDetector;
const ipReputation = securitySuite.ipReputation;
const signalingLimiter = securitySuite.signalingLimiter;

var peerAuth = new PeerAuthManager({
  dataDir: dataDir,
  auditLog: auditLog,
  security: security
}).init();

const moderation = new DecentralizedModeration({
  dataDir: dataDir,
  peerAuth: peerAuth,
  auditLog: auditLog
}).init();

const app = express();
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginResourcePolicy: { policy: 'same-site' }
}));
app.use(cors({
  origin: (origin, cb) => {
    // Allow Electron file:// renderer (origin undefined or 'null') and loopback
    if (!origin || origin === 'null' || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
      return cb(null, true);
    }
    return cb(new Error('Not allowed by loopback CORS'));
  }
}));
const rateLimit = require('express-rate-limit');
const apiLimiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 15 * 60 * 1000,
  max: parseInt(process.env.RATE_LIMIT_MAX, 10) || 300,
  standardHeaders: true,
  legacyHeaders: false
});
app.use('/api/', apiLimiter);

var retries = 0;
var retriesTunnel = 0;
var contentList = [];
var iceMode = 'auto';
var fileIntegrityScanner = null;
var autoUpdater = null;
var contentAnnouncer = null;
var activeHttpPort = 2097;
const connectionLog = [];
const CONNECTION_LOG_MAX = 200;

const ogCryptoConsole = console.log;
console.log = (...logs) => {
  if (logs.length > Number.MAX_SAFE_INTEGER){
    return;
  }
  if (logs.length === 1){
    if (typeof logs[0] === 'object'){
    ogCryptoConsole(JSON.stringify(logs[0], null, 2));//Then we need to sanitize by using JSON.stringify();
    }
    if (typeof logs[0] === 'string'){
    ogCryptoConsole(s(logs).toString());//Then we just sanitize the log with our regular string sanitizer!
    }
    if (typeof logs[0] === 'function'){
      return;//Block logging of functions! proper security practice!
    }
    if (typeof logs[0] === 'symbol'){
      return;//We dont use symbols block just incase!
    }
    if (typeof logs[0] === 'number'){
      if (typeof logs[0] >= Number.MAX_SAFE_INTEGER){
        return;
      }else{
        ogCryptoConsole(logs[0]);
      }
    }
    if (typeof logs[0] === 'bigint'){
      const maxSafeBigInt = BigInt(Number.MAX_SAFE_INTEGER);
      if (logs[0] >= maxSafeBigInt){
        return;
      }else{
        ogCryptoConsole(logs[0]);
      }
    }
  }
  if (logs.length > 1 && logs.length < 100){
    const temp = [];
    logs.forEach( (log, index) => {
      if (typeof log === 'object'){
        temp[index] = JSON.stringify(log, null, 2);//Then we need to sanitize by using JSON.stringify();
      }
      if (typeof log === 'string'){
        temp[index] = s(log).toString();
      }
      if (typeof log === 'function'){
        temp[index] = 'Redacted Function for security Reasons!';
        //return;//Block logging of functions! proper security practice!
      }
      if (typeof log === 'symbol'){
        temp[index] = 'Redacted Symbol for security Reasons!';
        //return;//We dont use symbols block just incase!
      }
      if (typeof log === 'number'){
        if (log >= Number.MAX_SAFE_INTEGER){
          //return;
          temp[index] = 'Redacted Unsafe Integer';
        }else{
          temp[index] = log;
        }
      }
      if (typeof log === 'bigint'){
        const maxSafeBigInt = BigInt(Number.MAX_SAFE_INTEGER);
        if (log >= maxSafeBigInt){
          temp[index] = 'Redacted Unsafe BigInt';
        }else{
          temp[index] = log;
        }
      }
      ogCryptoConsole(temp[index]);
    });
  }else{
    return;
  }
}
function setup(){
  const destinationDirectory = path.join(homeDirectory, 'DBlockbuster', 'ElectronApp');
  const destinationPath = path.join(destinationDirectory, 'config.json');
  try {
    if (!fs.existsSync(destinationDirectory)) {
      fs.mkdirSync(destinationDirectory, { recursive: true });
    }
    if (!fs.existsSync(destinationPath)) {
      fs.copyFileSync(path.join(baseDir, 'config.json'), destinationPath);
    }
    const eulaDest = path.join(destinationDirectory, 'eula.json');
    if (!fs.existsSync(eulaDest) && fs.existsSync(path.join(baseDir, 'eula.json'))) {
      fs.copyFileSync(path.join(baseDir, 'eula.json'), eulaDest);
    }
    const configContent = fs.readFileSync(destinationPath, 'utf-8');
    const configJSON = JSON.parse(configContent);
    console.log('Config file is:', configJSON);
    return configJSON;
  } catch (_) {
    return JSON.parse(fs.readFileSync(path.join(baseDir, 'config.json'), 'utf-8'));
  }
}
var configjson = setup();
var eventsWebsocket;
var httpserver;
var p2pRunning = false;
var webrtcRelay = null;
var apiClient = null;
var connectionManager = null;
var iceRegistry = null;
var contentServer = null;
var nodeRoles = null;
var signalingClient = null;
const stateListeners = [];
const nodeDirectory = new NodeDirectory({
  storagePath: path.join(userDir, '.dblockbuster', 'known-nodes.json'),
  isBlocked: url => moderation.isNodeBlocked(url)
});
moderation.on('changed', () => nodeDirectory.setBlocker(url => moderation.isNodeBlocked(url)));
var publicNetwork = null;
let portMapper = null;
var detectedAddress = '';

const securityAdvisor = new SecurityAdvisor({
  getSecuritySuite: () => securitySuite,
  getConfig: () => readConfig(),
  updateConfig,
  getPeerAuth: () => peerAuth,
  getModeration: () => moderation,
  getFileIntegrity: () => fileIntegrityScanner,
  getIceRegistry: () => iceRegistry,
  getDataDir: () => dataDir,
  onAfterHarden: async () => {
    ensureBackgroundUtilities();
    await applySettings();
  }
});

const easyConnect = new EasyConnectAssistant({
  baseDir,
  getPublicNetwork: () => publicNetwork,
  getPortMapper: () => portMapper,
  getNodeRoles: () => nodeRoles,
  getIceRegistry: () => iceRegistry,
  getConfig: () => readConfig(),
  updateConfig,
  startSignalingRole: () => setRole('signaling', true)
});

function ensureBackgroundUtilities() {
  if (!fileIntegrityScanner) {
    try {
      fileIntegrityScanner = new FileIntegrityScanner({
        db: getDB(),
        auditLog,
        scanIntervalMs: parseInt(process.env.INTEGRITY_SCAN_INTERVAL_MS, 10) || 30 * 60 * 1000,
        onRemoved: ({ type, tmdbId, reasons, season, episode }) => {
          console.log(`Removed malformed ${type} ${tmdbId}: ${reasons.join(', ')}`);
          if (contentAnnouncer) contentAnnouncer.onFileRemoved({ type, tmdbId, season, episode });
          refreshSharedContent();
        }
      });
      fileIntegrityScanner.start();
    } catch (e) {
      console.log('Integrity scanner init warning:', e.message);
    }
  }
  if (!autoUpdater) {
    try {
      autoUpdater = new AutoUpdater({
        currentVersion: require('./package.json').version,
        checkInterval: parseInt(process.env.UPDATE_CHECK_INTERVAL_MS, 10) || 3600000
      });
      autoUpdater.on('update-available', (release) => {
        console.log(`Update available: v${release.version}`);
        if (auditLog) auditLog.log({ category: 'system', action: 'update-available', details: { version: release.version } });
      });
      autoUpdater.on('error', (err) => {
        console.log('Auto-updater error:', err.message);
      });
      autoUpdater.startChecking();
    } catch (_) {}
  }
}

function ensureLocalApiServer() {
  ensureBackgroundUtilities();
  if (httpserver && httpserver.listening) return activeHttpPort;
  const preferredPort = parseInt(process.env.HTTP_PORT, 10) || configjson.http_port || 2097;
  const httpHost = process.env.HTTP_HOST || configjson.http_host || '127.0.0.1';
  activeHttpPort = preferredPort;
  httpserver = app.listen(preferredPort, httpHost, () => {
    const addr = httpserver && httpserver.address();
    if (addr && addr.port) activeHttpPort = addr.port;
  });
  httpserver.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      httpserver = app.listen(0, httpHost, () => {
        const addr = httpserver && httpserver.address();
        if (addr && addr.port) activeHttpPort = addr.port;
      });
    } else {
      console.log('HTTP server error:', err.message);
    }
  });
  return activeHttpPort;
}

function refreshSharedContent() {
  if (contentServer) {
    contentServer.scanContent();
  }
  if (publicNetwork) {
    const volunteer = !!(nodeRoles && ROLE_NAMES.some(role => nodeRoles[role]));
    const media = p2pRunning && configjson.webrtc_enabled !== false;
    publicNetwork.update({ content: media ? contentServer : null, volunteer });
  }
}

function notifyState() {
  for (const listener of stateListeners) listener();
}

function startStopP2P() {
  if (p2pRunning) {
    if (eventsWebsocket) {
      eventsWebsocket.close();
      eventsWebsocket = null;
    }
    if (signalingClient) signalingClient.stop();
    if (contentServer) contentServer.destroy();
    if (connectionManager) connectionManager.destroy();
    if (iceRegistry) iceRegistry.stopHealthChecks();
    if (webrtcRelay) webrtcRelay.destroy();
    if (apiClient) apiClient.disconnect();
    signalingClient = null;
    contentServer = null;
    connectionManager = null;
    iceRegistry = null;
    webrtcRelay = null;
    apiClient = null;
    p2pRunning = false;
    stopHeartbeat();
    syncPublicNetwork();
    notifyState();
  } else {
    retries = 0;
    retriesTunnel = 0;
    startP2PService();
  }
}

async function startP2PService (){
    const test = new Notification();
    test.title = "P2P Initializing";
    test.body = "Peer-to-peer communications starting up over decentralized discovery (WebRTC, STUN/TURN, trackers, MQTT mesh, libp2p, and volunteer gateways).";
    test.show();
    p2pRunning = true;
    configjson = setup();
    ensureLocalApiServer();
    notifyState();

    const relayMode = configjson.relay_mode || 'auto';

    iceRegistry = new IceServerRegistry({
    stun_servers: configjson.stun_servers,
    turn_servers: configjson.turn_servers,
    ice_mode: configjson.ice_mode || 'auto',
    ice_check_interval: configjson.ice_check_interval || 300000
  });
  iceRegistry.on('health-check', () => console.log('ICE health check complete:', JSON.stringify(iceRegistry.getSummary())));

  webrtcRelay = new WebRTCRelay({
    stun_servers: configjson.stun_servers,
    turn_servers: configjson.turn_servers,
    ice_mode: configjson.ice_mode || 'auto',
    ice_check_interval: configjson.ice_check_interval,
    udp_port: mediaUdpPort(configjson),
    maxPeers: (configjson.connections && configjson.connections.maxPeers) || 15,
    moderation: moderation
  });
    webrtcRelay.nodeSource = () => nodeDirectory.list();
    webrtcRelay.on('error', (err) => console.log('WebRTC error:', err.message));
    webrtcRelay.on('connection-closed', ({ peerId }) => {
      console.log('WebRTC peer disconnected:', peerId);
      logConnection({ type: 'webrtc', action: 'disconnected', peer: peerId });
    });

    connectionManager = new ConnectionManager(webrtcRelay, iceRegistry, {
      auto_fallback: true,
      reconnect_delay: 3000,
      max_reconnects: 3
    });
    connectionManager.on('connected', ({ peerId, mode, fallback }) => {
      console.log('Peer connected:', peerId, 'mode:', mode, fallback ? '(fallback)' : '');
    });
    connectionManager.on('fallback', ({ peerId, from, to }) => {
      console.log('Connection fallback for', peerId, ':', from, '->', to);
    });

    contentServer = new ContentServer({
      contentDir: path.join(userDir, 'content'),
      chunkSize: 64 * 1024,
      maxConcurrentStreams: 10,
      library: () => {
        const db = getDBr();
        try { return libraryEntries(db); } finally { db.close(); }
      }
    });
    contentServer.on('library-error', ({ error }) => console.log('Could not read the file database:', error));
    const scannedCount = contentServer.scanContent();
    console.log('Content scanned:', scannedCount, 'files available for P2P streaming');
    contentServer.on('stream-started', ({ streamId, contentKey, size }) => {
      console.log('Stream started:', streamId, contentKey, 'size:', size);
      if (auditLog) auditLog.log({ category: 'stream', action: 'start', details: { streamId, contentKey, size } });
      logConnection({ type: 'stream', action: 'started', peer: streamId, detail: contentKey, bytes: size });
    });
    contentServer.on('stream-complete', ({ streamId, bytesSent }) => {
      console.log('Stream complete:', streamId, 'sent:', bytesSent, 'bytes');
      if (auditLog) auditLog.log({ category: 'stream', action: 'complete', details: { streamId, bytesSent } });
      logConnection({ type: 'stream', action: 'complete', peer: streamId, bytes: bytesSent });
    });
    contentServer.on('stream-error', ({ streamId, error }) => {
      console.log('Stream error:', streamId, error);
      if (auditLog) auditLog.log({ category: 'stream', action: 'error', details: { streamId, error } });
      logConnection({ type: 'stream', action: 'error', peer: streamId, detail: error });
    });

    iceRegistry.startHealthChecks();
    webrtcRelay.setContentServer(contentServer);

    refreshSignaling();
    syncPublicNetwork();

    if (configjson.api_enabled && configjson.api_base_url) {
      apiClient = new GatewayAPIClient({
        api_base_url: configjson.api_base_url,
        api_enabled: configjson.api_enabled
      });
      await apiClient.register({
        username: configjson.providerUsername,
        domain: configjson.domain,
        port: 443,
        publicKey: nodeKeyPair.publicKey,
        capabilities: ['video-stream', relayMode, `ice-${configjson.ice_mode || 'auto'}`, 'stun', 'turn', ...(nodeRoles ? nodeRoles.getCapabilities() : [])]
      });
      if (contentList.length > 0) {
        await apiClient.announceContent(contentList);
      }
      apiClient.startHeartbeatLoop(30000);
    }

    if (configjson.websocket === true){
      startGateway();
    }

    contentAnnouncer = new ContentAnnouncer({
      db: getDBr(),
      announceIntervalMs: parseInt(process.env.ANNOUNCE_INTERVAL_MS, 10) || 5 * 60 * 1000
    });
}
////
////
////These our our variables releated to the websocket server
////
const safeSize = (10 ** 6 / 4) + 1044//
let gateway;//For our gateway websocket!
var heartbeatIntervalId;
//This will help us only send a heartbeat ping when a pong is received!
var pongReceived = true;
// Generate a key pair for the node
const nodeKeyPair = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

// ---- Network provider (infrastructure) and the WebRTC side of the media provider

/** (Re)connects the media provider to the signaling gateways viewers use. */
function refreshSignaling() {
  if (signalingClient) signalingClient.stop();
  signalingClient = null;
  if (!p2pRunning || !webrtcRelay) return;
  if (configjson.webrtc_enabled === false || configjson.relay_mode === 'cloudflared') return;
  const urls = (configjson.signaling_gateways || []).filter(u => typeof u === 'string' && u);
  if (publicNetwork) urls.push(...publicNetwork.gateways());
  if (nodeRoles && nodeRoles.signaling) urls.push('ws://127.0.0.1:' + nodeRoles.signaling.port);
  if (urls.length === 0) return;
  signalingClient = new SignalingClient(webrtcRelay, {
    urls: [...new Set(urls)],
    peerId: configjson.providerId,
    meta: { name: configjson.providerUsername, capabilities: ['video-stream', ...(nodeRoles ? nodeRoles.getCapabilities() : [])] }
  });
  signalingClient.on('registered', ({ url, peerId }) => console.log('Registered with signaling gateway:', url, peerId));
  signalingClient.on('gateway-error', ({ url, error }) => console.log('Signaling gateway error:', url, error));
  signalingClient.on('nodes', ({ url, nodes }) => {
    nodeDirectory.add(nodes);
    if (webrtcRelay) webrtcRelay.setExtraIceServers(iceServersFromDirectory());
    // Gateways learned from a gateway: connect to them, and hand the rest of
    // our node list on so gateways keep linking into one network.
    const gateways = nodeDirectory.list().filter(n => n.kind === 'gateway').map(n => n.url);
    if (nodeRoles && gateways.length) nodeRoles.addSeedGateways(gateways);
    refreshSignaling();
  });
  signalingClient.start();
}

const MEDIA_UDP_PORT = 49310;
const mediaUdpPort = config => (config.auto_port_mapping ? config.media_udp_port || MEDIA_UDP_PORT : undefined);

/** STUN/TURN servers the node directory holds (volunteers on the network). */
function iceServersFromDirectory() {
  const stun = nodeDirectory.list().filter(n => n.kind === 'stun').slice(0, 4).map(n => ({ urls: n.url }));
  const turn = nodeDirectory.list().filter(n => n.kind === 'turn').slice(0, 4)
    .map(n => ({ urls: n.url, username: n.username, credential: n.credential }));
  return [...stun, ...turn];
}

/** With the setting on, opens in the router exactly the ports that running services use. */
function syncPortMappings(config) {
  if (!config.auto_port_mapping) {
    if (portMapper) portMapper.stop();
    portMapper = null;
    return;
  }
  const wanted = [];
  if (p2pRunning && config.webrtc_enabled !== false) wanted.push({ protocol: 'UDP', port: mediaUdpPort(config) });
  if (nodeRoles && nodeRoles.signaling) wanted.push({ protocol: 'TCP', port: nodeRoles.signaling.port });
  // Tracker is a WebSocket service (TCP) that can be volunteered for WebTorrent-style discovery.
  if (nodeRoles && nodeRoles.tracker) wanted.push({ protocol: 'TCP', port: nodeRoles.tracker.port });
  // libp2p relay listens on TCP/WebSocket for circuit-relay v2 reservations (opt-in).
  if (nodeRoles && nodeRoles.libp2p_relay) wanted.push({ protocol: 'TCP', port: nodeRoles.libp2p_relay.port });
  // MQTT broker is a WebSocket service (TCP) for mesh signaling (opt-in).
  if (nodeRoles && nodeRoles.mqtt_broker) wanted.push({ protocol: 'TCP', port: nodeRoles.mqtt_broker.port });
  if (nodeRoles && nodeRoles.stun) wanted.push({ protocol: 'UDP', port: nodeRoles.stun.port });
  if (nodeRoles && nodeRoles.turn) {
    wanted.push({ protocol: 'UDP', port: nodeRoles.turn.port });
    for (let port = nodeRoles.turn.minPort; port <= nodeRoles.turn.maxPort; port++) wanted.push({ protocol: 'UDP', port });
  }
  if (!portMapper) {
    if (!wanted.length) return;
    portMapper = new PortMapper();
    portMapper.on('mapped', ({ protocol, port }) => console.log('Router port open:', protocol, port));
    portMapper.on('mapping-error', error => console.log('Router port error:', error));
    portMapper.externalAddress()
      .then(external => {
        if (!external.public) console.log('Your router has no public address of its own (shared by the internet provider), so opening ports will not help.');
      })
      .catch(err => console.log('Router port error:', err.message));
  }
  portMapper.set(wanted);
}

/** Joins or leaves the open network to match what is running. */
function syncPublicNetwork() {
  const config = readConfig();
  syncPortMappings(config);
  const volunteer = !!(nodeRoles && ROLE_NAMES.some(role => nodeRoles[role]));
  const media = p2pRunning && config.webrtc_enabled !== false;
  if (config.public_discovery === false || (!media && !volunteer)) {
    if (publicNetwork) publicNetwork.stop();
    publicNetwork = null;
    return;
  }
  if (!publicNetwork) {
    publicNetwork = new PublicNetwork({
      directory: nodeDirectory,
      moderation: moderation,
      trackers: config.trackers,
      namespace: config.discovery_namespace,
      libp2p: config.libp2p !== false,
      mqtt: config.mqtt_discovery !== false,
      mqttBrokers: config.mqtt_brokers,
      meta: { name: config.providerUsername || 'DBlockbuster Node' },
      maxPeers: (config.connections || {}).maxPeers,
      ice: { stun_servers: config.stun_servers, turn_servers: config.turn_servers, ice_mode: config.ice_mode || 'auto', udp_port: mediaUdpPort(config) }
    });
    publicNetwork.on('tracker-error', ({ url, error }) => console.log('Tracker error:', url, error));
    publicNetwork.on('mqtt-error', ({ url, error }) => console.log('MQTT broker warning:', url, error));
    publicNetwork.rendezvous.on('tracker-open', ({ url }) => console.log('Listed on tracker:', url));
    publicNetwork.rendezvous.on('answered', ({ topic }) => console.log('Peer asked for:', topic));
    publicNetwork.rendezvous.on('peer-error', ({ error }) => console.log('Peer connection error:', error));
    if (publicNetwork.mqtt) {
      publicNetwork.mqtt.on('broker-open', ({ url }) => console.log('Connected to public MQTT mesh:', url));
      publicNetwork.mqtt.on('answered', ({ peerId }) => console.log('Peer signaled over MQTT mesh:', peerId));
    }
    if (publicNetwork.libp2p) {
      publicNetwork.libp2p.on('listed', ({ topics }) => console.log('Listed on the libp2p network:', topics, 'entries'));
      publicNetwork.libp2p.on('answered', () => console.log('Peer connected through libp2p'));
      publicNetwork.libp2p.on('peer-error', ({ error }) => console.log('libp2p:', error));
    }
    publicNetwork.on('ice-servers-updated', servers => {
      if (webrtcRelay) webrtcRelay.setExtraIceServers(servers);
    });
    publicNetwork.on('node-found', ({ kind, url }) => {
      console.log('Found network node:', kind, url);
      if (kind === 'gateway') {
        refreshSignaling();
        if (nodeRoles) nodeRoles.addSeedGateways(publicNetwork.gateways());
      }
    });
    if (webrtcRelay) webrtcRelay.setExtraIceServers(publicNetwork.iceServers());
    publicNetwork.start();
  }
  publicNetwork.update({ content: media ? contentServer : null, volunteer });
}

async function createNodeRoles(config) {
  const network = config.network || {};
  if (!network.public_address && !detectedAddress && ROLE_NAMES.some(r => ((config.node_roles || {})[r] || {}).enabled)) {
    detectedAddress = await detectPublicAddress(config.stun_servers || PREBUNDLED_STUN_SERVERS);
  }
  const roles = new NodeRoles(config.node_roles || {}, {
    publicAddress: network.public_address || detectedAddress,
    bindHost: network.bind_host,
    directory: nodeDirectory,
    moderation: moderation,
    seedGateways: [...(network.seed_gateways || []), ...(config.signaling_gateways || [])].filter(Boolean)
  });
  roles.on('role-error', ({ role, error }) => {
    console.log('Node role error:', role, error);
    const alert = new Notification();
    alert.title = 'Could not start ' + role;
    alert.body = error;
    alert.show();
  });
  return roles;
}

/** Starts or stops one role and remembers the choice for the next launch. */
async function setRole(role, on) {
  const config = setRoleEnabled(role, on);
  if (!nodeRoles || (on && !nodeRoles.options.publicAddress)) {
    const previous = nodeRoles;
    if (previous) await previous.stop();
    nodeRoles = await createNodeRoles(config);
    if (previous) await nodeRoles.start();
  }
  nodeRoles.config[role] = { ...nodeRoles.config[role], ...config.node_roles[role] };
  let ok = true;
  if (on) ok = await nodeRoles.startRole(role);
  else nodeRoles.stopRole(role);
  if (!ok) setRoleEnabled(role, false);
  if (role === 'signaling') refreshSignaling();
  syncPublicNetwork();
  notifyState();
  return ok;
}

async function setAllRoles(on) {
  for (const role of ROLE_NAMES) await setRole(role, on);
}

/** Applies the saved settings, restarting whatever is running. */
async function applySettings() {
  configjson = readConfig();
  if (nodeRoles) await nodeRoles.stop();
  if (publicNetwork) publicNetwork.stop();
  publicNetwork = null;
  detectedAddress = '';
  nodeRoles = await createNodeRoles(configjson);
  await nodeRoles.start();
  if (p2pRunning) {
    startStopP2P();
    await startP2PService();
  }
  syncPublicNetwork();
  notifyState();
}

async function startNetworkProvider() {
  if (nodeRoles) return;
  nodeRoles = await createNodeRoles(readConfig());
  await nodeRoles.start();
  refreshSignaling();
  syncPublicNetwork();
  notifyState();
}

function getServiceStatus() {
  const config = readConfig();
  const roles = nodeRoles ? nodeRoles.getStatus() : null;
  return {
    media: p2pRunning,
    webrtc: config.webrtc_enabled !== false,
    signaling: !!(roles && roles.signaling.running),
    stun: !!(roles && roles.stun.running),
    turn: !!(roles && roles.turn.running),
    tracker: !!(roles && roles.tracker && roles.tracker.running),
    libp2p_relay: !!(roles && roles.libp2p_relay && roles.libp2p_relay.running),
    mqtt_broker: !!(roles && roles.mqtt_broker && roles.mqtt_broker.running),
    advertised: roles ? roles.advertised : [],
    knownNodes: nodeDirectory.list().length,
    discovery: publicNetwork ? publicNetwork.getStatus() : null,
    notifications: config.notifications !== false
  };
}

function setWebRTC(on) {
  configjson.webrtc_enabled = on;
  updateConfig(config => { config.webrtc_enabled = on; });
  refreshSignaling();
  syncPublicNetwork();
  notifyState();
}

const onStateChange = listener => stateListeners.push(listener);

///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
///         This IS our Query API                                                                                                                               ///
///                 HTTP ENDPOINT RESPOPNSIBLE FOR Querying                                                                                                     ///
///                                                                                                                                                             ///
///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
//
app.get("/providable", function(req, res) {
  const result = getDBr().prepare('SELECT Id,Type,Season,Episode,AmountOfFiles,Quality FROM Providable').all();

  res.send(JSON.stringify(result));
});

///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
///         This IS our Streaming API                                                                                                                           ///
///                 HTTP ENDPOINT RESPOPNSIBLE FOR STREAMING                                                                                                    ///
///                                                                                                                                                             ///
///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
//This is our streaming video api MWAHAHAHAHHAHAH! i hope its a success!
const VIDEO_MIME_BY_EXT = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t'
};

app.get("/video", function(req, res) {
  try {
    const rawRange = req.headers.range;
    if (!rawRange || typeof rawRange !== 'string') {
      return res.status(400).json({
        error: 'Range header is missing.',
        errorCode: 400,
      });
    }

    if (!configjson.localProvide) {
      return res.status(403).json({
        error: 'Local HTTP streaming is disabled in settings.',
        errorCode: 403,
      });
    }

    const { tmdbId, type, quality, season, episode, fileIndex } = req.query;
    const id = s(ss(tmdbId));
    const videoType = s(ss(type)).toLowerCase();
    const videoQuality = String(s(quality)).toUpperCase();
    const index = fileIndex ? s(ss(fileIndex)) : 1;

    let dbFilePath = '';

    switch (videoType) {
      case 'tv': {
        if (season === undefined || episode === undefined) {
          return res.status(400).json({
            error: 'Please include &season=&episode= query parameters.',
            errorCode: 400,
          });
        }
        const tvSeason = s(ss(season));
        const tvEpisode = s(ss(episode));
        if (checkProvidable(id, videoQuality, tvSeason, tvEpisode)) {
          const result = getDBr().prepare('SELECT FilePath FROM TVShows WHERE Id=? AND Quality=? AND Season=? AND Episode=? AND FileIndex=?').get(id, videoQuality, tvSeason, tvEpisode, index);
          dbFilePath = result && (result.FilePath || result.filePath);
        } else {
          return res.status(404).json({ error: 'No Providable File Found!', errorCode: 404 });
        }
        break;
      }

      case 'movie': {
        if (checkProvidable(id, videoQuality)) {
          const result = getDBr().prepare('SELECT FilePath FROM Movies WHERE Id=? AND Quality=? AND FileIndex=?').get(id, videoQuality, index);
          dbFilePath = result && (result.FilePath || result.filePath);
        } else {
          return res.status(404).json({ error: 'No Providable File Found!', errorCode: 404 });
        }
        break;
      }

      default:
        return res.status(400).json({
          error: 'Invalid type specified!',
          errorCode: 400,
        });
    }

    const videoPath = String(dbFilePath || '').replace(/^"(.*)"$/, '$1').trim();
    if (!videoPath || !fs.existsSync(videoPath)) {
      return res.status(404).json({
        error: 'File path not found on disk.',
        errorCode: 404,
      });
    }

    const stat = fs.statSync(videoPath);
    if (!stat.isFile() || stat.size <= 0) {
      return res.status(404).json({ error: 'Invalid media file.', errorCode: 404 });
    }
    const videoSize = stat.size;

    const rangeMatch = /^bytes=(\d*)-(\d*)$/i.exec(rawRange.trim());
    if (!rangeMatch) {
      res.setHeader('Content-Range', `bytes */${videoSize}`);
      return res.status(416).json({ error: 'Malformed Range header.', errorCode: 416 });
    }

    const CHUNK_SIZE = 10 ** 7; // 10MB max chunk
    const start = rangeMatch[1] ? parseInt(rangeMatch[1], 10) : 0;
    if (!Number.isFinite(start) || start < 0 || start >= videoSize) {
      res.setHeader('Content-Range', `bytes */${videoSize}`);
      return res.status(416).json({ error: 'Requested range not satisfiable.', errorCode: 416 });
    }
    const requestedEnd = rangeMatch[2] ? parseInt(rangeMatch[2], 10) : (start + CHUNK_SIZE);
    const end = Math.min(
      Number.isFinite(requestedEnd) && requestedEnd >= start ? requestedEnd : (start + CHUNK_SIZE),
      start + CHUNK_SIZE,
      videoSize - 1
    );

    const ext = path.extname(videoPath).toLowerCase();
    const contentType = VIDEO_MIME_BY_EXT[ext] || 'video/mp4';
    const contentLength = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${videoSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': contentLength,
      'Content-Type': contentType,
    });
    const videoStream = fs.createReadStream(videoPath, { start, end });
    videoStream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    videoStream.pipe(res);
  } catch (error) {
    console.error('Error in /video endpoint:', error);
    if (!res.headersSent) {
      res.status(500).json({
        error: 'Internal Server Error',
        errorCode: 500,
      });
    }
  }
});


app.get("/videoplayer", function(req, res) {
  // Your HTML content
  const htmlContent = `
  <!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Video Player</title>
</head>
<body>
  <video id="videoPlayer" width="100%" height="50%" controls>
    Your browser does not support the video tag.
  </video>

  <script>
          // Your JavaScript code
          // Get query parameters from the URL
          const urlParams = new URLSearchParams(window.location.search);
          const broadcasterId = urlParams.get('broadcasterId');
          const filetype = urlParams.get('filetype');
          console.log('Url Params are!!!', urlParams);
          console.log('Url Params are!', urlParams.toString());

          // Set the video source dynamically
          const videoPlayer = document.getElementById('videoPlayer');
          if ((broadcasterId !== null && broadcasterId !== undefined) && (filetype !== null && filetype !== undefined)) {
            console.log('Null or undefined:');
            const videoSrc = \`/video?\${urlParams.toString()}\`;
            videoPlayer.src = videoSrc;
          } else {
            const Id = urlParams.get('tmdbId');
            const type = urlParams.get('type');
            const quality = urlParams.get('quality');
            if ((Id !== (null&&undefined)) && (type !== (null&&undefined)) && (quality !== (null&&undefined))){
              switch (type.toLowerCase()){
                case 'tv':
                  const season = urlParams.get('season');
                  const episode = urlParams.get('episode');
                  if ((season !== (null&&undefined))&&(episode !== (null&&undefined))){
                    const videoSrc = \`/video?\${urlParams.toString()}\`;
                    videoPlayer.src = videoSrc;
                  }else{
                    alert('You need to provide the proper &season=#&episode=# query tags to your url request for this /videoplayer endpoint!');
                  }
                break;
                case 'movie':
                const videoSrc = \`/video?\${urlParams.toString()}\`;
                videoPlayer.src = videoSrc;
                break;
              }
            }else{
              alert("You need to provide the proper \\n ?tmdbId={#id}&type={movie or tv}&quality={hd or sd or cam} \\n Or this \\n ?broadcasterId={#}&filetype=mp4 the only supported one atm! \\n in your url request for this /videoplayer endpoint!");
            }
            console.log('No broadcaster ID and fileType');
          }
        </script>
</body>
</html>
`;

  // Set the content type to HTML
  res.setHeader('Content-Type', 'text/html');
  // Send the HTML content as the response
  res.send(htmlContent);
  //res.sendFile(path.join(process.cwd(), 'public', 'videoplayer.html'));
});

app.get('/health', function(req, res) {
  res.json({ ok: true, uptime: process.uptime(), p2p: p2pRunning });
});

app.get('/api/v1/health', function(req, res) {
  var healthy = true;
  var checks = {
    p2p: p2pRunning,
    webrtc: !!webrtcRelay,
    connections: connectionManager ? connectionManager.getStats().active : 0,
    content: contentServer ? contentServer.getContentList().length : 0,
    api: apiClient ? !!apiClient.authToken : false,
    memory: Math.round(process.memoryUsage.rss() / 1048576)
  };
  if (!p2pRunning) healthy = false;
  res.status(healthy ? 200 : 503).json({ healthy: healthy, checks: checks, uptime: process.uptime() });
});

app.get('/api/v1/status', function(req, res) {
  const contentCount = getDBr().prepare('SELECT COUNT(*) as count FROM Providable').get();
  const status = {
    provider: configjson.providerUsername,
    relay_mode: configjson.relay_mode || 'auto',
    p2p_running: p2pRunning,
    content_count: contentCount.count,
    ice_mode: configjson.ice_mode || 'auto',
    webrtc: webrtcRelay ? webrtcRelay.getStats() : null,
    node_roles: nodeRoles ? nodeRoles.getStatus() : null,
    ice_servers: iceRegistry ? iceRegistry.getSummary() : null,
    connections: connectionManager ? connectionManager.getStats() : null,
    api_connected: apiClient ? !!apiClient.authToken : false,
    offline_mode: configjson.offline_mode || false,
    content_server: contentServer ? { files: contentServer.getContentList().length, activeStreams: contentServer.getActiveStreams().length } : null,
    uptime: process.uptime()
  };
  res.json(status);
});

app.post('/api/v1/webrtc/offer', express.json({ limit: '128kb' }), function(req, res) {
  if (!webrtcRelay) {
    return res.status(503).json({ error: 'WebRTC not enabled' });
  }
  const { peerId, offer } = req.body || {};
  if (!peerId || !offer) {
    return res.status(400).json({ error: 'peerId and offer required' });
  }
  const clientIp = req.ip || '127.0.0.1';
  if (moderation && moderation.isPeerBanned(peerId)) {
    if (auditLog) auditLog.log({ category: 'security', action: 'banned-peer-blocked', details: { peerId, ip: clientIp } });
    return res.status(403).json({ error: 'Peer is banned by local moderation policy' });
  }
  if (ipReputation && ipReputation.isBanned(clientIp)) {
    return res.status(429).json({ error: 'IP temporarily blocked due to bad reputation' });
  }
  if (signalingLimiter && !signalingLimiter.consume(String(peerId), 2)) {
    if (ipReputation) ipReputation.recordViolation(clientIp, 'signaling_flood', 'medium');
    if (auditLog) auditLog.log({ category: 'security', action: 'rate-limit-exceeded', details: { peerId, ip: clientIp, severity: 'warning' } });
    return res.status(429).json({ error: 'Signaling rate limit exceeded' });
  }
  if (threatDetector) {
    const floodAlert = threatDetector.checkMessageRate(String(peerId));
    if (floodAlert && auditLog) {
      auditLog.log({ category: 'security', action: 'threat-alert', details: { peerId, alert: floodAlert.type, detail: floodAlert.detail, severity: 'warning' } });
    }
  }
  logConnection({ type: 'webrtc', action: 'offer', peer: peerId });
  webrtcRelay.handleOffer(peerId, offer).then((answer) => {
    if (ipReputation) ipReputation.recordGoodBehavior(clientIp, 'webrtc-offer-accepted');
    logConnection({ type: 'webrtc', action: 'connected', peer: peerId });
    res.json({ success: true, peerId, answer });
  }).catch(err => {
    res.status(500).json({ error: err.message });
  });
});

app.post('/api/v1/webrtc/ice-candidate', express.json({ limit: '64kb' }), function(req, res) {
  if (!webrtcRelay) {
    return res.status(503).json({ error: 'WebRTC not enabled' });
  }
  const { peerId, candidate } = req.body || {};
  if (!peerId || !candidate) {
    return res.status(400).json({ error: 'peerId and candidate required' });
  }
  if (signalingLimiter && !signalingLimiter.consume(String(peerId), 1)) {
    return res.status(429).json({ error: 'ICE candidate rate limit exceeded' });
  }
  if (threatDetector) threatDetector.checkMessageRate(String(peerId));
  webrtcRelay.handleIceCandidate(peerId, candidate).then(() => {
    res.json({ success: true });
  }).catch(err => {
    res.status(500).json({ error: err.message });
  });
});

app.get('/api/v1/node-roles', function(req, res) {
  res.json(nodeRoles ? nodeRoles.getStatus() : { stun: { running: false }, signaling: { running: false }, turn: { running: false, supported: false }, tracker: { running: false, supported: false }, libp2p_relay: { running: false, supported: false }, mqtt_broker: { running: false, supported: false } });
});

app.get('/api/v1/ice-servers', function(req, res) {
  if (!iceRegistry) {
    return res.status(503).json({ error: 'ICE registry not initialized' });
  }
  const mode = req.query.mode || undefined;
  res.json({
    mode: iceRegistry.mode,
    servers: iceRegistry.getServersForMode(mode),
    health: iceRegistry.getHealthStatus(),
    summary: iceRegistry.getSummary()
  });
});

app.get('/api/v1/ice-test', async function(req, res) {
  if (!iceRegistry) {
    return res.status(503).json({ error: 'ICE registry not initialized' });
  }
  try {
    const results = await iceRegistry.testAllServers();
    res.json({ results, summary: iceRegistry.getSummary() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/v1/connections', function(req, res) {
  if (!connectionManager) {
    return res.status(503).json({ error: 'Connection manager not initialized' });
  }
  res.json({
    peers: connectionManager.getAllPeers(),
    stats: connectionManager.getStats()
  });
});

app.get('/api/v1/content', function(req, res) {
  if (!contentServer) {
    return res.status(503).json({ error: 'Content server not initialized' });
  }
  res.json({
    content: contentServer.getContentList(),
    activeStreams: contentServer.getActiveStreams()
  });
});

app.post('/api/v1/content/rescan', express.json(), function(req, res) {
  if (!contentServer) {
    return res.status(503).json({ error: 'Content server not initialized' });
  }
  const count = contentServer.scanContent();
  res.json({ scanned: count, content: contentServer.getContentList() });
});

app.get('/api/v1/streams', function(req, res) {
  if (!contentServer) {
    return res.status(503).json({ error: 'Content server not initialized' });
  }
  res.json({ streams: contentServer.getActiveStreams() });
});

function getSecurityDashboardData() {
  ensureBackgroundUtilities();
  const entries = auditLog && typeof auditLog.getEntries === 'function' ? auditLog.getEntries() : [];
  const chainCheck = auditLog && typeof auditLog.verifyChain === 'function' ? auditLog.verifyChain() : { valid: true, entriesVerified: entries.length };
  const categoryCounts = {};
  const actionCounts = {};
  let violations = 0;
  for (const e of entries) {
    categoryCounts[e.category] = (categoryCounts[e.category] || 0) + 1;
    actionCounts[e.action] = (actionCounts[e.action] || 0) + 1;
    if (e.severity === 'warning' || e.severity === 'error' || e.severity === 'critical' || e.action === 'error' || String(e.action || '').includes('blocked') || String(e.action || '').includes('exceeded')) {
      violations++;
    }
  }
  const alerts = threatDetector && typeof threatDetector.getAlerts === 'function' ? threatDetector.getAlerts().slice(-25).reverse() : [];
  return {
    package: !!securitySuite.packageLoaded,
    source: securitySuite.source,
    modules: securitySuite.modules,
    chainValid: !!chainCheck.valid,
    entriesVerified: chainCheck.entriesVerified || entries.length,
    totalEntries: entries.length,
    violations,
    categoryCounts,
    actionCounts,
    recentEvents: entries.slice(-50).reverse(),
    threatAlerts: alerts,
    advisor: securityAdvisor.runAudit(),
    integrity: fileIntegrityScanner ? { enabled: true, ...fileIntegrityScanner.stats() } : { enabled: false },
    auth: peerAuth.getStatus(),
    moderation: moderation.getState()
  };
}

app.get('/api/v1/security', function(req, res) {
  res.json(getSecurityDashboardData());
});

app.get('/api/v1/security/advisor', function(req, res) {
  res.json(securityAdvisor.runAudit());
});

app.post('/api/v1/security/harden', express.json(), async function(req, res) {
  try {
    const result = await securityAdvisor.autoHarden();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/v1/easy-connect', async function(req, res) {
  try {
    const diag = await easyConnect.diagnose();
    res.json(diag);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/v1/easy-connect/tunnel', express.json(), async function(req, res) {
  try {
    const action = (req.body && req.body.action) || 'start';
    if (action === 'stop') {
      res.json(easyConnect.stopQuickTunnel());
    } else {
      res.json(await easyConnect.startQuickTunnel());
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/v1/auth/status', function(req, res) {
  res.json(peerAuth.getStatus());
});

app.post('/api/v1/auth/keypair/generate', function(req, res) {
  peerAuth.generateNodeKeyPair();
  res.json({ fingerprint: peerAuth.getFingerprint() });
});

function logConnection(entry) {
  connectionLog.unshift({ ...entry, timestamp: new Date().toISOString() });
  if (connectionLog.length > CONNECTION_LOG_MAX) connectionLog.length = CONNECTION_LOG_MAX;
}

function getNetworkOverviewData() {
  const cfg = readConfig();
  const roles = nodeRoles ? nodeRoles.getStatus() : { stun: { running: false }, signaling: { running: false }, turn: { running: false } };
  const connStats = connectionManager ? connectionManager.getStats() : { totalPeers: 0, byMode: {} };
  const webrtcStats = webrtcRelay ? webrtcRelay.getStats() : null;
  let dbContentCount = 0;
  try {
    const row = getDBr().prepare('SELECT COUNT(*) as count FROM Providable').get();
    dbContentCount = row ? row.count : 0;
  } catch (_) {}
  const contentCount = contentServer ? contentServer.getContentList().length : dbContentCount;
  const activeStreams = contentServer ? contentServer.getActiveStreams().length : 0;
  return {
    provider: cfg.providerUsername || configjson.providerUsername || 'Node Provider',
    httpPort: activeHttpPort,
    p2pRunning: p2pRunning,
    uptime: process.uptime(),
    memory: Math.round(process.memoryUsage.rss() / 1048576),
    roles: {
      stun: !!(roles.stun && roles.stun.running),
      turn: !!(roles.turn && roles.turn.running),
      signaling: !!(roles.signaling && roles.signaling.running),
      provider: p2pRunning
    },
    advertised: roles.advertised || [],
    connections: connStats,
    webrtc: webrtcStats,
    contentCount: contentCount,
    activeStreams: activeStreams,
    iceMode: cfg.ice_mode || 'auto',
    discovery: publicNetwork ? publicNetwork.getStatus() : null,
    knownNodes: nodeDirectory.list(),
    quickTunnel: {
      available: easyConnect.hasQuickTunnelBinary(),
      running: !!easyConnect.tunnelProcess,
      url: easyConnect.tunnelUrl
    },
    apiConnected: apiClient ? !!apiClient.authToken : false
  };
}

app.get('/api/v1/network-overview', function(req, res) {
  res.json(getNetworkOverviewData());
});

app.get('/api/v1/connection-log', function(req, res) {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, CONNECTION_LOG_MAX);
  res.json({ entries: connectionLog.slice(0, limit), total: connectionLog.length });
});

app.get('/api/v1/content-details', function(req, res) {
  const dbr = getDBr();
  const movies = dbr.prepare('SELECT m.Id, m.FilePath, m.FileIndex, m.Quality, m.FileType, p.Name, p.Date FROM Movies m LEFT JOIN Providable p ON m.Id = p.Id AND p.Type = \'movie\'').all();
  const shows = dbr.prepare('SELECT t.Id, t.Season, t.Episode, t.FilePath, t.FileIndex, t.Quality, t.FileType, p.Name, p.Date FROM TVShows t LEFT JOIN Providable p ON t.Id = p.Id AND p.Type = \'tv\' AND p.Season = t.Season AND p.Episode = t.Episode').all();

  const enriched = [];
  for (const m of movies) {
    const fp = String(m.FilePath || '').replace(/^"(.*)"$/, '$1');
    let size = 0;
    let exists = false;
    try { const st = fs.statSync(fp); size = st.size; exists = true; } catch (_) {}
    enriched.push({ type: 'movie', tmdbId: m.Id, name: m.Name || 'Unknown', quality: m.Quality, fileIndex: m.FileIndex, fileType: m.FileType, size, exists, path: fp });
  }
  for (const t of shows) {
    const fp = String(t.FilePath || '').replace(/^"(.*)"$/, '$1');
    let size = 0;
    let exists = false;
    try { const st = fs.statSync(fp); size = st.size; exists = true; } catch (_) {}
    enriched.push({ type: 'tv', tmdbId: t.Id, season: t.Season, episode: t.Episode, name: t.Name || 'Unknown', quality: t.Quality, fileIndex: t.FileIndex, fileType: t.FileType, size, exists, path: fp });
  }
  res.json({ content: enriched, total: enriched.length });
});

app.get('/api/v1/content/manifest', function(req, res) {
  if (!contentAnnouncer) return res.status(503).json({ error: 'Content announcer not initialized' });
  const manifest = contentAnnouncer.getManifest();
  res.json({ entries: manifest.entries, total: manifest.entries.length, builtAt: manifest.builtAt, stats: contentAnnouncer.stats() });
});

app.get('/api/v1/file-integrity', function(req, res) {
  if (!fileIntegrityScanner) return res.json({ enabled: false });
  res.json({ enabled: true, ...fileIntegrityScanner.stats() });
});

app.get('/api/v1/updates', function(req, res) {
  if (!autoUpdater) return res.json({ enabled: false });
  res.json({ enabled: true, ...autoUpdater.getStatus() });
});

app.post('/api/v1/updates/check', function(req, res) {
  if (!autoUpdater) return res.status(503).json({ error: 'Auto-updater not initialized' });
  autoUpdater.checkForUpdates().then(release => {
    res.json({ success: true, ...autoUpdater.getStatus() });
  }).catch(e => res.status(500).json({ error: e.message }));
});

app.get('/api/v1/settings', function(req, res) {
  const cfg = readConfig();
  res.json({
    nodeRoles: cfg.node_roles || {},
    bandwidthLimit: cfg.bandwidth_limit || null,
    httpPort: cfg.http_port || 2097,
    iceMode: cfg.ice_mode || 'auto',
    scanInterval: parseInt(process.env.INTEGRITY_SCAN_INTERVAL_MS, 10) || 30 * 60 * 1000,
    updateCheckInterval: parseInt(process.env.UPDATE_CHECK_INTERVAL_MS, 10) || 3600000
  });
});

app.get('/api/v1/content/:tmdbId/manifest', function(req, res) {
  const tmdbId = parseInt(req.params.tmdbId);
  const type = req.query.type || 'movie';
  if (!tmdbId) return res.status(400).json({ error: 'Invalid tmdbId' });

  const dbr = getDBr();
  let row;
  if (type === 'tv') {
    const season = parseInt(req.query.season) || 1;
    const episode = parseInt(req.query.episode) || 1;
    row = dbr.prepare('SELECT FilePath FROM TVShows WHERE Id = ? AND Season = ? AND Episode = ?').get(tmdbId, season, episode);
  } else {
    row = dbr.prepare('SELECT FilePath FROM Movies WHERE Id = ?').get(tmdbId);
  }
  if (!row || !row.FilePath) return res.status(404).json({ error: 'Content not found' });

  const fp = String(row.FilePath).replace(/^"(.*)"$/, '$1');
  try {
    const stat = fs.statSync(fp);
    const chunkSize = 2 * 1024 * 1024;
    const chunkCount = Math.ceil(stat.size / chunkSize);
    const hashes = [];
    const fd = fs.openSync(fp, 'r');
    const buf = Buffer.alloc(chunkSize);
    for (let i = 0; i < chunkCount; i++) {
      const bytesRead = fs.readSync(fd, buf, 0, chunkSize, i * chunkSize);
      const chunk = buf.subarray(0, bytesRead);
      hashes.push(crypto.createHash('sha256').update(chunk).digest('hex'));
    }
    fs.closeSync(fd);
    const rootHash = crypto.createHash('sha256').update(hashes.join('')).digest('hex');
    res.json({
      tmdbId,
      type,
      totalSize: stat.size,
      chunkSize,
      chunkCount,
      hashes,
      rootHash,
      createdAt: Date.now()
    });
  } catch (e) {
    res.status(500).json({ error: 'Failed to generate manifest: ' + e.message });
  }
});

async function runFileIntegrityScan() {
  ensureBackgroundUtilities();
  if (!fileIntegrityScanner) throw new Error('Scanner not initialized');
  await fileIntegrityScanner._runScan();
  return { success: true, ...fileIntegrityScanner.stats() };
}

app.post('/api/v1/file-integrity/scan', async function(req, res) {
  try {
    const result = await runFileIntegrityScan();
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

async function cleanupAndExit() {
  try {
    stopHeartbeat();
    easyConnect.stopQuickTunnel();
    if (eventsWebsocket) {
      eventsWebsocket.close();
      eventsWebsocket = null;
    }
    if (signalingClient) signalingClient.stop();
    if (publicNetwork) publicNetwork.stop();
    if (portMapper) await portMapper.stop();
    if (nodeRoles) await nodeRoles.stop();
    if (httpserver) httpserver.close();
    if (contentServer) contentServer.destroy();
    if (connectionManager) connectionManager.destroy();
    if (iceRegistry) iceRegistry.stopHealthChecks();
    if (contentAnnouncer) contentAnnouncer.stop();
    if (fileIntegrityScanner) fileIntegrityScanner.stop();
    if (autoUpdater) autoUpdater.stopChecking();
    if (webrtcRelay) webrtcRelay.destroy();
    if (apiClient) await apiClient.disconnect();
  } catch(e) {
    console.log(e);
  }
}

process.on('uncaughtException', (err) => {
  console.error(`Uncaught Exception: ${err.message}`);
  console.error(err.stack);

  // Add any additional cleanup or handling logic here

  // Exit the process after logging
  //process.exit(1);
});

// Process unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
  console.error(`Unhandled Rejection: ${reason}`);
  
  // Add any additional cleanup or handling logic here

  // Optionally, terminate the process or handle the rejection
  // For example, you can terminate the process immediately:
  //process.exit(1);
});


process.on('exit', async (e) => {
  console.log('Received exit signal, initiating cleanup...', e);
  await cleanupAndExit();
});

process.on('SIGTERM', async (e) => {
  console.log('Received SIGTERM signal, initiating cleanup...', e);
  await cleanupAndExit();
});

process.on('SIGINT', async (e) => {
  console.log('Received SIGINT signal (Ctrl+C), initiating cleanup...', e);
  await cleanupAndExit();
});

//BELOW IS GATEWAY HANDLING CODE
////////////////////////////////////////////////////////////////////////////////
/**
 * Starts the heartbeat for the WebSocket connection.
 * specifically for the gateway to keep the connection alive and going as websockets dont tend to do this automatically!
 * but the server can still terminate connection at will at any moment as having a full keep alive setup wouldnt be a good idea!
 * @param {WebSocket} ws - The WebSocket connection.
 * @return {void} No return value.
 */
function startHeartbeat(ws) {
  const sendPing = () => {
    if (ws.readyState === ws.OPEN) {
      if (pongReceived) {
        console.log('Pong response received, Sending new ping!');
        ws.send(JSON.stringify({ connectionType: 'node', messageType: 'ping' }));
        pongReceived = false; // Reset pongReceived flag
      } else {
        console.log('Previous ping response not received, skipping current ping');
        // Handle scenario where previous ping response was not received before the next ping
      }
    }
  };
  // Start the heartbeat
  heartbeatIntervalId = setInterval(sendPing, 30000);
}

function stopHeartbeat() {
  clearInterval(heartbeatIntervalId);
  heartbeatIntervalId = null;
}

async function signChallengeResponse(challenge) {
  try {
    await calculateCombinedHash();
    const answer = await calculateCombinedHashScrambled(challenge.c, challenge.c2);
    const checksum = await calculateCombinedHash();
    const key2 = {
      scrambled: answer,
      checksum: checksum
    }
    const signedResponse = jwt.sign(
      {
        publicKey: nodeKeyPair.publicKey,
        challenge: key2
      },
      nodeKeyPair.privateKey,
      { algorithm: 'RS256' }
    );

    const decoded = jwt.verify(signedResponse, nodeKeyPair.publicKey, { algorithm: 'RS256' });
    if (isEqual(decoded.challenge.checksum, key2.checksum)) {
      if (isEqual(answer, decoded.challenge.scrambled)){
        console.log('Scramble is verified!!!!!!! Wahooo');
      }
      console.log('DECODED VERIFIED!');
    }

    return signedResponse;
  } catch (error) {
    console.error('Error during signing/verification:', error);
    //throw error; // Rethrow the error to handle it at the higher level
  }
}
// Optional legacy WebSocket gateway (not required for decentralized P2P operation)
async function startGateway(){
  const gatewayUrl = (configjson.websocket_gateway || '').trim();
  if (!gatewayUrl) {
    console.log('No legacy websocket_gateway configured; running in pure decentralized P2P mode.');
    return;
  }
  const test = new Notification();
  test.title = "Optional Gateway WebSocket";
  test.body = "Connecting to configured optional gateway. Decentralized discovery (WebRTC, STUN/TURN, trackers, libp2p) remains active regardless.";
  test.show();
  let mac;
  try {
    const macAddress = getmac.default();
    mac = macAddress;
    console.log('MAC Address:', macAddress);
  } catch (error) {
    console.error('Error:', error.message);
    return;
  }

  try {
    const wsGateway = new WebSocket(gatewayUrl);
    eventsWebsocket = wsGateway;
    wsGateway.on('open', () => {
      // Perform Handshake
      const handshakeData = {
        connectionType: 'electron-node',
        messageType: 'handshake',
        publicKey: nodeKeyPair.publicKey,
      };

      wsGateway.send(JSON.stringify(handshakeData));
    });

    wsGateway.on('message', async (event) => {
      try {

        const data = JSON.parse(event);
        if (data.connectionType === 'gateway')
        if (data.messageType === 'pong') {
          console.log('Pong received!');
          pongReceived = true;
        }

        if (data.messageType === 'challenge'){
            const response = await signChallengeResponse(data.challenge);
            // Send the signed response to the gateway
            wsGateway.send(JSON.stringify({connectionType: 'electron-node', messageType: 'response', signedResponse: response }));
        }

        if (data.messageType === 'handshake_ack'){
          const key = await calculateCombinedHash();
          var message;
            message = {
              connectionType: 'electron-node',
              messageType: 'Initialize',
              domain: configjson.domain,
              port: 443,
              key: key
            }
          wsGateway.send(JSON.stringify(message));
          console.log('WebSocket Gateway connection established');
          retries = 0;
          logConnection({ type: 'websocket', action: 'connected', peer: 'gateway', detail: gatewayUrl });
          startHeartbeat(wsGateway);
          if (contentAnnouncer) {
            contentAnnouncer.setGateway(wsGateway);
            contentAnnouncer.scheduleAnnounce();
          }
        }
        console.log(data);
      }catch(error){
        console.log(error);
      }
    });

    // Without a handler an unreachable gateway is an uncaught exception; 'close' still fires and retries.
    wsGateway.on('error', (err) => console.log('Optional gateway connection error (P2P continues):', err.message));

    wsGateway.on('close', (event) =>{
      console.log('Optional WebSocket Gateway connection closed (decentralized P2P continues)');
      logConnection({ type: 'websocket', action: 'disconnected', peer: 'gateway' });
      stopHeartbeat();
      if (!p2pRunning) return; // stopped by the user
      if (retries < 10){
        retries = retries + 1;
        var delay = Math.min(1000 * Math.pow(2, retries), 60000);
        console.log('Reconnecting to optional gateway in ' + delay + 'ms (attempt ' + retries + '/10)');
        setTimeout(function() { if (p2pRunning) startGateway(); }, delay);
      }else{
        console.log('Max retries reached on optional gateway; continuing in pure P2P mode.');
        return;
      }
    });
  }catch(e){
    console.log(e);
  }
}

module.exports = {
  startStopP2P,
  s,
  startP2PService,
  startNetworkProvider,
  setRole,
  setAllRoles,
  setWebRTC,
  applySettings,
  getServiceStatus,
  onStateChange,
  moderation,
  ensureLocalApiServer,
  refreshSharedContent,
  getActiveHttpPort: () => activeHttpPort,
  getSecurityDashboardData,
  getNetworkOverviewData,
  runSecurityAudit: () => securityAdvisor.runAudit(),
  autoHardenSecurity: () => securityAdvisor.autoHarden(),
  diagnoseConnectivity: () => easyConnect.diagnose(),
  startQuickTunnel: () => easyConnect.startQuickTunnel(),
  stopQuickTunnel: () => easyConnect.stopQuickTunnel(),
  runFileIntegrityScan
};
