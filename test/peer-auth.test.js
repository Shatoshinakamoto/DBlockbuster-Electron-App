'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { PeerAuthManager } = require('../lib/peer-auth.js');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'peer-auth-test-'));
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

describe('PeerAuthManager', function() {
  let dir;
  let mgr;

  beforeEach(function() {
    dir = tmpDir();
    mgr = new PeerAuthManager({ dataDir: dir });
  });

  afterEach(function() {
    cleanup(dir);
  });

  it('generates and persists a key pair on init', function() {
    mgr.init();
    assert.ok(mgr.keyPair);
    assert.ok(mgr.keyPair.publicKey.startsWith('-----BEGIN PUBLIC KEY-----'));
    assert.ok(mgr.keyPair.privateKey.startsWith('-----BEGIN PRIVATE KEY-----'));
    assert.ok(fs.existsSync(path.join(dir, 'node.pub.pem')));
    assert.ok(fs.existsSync(path.join(dir, 'node.key.pem')));
  });

  it('loads existing key pair on init', function() {
    mgr.init();
    var fingerprint1 = mgr.getFingerprint();
    var mgr2 = new PeerAuthManager({ dataDir: dir }).init();
    assert.equal(mgr2.getFingerprint(), fingerprint1);
  });

  it('regenerates key pair', function() {
    mgr.init();
    var fp1 = mgr.getFingerprint();
    mgr.generateNodeKeyPair();
    var fp2 = mgr.getFingerprint();
    assert.notEqual(fp1, fp2);
  });

  it('returns a 16-char hex fingerprint', function() {
    mgr.init();
    var fp = mgr.getFingerprint();
    assert.equal(fp.length, 16);
    assert.match(fp, /^[0-9a-f]{16}$/);
  });

  it('returns null fingerprint before init', function() {
    assert.equal(mgr.getFingerprint(), null);
  });

  it('reports status correctly', function() {
    mgr.init();
    var status = mgr.getStatus();
    assert.equal(status.initialized, true);
    assert.ok(status.fingerprint);
    assert.deepEqual(status.authenticatedPeers, []);
    assert.equal(status.stats.handshakeSuccess, 0);
    assert.equal(status.stats.handshakeFailure, 0);
  });

  it('tracks authenticated peers', function() {
    mgr.init();
    assert.equal(mgr.isAuthenticated('peer-1'), false);
    assert.equal(mgr.getEncryptedChannel('peer-1'), null);
  });

  it('removes peers', function() {
    mgr.init();
    mgr.authenticatedPeers.set('peer-1', { fingerprint: 'abc', encryptor: {}, authenticatedAt: Date.now() });
    assert.equal(mgr.isAuthenticated('peer-1'), true);
    mgr.removePeer('peer-1');
    assert.equal(mgr.isAuthenticated('peer-1'), false);
  });

  it('records audit events when auditLog is provided', function() {
    var events = [];
    var fakeAudit = { log: function(e) { events.push(e); } };
    var m = new PeerAuthManager({ dataDir: dir, auditLog: fakeAudit }).init();
    m.generateNodeKeyPair();
    assert.ok(events.length >= 1);
    assert.equal(events[events.length - 1].category, 'keypair');
  });
});

describe('PeerAuthManager handshake', function() {
  it('performs mutual handshake between two managers', async function() {
    var dir1 = tmpDir();
    var dir2 = tmpDir();
    try {
      var mgr1 = new PeerAuthManager({ dataDir: dir1 }).init();
      var mgr2 = new PeerAuthManager({ dataDir: dir2 }).init();

      function makeChannel() {
        var queue = [];
        var waiters = [];
        return {
          send: function(msg) {
            if (waiters.length > 0) { waiters.shift()(msg); }
            else { queue.push(msg); }
          },
          recv: function() {
            if (queue.length > 0) return Promise.resolve(queue.shift());
            return new Promise(function(r) { waiters.push(r); });
          }
        };
      }

      var ch1 = makeChannel();
      var ch2 = makeChannel();

      var [r1, r2] = await Promise.all([
        mgr1.authenticatePeer('peer-2', ch1.send, ch2.recv),
        mgr2.authenticatePeer('peer-1', ch2.send, ch1.recv)
      ]);

      assert.equal(r1.success, true);
      assert.equal(r2.success, true);
      assert.equal(mgr1.isAuthenticated('peer-2'), true);
      assert.equal(mgr2.isAuthenticated('peer-1'), true);
      assert.equal(mgr1.stats.handshakeSuccess, 1);
      assert.equal(mgr2.stats.handshakeSuccess, 1);

      var enc1 = mgr1.getEncryptedChannel('peer-2');
      var enc2 = mgr2.getEncryptedChannel('peer-1');
      assert.ok(enc1);
      assert.ok(enc2);

      var encrypted = enc1.encrypt('hello from peer 1');
      var decrypted = enc2.decrypt(encrypted);
      assert.equal(decrypted.toString(), 'hello from peer 1');
    } finally {
      cleanup(dir1);
      cleanup(dir2);
    }
  });

  it('records failure on bad handshake', async function() {
    var dir1 = tmpDir();
    try {
      var m = new PeerAuthManager({ dataDir: dir1 }).init();
      var result = await m.authenticatePeer('bad-peer', function() {}, function() {
        return Promise.resolve({ type: 'pubkey', publicKey: 'not-a-key' });
      });
      assert.equal(result.success, false);
      assert.ok(result.error);
      assert.equal(m.stats.handshakeFailure, 1);
    } finally {
      cleanup(dir1);
    }
  });
});
