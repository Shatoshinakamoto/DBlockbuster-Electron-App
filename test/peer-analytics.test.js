'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { PeerAnalytics } = require('../lib/peer-analytics.js');

describe('PeerAnalytics', () => {
  it('starts with zero counters', () => {
    const pa = new PeerAnalytics();
    const summary = pa.getSummary();
    assert.equal(summary.totalConnections, 0);
    assert.equal(summary.totalBytesServed, 0);
    assert.equal(summary.activePeers, 0);
  });

  it('records connections', () => {
    const pa = new PeerAnalytics();
    pa.recordConnection('peer1', '10.0.0.1');
    assert.equal(pa.totalConnections, 1);
    assert.equal(pa.getActivePeerCount(), 1);
  });

  it('records disconnections', () => {
    const pa = new PeerAnalytics();
    pa.recordConnection('peer1', '10.0.0.1');
    pa.recordDisconnection('peer1');
    assert.equal(pa.getActivePeerCount(), 0);
  });

  it('tracks bytes served per peer', () => {
    const pa = new PeerAnalytics();
    pa.recordConnection('peer1', '10.0.0.1');
    pa.recordBytesServed('peer1', 1024);
    pa.recordBytesServed('peer1', 2048);
    const stats = pa.getPeerStats('peer1');
    assert.equal(stats.bytesServed, 3072);
    assert.equal(pa.totalBytesServed, 3072);
  });

  it('tracks bytes received per peer', () => {
    const pa = new PeerAnalytics();
    pa.recordConnection('peer1', '10.0.0.1');
    pa.recordBytesReceived('peer1', 500);
    const stats = pa.getPeerStats('peer1');
    assert.equal(stats.bytesReceived, 500);
  });

  it('tracks streams served', () => {
    const pa = new PeerAnalytics();
    pa.recordConnection('peer1', '10.0.0.1');
    pa.recordStreamServed('peer1');
    pa.recordStreamServed('peer1');
    assert.equal(pa.getPeerStats('peer1').streamsServed, 2);
  });

  it('tracks errors', () => {
    const pa = new PeerAnalytics();
    pa.recordConnection('peer1', '10.0.0.1');
    pa.recordError('peer1');
    assert.equal(pa.getPeerStats('peer1').errors, 1);
  });

  it('tracks latency and computes average', () => {
    const pa = new PeerAnalytics();
    pa.recordConnection('peer1', '10.0.0.1');
    pa.recordLatency('peer1', 10);
    pa.recordLatency('peer1', 20);
    pa.recordLatency('peer1', 30);
    assert.equal(pa.getPeerStats('peer1').avgLatencyMs, 20);
  });

  it('tracks peak concurrent peers', () => {
    const pa = new PeerAnalytics();
    pa.recordConnection('peer1', '10.0.0.1');
    pa.recordConnection('peer2', '10.0.0.2');
    pa.recordConnection('peer3', '10.0.0.3');
    pa.recordDisconnection('peer2');
    assert.equal(pa.peakConcurrent, 3);
    assert.equal(pa.getActivePeerCount(), 2);
  });

  it('returns null for unknown peer stats', () => {
    const pa = new PeerAnalytics();
    assert.equal(pa.getPeerStats('unknown'), null);
  });

  it('provides summary with uptime', () => {
    const pa = new PeerAnalytics();
    pa.sessionStart = Date.now() - 1000;
    pa.recordConnection('peer1', '10.0.0.1');
    pa.recordBytesServed('peer1', 1024 * 1024 * 1024);
    const summary = pa.getSummary();
    assert.ok(summary.uptime >= 1000);
    assert.equal(summary.totalBytesServedGB, 1);
  });

  it('takes snapshots', () => {
    const pa = new PeerAnalytics();
    pa.recordConnection('peer1', '10.0.0.1');
    pa._takeSnapshot();
    assert.equal(pa.snapshots.length, 1);
    assert.equal(pa.snapshots[0].activePeers, 1);
  });

  it('filters snapshots by time', () => {
    const pa = new PeerAnalytics();
    pa.snapshots.push({ timestamp: Date.now() - 5000, activePeers: 0 });
    const cutoff = Date.now() - 1000;
    pa._takeSnapshot();
    const filtered = pa.getSnapshots(cutoff);
    assert.equal(filtered.length, 1);
  });

  it('getTopPeers sorts by bytes served', () => {
    const pa = new PeerAnalytics();
    pa.recordConnection('peer1', '10.0.0.1');
    pa.recordConnection('peer2', '10.0.0.2');
    pa.recordBytesServed('peer1', 100);
    pa.recordBytesServed('peer2', 500);
    const top = pa.getTopPeers(2);
    assert.equal(top[0].peerId, 'peer2');
  });

  it('limits latency history to 100 entries', () => {
    const pa = new PeerAnalytics();
    pa.recordConnection('peer1', '10.0.0.1');
    for (let i = 0; i < 150; i++) {
      pa.recordLatency('peer1', i);
    }
    assert.equal(pa.peers.get('peer1').latencyMs.length, 100);
  });

  it('reset clears all data', () => {
    const pa = new PeerAnalytics();
    pa.recordConnection('peer1', '10.0.0.1');
    pa.recordBytesServed('peer1', 1000);
    pa._takeSnapshot();
    pa.reset();
    assert.equal(pa.peers.size, 0);
    assert.equal(pa.totalBytesServed, 0);
    assert.equal(pa.snapshots.length, 0);
  });

  it('emits peer-connected event', () => {
    const pa = new PeerAnalytics();
    let emitted = null;
    pa.on('peer-connected', e => { emitted = e; });
    pa.recordConnection('peer1', '10.0.0.1');
    assert.ok(emitted);
    assert.equal(emitted.peerId, 'peer1');
  });

  it('emits peer-disconnected event', () => {
    const pa = new PeerAnalytics();
    let emitted = null;
    pa.on('peer-disconnected', e => { emitted = e; });
    pa.recordConnection('peer1', '10.0.0.1');
    pa.recordDisconnection('peer1');
    assert.ok(emitted);
    assert.ok(emitted.duration >= 0);
  });
});
