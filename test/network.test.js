const { describe, test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NodeDirectory } = require('../lib/node-directory');
const { NodeRoles } = require('../lib/node-roles');
const { setRoleEnabled, quietable, readConfig } = require('../lib/settings');

const until = async check => {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('condition never met');
};

describe('node directory', () => {
  test('drops invalid entries and lets departed nodes expire', () => {
    const d = new NodeDirectory({ ttl: 1000 });
    d.add([
      { kind: 'stun', url: 'stun:a.example:3478' },
      { kind: 'turn', url: 'turn:b.example:3479' },
      { kind: 'gateway', url: 'javascript:alert(1)' },
      { kind: 'constructor', url: 'stun:x:1' },
      { kind: 'stun', url: 'stun:far.example', hops: 3 }
    ], 0);
    assert.deepStrictEqual(d.list(0).map(n => n.url), ['stun:a.example:3478']);
    d.add([{ kind: 'stun', url: 'stun:a.example:3478', hops: 2 }], 900);
    assert.strictEqual(d.list(1100).length, 0, 'an echo from further away must not keep it alive');
  });
});

describe('gateways sharing nodes', () => {
  test('a STUN node announced to one gateway is listed by it', async () => {
    const options = { bindHost: '127.0.0.1', publicAddress: '127.0.0.1' };
    const hubNode = new NodeRoles({ signaling: { port: 0 } }, options);
    await hubNode.startRole('signaling');
    const seed = `ws://127.0.0.1:${hubNode.signaling.port}`;
    const other = new NodeRoles({ stun: { port: 0 } }, { ...options, seedGateways: [seed] });
    await other.startRole('stun');
    await until(() => hubNode.directory.list().some(n => n.kind === 'stun'));
    await until(() => other.directory.list().some(n => n.url === seed));
    await other.stop();
    await hubNode.stop();
  });
});

describe('settings', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dbb-set-')), 'config.json');
  fs.writeFileSync(file, '{"providerUsername":"me"}');

  test('enabling TURN generates a password and keeps other settings', () => {
    const config = setRoleEnabled('turn', true, file);
    assert.match(config.node_roles.turn.password, /^[0-9a-f]{32}$/);
    assert.strictEqual(readConfig(file).providerUsername, 'me');
    assert.strictEqual(setRoleEnabled('turn', false, file).node_roles.turn.password, config.node_roles.turn.password);
  });

  test('notifications can be switched off', () => {
    let shown = 0;
    let enabled = false;
    const Notification = quietable(class { show() { shown++; } }, () => enabled);
    new Notification().show();
    enabled = true;
    new Notification().show();
    assert.strictEqual(shown, 1);
  });
});
