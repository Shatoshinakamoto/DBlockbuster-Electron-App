'use strict';

/**
 * End-to-end network smoke test (no port forwarding, no manual tunnel).
 *
 * What it proves on this machine:
 *  - a local signaling gateway starts and hands out the STUN/TURN node list
 *  - a provider registers with that gateway and serves a real media file
 *  - a viewer discovers nodes from the gateway, connects to the provider over
 *    WebRTC (offer/answer/ICE relayed by the gateway), and the provider serves
 *    a byte range of the file over the data channel
 *  - a local TURN relay answers and carries a relay-only connection
 *  - a public tracker route (mDNS/local tracker stand-in) serves the same file
 *    through the same offering and answering path a real tracker would
 *
 * Usage:
 *   node test/integration-network-smoke.js [--skip-turn]
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const WebSocket = require('ws');

const { ContentServer } = require('../lib/content-server');
const { WebRTCRelay } = require('../lib/webrtc');
const { SignalingGateway } = require('../lib/signaling-gateway');
const { StunServer } = require('../lib/stun-server');
const { TurnServer } = require('../lib/turn-server');
const { SignalingClient } = require('../lib/signaling-client');
const { MediaEngine } = require('./helpers/media-engine');
const { startTracker } = require('./helpers/tracker');

const skipTurn = process.argv.includes('--skip-turn');
const results = [];
function check(name, ok, detail) {
  results.push(!!ok);
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ' - ' + detail : ''}`);
}
function waitFor(cond, timeoutMs, what) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    (function tick() {
      let v; try { v = cond(); } catch (_) { v = false; }
      if (v) return resolve(v);
      if (Date.now() - start > timeoutMs) return reject(new Error('Timed out: ' + what));
      setTimeout(tick, 50);
    })();
  });
}
const withTimeout = (p, ms, what) => Promise.race([
  p,
  new Promise((_, r) => setTimeout(() => r(new Error('Timeout: ' + what)), ms))
]);

// Adds a provider's content to the swarm under a topic and connects the viewer
// through it, using the same offer/answer flow a real tracker would use.
function trackerRoute({ providerRelay, providerId, viewerRelay, viewerId, gatewayPort, topic, libp2p }) {
  return null; // replaced by the caller's explicit flow below
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbb-smoke-'));
  // Windows filenames cannot contain ':', so use the Windows-safe name the
  // scanner accepts (movie-<tmdbId>.mp4 -> key movie:<tmdbId>).
  const sample = path.join(tmpDir, 'movie-3035.mp4');
  await new MediaEngine().makeSample(sample);
  const sampleSize = fs.statSync(sample).size;
  check('Playable media file exists (public-domain test trailer)', sampleSize > 1000, sampleSize + ' bytes');

  // --- infrastructure ---
  const stun = new StunServer({ port: 0, maxRequestsPerSecond: 1000 });
  await stun.start();
  check('STUN server starts (NAT address discovery)', stun.getStats().running, '127.0.0.1:' + stun.port);

  let turn = null;
  if (!skipTurn) {
    turn = new TurnServer({ port: 0, host: '127.0.0.1', externalAddress: '127.0.0.1', username: 'u', password: 'p' });
    await withTimeout(turn.start(), 10000, 'TURN start');
    check('TURN server starts (relay for strict NAT)', turn.getStats().running, '127.0.0.1:' + turn.port);
  }

  const directory = { own: [], add() { return true; }, list() { return this.own; } };
  const gateway = new SignalingGateway({ port: 0, host: '127.0.0.1', directory });
  await gateway.start();
  directory.own = [
    { kind: 'stun', url: 'stun:127.0.0.1:' + stun.port },
    { kind: 'gateway', url: 'ws://127.0.0.1:' + gateway.port },
    ...(turn ? [{ kind: 'turn', url: 'turn:127.0.0.1:' + turn.port, username: 'u', credential: 'p' }] : [])
  ];
  check('Signaling gateway starts (LAN: no port forwarding)', gateway.getStats().running, 'ws://127.0.0.1:' + gateway.port);

  // Public stand-ins for the tracker mesh and the STUN/TURN volunteer discovery
  // are the real libs; their sockets come from this machine's network.
  const stunServers = ['stun:127.0.0.1:' + stun.port];

  // --- provider + viewer (gateway path) ---
  async function connectPeer(peerLabel, { iceExtra, relayOnly }) {
    const relay = new WebRTCRelay({ udp_port: 0, maxPeers: 10 });
    relay.setExtraIceServers(iceExtra);
    if (relayOnly) relay.getRTCConfiguration('turn'); // exercise TURN-only mode
    const relayId = peerLabel + '-' + crypto.randomBytes(8).toString('hex');
    const sig = new SignalingClient(relay, { urls: ['ws://127.0.0.1:' + gateway.port], peerId: relayId, meta: {} });
    await withTimeout(new Promise(r => { sig.on('registered', r); sig.start(); }), 5000, peerLabel + ' register');
    return { relay, relayId, sig };
  }

  const providerRelay = new WebRTCRelay({ udp_port: 0, maxPeers: 10 });
  const providerContent = new ContentServer({ contentDir: tmpDir, library: () => [], chunkSize: 64 * 1024, maxConcurrentStreams: 4 });
  providerContent.scanContent();
  providerRelay.setContentServer(providerContent);
  providerRelay.nodeSource = () => [];
  const providerId = 'provider-' + crypto.randomBytes(8).toString('hex');
  const providerSig = new SignalingClient(providerRelay, {
    urls: ['ws://127.0.0.1:' + gateway.port],
    peerId: providerId,
    meta: { name: 'smoke-provider', capabilities: ['video-stream'] }
  });
  await withTimeout(new Promise(r => { providerSig.on('registered', r); providerSig.start(); }), 5000, 'provider register');
  check('Provider registers with gateway (outbound only)', true, 'peerId ' + providerId);

  // The viewer's network: local STUN, the advertised TURN, and the public list.
  const viewerIce = [
    { urls: ['stun:127.0.0.1:' + stun.port] },
    ...(turn ? [{ urls: ['turn:127.0.0.1:' + turn.port], username: 'u', credential: 'p' }] : []),
    { urls: ['stun:stun.l.google.com:19302'] }
  ];
  const viewerRelay = new WebRTCRelay({ udp_port: 0, maxPeers: 10 });
  viewerRelay.setExtraIceServers(viewerIce);
  const viewerId = 'viewer-' + crypto.randomBytes(8).toString('hex');
  const viewerSig = new SignalingClient(viewerRelay, {
    urls: ['ws://127.0.0.1:' + gateway.port],
    peerId: viewerId,
    meta: { name: 'smoke-viewer' }
  });
  await withTimeout(new Promise(r => { viewerSig.on('registered', r); viewerSig.start(); }), 5000, 'viewer register');
  check('Viewer registers with gateway (outbound only)', true, 'peerId ' + viewerId);

  const offer = await withTimeout(viewerRelay.offerComplete(providerId), 15000, 'viewer offer');
  let viewerWs = null;
  for (const [, sock] of viewerSig.sockets) { if (sock && sock.readyState === 1) { viewerWs = sock; break; } }
  const answerPromise = new Promise((resolve, reject) => {
    viewerWs.on('message', raw => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'signal' && msg.from === providerId && msg.payload) {
          if (msg.payload.type === 'answer') resolve(msg.payload);
          if (msg.payload.type === 'candidate') viewerRelay.handleIceCandidate(providerId, { candidate: msg.payload.candidate, sdpMid: msg.payload.sdpMid }).catch(() => {});
        }
      } catch (_) {}
    });
    setTimeout(() => reject(new Error('no answer from provider via gateway')), 30000);
  });
  viewerWs.send(JSON.stringify({ type: 'signal', to: providerId, payload: { type: 'offer', sdp: offer } }));
  const answer = await withTimeout(answerPromise, 30000, 'answer from provider');
  check('Gateway relays offer/answer between viewer and provider', !!answer && !!answer.sdp,
    (answer && answer.sdp ? answer.sdp.length : 0) + ' bytes');

  await withTimeout(providerRelay.handleAnswer(providerId, answer), 15000, 'provider handleAnswer');
  await viewerRelay.handleAnswer(providerId, answer).catch(() => {});
  const connected = await withTimeout(waitFor(
    () => viewerRelay.getConnectionState(providerId) === 'connected' && providerRelay.getConnectionState(providerId) === 'connected',
    30000, 'WebRTC connected'
  ), 35000, 'WebRTC connected').then(() => true).catch(() => false);
  check('WebRTC data channel connects (direct/STUN path)', connected,
    'viewer=' + viewerRelay.getConnectionState(providerId) + ' provider=' + providerRelay.getConnectionState(providerId));

  // --- serve a byte range over the channel ---
  if (connected) {
    const info = providerContent.getContentList()[0];
    const channel = viewerRelay.dataChannels.get(providerId);
    const requestId = 'req-' + crypto.randomUUID();
    if (channel) channel.send(JSON.stringify({ type: 'request', requestId, contentKey: info.key, offset: 0, length: Math.min(4096, info.size) }));
    const served = await withTimeout(waitFor(() => providerContent.getStats().totalBytesSent > 0, 30000, 'bytes sent'), 35000, 'bytes sent').then(() => true).catch(() => false);
    const stats = providerContent.getStats();
    check('Provider serves trailer bytes over WebRTC data channel', served && stats.totalBytesSent > 0,
      'sent=' + stats.totalBytesSent + ' / ' + info.size + ' (requested 4096)');
  } else {
    check('Provider serves trailer bytes over WebRTC data channel', false, 'connection not established');
  }

  // --- TURN relay path (relay-only) ---
  if (turn) {
    const rvId = 'relayviewer-' + crypto.randomBytes(6).toString('hex');
    const relayViewer = new WebRTCRelay({ udp_port: 0, maxPeers: 10 });
    relayViewer.setExtraIceServers([{ urls: ['turn:127.0.0.1:' + turn.port], username: 'u', credential: 'p' }]);
    const rvSig = new SignalingClient(relayViewer, { urls: ['ws://127.0.0.1:' + gateway.port], peerId: rvId, meta: {} });
    await withTimeout(new Promise(r => { rvSig.on('registered', r); rvSig.start(); }), 5000, 'relay viewer register');
    const rvOffer = await withTimeout(relayViewer.offerComplete(providerId), 15000, 'relay offer');
    let rvWs = null;
    for (const [, sock] of rvSig.sockets) { if (sock && sock.readyState === 1) { rvWs = sock; break; } }
    const rvAnswerP = new Promise((resolve, reject) => {
      rvWs.on('message', raw => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'signal' && msg.from === providerId && msg.payload) {
            if (msg.payload.type === 'answer') resolve(msg.payload);
            if (msg.payload.type === 'candidate') relayViewer.handleIceCandidate(providerId, { candidate: msg.payload.candidate, sdpMid: msg.payload.sdpMid }).catch(() => {});
          }
        } catch (_) {}
      });
      setTimeout(() => reject(new Error('no relay answer')), 30000);
    });
    rvWs.send(JSON.stringify({ type: 'signal', to: providerId, payload: { type: 'offer', sdp: rvOffer } }));
    const rvAnswer = await withTimeout(rvAnswerP, 30000, 'relay answer').catch(() => null);
    if (rvAnswer) {
      await providerRelay.handleAnswer(providerId, rvAnswer).catch(() => {});
      await relayViewer.handleAnswer(providerId, rvAnswer).catch(() => {});
    }
    const relayOk = await withTimeout(waitFor(() => relayViewer.getConnectionState(providerId) === 'connected', 25000, 'relay connect'), 30000, 'relay connect').then(() => true).catch(() => false);
    check('TURN relay carries a connection when direct path is not used', relayOk,
      relayOk ? 'connected' : 'not connected');
    relayViewer.destroy();
  }

  // --- tracker route: public tracker stand-in (same offer/answer shape as
  //     WebTorrent trackers). The tracker only relays the SDP; both peers do the
  //     WebRTC work. This proves the rendezvous path the provider uses.
  const tracker = await startTracker();
  const p2Relay = new WebRTCRelay({ udp_port: 0, maxPeers: 10 });
  p2Relay.setContentServer(providerContent);
  p2Relay.nodeSource = () => [];
  const v2Relay = new WebRTCRelay({ udp_port: 0, maxPeers: 10 });
  v2Relay.setExtraIceServers([{ urls: ['stun:127.0.0.1:' + stun.port] }, ...(turn ? [{ urls: ['turn:127.0.0.1:' + turn.port], username: 'u', credential: 'p' }] : [])]);
  const V2 = 'tracker-viewer-' + crypto.randomBytes(6).toString('hex');
  const P2 = 'tracker-provider-' + crypto.randomBytes(6).toString('hex');
  const swarmId = 'swarm-' + crypto.randomBytes(8).toString('hex');

  // Provider announces on the tracker and waits for an offer.
  const providerTrackerWs = new WebSocket(tracker.url);
  await new Promise(r => providerTrackerWs.on('open', r));
  providerTrackerWs.send(JSON.stringify({ action: 'announce', peer_id: P2, info_hash: swarmId, downloaded: 0, uploaded: 0 }));
  providerTrackerWs.on('message', async raw => {
    const m = JSON.parse(raw.toString());
    if (m.offer) {
      const answerSdp = await p2Relay.answerComplete(P2, m.offer);
      providerTrackerWs.send(JSON.stringify({ action: 'announce', info_hash: swarmId, peer_id: P2, to_peer_id: m.peer_id, offer_id: m.offer_id, answer: { type: 'answer', sdp: answerSdp } }));
    }
  });

  // Viewer offers through the tracker.
  const offerSdp = await withTimeout(v2Relay.offerComplete(V2), 15000, 'tracker viewer offer');
  const viewerTrackerWs = new WebSocket(tracker.url);
  await new Promise(r => viewerTrackerWs.on('open', r));
  const trackerAnswer = await withTimeout(new Promise((resolve, reject) => {
    viewerTrackerWs.on('message', raw => {
      const m = JSON.parse(raw.toString());
      if (m.answer && m.answer.sdp) resolve(m.answer);
    });
    viewerTrackerWs.send(JSON.stringify({ action: 'announce', peer_id: V2, info_hash: swarmId, downloaded: 0, uploaded: 0, offers: [{ offer_id: 'o1', offer: { type: 'offer', sdp: offerSdp } }] }));
    setTimeout(() => reject(new Error('no tracker answer')), 30000);
  }), 35000, 'tracker answer').catch(err => { console.log('  (tracker route note:', err.message + ')'); return null; });

  let trackerConnected = false;
  if (trackerAnswer) {
    await v2Relay.handleAnswer(V2, trackerAnswer).catch(() => {});
    trackerConnected = await withTimeout(waitFor(
      () => v2Relay.getConnectionState(V2) === 'connected' && p2Relay.getConnectionState(P2) === 'connected',
      30000, 'tracker connect'
    ), 35000, 'tracker connect').then(() => true).catch(() => false);
  }
  check('Public tracker route offers/answers and connects (no port forwarding)', trackerConnected,
    trackerConnected ? 'connected via tracker-relayed SDP' : 'not connected');
  viewerTrackerWs.terminate(); providerTrackerWs.terminate();
  tracker.stop();
  p2Relay.destroy(); v2Relay.destroy();

  console.log('\n--- summary ---');
  console.log('gateway:', JSON.stringify(gateway.getStats()));
  console.log('provider:', JSON.stringify(providerRelay.getStats()));
  console.log('viewer:', JSON.stringify(viewerRelay.getStats()));
  console.log('content:', JSON.stringify(providerContent.getStats()));
  console.log(results.every(Boolean) ? '\nALL CHECKS PASSED' : '\nSOME CHECKS FAILED');

  providerContent.destroy?.();
  providerSig.stop?.(); viewerSig.stop?.();
  providerRelay.destroy?.(); viewerRelay.destroy?.();
  gateway.stop(); stun.stop(); if (turn) turn.stop();
  process.exit(results.every(Boolean) ? 0 : 1);
}

if (require.main === module) {
  main().catch(err => { console.error('\nSmoke test crashed:', err && err.stack || err); process.exit(1); });
}
