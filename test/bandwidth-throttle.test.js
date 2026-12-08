'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { BandwidthThrottle } = require('../lib/bandwidth-throttle');

describe('BandwidthThrottle', () => {
  it('allows sends within per-peer limit', () => {
    const throttle = new BandwidthThrottle({ perPeerLimit: 1024, totalLimit: 10240 });
    assert.equal(throttle.canSend('peer-1', 512), true);
    throttle.recordSend('peer-1', 512);
    assert.equal(throttle.canSend('peer-1', 512), true);
    throttle.destroy();
  });

  it('blocks sends exceeding per-peer limit', () => {
    const throttle = new BandwidthThrottle({ perPeerLimit: 1024, totalLimit: 10240 });
    throttle.recordSend('peer-1', 800);
    assert.equal(throttle.canSend('peer-1', 300), false);
    throttle.destroy();
  });

  it('emits peer-limit event when exceeded', () => {
    const throttle = new BandwidthThrottle({ perPeerLimit: 100, totalLimit: 10000 });
    let emitted = false;
    throttle.on('peer-limit', (data) => {
      emitted = true;
      assert.equal(data.peerId, 'peer-1');
      assert.equal(data.limit, 100);
    });
    throttle.recordSend('peer-1', 90);
    throttle.canSend('peer-1', 20);
    assert.equal(emitted, true);
    throttle.destroy();
  });

  it('blocks sends exceeding total limit', () => {
    const throttle = new BandwidthThrottle({ perPeerLimit: 10000, totalLimit: 500 });
    throttle.recordSend('peer-1', 300);
    throttle.recordSend('peer-2', 150);
    assert.equal(throttle.canSend('peer-3', 100), false);
    throttle.destroy();
  });

  it('emits total-limit event when exceeded', () => {
    const throttle = new BandwidthThrottle({ perPeerLimit: 10000, totalLimit: 200 });
    let emitted = false;
    throttle.on('total-limit', (data) => {
      emitted = true;
      assert.equal(data.limit, 200);
    });
    throttle.recordSend('peer-1', 150);
    throttle.canSend('peer-2', 100);
    assert.equal(emitted, true);
    throttle.destroy();
  });

  it('tracks per-peer stats correctly', () => {
    const throttle = new BandwidthThrottle();
    throttle.recordSend('peer-1', 1000);
    throttle.recordSend('peer-1', 2000);
    const stats = throttle.getPeerStats('peer-1');
    assert.equal(stats.totalBytes, 3000);
    assert.equal(stats.peerId, 'peer-1');
    assert.ok(stats.connectedAt > 0);
    assert.ok(stats.duration >= 0);
    throttle.destroy();
  });

  it('returns null stats for unknown peer', () => {
    const throttle = new BandwidthThrottle();
    assert.equal(throttle.getPeerStats('unknown'), null);
    throttle.destroy();
  });

  it('reports aggregate stats', () => {
    const throttle = new BandwidthThrottle({ maxPeers: 5, queueSize: 3 });
    throttle.recordSend('peer-1', 100);
    throttle.recordSend('peer-2', 200);
    const stats = throttle.getStats();
    assert.equal(stats.activePeers, 2);
    assert.equal(stats.maxPeers, 5);
    assert.equal(stats.queueSize, 3);
    assert.ok(stats.peers['peer-1']);
    assert.ok(stats.peers['peer-2']);
    throttle.destroy();
  });

  it('enforces max peer connections', () => {
    const throttle = new BandwidthThrottle({ maxPeers: 2, queueSize: 1 });
    throttle.recordSend('peer-1', 10);
    throttle.recordSend('peer-2', 10);
    assert.equal(throttle.canConnect('peer-3'), false);
    throttle.destroy();
  });

  it('queues connections when at capacity', () => {
    const throttle = new BandwidthThrottle({ maxPeers: 1, queueSize: 2 });
    throttle.recordSend('peer-1', 10);
    let queued = false;
    throttle.on('connection-queued', (data) => {
      queued = true;
      assert.equal(data.peerId, 'peer-2');
    });
    throttle.canConnect('peer-2');
    assert.equal(queued, true);
    throttle.destroy();
  });

  it('rejects when queue is full', () => {
    const throttle = new BandwidthThrottle({ maxPeers: 1, queueSize: 1 });
    throttle.recordSend('peer-1', 10);
    throttle.canConnect('peer-2');
    let rejected = false;
    throttle.on('connection-rejected', (data) => {
      rejected = true;
      assert.equal(data.reason, 'queue-full');
    });
    throttle.canConnect('peer-3');
    assert.equal(rejected, true);
    throttle.destroy();
  });

  it('dequeues when a peer is removed', () => {
    const throttle = new BandwidthThrottle({ maxPeers: 1, queueSize: 2 });
    throttle.recordSend('peer-1', 10);
    throttle.canConnect('peer-2');
    let dequeued = false;
    throttle.on('connection-dequeued', (data) => {
      dequeued = true;
      assert.equal(data.peerId, 'peer-2');
    });
    throttle.removePeer('peer-1');
    assert.equal(dequeued, true);
    throttle.destroy();
  });

  it('allows existing peer to connect again', () => {
    const throttle = new BandwidthThrottle({ maxPeers: 1 });
    throttle.recordSend('peer-1', 10);
    assert.equal(throttle.canConnect('peer-1'), true);
    throttle.destroy();
  });

  it('cleans up on destroy', () => {
    const throttle = new BandwidthThrottle();
    throttle.recordSend('peer-1', 100);
    throttle.destroy();
    const stats = throttle.getStats();
    assert.equal(stats.activePeers, 0);
    assert.equal(stats.totalRate, 0);
  });
});
