'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { IceServerRegistry, PREBUNDLED_STUN_SERVERS, PREBUNDLED_TURN_SERVERS, ICE_MODES } = require('../lib/ice-servers');

describe('IceServerRegistry', () => {
  it('uses prebundled servers by default', () => {
    const reg = new IceServerRegistry();
    assert.deepEqual(reg.stunServers, PREBUNDLED_STUN_SERVERS);
    assert.deepEqual(reg.turnServers, PREBUNDLED_TURN_SERVERS);
    assert.equal(reg.mode, ICE_MODES.AUTO);
  });

  it('accepts custom config', () => {
    const reg = new IceServerRegistry({
      stun_servers: ['stun:custom:3478'],
      turn_servers: [{ urls: 'turn:custom:3478', username: 'u', credential: 'c' }],
      ice_mode: 'stun'
    });
    assert.equal(reg.stunServers.length, 1);
    assert.equal(reg.turnServers.length, 1);
    assert.equal(reg.mode, 'stun');
  });

  describe('getServersForMode', () => {
    const reg = new IceServerRegistry({ turn_servers: [{ urls: 'turn:custom:3478', username: 'u', credential: 'c' }] });

    it('returns empty for P2P mode', () => {
      assert.deepEqual(reg.getServersForMode(ICE_MODES.P2P), []);
    });

    it('returns only STUN servers for STUN mode', () => {
      const servers = reg.getServersForMode(ICE_MODES.STUN);
      assert.ok(servers.length > 0);
      assert.ok(servers.every(s => s.urls.startsWith('stun:')));
    });

    it('returns only TURN servers for TURN mode', () => {
      const servers = reg.getServersForMode(ICE_MODES.TURN);
      assert.ok(servers.length > 0);
      assert.ok(servers.every(s => s.urls.startsWith('turn:')));
      assert.ok(servers.every(s => s.username && s.credential));
    });

    it('returns both STUN and TURN for AUTO mode', () => {
      const servers = reg.getServersForMode(ICE_MODES.AUTO);
      const hasStun = servers.some(s => s.urls.startsWith('stun:'));
      const hasTurn = servers.some(s => s.urls.startsWith('turn:'));
      assert.ok(hasStun);
      assert.ok(hasTurn);
    });
  });

  describe('getRTCConfiguration', () => {
    const reg = new IceServerRegistry();

    it('returns a valid RTCConfiguration', () => {
      const config = reg.getRTCConfiguration();
      assert.ok(Array.isArray(config.iceServers));
      assert.equal(config.iceCandidatePoolSize, 10);
    });

    it('sets relay policy for TURN mode', () => {
      const config = reg.getRTCConfiguration(ICE_MODES.TURN);
      assert.equal(config.iceTransportPolicy, 'relay');
    });

    it('sets all policy for non-TURN modes', () => {
      const config = reg.getRTCConfiguration(ICE_MODES.STUN);
      assert.equal(config.iceTransportPolicy, 'all');
    });
  });

  describe('health tracking', () => {
    it('starts with empty health status', () => {
      const reg = new IceServerRegistry();
      assert.deepEqual(reg.getHealthStatus(), {});
    });

    it('reports summary', () => {
      const reg = new IceServerRegistry();
      const summary = reg.getSummary();
      assert.equal(summary.mode, ICE_MODES.AUTO);
      assert.equal(summary.stunCount, PREBUNDLED_STUN_SERVERS.length);
      assert.equal(summary.turnCount, PREBUNDLED_TURN_SERVERS.length);
      assert.equal(summary.healthChecked, 0);
    });

    it('filters available servers based on health', () => {
      const reg = new IceServerRegistry();
      const availStun = reg.getAvailableStunServers();
      assert.equal(availStun.length, PREBUNDLED_STUN_SERVERS.length);
    });
  });

  it('cleans up on destroy', () => {
    const reg = new IceServerRegistry();
    reg.startHealthChecks = () => {};
    reg.destroy();
    assert.equal(reg._checkTimer, null);
  });
});

describe('ICE_MODES', () => {
  it('has all expected modes', () => {
    assert.equal(ICE_MODES.P2P, 'p2p');
    assert.equal(ICE_MODES.STUN, 'stun');
    assert.equal(ICE_MODES.TURN, 'turn');
    assert.equal(ICE_MODES.AUTO, 'auto');
  });
});

describe('prebundled servers', () => {
  it('has STUN servers', () => {
    assert.ok(PREBUNDLED_STUN_SERVERS.length >= 5);
    assert.ok(PREBUNDLED_STUN_SERVERS.every(s => s.startsWith('stun:')));
  });

  it('ships no built-in TURN server: relays are found on the network or configured', () => {
    assert.deepEqual(PREBUNDLED_TURN_SERVERS, []);
  });
});

describe('shared public ICE list', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const shared = require('../lib/public-ice-servers.json');

  it('registry defaults come from public-ice-servers.json', () => {
    assert.deepEqual(PREBUNDLED_STUN_SERVERS, shared.stun);
    assert.deepEqual(PREBUNDLED_TURN_SERVERS, shared.turn);
  });

  it('browser hub built-in list matches the shared list', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'dblockbuster-hub.js'), 'utf8');
    const sandbox = {};
    sandbox.globalThis = sandbox;
    vm.runInNewContext(src, sandbox);
    assert.deepEqual(JSON.parse(JSON.stringify(sandbox.DBlockbusterHub.PUBLIC_ICE)), { stun: shared.stun, turn: shared.turn });
  });

  it('default config does not override the shared list', () => {
    const cfg = require('../config.json');
    assert.deepEqual(cfg.stun_servers, []);
  });
});
