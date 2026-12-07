'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { ConnectionManager, FALLBACK_ORDER } = require('../lib/connection-manager');
const { IceServerRegistry, ICE_MODES } = require('../lib/ice-servers');

function mockRelay(shouldFail = false) {
  return {
    createOffer: async (peerId) => {
      if (shouldFail) throw new Error('connection failed');
      return { type: 'offer', sdp: 'mock-sdp', peerId };
    },
    closeConnection: () => {},
    getConnectionState: () => 'connected'
  };
}

describe('ConnectionManager', () => {
  it('connects successfully', async () => {
    const registry = new IceServerRegistry({ ice_mode: ICE_MODES.STUN });
    const cm = new ConnectionManager(mockRelay(), registry);
    const result = await cm.connect('peer-1');
    assert.equal(result.success, true);
    assert.equal(result.peerId, 'peer-1');
    assert.ok(result.offer);
    cm.destroy();
  });

  it('reports failure without fallback', async () => {
    const registry = new IceServerRegistry({ ice_mode: ICE_MODES.STUN });
    const cm = new ConnectionManager(mockRelay(true), registry, { auto_fallback: false });
    const result = await cm.connect('peer-1');
    assert.equal(result.success, false);
    cm.destroy();
  });

  it('attempts fallback on failure in auto mode', async () => {
    let callCount = 0;
    const relay = {
      createOffer: async () => {
        callCount++;
        if (callCount <= 2) throw new Error('fail');
        return { type: 'offer', sdp: 'ok' };
      },
      closeConnection: () => {},
      getConnectionState: () => 'connected'
    };
    const registry = new IceServerRegistry({ ice_mode: ICE_MODES.AUTO });
    const cm = new ConnectionManager(relay, registry);
    const result = await cm.connect('peer-1');
    assert.equal(result.success, true);
    assert.equal(result.mode, ICE_MODES.TURN);
    assert.equal(result.fallback, true);
    cm.destroy();
  });

  it('exhausts all modes on total failure', async () => {
    const registry = new IceServerRegistry({ ice_mode: ICE_MODES.AUTO });
    const cm = new ConnectionManager(mockRelay(true), registry);
    const result = await cm.connect('peer-1');
    assert.equal(result.success, false);
    assert.ok(result.error.includes('exhausted'));
    cm.destroy();
  });

  it('tracks peer info', async () => {
    const registry = new IceServerRegistry();
    const cm = new ConnectionManager(mockRelay(), registry);
    await cm.connect('peer-a');
    const info = cm.getPeerInfo('peer-a');
    assert.equal(info.peerId, 'peer-a');
    assert.ok(info.connectedAt);
    assert.equal(info.connectionState, 'connected');
    cm.destroy();
  });

  it('returns null for unknown peer', () => {
    const registry = new IceServerRegistry();
    const cm = new ConnectionManager(mockRelay(), registry);
    assert.equal(cm.getPeerInfo('nonexistent'), null);
    cm.destroy();
  });

  it('disconnects a peer', async () => {
    const registry = new IceServerRegistry();
    const cm = new ConnectionManager(mockRelay(), registry);
    await cm.connect('peer-x');
    cm.disconnect('peer-x');
    assert.equal(cm.getPeerInfo('peer-x'), null);
    cm.destroy();
  });

  it('disconnects all peers', async () => {
    const registry = new IceServerRegistry();
    const cm = new ConnectionManager(mockRelay(), registry);
    await cm.connect('a');
    await cm.connect('b');
    assert.equal(cm.getStats().totalPeers, 2);
    cm.disconnectAll();
    assert.equal(cm.getStats().totalPeers, 0);
    cm.destroy();
  });

  it('reports stats by mode', async () => {
    const registry = new IceServerRegistry({ ice_mode: ICE_MODES.STUN });
    const cm = new ConnectionManager(mockRelay(), registry);
    await cm.connect('p1');
    const stats = cm.getStats();
    assert.equal(stats.totalPeers, 1);
    assert.equal(stats.byMode.stun, 1);
    cm.destroy();
  });

  it('limits reconnection attempts', async () => {
    const registry = new IceServerRegistry({ ice_mode: ICE_MODES.STUN });
    const cm = new ConnectionManager(mockRelay(true), registry, {
      auto_fallback: false,
      max_reconnects: 1,
      reconnect_delay: 0
    });
    await cm.connect('peer-1');
    await cm.reconnect('peer-1');
    const result = await cm.reconnect('peer-1');
    assert.equal(result.success, false);
    assert.ok(result.error.includes('Max reconnection'));
    cm.destroy();
  });
});

describe('FALLBACK_ORDER', () => {
  it('goes P2P → STUN → TURN', () => {
    assert.deepEqual(FALLBACK_ORDER, [ICE_MODES.P2P, ICE_MODES.STUN, ICE_MODES.TURN]);
  });
});
