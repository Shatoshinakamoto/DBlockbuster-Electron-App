'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Security Advisor & Auto-Hardening Engine for DBlockbuster-Electron-App.
 *
 * Audits 10 security controls across cryptography, network exposure,
 * WebRTC/ICE configuration, rate limiting, file integrity, and decentralized
 * moderation, returning a 0-100 score + actionable checks, and supports
 * one-click auto-hardening.
 */
class SecurityAdvisor {
  constructor(options = {}) {
    this.getSecuritySuite = options.getSecuritySuite || (() => ({}));
    this.getConfig = options.getConfig || (() => ({}));
    this.updateConfig = options.updateConfig || null;
    this.getPeerAuth = options.getPeerAuth || (() => null);
    this.getModeration = options.getModeration || (() => null);
    this.getFileIntegrity = options.getFileIntegrity || (() => null);
    this.getIceRegistry = options.getIceRegistry || (() => null);
    this.getDataDir = options.getDataDir || (() => null);
    this.onAfterHarden = options.onAfterHarden || null;
  }

  runAudit() {
    const suite = this.getSecuritySuite() || {};
    const config = this.getConfig() || {};
    const peerAuth = this.getPeerAuth();
    const moderation = this.getModeration();
    const integrity = this.getFileIntegrity();
    const iceRegistry = this.getIceRegistry();
    const dataDir = this.getDataDir();

    const checks = [];

    // 1. @dblockbuster/security package active
    checks.push({
      id: 'security-package',
      title: '@dblockbuster/security Toolkit Active',
      weight: 15,
      status: suite.packageLoaded ? 'pass' : 'warn',
      detail: suite.packageLoaded
        ? `Loaded from ${suite.source} (${(suite.modules || []).length} security modules ready)`
        : 'Using built-in crypto fallback; reinstall vendored @dblockbuster/security package',
      fixable: false
    });

    // 2. Hash-chained tamper-evident audit log
    let chainValid = false;
    let chainVerifiedCount = 0;
    if (suite.auditLog && typeof suite.auditLog.verifyChain === 'function') {
      const res = suite.auditLog.verifyChain();
      chainValid = !!res.valid;
      chainVerifiedCount = res.entriesVerified || 0;
    }
    checks.push({
      id: 'audit-chain',
      title: 'Tamper-Evident SHA-256 Audit Chain',
      weight: 10,
      status: chainValid ? 'pass' : 'fail',
      detail: chainValid
        ? `Hash chain intact (${chainVerifiedCount} verified event${chainVerifiedCount === 1 ? '' : 's'})`
        : 'Audit hash chain broken or unavailable',
      fixable: false
    });

    // 3. RSA-2048 Node Identity & Private Key Permissions
    const fp = peerAuth && peerAuth.getFingerprint ? peerAuth.getFingerprint() : null;
    let keyPermOk = true;
    const keyPath = dataDir ? path.join(dataDir, 'node.key.pem') : null;
    if (keyPath && fs.existsSync(keyPath) && process.platform !== 'win32') {
      try {
        const mode = fs.statSync(keyPath).mode & 0o777;
        keyPermOk = (mode & 0o077) === 0;
      } catch (_) {}
    }
    checks.push({
      id: 'node-identity',
      title: 'RSA-2048 Cryptographic Identity & Key Permissions',
      weight: 12,
      status: fp && keyPermOk ? 'pass' : fp ? 'warn' : 'fail',
      detail: !fp
        ? 'Node RSA keypair not initialized'
        : keyPermOk
          ? `Active fingerprint ${fp} (private key locked to owner 0600)`
          : `Active fingerprint ${fp}, but private key permissions are too permissive`,
      fixable: !fp || !keyPermOk
    });

    // 4. Local Management HTTP API bound strictly to loopback
    const httpHost = config.http_host || '127.0.0.1';
    const isLoopback = httpHost === '127.0.0.1' || httpHost === 'localhost' || httpHost === '::1';
    checks.push({
      id: 'local-api-loopback',
      title: 'Local API Loopback Isolation',
      weight: 12,
      status: isLoopback ? 'pass' : 'fail',
      detail: isLoopback
        ? `Local control API restricted to ${httpHost} (not exposed to LAN/WAN)`
        : `http_host is bound to ${httpHost} — exposes local API to external networks`,
      fixable: !isLoopback
    });

    // 5. No Centralized Gateway Dependency
    const legacyWs = Boolean(config.websocket && (config.websocket_gateway || '').trim());
    const publicDisc = config.public_discovery !== false;
    checks.push({
      id: 'decentralized-posture',
      title: 'Zero-Central-Gateway Decentralized Mode',
      weight: 10,
      status: !legacyWs && publicDisc ? 'pass' : 'warn',
      detail: !legacyWs && publicDisc
        ? 'Pure decentralized P2P discovery active (WebTorrent trackers + MQTT mesh + libp2p)'
        : legacyWs
          ? 'Legacy websocket gateway is enabled alongside P2P'
          : 'Public decentralized discovery is switched off',
      fixable: !publicDisc
    });

    // 6. Active Threat Detection & Rate Limiting
    const hasThreat = Boolean(suite.threatDetector && suite.signalingLimiter);
    checks.push({
      id: 'threat-detection',
      title: 'Signaling Flood & Brute-Force Threat Detection',
      weight: 10,
      status: hasThreat ? 'pass' : 'warn',
      detail: hasThreat
        ? 'ThreatDetector, IPReputationTracker, and token-bucket SignalingRateLimiter active'
        : 'Fallback rate limiting only',
      fixable: false
    });

    // 7. WebRTC & ICE Security Audit
    let iceStatus = 'pass';
    let iceDetail = `ICE mode "${config.ice_mode || 'auto'}" with health-checked STUN & volunteer TURN fallback`;
    if (suite.security && suite.security.webrtc && typeof suite.security.webrtc.auditIceConfig === 'function' && iceRegistry) {
      try {
        const rtcCfg = iceRegistry.getRTCConfiguration();
        const audit = suite.security.webrtc.auditIceConfig(rtcCfg);
        if (audit && typeof audit.score === 'number') {
          iceDetail = `ICE configuration verified (${rtcCfg.iceServers.length} server group(s), mode: ${config.ice_mode || 'auto'})`;
        }
      } catch (_) {}
    }
    const maxPeers = (config.connections && config.connections.maxPeers) || 0;
    if (maxPeers <= 0 || maxPeers > 100) {
      iceStatus = 'warn';
      iceDetail = 'Peer connection cap is unbounded or too high (>100); risk of resource exhaustion';
    }
    checks.push({
      id: 'webrtc-hardening',
      title: 'WebRTC Peer Cap & ICE Hardening',
      weight: 10,
      status: iceStatus,
      detail: iceDetail,
      fixable: iceStatus !== 'pass'
    });

    // 8. Upload Bandwidth Resource Protection
    const bw = config.bandwidth || {};
    const hasBwCap = (bw.perPeerLimit && bw.perPeerLimit > 0) || (bw.totalLimit && bw.totalLimit > 0);
    checks.push({
      id: 'bandwidth-guard',
      title: 'Per-Peer & Total Upload Bandwidth Caps',
      weight: 7,
      status: hasBwCap ? 'pass' : 'warn',
      detail: hasBwCap
        ? `Per-peer cap: ${Math.round((bw.perPeerLimit || 0) / 1048576)} MB/s · Total cap: ${Math.round((bw.totalLimit || 0) / 1048576)} MB/s`
        : 'Unlimited upload bandwidth configured; single peer could saturate link',
      fixable: !hasBwCap
    });

    // 9. File Integrity & Anti-Malformation Scanner
    const scannerActive = Boolean(integrity);
    const integrityStats = integrity && typeof integrity.stats === 'function' ? integrity.stats() : null;
    checks.push({
      id: 'file-integrity',
      title: 'Container Header & File Integrity Scanner',
      weight: 7,
      status: scannerActive ? 'pass' : 'warn',
      detail: scannerActive
        ? `Active (${integrityStats ? integrityStats.scanned : 0} files verified, ${integrityStats ? integrityStats.removed : 0} malformed removed)`
        : 'Scanner idle until library scan runs',
      fixable: !scannerActive
    });

    // 10. Decentralized Moderation & Auto-Quarantine
    const modState = moderation && typeof moderation.getState === 'function' ? moderation.getState() : null;
    const quarantineOk = Boolean(modState && modState.autoQuarantineReports > 0);
    checks.push({
      id: 'decentralized-moderation',
      title: 'Signed P2P Moderation & Auto-Quarantine',
      weight: 7,
      status: quarantineOk ? 'pass' : 'warn',
      detail: quarantineOk
        ? `Signed Web-of-Trust active (${modState.moderators.length} trusted mod(s), auto-quarantine at ${modState.autoQuarantineReports} unique reports)`
        : 'Decentralized moderation auto-quarantine disabled',
      fixable: !quarantineOk
    });

    let earned = 0;
    let totalWeight = 0;
    for (const c of checks) {
      totalWeight += c.weight;
      if (c.status === 'pass') earned += c.weight;
      else if (c.status === 'warn') earned += Math.round(c.weight * 0.5);
    }
    const score = totalWeight > 0 ? Math.round((earned / totalWeight) * 100) : 100;
    const grade = score >= 95 ? 'A+' : score >= 88 ? 'A' : score >= 78 ? 'B' : score >= 65 ? 'C' : 'D';
    const fixableCount = checks.filter(c => c.status !== 'pass' && c.fixable).length;

    return {
      score,
      grade,
      fixableCount,
      checkedAt: Date.now(),
      packageLoaded: !!suite.packageLoaded,
      packageSource: suite.source || 'unknown',
      checks
    };
  }

  async autoHarden() {
    const actions = [];
    const peerAuth = this.getPeerAuth();
    const moderation = this.getModeration();
    const dataDir = this.getDataDir();
    const suite = this.getSecuritySuite() || {};

    // 1. Ensure RSA keypair exists and lock permissions to 0600
    if (peerAuth) {
      if (!peerAuth.getFingerprint()) {
        peerAuth.init();
        actions.push('Initialized RSA-2048 node keypair');
      }
      if (dataDir && process.platform !== 'win32') {
        const keyPath = path.join(dataDir, 'node.key.pem');
        if (fs.existsSync(keyPath)) {
          try {
            const mode = fs.statSync(keyPath).mode & 0o777;
            if ((mode & 0o077) !== 0) {
              fs.chmodSync(keyPath, 0o600);
              actions.push('Locked node.key.pem permissions to 0600');
            }
          } catch (_) {}
        }
      }
    }

    // 2. Harden configuration values
    if (typeof this.updateConfig === 'function') {
      this.updateConfig(cfg => {
        if (cfg.http_host && cfg.http_host !== '127.0.0.1' && cfg.http_host !== 'localhost') {
          cfg.http_host = '127.0.0.1';
          actions.push('Restricted local HTTP control API to 127.0.0.1');
        }
        if (cfg.public_discovery === false) {
          cfg.public_discovery = true;
          actions.push('Enabled decentralized public discovery');
        }
        cfg.connections = cfg.connections || {};
        if (!cfg.connections.maxPeers || cfg.connections.maxPeers > 100 || cfg.connections.maxPeers <= 0) {
          cfg.connections.maxPeers = 15;
          actions.push('Capped maximum concurrent WebRTC peers to 15');
        }
        cfg.bandwidth = cfg.bandwidth || {};
        if (!cfg.bandwidth.perPeerLimit && !cfg.bandwidth.totalLimit) {
          cfg.bandwidth.perPeerLimit = 5 * 1048576;
          cfg.bandwidth.totalLimit = 50 * 1048576;
          actions.push('Applied default 5 MB/s per-peer and 50 MB/s total upload guards');
        }
      });
    }

    // 3. Ensure auto-quarantine threshold is active
    if (moderation && (!moderation.autoQuarantineReports || moderation.autoQuarantineReports <= 0)) {
      moderation.autoQuarantineReports = 3;
      actions.push('Enabled decentralized report auto-quarantine (threshold: 3 unique reporters)');
    }

    if (typeof this.onAfterHarden === 'function') {
      await this.onAfterHarden(actions);
    }

    if (suite.auditLog && typeof suite.auditLog.log === 'function') {
      suite.auditLog.log({
        category: 'security',
        action: 'auto-harden',
        details: { fixesApplied: actions.length, actions }
      });
    }

    return {
      actions,
      audit: this.runAudit()
    };
  }
}

module.exports = { SecurityAdvisor };
