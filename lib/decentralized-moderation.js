'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const RECORD_TYPES = new Set([
  'ban-peer',
  'unban-peer',
  'block-content',
  'unblock-content',
  'flag-node',
  'unflag-node',
  'report'
]);

const MAX_RECORDS = 2000;
const MAX_REPORTS = 500;
const DEFAULT_BAN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const DEFAULT_AUTO_QUARANTINE_REPORTS = 3;

function fingerprintOf(publicKeyPem) {
  if (!publicKeyPem || typeof publicKeyPem !== 'string') return null;
  return crypto.createHash('sha256').update(publicKeyPem.trim()).digest('hex').substring(0, 16);
}

function canonicalPayload(record) {
  return JSON.stringify({
    id: record.id,
    type: record.type,
    target: record.target,
    reason: record.reason || '',
    details: record.details || '',
    issuerFingerprint: record.issuerFingerprint,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt || null
  });
}

function verifySignedRecord(record) {
  if (!record || typeof record !== 'object') return false;
  if (!RECORD_TYPES.has(record.type)) return false;
  if (typeof record.id !== 'string' || !record.id || record.id.length > 128) return false;
  if (typeof record.target !== 'string' || !record.target || record.target.length > 256) return false;
  if (typeof record.createdAt !== 'number' || !Number.isFinite(record.createdAt)) return false;
  if (typeof record.issuerPublicKey !== 'string' || !record.issuerPublicKey.startsWith('-----BEGIN PUBLIC KEY-----')) return false;
  if (typeof record.signature !== 'string' || !record.signature) return false;
  const expectedFp = fingerprintOf(record.issuerPublicKey);
  if (expectedFp !== record.issuerFingerprint) return false;
  try {
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(canonicalPayload(record));
    return verifier.verify(record.issuerPublicKey, record.signature, 'base64');
  } catch (_) {
    return false;
  }
}

/**
 * Decentralized moderation and administration engine.
 *
 * Works with zero central gateway:
 * - Every node signs its moderation actions (peer bans, content blocks, node flags)
 *   with its RSA-2048 keypair (shared with PeerAuthManager or generated locally).
 * - Operators control their own trusted moderator list (Web of Trust) and quorum.
 * - Signed records and viewer/peer reports gossip over WebRTC data channels and
 *   volunteer SignalingGateways.
 * - Enforcement happens locally in WebRTCRelay, SignalingGateway, and NodeDirectory.
 */
class DecentralizedModeration extends EventEmitter {
  constructor(options = {}) {
    super();
    this.dataDir = options.dataDir || null;
    this.storagePath = options.storagePath || (this.dataDir ? path.join(this.dataDir, 'moderation.json') : null);
    this.peerAuth = options.peerAuth || null;
    this.auditLog = options.auditLog || null;
    this.keyPair = options.keyPair || null;
    this.quorum = Math.max(1, options.quorum || 1);
    this.autoQuarantineReports = options.autoQuarantineReports === undefined
      ? DEFAULT_AUTO_QUARANTINE_REPORTS
      : options.autoQuarantineReports;

    // fingerprint -> { fingerprint, publicKey, name, role, addedAt }
    this.trustedModerators = new Map();
    // id -> signed record
    this.records = new Map();
    // id -> report object (signed or unsigned viewer report)
    this.reports = new Map();

    // Computed effective state (rebuilt from records)
    this._bannedPeers = new Map();     // peerId -> { reason, issuer, createdAt, expiresAt }
    this._blockedContent = new Map();  // contentKey -> { reason, issuer, createdAt, expiresAt }
    this._blockedNodes = new Map();    // url -> { reason, issuer, createdAt, expiresAt }
  }

  init() {
    if (!this.keyPair) {
      if (this.peerAuth) {
        if (!this.peerAuth.keyPair) this.peerAuth.init();
        this.keyPair = this.peerAuth.keyPair;
      } else {
        this.keyPair = crypto.generateKeyPairSync('rsa', {
          modulusLength: 2048,
          publicKeyEncoding: { type: 'spki', format: 'pem' },
          privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
        });
      }
    }

    const ownFp = this.getFingerprint();
    this.trustedModerators.set(ownFp, {
      fingerprint: ownFp,
      publicKey: this.keyPair.publicKey,
      name: 'Local Admin',
      role: 'admin',
      local: true,
      addedAt: Date.now()
    });

    this.load();
    this._recompute();
    return this;
  }

  getFingerprint() {
    return this.keyPair ? fingerprintOf(this.keyPair.publicKey) : null;
  }

  getPublicKey() {
    return this.keyPair ? this.keyPair.publicKey : null;
  }

  addTrustedModerator(publicKeyPem, meta = {}) {
    const fp = fingerprintOf(publicKeyPem);
    if (!fp || !publicKeyPem.trim().startsWith('-----BEGIN PUBLIC KEY-----')) {
      throw new Error('Valid PEM public key required');
    }
    const entry = {
      fingerprint: fp,
      publicKey: publicKeyPem.trim(),
      name: String(meta.name || `Moderator ${fp.slice(0, 8)}`).slice(0, 64),
      role: meta.role === 'admin' ? 'admin' : 'moderator',
      local: fp === this.getFingerprint(),
      addedAt: Date.now()
    };
    this.trustedModerators.set(fp, entry);
    this._recompute();
    this.save();
    this._audit('moderation', 'add-moderator', { fingerprint: fp, name: entry.name, role: entry.role });
    this.emit('changed');
    return entry;
  }

  removeTrustedModerator(fingerprint) {
    if (fingerprint === this.getFingerprint()) return false;
    const removed = this.trustedModerators.delete(fingerprint);
    if (removed) {
      this._recompute();
      this.save();
      this._audit('moderation', 'remove-moderator', { fingerprint });
      this.emit('changed');
    }
    return removed;
  }

  listModerators() {
    return [...this.trustedModerators.values()].map(m => ({
      fingerprint: m.fingerprint,
      name: m.name,
      role: m.role,
      local: !!m.local,
      addedAt: m.addedAt
    }));
  }

  _signRecord(type, target, reason = '', details = '', ttlMs = null) {
    if (!this.keyPair) this.init();
    const now = Date.now();
    const record = {
      id: crypto.randomUUID(),
      type,
      target: String(target).trim().slice(0, 256),
      reason: String(reason || '').slice(0, 200),
      details: String(details || '').slice(0, 500),
      issuerFingerprint: this.getFingerprint(),
      issuerPublicKey: this.keyPair.publicKey,
      createdAt: now,
      expiresAt: ttlMs ? now + ttlMs : null
    };
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(canonicalPayload(record));
    record.signature = signer.sign(this.keyPair.privateKey, 'base64');
    return record;
  }

  _storeRecord(record) {
    if (this.records.has(record.id)) return false;
    this.records.set(record.id, record);
    if (this.records.size > MAX_RECORDS) {
      // Evict oldest records
      const sorted = [...this.records.values()].sort((a, b) => a.createdAt - b.createdAt);
      for (const old of sorted.slice(0, this.records.size - MAX_RECORDS)) {
        this.records.delete(old.id);
      }
    }
    return true;
  }

  banPeer(peerId, reason = 'Banned by moderator', ttlMs = DEFAULT_BAN_TTL_MS) {
    const record = this._signRecord('ban-peer', peerId, reason, '', ttlMs);
    this._storeRecord(record);
    this._recompute();
    this.save();
    this._audit('moderation', 'ban-peer', { peerId: record.target, reason: record.reason });
    this.emit('record-created', record);
    this.emit('peer-banned', { peerId: record.target, reason: record.reason });
    this.emit('changed');
    return record;
  }

  unbanPeer(peerId, reason = 'Unbanned by moderator') {
    const record = this._signRecord('unban-peer', peerId, reason);
    this._storeRecord(record);
    this._recompute();
    this.save();
    this._audit('moderation', 'unban-peer', { peerId: record.target, reason: record.reason });
    this.emit('record-created', record);
    this.emit('changed');
    return record;
  }

  blockContent(contentKey, reason = 'Content blocked by moderator', ttlMs = null) {
    const record = this._signRecord('block-content', contentKey, reason, '', ttlMs);
    this._storeRecord(record);
    this._recompute();
    this.save();
    this._audit('moderation', 'block-content', { contentKey: record.target, reason: record.reason });
    this.emit('record-created', record);
    this.emit('content-blocked', { contentKey: record.target, reason: record.reason });
    this.emit('changed');
    return record;
  }

  unblockContent(contentKey, reason = 'Content unblocked by moderator') {
    const record = this._signRecord('unblock-content', contentKey, reason);
    this._storeRecord(record);
    this._recompute();
    this.save();
    this._audit('moderation', 'unblock-content', { contentKey: record.target, reason: record.reason });
    this.emit('record-created', record);
    this.emit('changed');
    return record;
  }

  flagNode(nodeUrl, reason = 'Node flagged by moderator', ttlMs = DEFAULT_BAN_TTL_MS) {
    const record = this._signRecord('flag-node', nodeUrl, reason, '', ttlMs);
    this._storeRecord(record);
    this._recompute();
    this.save();
    this._audit('moderation', 'flag-node', { url: record.target, reason: record.reason });
    this.emit('record-created', record);
    this.emit('changed');
    return record;
  }

  unflagNode(nodeUrl, reason = 'Node unflagged by moderator') {
    const record = this._signRecord('unflag-node', nodeUrl, reason);
    this._storeRecord(record);
    this._recompute();
    this.save();
    this._audit('moderation', 'unflag-node', { url: record.target, reason: record.reason });
    this.emit('record-created', record);
    this.emit('changed');
    return record;
  }

  /**
   * Accepts a report from a viewer (e.g. Streampal over WebRTC) or another peer.
   * Deduplicates by (reporterId, targetPeerId, contentKey, reason).
   */
  submitReport(report = {}) {
    if (!report || typeof report !== 'object') return null;
    const targetPeerId = report.providerId || report.targetPeerId || report.peerId || null;
    const contentKey = report.contentKey || (report.contentType && report.contentId ? `${report.contentType}:${report.contentId}` : null);
    const reason = String(report.reason || '').trim().slice(0, 128);
    if (!reason || (!targetPeerId && !contentKey)) return null;

    const reporterId = String(report.reporterId || 'anonymous').slice(0, 64);
    const dedupeKey = crypto.createHash('sha256')
      .update(`${reporterId}|${targetPeerId || ''}|${contentKey || ''}|${reason}`)
      .digest('hex')
      .slice(0, 20);

    if (this.reports.has(dedupeKey)) {
      return this.reports.get(dedupeKey);
    }

    const entry = {
      id: typeof report.id === 'string' && report.id.length <= 64 ? report.id : dedupeKey,
      dedupeKey,
      providerId: targetPeerId ? String(targetPeerId).slice(0, 128) : null,
      contentKey: contentKey ? String(contentKey).slice(0, 128) : null,
      reason,
      details: String(report.details || '').slice(0, 500),
      reporterId,
      createdAt: typeof report.createdAt === 'number' ? report.createdAt : Date.now(),
      status: 'open'
    };

    this.reports.set(dedupeKey, entry);
    if (this.reports.size > MAX_REPORTS) {
      const oldest = [...this.reports.values()].sort((a, b) => a.createdAt - b.createdAt);
      for (const r of oldest.slice(0, this.reports.size - MAX_REPORTS)) {
        this.reports.delete(r.dedupeKey);
      }
    }

    this._checkAutoQuarantine(entry);
    this.save();
    this._audit('moderation', 'report-received', {
      id: entry.id,
      providerId: entry.providerId,
      contentKey: entry.contentKey,
      reason: entry.reason
    });
    this.emit('report-received', entry);
    this.emit('changed');
    return entry;
  }

  _checkAutoQuarantine(entry) {
    if (!this.autoQuarantineReports || this.autoQuarantineReports <= 0) return;
    if (entry.providerId && !this.isPeerBanned(entry.providerId)) {
      const uniqueReporters = new Set();
      for (const r of this.reports.values()) {
        if (r.status === 'open' && r.providerId === entry.providerId) {
          uniqueReporters.add(r.reporterId);
        }
      }
      if (uniqueReporters.size >= this.autoQuarantineReports) {
        this.banPeer(
          entry.providerId,
          `Auto-quarantined after ${uniqueReporters.size} unique reports (${entry.reason})`,
          7 * 24 * 60 * 60 * 1000
        );
      }
    }
  }

  dismissReport(reportId) {
    for (const [key, r] of this.reports) {
      if (r.id === reportId || key === reportId) {
        r.status = 'dismissed';
        this.save();
        this._audit('moderation', 'dismiss-report', { id: r.id });
        this.emit('changed');
        return true;
      }
    }
    return false;
  }

  getReports(includeDismissed = false) {
    const list = [...this.reports.values()];
    return (includeDismissed ? list : list.filter(r => r.status === 'open'))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * Ingests signed moderation records gossiped from peers or volunteer gateways.
   * Only cryptographically valid records are stored; only trusted moderators
   * affect local enforcement.
   */
  ingestRecords(records) {
    if (!Array.isArray(records)) return { accepted: 0, rejected: 0 };
    let accepted = 0;
    let rejected = 0;
    const now = Date.now();

    for (const rec of records.slice(0, 200)) {
      if (!verifySignedRecord(rec)) {
        rejected++;
        continue;
      }
      if (rec.expiresAt && rec.expiresAt <= now) {
        rejected++;
        continue;
      }
      if (this._storeRecord(rec)) {
        accepted++;
        this.emit('record-ingested', rec);
      }
    }

    if (accepted > 0) {
      this._recompute();
      this.save();
      this.emit('changed');
    }
    return { accepted, rejected };
  }

  getRecordsSince(since = 0, limit = 200) {
    const now = Date.now();
    return [...this.records.values()]
      .filter(r => r.createdAt > since && (!r.expiresAt || r.expiresAt > now))
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, limit);
  }

  _recompute(now = Date.now()) {
    this._bannedPeers.clear();
    this._blockedContent.clear();
    this._blockedNodes.clear();

    const ownFp = this.getFingerprint();
    // Group latest record per (issuer, target, category)
    const peerVotes = new Map();    // peerId -> Map(issuerFp -> record)
    const contentVotes = new Map(); // contentKey -> Map(issuerFp -> record)
    const nodeVotes = new Map();    // url -> Map(issuerFp -> record)

    const sorted = [...this.records.values()].sort((a, b) => a.createdAt - b.createdAt);
    for (const rec of sorted) {
      if (!this.trustedModerators.has(rec.issuerFingerprint)) continue;
      if (rec.expiresAt && rec.expiresAt <= now) continue;

      if (rec.type === 'ban-peer' || rec.type === 'unban-peer') {
        if (!peerVotes.has(rec.target)) peerVotes.set(rec.target, new Map());
        peerVotes.get(rec.target).set(rec.issuerFingerprint, rec);
      } else if (rec.type === 'block-content' || rec.type === 'unblock-content') {
        if (!contentVotes.has(rec.target)) contentVotes.set(rec.target, new Map());
        contentVotes.get(rec.target).set(rec.issuerFingerprint, rec);
      } else if (rec.type === 'flag-node' || rec.type === 'unflag-node') {
        if (!nodeVotes.has(rec.target)) nodeVotes.set(rec.target, new Map());
        nodeVotes.get(rec.target).set(rec.issuerFingerprint, rec);
      }
    }

    const applyVotes = (voteMap, positiveType, negativeType, destMap) => {
      for (const [target, byIssuer] of voteMap) {
        // Local admin decision always overrides remote moderators
        const local = ownFp ? byIssuer.get(ownFp) : null;
        if (local) {
          if (local.type === positiveType) {
            destMap.set(target, {
              reason: local.reason,
              issuer: local.issuerFingerprint,
              createdAt: local.createdAt,
              expiresAt: local.expiresAt,
              local: true
            });
          }
          continue;
        }
        const active = [...byIssuer.values()].filter(r => r.type === positiveType);
        if (active.length >= this.quorum) {
          const latest = active[active.length - 1];
          destMap.set(target, {
            reason: latest.reason,
            issuer: latest.issuerFingerprint,
            createdAt: latest.createdAt,
            expiresAt: latest.expiresAt,
            local: false,
            votes: active.length
          });
        }
      }
    };

    applyVotes(peerVotes, 'ban-peer', 'unban-peer', this._bannedPeers);
    applyVotes(contentVotes, 'block-content', 'unblock-content', this._blockedContent);
    applyVotes(nodeVotes, 'flag-node', 'unflag-node', this._blockedNodes);
  }

  isPeerBanned(peerId, now = Date.now()) {
    if (!peerId) return false;
    const entry = this._bannedPeers.get(String(peerId));
    if (!entry) return false;
    if (entry.expiresAt && entry.expiresAt <= now) {
      this._bannedPeers.delete(String(peerId));
      return false;
    }
    return true;
  }

  isContentBlocked(contentKey, now = Date.now()) {
    if (!contentKey) return false;
    const key = String(contentKey);
    for (const [blockedKey, entry] of this._blockedContent) {
      if (entry.expiresAt && entry.expiresAt <= now) {
        this._blockedContent.delete(blockedKey);
        continue;
      }
      if (key === blockedKey || key.startsWith(`${blockedKey}:`)) return true;
    }
    return false;
  }

  isNodeBlocked(nodeUrl, now = Date.now()) {
    if (!nodeUrl) return false;
    const entry = this._blockedNodes.get(String(nodeUrl));
    if (!entry) return false;
    if (entry.expiresAt && entry.expiresAt <= now) {
      this._blockedNodes.delete(String(nodeUrl));
      return false;
    }
    return true;
  }

  getState() {
    this._recompute();
    return {
      fingerprint: this.getFingerprint(),
      publicKey: this.getPublicKey(),
      quorum: this.quorum,
      autoQuarantineReports: this.autoQuarantineReports,
      moderators: this.listModerators(),
      bannedPeers: [...this._bannedPeers.entries()].map(([peerId, info]) => ({ peerId, ...info })),
      blockedContent: [...this._blockedContent.entries()].map(([contentKey, info]) => ({ contentKey, ...info })),
      blockedNodes: [...this._blockedNodes.entries()].map(([url, info]) => ({ url, ...info })),
      reports: this.getReports(false),
      totalRecords: this.records.size
    };
  }

  exportPolicy() {
    return {
      app: 'dblockbuster',
      kind: 'decentralized-moderation-policy',
      version: 1,
      exportedAt: new Date().toISOString(),
      issuer: {
        fingerprint: this.getFingerprint(),
        publicKey: this.getPublicKey()
      },
      moderators: [...this.trustedModerators.values()].map(m => ({
        fingerprint: m.fingerprint,
        publicKey: m.publicKey,
        name: m.name,
        role: m.role
      })),
      records: this.getRecordsSince(0, MAX_RECORDS)
    };
  }

  importPolicy(policy, { trustIssuer = false } = {}) {
    if (!policy || typeof policy !== 'object') return { accepted: 0, rejected: 0 };
    if (trustIssuer && policy.issuer && policy.issuer.publicKey) {
      try {
        this.addTrustedModerator(policy.issuer.publicKey, { name: `Imported (${policy.issuer.fingerprint || 'mod'})` });
      } catch (_) {}
    }
    return this.ingestRecords(policy.records || []);
  }

  save() {
    if (!this.storagePath) return;
    try {
      const dir = path.dirname(this.storagePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const data = {
        version: 1,
        trustedModerators: [...this.trustedModerators.values()],
        records: [...this.records.values()],
        reports: [...this.reports.values()]
      };
      fs.writeFileSync(this.storagePath, JSON.stringify(data, null, 2), 'utf8');
    } catch (_) {
      // ignore disk errors
    }
  }

  load() {
    if (!this.storagePath || !fs.existsSync(this.storagePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'));
      if (Array.isArray(raw.trustedModerators)) {
        for (const m of raw.trustedModerators) {
          if (m && m.publicKey && fingerprintOf(m.publicKey) === m.fingerprint) {
            this.trustedModerators.set(m.fingerprint, m);
          }
        }
      }
      if (Array.isArray(raw.records)) {
        for (const rec of raw.records) {
          if (verifySignedRecord(rec)) this.records.set(rec.id, rec);
        }
      }
      if (Array.isArray(raw.reports)) {
        for (const rep of raw.reports) {
          if (rep && rep.dedupeKey) this.reports.set(rep.dedupeKey, rep);
        }
      }
    } catch (_) {
      // ignore corrupt storage
    }
  }

  _audit(category, action, details) {
    if (this.auditLog && typeof this.auditLog.log === 'function') {
      this.auditLog.log({ category, action, details });
    }
  }
}

module.exports = {
  DecentralizedModeration,
  verifySignedRecord,
  fingerprintOf,
  RECORD_TYPES
};
