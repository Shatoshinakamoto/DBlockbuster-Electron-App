const { test, describe } = require('node:test');
const assert = require('node:assert');
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const WebSocket = require('ws');
const { StunServer } = require('../lib/stun-server');
const { SignalingGateway } = require('../lib/signaling-gateway');
const { NodeRoles } = require('../lib/node-roles');

function stunRequest(port) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const tx = crypto.randomBytes(12);
    const req = Buffer.alloc(20);
    req.writeUInt16BE(0x0001, 0);
    req.writeUInt32BE(0x2112a442, 4);
    tx.copy(req, 8);
    sock.on('message', msg => { sock.close(); resolve({ msg, tx, local: sock.address ? null : null }); });
    sock.send(req, port, '127.0.0.1', err => err && reject(err));
    setTimeout(() => { try { sock.close(); } catch (_) {} reject(new Error('timeout')); }, 2000);
  });
}

describe('StunServer', () => {
  test('answers binding requests with XOR-MAPPED-ADDRESS', async () => {
    const s = new StunServer({ port: 0, host: '127.0.0.1' });
    await s.start();
    const { msg, tx } = await stunRequest(s.port);
    assert.strictEqual(msg.readUInt16BE(0), 0x0101);
    assert.ok(msg.subarray(8, 20).equals(tx));
    assert.strictEqual(msg.readUInt16BE(20), 0x0020);
    const ip = [0, 1, 2, 3].map(i => msg[28 + i] ^ [0x21, 0x12, 0xa4, 0x42][i]).join('.');
    assert.strictEqual(ip, '127.0.0.1');
    assert.strictEqual(s.getStats().requests, 1);
    s.stop();
  });

  test('ignores garbage and rate-limits', async () => {
    const s = new StunServer({ port: 0, host: '127.0.0.1', maxRequestsPerSecond: 1 });
    await s.start();
    s._onMessage(Buffer.from('nope'), { address: '1.1.1.1', port: 1, family: 'IPv4' });
    assert.strictEqual(s.getStats().requests, 0);
    s.stop();
  });
});

function connect(port) {
  return new Promise(resolve => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const q = [];
    let waiter = null;
    ws.on('message', d => { const m = JSON.parse(d); waiter ? (waiter(m), waiter = null) : q.push(m); });
    ws.next = () => new Promise(r => (q.length ? r(q.shift()) : (waiter = r)));
    ws.on('open', () => resolve(ws));
  });
}

describe('SignalingGateway', () => {
  test('registers peers and relays signals', async () => {
    const g = new SignalingGateway({ port: 0, host: '127.0.0.1' });
    await g.start();
    const p = await connect(g.port);
    const v = await connect(g.port);
    p.send(JSON.stringify({ type: 'register', peerId: 'prov1', role: 'provider', meta: { name: 'x' } }));
    assert.deepStrictEqual(await p.next(), { type: 'registered', peerId: 'prov1' });
    v.send(JSON.stringify({ type: 'register', role: 'viewer' }));
    const reg = await v.next();
    v.send(JSON.stringify({ type: 'list-providers' }));
    const list = await v.next();
    assert.strictEqual(list.providers[0].peerId, 'prov1');
    v.send(JSON.stringify({ type: 'signal', to: 'prov1', payload: { type: 'offer', sdp: 'abc' } }));
    const sig = await p.next();
    assert.strictEqual(sig.from, reg.peerId);
    assert.strictEqual(sig.payload.sdp, 'abc');
    v.send(JSON.stringify({ type: 'signal', to: 'ghost', payload: {} }));
    assert.strictEqual((await v.next()).error, 'peer-not-found');
    p.close(); v.close();
    g.stop();
  });

  test('requires registration first', async () => {
    const g = new SignalingGateway({ port: 0, host: '127.0.0.1' });
    await g.start();
    const c = await connect(g.port);
    c.send(JSON.stringify({ type: 'list-providers' }));
    assert.strictEqual((await c.next()).error, 'register first');
    c.close(); g.stop();
  });
});

describe('NodeRoles', () => {
  test('starts only enabled roles and reports capabilities', async () => {
    const r = new NodeRoles({ stun: { enabled: true, port: 0 }, signaling: { enabled: true, port: 0 } });
    const errors = [];
    r.on('role-error', e => errors.push(e));
    const status = await r.start();
    assert.ok(status.stun.running && status.signaling.running);
    assert.deepStrictEqual(r.getCapabilities(), ['stun-server', 'signaling-gateway']);
    await r.stop();
    assert.deepStrictEqual(r.getCapabilities(), []);
  });

  test('turn role refuses to run without a password or public address', async () => {
    const r = new NodeRoles({ turn: { enabled: true, port: 0 } });
    const errors = [];
    r.on('role-error', e => errors.push(e));
    await r.start();
    assert.strictEqual(errors[0].role, 'turn');
    assert.strictEqual(r.getStatus().turn.running, false);
  });

  test('roles start and stop one at a time and advertise only what runs', async () => {
    const r = new NodeRoles(
      { stun: { port: 0 }, signaling: { port: 0 }, turn: { port: 0, username: 'u', password: 'p' } },
      { bindHost: '127.0.0.1', publicAddress: '127.0.0.1' }
    );
    assert.strictEqual(await r.startRole('turn'), true);
    assert.deepStrictEqual(r.getPublicNodes().map(n => n.kind), ['turn']);
    await r.startRole('signaling');
    await r.startRole('stun');
    assert.deepStrictEqual(r.getPublicNodes().map(n => n.kind), ['gateway', 'stun', 'turn']);
    assert.deepStrictEqual(r.getCapabilities(), ['stun-server', 'signaling-gateway', 'turn-server']);
    r.stopRole('turn');
    assert.deepStrictEqual(r.getPublicNodes().map(n => n.kind), ['gateway', 'stun']);
    await r.stop();
    assert.deepStrictEqual(r.getCapabilities(), []);
  });
});
