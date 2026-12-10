'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

/**
 * Built-in hash-chained AuditLogger fallback used only if @dblockbuster/security
 * cannot be resolved from node_modules or extracted from vendor/.
 */
class BuiltinAuditLogger {
  constructor(config = {}) {
    this.entries = [];
    this.maxEntries = config.maxEntries || 5000;
    this.hashChain = null;
    this.entryCount = 0;
  }

  log(category, action, details = {}) {
    let cat = category;
    let act = action;
    let det = details;
    if (category && typeof category === 'object' && !Array.isArray(category)) {
      cat = category.category || 'system';
      act = category.action || 'event';
      const inner = category.details && typeof category.details === 'object' ? category.details : {};
      const { category: _c, action: _a, details: _d, ...rest } = category;
      det = { ...rest, ...inner };
    } else if (typeof category === 'string' && action && typeof action === 'object' && !Array.isArray(action)) {
      cat = 'integrity';
      act = category;
      det = action;
    }
    det = det && typeof det === 'object' ? det : {};
    const entry = {
      id: this.entryCount++,
      timestamp: Date.now(),
      category: String(cat || 'system'),
      action: String(act || 'event'),
      peerId: det.peerId || null,
      ip: det.ip || null,
      detail: det.detail || null,
      details: det,
      severity: det.severity || 'info',
      previousHash: this.hashChain
    };
    entry.hash = crypto.createHash('sha256').update(JSON.stringify({
      id: entry.id,
      timestamp: entry.timestamp,
      category: entry.category,
      action: entry.action,
      previousHash: entry.previousHash
    })).digest('hex');
    this.hashChain = entry.hash;
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
    return entry;
  }

  getEntries() {
    return this.entries.slice();
  }

  verifyChain() {
    for (let i = 1; i < this.entries.length; i++) {
      if (this.entries[i].previousHash !== this.entries[i - 1].hash) {
        return { valid: false, reason: 'chain_broken', brokenAt: this.entries[i].id };
      }
    }
    return { valid: true, entriesVerified: this.entries.length };
  }

  getStats() {
    return { totalEntries: this.entries.length, chainHead: this.hashChain };
  }
}

/**
 * Resolves @dblockbuster/security reliably across dev, packaged Electron ASAR,
 * or fresh clones by falling back to extracting vendor/dblockbuster-security-*.tgz.
 */
function loadSecuritySuite(options = {}) {
  const baseDir = options.baseDir || path.join(__dirname, '..');
  const dataDir = options.dataDir || path.join(baseDir, '.dblockbuster');
  let pkg = null;
  let source = null;
  let loadError = null;

  // 1. Standard module resolution
  const candidates = [
    '@dblockbuster/security',
    path.join(baseDir, 'node_modules', '@dblockbuster', 'security'),
    path.join(dataDir, 'vendor-security', 'package')
  ];

  for (const target of candidates) {
    try {
      pkg = require(target);
      source = target === '@dblockbuster/security' ? 'node_modules' : target;
      break;
    } catch (err) {
      loadError = err.message;
    }
  }

  // 2. Auto-extract vendored tarball if node_modules didn't have it unpacked
  if (!pkg) {
    try {
      const vendorDir = path.join(baseDir, 'vendor');
      if (fs.existsSync(vendorDir)) {
        const tgz = fs.readdirSync(vendorDir).find(f => f.startsWith('dblockbuster-security-') && f.endsWith('.tgz'));
        if (tgz) {
          const extractDir = path.join(dataDir, 'vendor-security');
          fs.mkdirSync(extractDir, { recursive: true });
          execFileSync('tar', ['-xzf', path.join(vendorDir, tgz), '-C', extractDir], { timeout: 10000 });
          pkg = require(path.join(extractDir, 'package'));
          source = 'vendor-extracted';
          loadError = null;
        }
      }
    } catch (err) {
      loadError = err.message;
    }
  }

  // Patch older AuditLogger builds if getEntries or object-form log is missing
  if (pkg && pkg.AuditLogger) {
    const proto = pkg.AuditLogger.prototype;
    if (typeof proto.getEntries !== 'function') {
      proto.getEntries = function () { return Array.isArray(this.entries) ? this.entries.slice() : []; };
    }
    const origLog = proto.log;
    if (typeof origLog === 'function' && !origLog._dbbPatched) {
      const wrapped = function (category, action, details) {
        if (category && typeof category === 'object' && !Array.isArray(category)) {
          const inner = category.details && typeof category.details === 'object' ? category.details : {};
          const { category: cat, action: act, details: _d, ...rest } = category;
          const merged = { ...rest, ...inner };
          const entry = origLog.call(this, cat || 'system', act || 'event', merged);
          if (entry && !entry.details) entry.details = merged;
          return entry;
        }
        if (typeof category === 'string' && action && typeof action === 'object' && !Array.isArray(action)) {
          const entry = origLog.call(this, 'integrity', category, action);
          if (entry && !entry.details) entry.details = action;
          return entry;
        }
        const entry = origLog.call(this, category, action, details);
        if (entry && !entry.details && details && typeof details === 'object') entry.details = details;
        return entry;
      };
      wrapped._dbbPatched = true;
      proto.log = wrapped;
    }
  }

  const maxEntries = options.maxAuditEntries || parseInt(process.env.AUDIT_MAX_ENTRIES, 10) || 5000;
  const auditLog = pkg && pkg.AuditLogger
    ? new pkg.AuditLogger({ maxEntries })
    : new BuiltinAuditLogger({ maxEntries });

  const threatDetector = pkg && pkg.ThreatDetector
    ? new pkg.ThreatDetector({ maxFailedAuthPerMinute: 8, maxMessagesPerSecond: 60 })
    : null;

  const ipReputation = pkg && pkg.IPReputationTracker
    ? new pkg.IPReputationTracker()
    : null;

  const signalingLimiter = pkg && pkg.SignalingRateLimiter
    ? new pkg.SignalingRateLimiter(60, 20)
    : null;

  auditLog.log({
    category: 'security',
    action: pkg ? 'package-loaded' : 'fallback-loaded',
    details: {
      source: source || 'builtin-fallback',
      threatDetector: !!threatDetector,
      ipReputation: !!ipReputation,
      signalingLimiter: !!signalingLimiter
    }
  });

  return {
    security: pkg,
    packageLoaded: !!pkg,
    source: source || 'builtin-fallback',
    loadError,
    auditLog,
    threatDetector,
    ipReputation,
    signalingLimiter,
    modules: pkg ? Object.keys(pkg) : ['BuiltinAuditLogger']
  };
}

module.exports = { loadSecuritySuite, BuiltinAuditLogger };
