'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { detectPublicAddress } = require('./reachability');
const { PREBUNDLED_STUN_SERVERS } = require('./ice-servers');

function findCloudflaredBinary(baseDir) {
  const candidates = [];
  if (process.env.CLOUDFLARED_BIN) candidates.push(process.env.CLOUDFLARED_BIN);
  const binName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  if (baseDir) {
    candidates.push(path.join(baseDir, 'cloudflared', 'bin', binName));
    candidates.push(path.join(baseDir, 'cloudflared', binName));
  }
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch (_) {}
  }
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, ['cloudflared'], { encoding: 'utf8', timeout: 3000 }).trim();
    if (out) return out.split(/\r?\n/)[0].trim();
  } catch (_) {}
  return null;
}

/**
 * Zero-Networking-Knowledge Connectivity Assistant ("Easy Connect").
 *
 * Helps non-technical users provide media and infrastructure with zero manual
 * port forwarding:
 * 1. Diagnoses public STUN reachability, NAT readiness, outbound public WebTorrent
 *    trackers, public MQTT WebSocket mesh, libp2p circuit relays, and UPnP/NAT-PMP.
 * 2. Offers one-click Cloudflare Quick Tunnel (trycloudflare.com, zero account)
 *    for users behind CGNAT who want to volunteer a public wss:// signaling gateway.
 */
class EasyConnectAssistant extends EventEmitter {
  constructor(options = {}) {
    super();
    this.baseDir = options.baseDir || path.join(__dirname, '..');
    this.getPublicNetwork = options.getPublicNetwork || (() => null);
    this.getPortMapper = options.getPortMapper || (() => null);
    this.getNodeRoles = options.getNodeRoles || (() => null);
    this.getIceRegistry = options.getIceRegistry || (() => null);
    this.getConfig = options.getConfig || (() => ({}));
    this.updateConfig = options.updateConfig || null;
    this.startSignalingRole = options.startSignalingRole || null;
    this.tunnelProcess = null;
    this.tunnelUrl = null;
    this.lastDiagnosis = null;
  }

  hasQuickTunnelBinary() {
    return !!findCloudflaredBinary(this.baseDir);
  }

  async diagnose() {
    const cfg = this.getConfig() || {};
    const pubNet = this.getPublicNetwork();
    const netStatus = pubNet ? pubNet.getStatus() : null;
    const mapper = this.getPortMapper();
    const roles = this.getNodeRoles();
    const iceReg = this.getIceRegistry();
    // Advanced/manual config is surfaced for operator visibility only; never executed.
    // SECURITY: manual tunnel command is stored as operator-provided text and is not run.
    const advanced = (cfg && cfg.advanced) || {};

    let stunIp = '';
    try {
      stunIp = await detectPublicAddress(cfg.stun_servers && cfg.stun_servers.length ? cfg.stun_servers : PREBUNDLED_STUN_SERVERS);
    } catch (_) {}

    let routerInfo = null;
    if (mapper) {
      try {
        const ext = await mapper.externalAddress();
        routerInfo = {
          protocol: mapper.protocolUsed || 'UPnP/NAT-PMP',
          address: ext.address,
          trulyPublic: ext.public,
          mappedPorts: mapper.getStatus()
        };
      } catch (_) {}
    }

    const trackersConnected = netStatus ? netStatus.trackers : 0;
    const mqttConnected = netStatus && typeof netStatus.mqttBrokers === 'number' ? netStatus.mqttBrokers : 0;
    const libp2pReady = Boolean(netStatus && netStatus.libp2p && netStatus.libp2p.started);
    const volunteerRelays = pubNet ? pubNet.iceServers().filter(s => String(s.urls).startsWith('turn:')).length : 0;
    const volunteerStun = pubNet ? pubNet.iceServers().filter(s => String(s.urls).startsWith('stun:')).length : 0;

    const zeroPortReady = Boolean(stunIp || trackersConnected > 0 || mqttConnected > 0 || libp2pReady);
    let natTier = 'Zero-Config Outbound Mesh';
    let plainSummary = 'Ready to share! Your node uses outbound WebRTC hole-punching and public rendezvous servers — no router setup or port forwarding needed.';

    if (routerInfo && routerInfo.trulyPublic) {
      natTier = `Direct Router Mapping (${routerInfo.protocol})`;
      plainSummary = `Optimal connectivity! Your router automatically opened ports via ${routerInfo.protocol} at ${routerInfo.address}.`;
    } else if (routerInfo && !routerInfo.trulyPublic) {
      natTier = 'Carrier-Grade NAT (Shared ISP IP)';
      plainSummary = 'Your ISP shares one public IP across homes (CGNAT), so router port-forwarding cannot work — DBlockbuster automatically routes around this using outbound WebTorrent trackers, MQTT mesh, libp2p relays, and STUN/TURN!';
    } else if (!stunIp && !zeroPortReady) {
      natTier = 'Offline / Starting Up';
      plainSummary = 'Start Media Providing to connect automatically to public trackers, STUN servers, and the decentralized mesh.';
    }

    const result = {
      checkedAt: Date.now(),
      zeroPortReady,
      publicIpDetected: stunIp || null,
      natTier,
      plainSummary,
      transports: {
        publicStun: { active: !!stunIp, servers: (iceReg ? iceReg.stunServers.length : PREBUNDLED_STUN_SERVERS.length) + volunteerStun },
        webtorrentTrackers: { connected: trackersConnected },
        mqttWebSocketMesh: { connected: mqttConnected },
        libp2pRelayDht: { active: libp2pReady },
        autoPortMapping: routerInfo || { enabled: !!cfg.auto_port_mapping, mappedPorts: [] },
        volunteerTurnRelays: { discovered: volunteerRelays },
        quickTunnel: {
          available: this.hasQuickTunnelBinary(),
          running: !!this.tunnelProcess,
          url: this.tunnelUrl
        }
      },
      // Advanced/manual operator settings (informational; not executed by the app).
      advanced: {
        portForwardingRule: typeof advanced.port_forwarding_rule === 'string' ? advanced.port_forwarding_rule : '',
        tunnelCommandConfigured: typeof advanced.tunnel_command === 'string' && advanced.tunnel_command.trim().length > 0
      },
      roles: roles ? roles.getStatus() : null
    };

    this.lastDiagnosis = result;
    return result;
  }

  /**
   * Starts a zero-account Cloudflare Quick Tunnel (wss://*.trycloudflare.com)
   * pointing to the local SignalingGateway so users behind NAT/CGNAT can host
   * a public volunteer gateway with zero port forwarding.
   */
  async startQuickTunnel() {
    if (this.tunnelProcess && this.tunnelUrl) {
      return { ok: true, url: this.tunnelUrl };
    }
    const bin = findCloudflaredBinary(this.baseDir);
    if (!bin) {
      return {
        ok: false,
        error: 'cloudflared binary is not installed on this system. Media providing still works automatically with zero port forwarding via WebTorrent trackers, MQTT mesh, and libp2p!'
      };
    }

    if (typeof this.startSignalingRole === 'function') {
      await this.startSignalingRole();
    }
    const roles = this.getNodeRoles();
    const port = (roles && roles.signaling && roles.signaling.port) || 8787;

    return new Promise((resolve) => {
      let settled = false;
      const child = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
        stdio: ['ignore', 'pipe', 'pipe']
      });
      this.tunnelProcess = child;

      const finish = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };

      const onData = (chunk) => {
        const text = chunk.toString();
        const match = text.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)/i);
        if (match) {
          const wssUrl = `wss://${match[1]}`;
          this.tunnelUrl = wssUrl;
          if (typeof this.updateConfig === 'function') {
            this.updateConfig(cfg => {
              cfg.node_roles = cfg.node_roles || {};
              cfg.node_roles.signaling = { ...(cfg.node_roles.signaling || {}), enabled: true, port, public_url: wssUrl };
            });
          }
          if (roles && roles.config && roles.config.signaling) {
            roles.config.signaling.public_url = wssUrl;
            if (typeof roles._publish === 'function') roles._publish();
          }
          this.emit('tunnel-ready', { url: wssUrl });
          finish({ ok: true, url: wssUrl });
        }
      };

      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', err => {
        this.tunnelProcess = null;
        this.tunnelUrl = null;
        finish({ ok: false, error: err.message });
      });
      child.on('exit', () => {
        this.tunnelProcess = null;
        this.tunnelUrl = null;
        this.emit('tunnel-stopped');
      });

      const timer = setTimeout(() => {
        if (!this.tunnelUrl) {
          this.stopQuickTunnel();
          finish({ ok: false, error: 'Timed out waiting for Quick Tunnel URL' });
        }
      }, 15000);
      if (timer.unref) timer.unref();
    });
  }

  stopQuickTunnel() {
    if (this.tunnelProcess) {
      try { this.tunnelProcess.kill('SIGINT'); } catch (_) {}
      this.tunnelProcess = null;
    }
    this.tunnelUrl = null;
    const roles = this.getNodeRoles();
    if (roles && roles.config && roles.config.signaling && /\.trycloudflare\.com$/i.test(roles.config.signaling.public_url || '')) {
      roles.config.signaling.public_url = '';
      if (typeof roles._publish === 'function') roles._publish();
    }
    return { ok: true };
  }
}

module.exports = { EasyConnectAssistant, findCloudflaredBinary };
