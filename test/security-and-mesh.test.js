'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { WebSocketServer } = require('ws');

const { loadSecuritySuite } = require('../lib/security-loader');
const { SecurityAdvisor } = require('../lib/security-advisor');
const { MqttRendezvous, buildPublishPacket, decodeVarLen } = require('../lib/mqtt-rendezvous');
const { PortMapper } = require('../lib/port-mapper');
const { PeerAuthManager } = require('../lib/peer-auth');
const { DecentralizedModeration } = require('../lib/decentralized-moderation');

/**
 * Minimal in-process MQTT v3.1.1 over WebSocket test broker.
 */
function startMockMqttBroker() {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const clients = new Set();

    wss.on('connection', (ws) => {
      const client = { ws, subs: new Set(), buf: Buffer.alloc(0) };
      clients.add(client);

      ws.on('message', (data) => {
        const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
        client.buf = Buffer.concat([client.buf, chunk]);

        let offset = 0;
        while (offset + 2 <= client.buf.length) {
          const header = client.buf[offset];
          const type = header >> 4;
          const rem = decodeVarLen(client.buf, offset + 1);
          if (!rem) break;
          const end = rem.nextOffset + rem.value;
          if (end > client.buf.length) break;
          const body = client.buf.subarray(rem.nextOffset, end);
          offset = end;

          if (type === 1) {
            // CONNECT -> CONNACK
            ws.send(Buffer.from([0x20, 0x02, 0x00, 0x00]));
          } else if (type === 8 && body.length >= 2) {
            // SUBSCRIBE -> parse topic filters & reply SUBACK
            const pktId = body.subarray(0, 2);
            let pos = 2;
            const grants = [];
            while (pos + 2 <= body.length) {
              const tLen = body.readUInt16BE(pos);
              pos += 2;
              const topic = body.subarray(pos, pos + tLen).toString('utf8');
              pos += tLen + 1; // + QoS byte
              client.subs.add(topic);
              grants.push(0x00);
            }
            ws.send(Buffer.concat([Buffer.from([0x90, 2 + grants.length]), pktId, Buffer.from(grants)]));
          } else if (type === 10 && body.length >= 2) {
            // UNSUBSCRIBE -> UNSUBACK
            const pktId = body.subarray(0, 2);
            let pos = 2;
            while (pos + 2 <= body.length) {
              const tLen = body.readUInt16BE(pos);
              pos += 2;
              const topic = body.subarray(pos, pos + tLen).toString('utf8');
              pos += tLen;
              client.subs.delete(topic);
            }
            ws.send(Buffer.concat([Buffer.from([0xb0, 0x02]), pktId]));
          } else if (type === 3 && body.length >= 2) {
            // PUBLISH -> fan out to matching subscribers
            const tLen = body.readUInt16BE(0);
            const topic = body.subarray(2, 2 + tLen).toString('utf8');
            const payload = body.subarray(2 + tLen).toString('utf8');
            const outPkt = buildPublishPacket(topic, payload);
            for (const target of clients) {
              if (target.subs.has(topic) && target.ws.readyState === target.ws.OPEN) {
                target.ws.send(outPkt);
              }
            }
          } else if (type === 12) {
            // PINGREQ -> PINGRESP
            ws.send(Buffer.from([0xd0, 0x00]));
          }
        }
        client.buf = client.buf.subarray(offset);
      });

      ws.on('close', () => clients.delete(client));
    });

    wss.on('listening', () => {
      const { port } = wss.address();
      resolve({
        url: `ws://127.0.0.1:${port}/mqtt`,
        close: () => new Promise(r => wss.close(() => r()))
      });
    });
  });
}

test('loadSecuritySuite loads @dblockbuster/security, supports all AuditLogger call styles, and initializes threat & rate limiters', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbb-sec-suite-'));
  try {
    const suite = loadSecuritySuite({
      baseDir: path.join(__dirname, '..'),
      dataDir: tmpDir
    });

    assert.equal(suite.packageLoaded, true, 'Expected @dblockbuster/security package to load');
    assert.ok(suite.auditLog, 'Expected auditLog instance');
    assert.ok(suite.threatDetector, 'Expected threatDetector instance');
    assert.ok(suite.ipReputation, 'Expected ipReputation instance');
    assert.ok(suite.signalingLimiter, 'Expected signalingLimiter instance');

    // 1-arg object style (used across index2.js)
    suite.auditLog.log({ category: 'stream', action: 'start', details: { streamId: 's1', size: 1024 } });
    // 3-arg positional style (used in @dblockbuster/security)
    suite.auditLog.log('connection', 'open', { peerId: 'peer-1' });
    // 2-arg style (used in FileIntegrityScanner)
    suite.auditLog.log('malformed_removed', { tmdbId: 603, reasons: ['truncated'] });

    const entries = suite.auditLog.getEntries();
    assert.ok(entries.length >= 4);
    assert.equal(entries[entries.length - 1].category, 'integrity');
    assert.equal(entries[entries.length - 1].action, 'malformed_removed');
    assert.deepEqual(entries[entries.length - 1].details, { tmdbId: 603, reasons: ['truncated'] });

    const chain = suite.auditLog.verifyChain();
    assert.equal(chain.valid, true);
    assert.equal(chain.entriesVerified, entries.length);

    // Rate limiter & threat detector sanity check
    assert.equal(suite.signalingLimiter.consume('peer-alpha', 2), true);
    assert.equal(suite.threatDetector.checkMessageRate('peer-alpha'), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SecurityAdvisor detects insecure configuration and autoHarden brings node to Grade A/A+', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbb-advisor-'));
  try {
    const suite = loadSecuritySuite({ baseDir: path.join(__dirname, '..'), dataDir: tmpDir });
    const peerAuth = new PeerAuthManager({ dataDir: tmpDir, auditLog: suite.auditLog, security: suite.security }).init();
    const moderation = new DecentralizedModeration({ dataDir: tmpDir, peerAuth, auditLog: suite.auditLog, autoQuarantineReports: 0 }).init();
    moderation.autoQuarantineReports = 0;

    let mutableConfig = {
      http_host: '0.0.0.0', // unsafe LAN/WAN exposure
      public_discovery: false,
      connections: { maxPeers: 500 }, // unbounded resource risk
      bandwidth: { perPeerLimit: 0, totalLimit: 0 } // no upload guard
    };

    const advisor = new SecurityAdvisor({
      getSecuritySuite: () => suite,
      getConfig: () => mutableConfig,
      updateConfig: (fn) => { fn(mutableConfig); return mutableConfig; },
      getPeerAuth: () => peerAuth,
      getModeration: () => moderation,
      getFileIntegrity: () => ({ stats: () => ({ scanned: 12, removed: 0 }) }),
      getDataDir: () => tmpDir
    });

    const before = advisor.runAudit();
    assert.ok(before.score < 85, `Expected degraded score before hardening, got ${before.score}`);
    assert.ok(before.fixableCount >= 4, `Expected >=4 fixable issues, got ${before.fixableCount}`);

    const hardened = await advisor.autoHarden();
    assert.ok(hardened.actions.length >= 4);
    assert.equal(mutableConfig.http_host, '127.0.0.1');
    assert.equal(mutableConfig.public_discovery, true);
    assert.equal(mutableConfig.connections.maxPeers, 15);
    assert.ok(mutableConfig.bandwidth.perPeerLimit > 0);
    assert.equal(moderation.autoQuarantineReports, 3);

    assert.ok(hardened.audit.score >= 95, `Expected score >= 95 after auto-harden, got ${hardened.audit.score}`);
    assert.equal(hardened.audit.fixableCount, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MqttRendezvous performs zero-port-forwarding discovery, node gossip, and Trickle-ICE WebRTC signaling', async () => {
  const broker = await startMockMqttBroker();

  class MockRelay extends EventEmitter {
    constructor() {
      super();
      this.receivedOffers = [];
      this.receivedCandidates = [];
    }
    async handleOffer(peerId, offer) {
      this.receivedOffers.push({ peerId, offer });
      setTimeout(() => {
        this.emit('local-candidate', {
          peerId,
          candidate: { candidate: 'candidate:1 1 UDP 2122252543 198.51.100.7 54400 typ srflx', sdpMid: '0' }
        });
      }, 20);
      return {
        type: 'answer',
        sdp: 'v=0\r\na=mock-answer\r\n',
        candidates: []
      };
    }
    async handleIceCandidate(peerId, candidate) {
      this.receivedCandidates.push({ peerId, candidate });
    }
  }

  const providerRelay = new MockRelay();
  const viewerRelay = new MockRelay();

  const providerMesh = new MqttRendezvous(providerRelay, {
    peerId: 'provider-node-01',
    namespace: 'dbb-test-ns',
    brokers: [broker.url],
    meta: { name: 'CinemaNode' },
    nodeSource: () => [{ kind: 'stun', url: 'stun:203.0.113.10:3478' }]
  });

  const viewerMesh = new MqttRendezvous(viewerRelay, {
    peerId: 'viewer-node-99',
    namespace: 'dbb-test-ns',
    brokers: [broker.url]
  });

  try {
    providerMesh.setTopics(['providers', 'movie:603', 'nodes']);

    const pOpen = new Promise(r => providerMesh.once('broker-open', r));
    const vOpen = new Promise(r => viewerMesh.once('broker-open', r));
    providerMesh.start();
    viewerMesh.start();
    await Promise.all([pOpen, vOpen]);
    await new Promise(r => setTimeout(r, 40));

    // 1. Volunteer node gossip discovery
    const gossipPromise = new Promise(r => viewerMesh.once('nodes-received', r));
    viewerMesh.seekNodes();
    const gossip = await gossipPromise;
    assert.equal(gossip.from, 'provider-node-01');
    assert.equal(gossip.nodes[0].url, 'stun:203.0.113.10:3478');

    // 2. Title discovery ('WhereAreYou' on movie:603 -> 'here' on viewer inbox) + Trickle-ICE offer/answer/candidate
    const viewerInboxMessages = [];
    const origOnPublish = viewerMesh._onPublish.bind(viewerMesh);
    let resolveAnswer;
    let resolveTrickleCand;
    const answerReceived = new Promise(r => { resolveAnswer = r; });
    const trickleReceived = new Promise(r => { resolveTrickleCand = r; });

    viewerMesh._onPublish = async (topic, raw) => {
      const parsed = JSON.parse(raw);
      viewerInboxMessages.push(parsed);
      if (parsed.type === 'signal' && parsed.payload && parsed.payload.type === 'answer') {
        resolveAnswer(parsed);
      }
      if (parsed.type === 'signal' && parsed.payload && parsed.payload.type === 'candidate') {
        resolveTrickleCand(parsed);
      }
      return origOnPublish(topic, raw);
    };

    viewerMesh.publish(viewerMesh.seekTopic('movie:603'), {
      type: 'WhereAreYou',
      from: viewerMesh.peerId
    });
    await new Promise(r => setTimeout(r, 50));
    const hereMsg = viewerInboxMessages.find(m => m.type === 'here');
    assert.ok(hereMsg, 'Expected provider to reply with "here" over MQTT');
    assert.equal(hereMsg.from, 'provider-node-01');
    assert.equal(hereMsg.topic, 'movie:603');

    // Send WebRTC offer + ICE candidate over MQTT inbox
    viewerMesh.publish(viewerMesh.inboxTopic('provider-node-01'), {
      type: 'signal',
      from: viewerMesh.peerId,
      payload: { type: 'offer', sdp: 'v=0\r\na=mock-offer\r\n' }
    });
    viewerMesh.publish(viewerMesh.inboxTopic('provider-node-01'), {
      type: 'signal',
      from: viewerMesh.peerId,
      payload: { type: 'candidate', candidate: 'candidate:2 1 UDP 111 192.0.2.5 51000 typ srflx', sdpMid: '0' }
    });

    const [ans, cand] = await Promise.all([answerReceived, trickleReceived]);
    assert.equal(ans.payload.sdp, 'v=0\r\na=mock-answer\r\n');
    assert.match(cand.payload.candidate, /198\.51\.100\.7/);
    assert.equal(providerRelay.receivedOffers.length, 1);
    await new Promise(r => setTimeout(r, 30));
    assert.equal(providerRelay.receivedCandidates.length, 1);
  } finally {
    providerMesh.stop();
    viewerMesh.stop();
    await broker.close();
  }
});

test('PortMapper falls back to RFC 6886 NAT-PMP when UPnP is unavailable, maps ports, and unmaps on stop', async () => {
  const gateway = dgram.createSocket('udp4');
  const requests = [];

  await new Promise(r => gateway.bind(0, '127.0.0.1', r));
  const gwPort = gateway.address().port;

  gateway.on('message', (msg, rinfo) => {
    const version = msg[0];
    const opcode = msg[1];
    assert.equal(version, 0);

    if (opcode === 0) {
      // External IP response: ver(1), op=128(1), res=0(2), epoch(4), ip 203.0.113.42 (4)
      const resp = Buffer.alloc(12);
      resp[0] = 0;
      resp[1] = 128;
      resp.writeUInt16BE(0, 2);
      resp.writeUInt32BE(12345, 4);
      resp[8] = 203; resp[9] = 0; resp[10] = 113; resp[11] = 42;
      gateway.send(resp, rinfo.port, rinfo.address);
    } else if (opcode === 1 || opcode === 2) {
      const internalPort = msg.readUInt16BE(4);
      const externalPort = msg.readUInt16BE(6);
      const lifetime = msg.readUInt32BE(8);
      requests.push({ opcode, internalPort, externalPort, lifetime });

      const resp = Buffer.alloc(16);
      resp[0] = 0;
      resp[1] = 128 + opcode;
      resp.writeUInt16BE(0, 2);
      resp.writeUInt32BE(12346, 4);
      resp.writeUInt16BE(internalPort, 8);
      resp.writeUInt16BE(lifetime === 0 ? 0 : (externalPort || internalPort), 10);
      resp.writeUInt32BE(lifetime, 12);
      gateway.send(resp, rinfo.port, rinfo.address);
    }
  });

  // Unused localhost UDP port for SSDP so UPnP times out immediately and falls back to NAT-PMP
  const deadSsdp = dgram.createSocket('udp4');
  await new Promise(r => deadSsdp.bind(0, '127.0.0.1', r));
  const deadPort = deadSsdp.address().port;

  const mapper = new PortMapper({
    searchAddress: '127.0.0.1',
    searchPort: deadPort,
    natPmpAddress: '127.0.0.1',
    natPmpPort: gwPort,
    timeout: 250,
    lease: 1800
  });

  try {
    const ext = await mapper.externalAddress();
    assert.equal(mapper.protocolUsed, 'NAT-PMP');
    assert.equal(ext.address, '203.0.113.42');
    assert.equal(ext.public, true);

    await mapper.set([
      { protocol: 'UDP', port: 49310 },
      { protocol: 'TCP', port: 8787 }
    ]);
    assert.equal(mapper.getStatus().length, 2);

    await mapper.stop();
    assert.equal(mapper.getStatus().length, 0);

    // Verify both map (lifetime=1800) and unmap (lifetime=0) packets arrived
    assert.ok(requests.some(r => r.opcode === 1 && r.internalPort === 49310 && r.lifetime === 1800));
    assert.ok(requests.some(r => r.opcode === 2 && r.internalPort === 8787 && r.lifetime === 1800));
    assert.ok(requests.some(r => r.opcode === 1 && r.internalPort === 49310 && r.lifetime === 0));
    assert.ok(requests.some(r => r.opcode === 2 && r.internalPort === 8787 && r.lifetime === 0));
  } finally {
    deadSsdp.close();
    gateway.close();
  }
});

test('GUI HTML & CSS integrity: valid CSP, all 13 tabs inside #tabs.mytabs, zero duplicate IDs, and clean theme CSS', () => {
  const guiDir = path.join(__dirname, '..', 'gui');
  const indexHtml = fs.readFileSync(path.join(guiDir, 'index.html'), 'utf8');
  const eulaHtml = fs.readFileSync(path.join(guiDir, 'eula.html'), 'utf8');
  const styleCss = fs.readFileSync(path.join(guiDir, 'style.css'), 'utf8');

  // 1. No upgrade-insecure-requests CSP breaking http://127.0.0.1 API calls
  assert.ok(!indexHtml.includes('upgrade-insecure-requests'), 'index.html must not force upgrade-insecure-requests');
  assert.ok(!eulaHtml.includes('upgrade-insecure-requests'), 'eula.html must not force upgrade-insecure-requests');
  assert.ok(!eulaHtml.includes('eula_script.js'), 'eula.html must not reference non-existent eula_script.js');
  assert.equal((eulaHtml.match(/<\/html>/gi) || []).length, 1, 'eula.html must have exactly one </html> tag');

  // 2. Zero duplicate element IDs in index.html
  const ids = [...indexHtml.matchAll(/\bid=["']([^"']+)["']/g)].map(m => m[1]);
  const seen = new Set();
  const duplicates = [];
  for (const id of ids) {
    if (seen.has(id)) duplicates.push(id);
    seen.add(id);
  }
  assert.deepEqual(duplicates, [], `Duplicate DOM IDs found in gui/index.html: ${duplicates.join(', ')}`);

  // 3. All 13 tab radios sit inside <main id="tabs" ...>...</main> and pair with .tab panels
  const mainMatch = /<main\s+id="tabs"[^>]*>([\s\S]*?)<\/main>/i.exec(indexHtml);
  assert.ok(mainMatch, 'Expected <main id="tabs"> container in gui/index.html');
  const mainInner = mainMatch[1];

  const expectedTabs = [
    'tabhome', 'tababout', 'tabchannels', 'tabmovies', 'tabtvshows',
    'tabsearch', 'tabwatch', 'tabsecurity', 'tabnetwork', 'tabcontent',
    'tabconnlog', 'tabstats', 'tabsettings'
  ];
  for (const tabId of expectedTabs) {
    const radioRegex = new RegExp(`<input\\s+type="radio"\\s+id="${tabId}"\\s+name="mytabs"[^>]*>\\s*<div\\s+class="tab"`, 'i');
    assert.ok(radioRegex.test(mainInner), `Expected radio #${tabId} immediately paired with <div class="tab"> inside #tabs`);
    assert.ok(indexHtml.includes(`for="${tabId}"`), `Expected sidebar label for="${tabId}"`);
  }

  // 4. Clean CSS without legacy unscoped input height bug or purple-on-dark accent
  assert.ok(!styleCss.includes('#8128ee'), 'style.css should not use legacy purple-on-dark accent');
  assert.ok(!/^\s*input\s*\{[^}]*height:\s*60px/m.test(styleCss), 'style.css must not globally force 60px height on all inputs');
});
