const { describe, test } = require('node:test');
const assert = require('node:assert');
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const { TurnServer, isPrivateAddress, parseMessage, buildMessage, xorAddress, METHOD, CLASS, ATTR } = require('../lib/turn-server');

let ndc = null;
try { ndc = require('node-datachannel'); } catch (_) { /* optional native module */ }

const options = { port: 0, host: '127.0.0.1', externalAddress: '127.0.0.1', username: 'user', password: 'secret' };

function client(port) {
  const socket = dgram.createSocket('udp4');
  let auth = null;
  const exchange = buf => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no reply')), 2000);
    socket.once('message', msg => { clearTimeout(timer); resolve(parseMessage(msg)); });
    socket.send(buf, port, '127.0.0.1');
  });
  const errorCode = reply => { const v = reply.attrs.get(ATTR.ERROR_CODE); return v ? v[2] * 100 + v[3] : 0; };
  return {
    errorCode,
    async request(method, attrs, password = 'secret') {
      if (!auth) {
        const challenge = await exchange(buildMessage(method, CLASS.REQUEST, crypto.randomBytes(12), attrs));
        assert.strictEqual(errorCode(challenge), 401);
        auth = { realm: challenge.attrs.get(ATTR.REALM), nonce: challenge.attrs.get(ATTR.NONCE) };
      }
      const key = crypto.createHash('md5').update(`user:${auth.realm}:${password}`).digest();
      return exchange(buildMessage(method, CLASS.REQUEST, crypto.randomBytes(12), [
        ...attrs, [ATTR.USERNAME, Buffer.from('user')], [ATTR.REALM, auth.realm], [ATTR.NONCE, auth.nonce]
      ], key));
    },
    close: () => socket.close()
  };
}

const udp = [ATTR.REQUESTED_TRANSPORT, Buffer.from([17, 0, 0, 0])];

describe('TurnServer', () => {
  test('rejects a wrong password', async () => {
    const server = new TurnServer(options);
    await server.start();
    const c = client(server.port);
    const reply = await c.request(METHOD.ALLOCATE, [udp], 'wrong');
    assert.strictEqual(c.errorCode(reply), 401);
    assert.strictEqual(server.getStats().allocations, 0);
    c.close(); server.stop();
  });

  test('will not relay into private or local networks', async () => {
    const server = new TurnServer(options);
    await server.start();
    const c = client(server.port);
    assert.strictEqual(c.errorCode(await c.request(METHOD.ALLOCATE, [udp])), 0);
    for (const address of ['192.168.1.1', '10.0.0.5', '169.254.169.254']) {
      const reply = await c.request(METHOD.CREATE_PERMISSION, [[ATTR.XOR_PEER_ADDRESS, xorAddress(address, 80)]]);
      assert.strictEqual(c.errorCode(reply), 403, address);
    }
    // The relay's own address is reachable on relay ports only, not on other services.
    const number = Buffer.from([0x40, 0, 0, 0]);
    const bind = await c.request(METHOD.CHANNEL_BIND, [[ATTR.CHANNEL_NUMBER, number], [ATTR.XOR_PEER_ADDRESS, xorAddress('127.0.0.1', 2097)]]);
    assert.strictEqual(c.errorCode(bind), 403);
    c.close(); server.stop();
  });

  test('caps allocations', async () => {
    const server = new TurnServer({ ...options, maxAllocations: 1 });
    await server.start();
    const a = client(server.port);
    const b = client(server.port);
    assert.strictEqual(a.errorCode(await a.request(METHOD.ALLOCATE, [udp])), 0);
    assert.strictEqual(b.errorCode(await b.request(METHOD.ALLOCATE, [udp])), 486);
    a.close(); b.close(); server.stop();
  });

  test('knows which addresses are private', () => {
    assert.ok(['127.0.0.1', '172.20.0.1', '100.64.0.1', '224.0.0.1', 'not-an-ip'].every(isPrivateAddress));
    assert.ok(!['8.8.8.8', '172.32.0.1'].some(isPrivateAddress));
  });

  test('carries a real WebRTC connection that is forced through the relay', { skip: !ndc }, async () => {
    const server = new TurnServer({ ...options, allowPrivatePeers: true });
    await server.start();
    const config = { iceServers: [`turn:user:secret@127.0.0.1:${server.port}`], iceTransportPolicy: 'relay' };
    const a = new ndc.PeerConnection('a', config);
    const b = new ndc.PeerConnection('b', config);
    const wire = (from, to) => {
      from.onLocalDescription((sdp, type) => to.setRemoteDescription(sdp, type));
      from.onLocalCandidate((candidate, mid) => to.addRemoteCandidate(candidate, mid));
    };
    wire(a, b); wire(b, a);
    const held = []; // channels are closed if their wrapper is garbage collected
    const received = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no data through the relay')), 15000);
      b.onDataChannel(dc => {
        held.push(dc);
        dc.onMessage(msg => { clearTimeout(timer); resolve(Buffer.from(msg)); });
      });
    });
    const payload = crypto.randomBytes(32000);
    const channel = a.createDataChannel('t');
    channel.onOpen(() => channel.sendMessageBinary(payload));
    try {
      assert.ok((await received).equals(payload));
      assert.ok(server.getStats().relayedBytes >= payload.length);
    } finally {
      a.close(); b.close(); server.stop();
      ndc.cleanup();
    }
  });
});
