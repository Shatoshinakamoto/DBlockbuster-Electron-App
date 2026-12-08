const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WebRTCRelay } = require('../lib/webrtc');
const { ContentServer } = require('../lib/content-server');

function mockBackend(log) {
  return {
    name: 'mock',
    createPeer(peerId, rtc, h) {
      log.rtc = rtc;
      return {
        setRemoteDescription(sdp, type) {
          log.remote = { sdp, type };
          setImmediate(() => {
            h.onLocalDescription('ANSWER:' + sdp, 'answer');
            h.onState('connected');
            h.onChannel({ send: m => log.sent.push(m), close() {} });
          });
        },
        addRemoteCandidate(c, mid) { log.cands.push([c, mid]); },
        createDataChannel() { setImmediate(() => h.onLocalDescription('OFFER', 'offer')); },
        close() { log.closed = true; }
      };
    }
  };
}

describe('WebRTCRelay', () => {
  test('without backend reports null backend and rejects offers', async () => {
    const r = new WebRTCRelay({ backend: null });
    assert.strictEqual(r.getStats().backend, null);
    await assert.rejects(() => r.handleOffer('p', { sdp: 'x' }), /backend/);
    r.destroy();
  });

  test('handleOffer returns answer and flushes queued candidates', async () => {
    const log = { sent: [], cands: [] };
    const r = new WebRTCRelay({ backend: mockBackend(log) });
    r._ensurePeer('p1');
    await r.handleIceCandidate('p1', { candidate: 'c1', sdpMid: '0' });
    const ans = await r.handleOffer('p1', { type: 'offer', sdp: 'OFFER-SDP' });
    assert.strictEqual(ans.sdp, 'ANSWER:OFFER-SDP');
    assert.deepStrictEqual(log.cands, [['c1', '0']]);
    assert.strictEqual(r.getConnectionState('p1'), 'connected');
    await r.handleIceCandidate('p1', { candidate: 'c2', sdpMid: '0' });
    assert.strictEqual(log.cands.length, 2);
    r.closeConnection('p1');
    assert.ok(log.closed);
    r.destroy();
  });

  test('serves content over the data channel', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbb-'));
    fs.writeFileSync(path.join(dir, 'movie_603.mp4'), Buffer.alloc(100, 7));
    const cs = new ContentServer({ contentDir: dir, chunkSize: 40 });
    cs.scanContent();
    const log = { sent: [], cands: [] };
    const r = new WebRTCRelay({ backend: mockBackend(log), contentServer: cs });
    await r.handleOffer('p1', { sdp: 'x' });
    const done = new Promise(res => cs.once('stream-complete', () => setTimeout(res, 20)));
    r._handleChannelMessage('p1', JSON.stringify({ type: 'request', requestId: 'r1', contentKey: 'movie:603' }));
    await done;
    const msgs = log.sent.filter(m => typeof m === 'string').map(JSON.parse);
    assert.strictEqual(msgs[0].type, 'meta');
    assert.strictEqual(msgs.filter(m => m.type === 'chunk').length, 3);
    assert.strictEqual(msgs[msgs.length - 1].type, 'end');
    assert.strictEqual(log.sent.filter(m => Buffer.isBuffer(m)).reduce((a, b) => a + b.length, 0), 100);
    r._handleChannelMessage('p1', JSON.stringify({ type: 'request', requestId: 'r2', contentKey: 'movie:1' }));
    assert.strictEqual(JSON.parse(log.sent[log.sent.length - 1]).error, 'not-found');
    cs.destroy(); r.destroy();
    fs.rmSync(dir, { recursive: true });
  });
});
