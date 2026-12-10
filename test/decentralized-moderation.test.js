'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const { DecentralizedModeration, verifySignedRecord } = require('../lib/decentralized-moderation');
const { NodeDirectory } = require('../lib/node-directory');
const { WebRTCRelay, ICE_MODES } = require('../lib/webrtc');
const { ConnectionManager } = require('../lib/connection-manager');
const { IceServerRegistry } = require('../lib/ice-servers');
const { SignalingGateway } = require('../lib/signaling-gateway');
const { GatewayLink } = require('../lib/gateway-link');
const { PublicNetwork } = require('../lib/public-network');

function tmpDir(prefix = 'dbb-mod-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('DecentralizedModeration', () => {
  test('signs, verifies, and rejects tampered moderation records', () => {
    const mod = new DecentralizedModeration({ dataDir: tmpDir() }).init();
    const rec = mod.banPeer('peer-bad-1', 'spam');
    assert.strictEqual(verifySignedRecord(rec), true);
    assert.strictEqual(mod.isPeerBanned('peer-bad-1'), true);

    const tampered = { ...rec, target: 'peer-innocent' };
    assert.strictEqual(verifySignedRecord(tampered), false);

    mod.unbanPeer('peer-bad-1', 'appealed');
    assert.strictEqual(mod.isPeerBanned('peer-bad-1'), false);
  });

  test('blocks content by exact key and title prefix', () => {
    const mod = new DecentralizedModeration({ dataDir: tmpDir() }).init();
    mod.blockContent('movie:603', 'corrupted');
    assert.strictEqual(mod.isContentBlocked('movie:603'), true);
    assert.strictEqual(mod.isContentBlocked('movie:603:HD:1'), true);
    assert.strictEqual(mod.isContentBlocked('movie:604'), false);

    mod.unblockContent('movie:603');
    assert.strictEqual(mod.isContentBlocked('movie:603:HD:1'), false);
  });

  test('enforces Web of Trust, quorum, and local admin override', () => {
    const adminA = new DecentralizedModeration({ dataDir: tmpDir() }).init();
    const adminB = new DecentralizedModeration({ dataDir: tmpDir() }).init();
    const node = new DecentralizedModeration({ dataDir: tmpDir(), quorum: 2 }).init();

    node.addTrustedModerator(adminA.getPublicKey(), { name: 'Mod A' });
    node.addTrustedModerator(adminB.getPublicKey(), { name: 'Mod B' });

    // Single vote below quorum=2 should not ban yet
    const banA = adminA.banPeer('peer-x', 'abuse');
    const res1 = node.ingestRecords([banA]);
    assert.strictEqual(res1.accepted, 1);
    assert.strictEqual(node.isPeerBanned('peer-x'), false);

    // Second trusted moderator meets quorum=2
    const banB = adminB.banPeer('peer-x', 'abuse confirmed');
    node.ingestRecords([banB]);
    assert.strictEqual(node.isPeerBanned('peer-x'), true);

    // Local admin unban overrides remote quorum
    node.unbanPeer('peer-x', 'local override');
    assert.strictEqual(node.isPeerBanned('peer-x'), false);
  });

  test('auto-quarantines peer after unique report threshold and persists state', () => {
    const dir = tmpDir();
    const mod = new DecentralizedModeration({ dataDir: dir, autoQuarantineReports: 2 }).init();

    mod.submitReport({ providerId: 'bad-prov', reason: 'malware', reporterId: 'viewer-1' });
    assert.strictEqual(mod.isPeerBanned('bad-prov'), false);
    // Duplicate from same reporter does not trigger quarantine
    mod.submitReport({ providerId: 'bad-prov', reason: 'malware', reporterId: 'viewer-1' });
    assert.strictEqual(mod.isPeerBanned('bad-prov'), false);
    // Second unique reporter triggers auto-quarantine
    mod.submitReport({ providerId: 'bad-prov', reason: 'malware', reporterId: 'viewer-2' });
    assert.strictEqual(mod.isPeerBanned('bad-prov'), true);

    // Reload from disk and verify persistence
    const reloaded = new DecentralizedModeration({ dataDir: dir, keyPair: mod.keyPair }).init();
    assert.strictEqual(reloaded.isPeerBanned('bad-prov'), true);
    assert.strictEqual(reloaded.getReports().length, 2);
  });

  test('exports and imports signed moderation policy', () => {
    const issuer = new DecentralizedModeration({ dataDir: tmpDir() }).init();
    issuer.banPeer('bad-1', 'bad');
    issuer.flagNode('stun:rogue.example:3478', 'fake stun');
    const policy = issuer.exportPolicy();

    const consumer = new DecentralizedModeration({ dataDir: tmpDir() }).init();
    const res = consumer.importPolicy(policy, { trustIssuer: true });
    assert.strictEqual(res.accepted, 2);
    assert.strictEqual(consumer.isPeerBanned('bad-1'), true);
    assert.strictEqual(consumer.isNodeBlocked('stun:rogue.example:3478'), true);
  });
});

describe('NodeDirectory persistence and node blocking', () => {
  test('persists learned volunteer nodes across restarts and filters blocked nodes', () => {
    const dir = tmpDir('dbb-dir-');
    const storagePath = path.join(dir, 'known-nodes.json');
    const mod = new DecentralizedModeration({ dataDir: dir }).init();
    mod.flagNode('turn:bad.example:3479', 'rogue turn');

    const d1 = new NodeDirectory({ storagePath, isBlocked: u => mod.isNodeBlocked(u) });
    d1.add([
      { kind: 'stun', url: 'stun:good.example:3478' },
      { kind: 'turn', url: 'turn:bad.example:3479', username: 'u', credential: 'p' }
    ]);
    assert.deepStrictEqual(d1.list().map(n => n.url), ['stun:good.example:3478']);

    const d2 = new NodeDirectory({ storagePath, isBlocked: u => mod.isNodeBlocked(u) });
    assert.deepStrictEqual(d2.list().map(n => n.url), ['stun:good.example:3478']);
  });
});

describe('WebRTC & ConnectionManager decentralization and moderation', () => {
  test('WebRTCRelay enforces peer bans, content blocks, and handles P2P mod-sync/reports', async () => {
    const mod = new DecentralizedModeration({ dataDir: tmpDir() }).init();
    mod.banPeer('banned-peer', 'abuse');
    mod.blockContent('movie:999', 'blocked');

    const relay = new WebRTCRelay({ backend: null, moderation: mod });
    await assert.rejects(() => relay.handleOffer('banned-peer', { sdp: 'v=0' }), /Peer is banned/);

    const sent = [];
    relay.dataChannels.set('viewer-1', { send: m => sent.push(JSON.parse(m)) });
    relay._handleChannelMessage('viewer-1', JSON.stringify({ type: 'mod-sync', since: 0 }));
    assert.strictEqual(sent[0].type, 'mod-records');
    assert.strictEqual(sent[0].records.length, 2);

    relay._handleChannelMessage('viewer-1', JSON.stringify({
      type: 'report',
      report: { providerId: 'prov-7', reason: 'broken', details: 'audio out of sync' }
    }));
    assert.strictEqual(sent[1].type, 'report-ack');
    assert.strictEqual(sent[1].ok, true);
    assert.strictEqual(mod.getReports().length, 1);

    relay._handleChannelMessage('viewer-1', JSON.stringify({
      type: 'request',
      requestId: 'r1',
      contentKey: 'movie:999:HD:1'
    }));
    assert.strictEqual(sent[2].type, 'error');
    assert.strictEqual(sent[2].error, 'content-blocked');
    relay.destroy();
  });

  test('PublicNetwork.iceServers() exposes both discovered STUN and TURN nodes', () => {
    const directory = new NodeDirectory();
    directory.setOwn([
      { kind: 'stun', url: 'stun:vol.example:3478' },
      { kind: 'turn', url: 'turn:vol.example:3479', username: 'u', credential: 'p' }
    ]);
    const net = new PublicNetwork({ directory, backend: null, trackers: [] });
    const ice = net.iceServers();
    assert.strictEqual(ice.some(s => s.urls === 'stun:vol.example:3478'), true);
    assert.strictEqual(ice.some(s => s.urls === 'turn:vol.example:3479' && s.username === 'u'), true);
    net.stop();
  });

  test('ConnectionManager passes active/fallback ICE mode to WebRTCRelay.createOffer', async () => {
    const seenModes = [];
    const fakeRelay = {
      async createOffer(peerId, mode) {
        seenModes.push(mode);
        if (mode !== ICE_MODES.TURN) throw new Error(`${mode} failed`);
        return { peerId, type: 'offer', sdp: 'v=0' };
      },
      closeConnection() {},
      getConnectionState() { return 'connected'; }
    };
    const registry = new IceServerRegistry({ ice_mode: ICE_MODES.AUTO });
    const cm = new ConnectionManager(fakeRelay, registry, { auto_fallback: true });
    const res = await cm.connect('peer-1');
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.mode, ICE_MODES.TURN);
    assert.deepStrictEqual(seenModes, [ICE_MODES.P2P, ICE_MODES.STUN, ICE_MODES.TURN]);
    cm.destroy();
    registry.destroy();
  });
});

describe('SignalingGateway & GatewayLink decentralized moderation gossip', () => {
  test('peer-run gateways enforce peer bans and sync signed moderation records', async () => {
    const modA = new DecentralizedModeration({ dataDir: tmpDir() }).init();
    const modB = new DecentralizedModeration({ dataDir: tmpDir() }).init();
    modB.addTrustedModerator(modA.getPublicKey(), { name: 'Gateway A' });
    modA.banPeer('evil-peer', 'malicious');

    const gwA = new SignalingGateway({ port: 0, host: '127.0.0.1', moderation: modA });
    const gwB = new SignalingGateway({ port: 0, host: '127.0.0.1', moderation: modB });
    await gwA.start();
    await gwB.start();

    const link = new GatewayLink(gwB.directory, [`ws://127.0.0.1:${gwA.port}`], {
      moderation: modB,
      interval: 500
    });
    link.start();

    try {
      // Wait for Gateway B to sync the ban from Gateway A
      for (let i = 0; i < 40 && !modB.isPeerBanned('evil-peer'); i++) {
        await new Promise(r => setTimeout(r, 50));
      }
      assert.strictEqual(modB.isPeerBanned('evil-peer'), true);

      // Verify banned peer is rejected by Gateway B
      const closedCode = await new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${gwB.port}`);
        ws.on('open', () => ws.send(JSON.stringify({ type: 'register', peerId: 'evil-peer', role: 'provider' })));
        ws.on('close', code => resolve(code));
        ws.on('error', reject);
      });
      assert.strictEqual(closedCode, 1008);
    } finally {
      link.stop();
      gwA.stop();
      gwB.stop();
    }
  });
});
