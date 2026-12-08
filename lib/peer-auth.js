'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const KEY_ALGO = 'rsa';
const KEY_MODULUS = 2048;
const FINGERPRINT_ALGO = 'sha256';

class PeerAuthManager {
  constructor(options) {
    options = options || {};
    this.dataDir = options.dataDir || path.join(process.cwd(), '.dblockbuster');
    this.keyPair = null;
    this.authenticatedPeers = new Map();
    this.stats = { handshakeSuccess: 0, handshakeFailure: 0 };
    this.auditLog = options.auditLog || null;
    this._security = options.security || null;
  }

  init() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    var pubPath = path.join(this.dataDir, 'node.pub.pem');
    var privPath = path.join(this.dataDir, 'node.key.pem');
    if (fs.existsSync(pubPath) && fs.existsSync(privPath)) {
      this.keyPair = {
        publicKey: fs.readFileSync(pubPath, 'utf8'),
        privateKey: fs.readFileSync(privPath, 'utf8')
      };
    } else {
      this.keyPair = this.generateNodeKeyPair();
    }
    return this;
  }

  generateNodeKeyPair() {
    var pair = crypto.generateKeyPairSync(KEY_ALGO, {
      modulusLength: KEY_MODULUS,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    fs.writeFileSync(path.join(this.dataDir, 'node.pub.pem'), pair.publicKey, 'utf8');
    fs.writeFileSync(path.join(this.dataDir, 'node.key.pem'), pair.privateKey, { encoding: 'utf8', mode: 0o600 });
    this.keyPair = pair;
    this._audit('keypair', 'generate', { fingerprint: this.getFingerprint() });
    return pair;
  }

  getFingerprint() {
    if (!this.keyPair) return null;
    return crypto.createHash(FINGERPRINT_ALGO)
      .update(this.keyPair.publicKey)
      .digest('hex')
      .substring(0, 16);
  }

  async authenticatePeer(peerId, sendFn, receiveFn) {
    if (!this.keyPair) throw new Error('Key pair not initialized - call init() first');

    var handshake;
    if (this._security && this._security.PeerHandshake) {
      handshake = new this._security.PeerHandshake({ keyPair: this.keyPair });
    } else {
      handshake = new LocalHandshake(this.keyPair);
    }

    try {
      var result = await handshake.performHandshake(sendFn, receiveFn);
      var peerFingerprint = crypto.createHash(FINGERPRINT_ALGO)
        .update(result.peerPublicKey)
        .digest('hex')
        .substring(0, 16);

      this.authenticatedPeers.set(peerId, {
        publicKey: result.peerPublicKey,
        fingerprint: peerFingerprint,
        encryptor: result.encryptor,
        authenticatedAt: Date.now()
      });
      this.stats.handshakeSuccess++;
      this._audit('peer-auth', 'handshake-success', { peerId: peerId, fingerprint: peerFingerprint });
      return { success: true, peerId: peerId, fingerprint: peerFingerprint };
    } catch (err) {
      this.stats.handshakeFailure++;
      this._audit('peer-auth', 'handshake-failure', { peerId: peerId, error: err.message });
      return { success: false, peerId: peerId, error: err.message };
    }
  }

  isAuthenticated(peerId) {
    return this.authenticatedPeers.has(peerId);
  }

  getEncryptedChannel(peerId) {
    var peer = this.authenticatedPeers.get(peerId);
    return peer ? peer.encryptor : null;
  }

  removePeer(peerId) {
    this.authenticatedPeers.delete(peerId);
  }

  getStatus() {
    var peers = [];
    this.authenticatedPeers.forEach(function(info, id) {
      peers.push({
        peerId: id,
        fingerprint: info.fingerprint,
        authenticatedAt: info.authenticatedAt
      });
    });
    return {
      initialized: !!this.keyPair,
      fingerprint: this.getFingerprint(),
      authenticatedPeers: peers,
      stats: { ...this.stats }
    };
  }

  _audit(category, action, details) {
    if (this.auditLog && typeof this.auditLog.log === 'function') {
      this.auditLog.log({ category: category, action: action, details: details });
    }
  }
}

class LocalHandshake {
  constructor(keyPair) {
    this.keyPair = keyPair;
    this.timeoutMs = 10000;
  }

  async performHandshake(sendFn, receiveFn) {
    sendFn({ type: 'pubkey', publicKey: this.keyPair.publicKey });
    var peerPubMsg = await this._recv(receiveFn, 'pubkey');
    var peerPublicKey = peerPubMsg.publicKey;
    if (!peerPublicKey || typeof peerPublicKey !== 'string' || !peerPublicKey.startsWith('-----BEGIN PUBLIC KEY-----')) {
      throw new Error('Invalid peer public key');
    }

    var myChallenge = crypto.randomBytes(32).toString('hex');
    sendFn({ type: 'challenge', challenge: myChallenge });
    var peerChallengeMsg = await this._recv(receiveFn, 'challenge');

    var signer = crypto.createSign('RSA-SHA256');
    signer.update(peerChallengeMsg.challenge);
    var myResponse = signer.sign(this.keyPair.privateKey, 'base64');
    sendFn({ type: 'response', signed: myResponse });

    var peerResponse = await this._recv(receiveFn, 'response');
    var verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(myChallenge);
    if (!verifier.verify(peerPublicKey, peerResponse.signed, 'base64')) {
      throw new Error('Peer signature verification failed');
    }

    var combined = myChallenge < peerChallengeMsg.challenge
      ? myChallenge + peerChallengeMsg.challenge
      : peerChallengeMsg.challenge + myChallenge;
    var sessionKey = crypto.createHash('sha256').update(combined).digest();

    sendFn({ type: 'confirm', ok: true });
    await this._recv(receiveFn, 'confirm');

    return {
      peerPublicKey: peerPublicKey,
      sessionKey: sessionKey,
      encryptor: createLocalEncryptor(sessionKey)
    };
  }

  _recv(receiveFn, expectedType) {
    var self = this;
    return new Promise(function(resolve, reject) {
      var timer = setTimeout(function() {
        reject(new Error('Handshake timeout waiting for ' + expectedType));
      }, self.timeoutMs);
      Promise.resolve(receiveFn()).then(function(msg) {
        clearTimeout(timer);
        if (!msg || msg.type !== expectedType) {
          reject(new Error('Expected ' + expectedType + ' but got ' + (msg && msg.type)));
          return;
        }
        resolve(msg);
      }).catch(function(err) {
        clearTimeout(timer);
        reject(err);
      });
    });
  }
}

function createLocalEncryptor(sessionKey) {
  var key = Buffer.isBuffer(sessionKey) ? sessionKey : Buffer.from(sessionKey, 'hex');
  return {
    encrypt: function(plaintext) {
      var iv = crypto.randomBytes(12);
      var cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      var data = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8');
      var encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
      var tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, encrypted]);
    },
    decrypt: function(ciphertext) {
      if (typeof ciphertext === 'string') ciphertext = Buffer.from(ciphertext, 'hex');
      if (ciphertext.length < 28) throw new Error('Ciphertext too short');
      var iv = ciphertext.subarray(0, 12);
      var tag = ciphertext.subarray(12, 28);
      var encrypted = ciphertext.subarray(28);
      var decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(encrypted), decipher.final()]);
    }
  };
}

module.exports = { PeerAuthManager };
