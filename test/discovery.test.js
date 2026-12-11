const { describe, test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startTracker } = require('./helpers/tracker');
const { PublicNetwork, titleOf } = require('../lib/public-network');
const { NodeDirectory } = require('../lib/node-directory');
const { ContentServer } = require('../lib/content-server');
const { StunServer } = require('../lib/stun-server');
const { verifyNode } = require('../lib/reachability');

let ndc = null;
try { ndc = require('node-datachannel'); } catch (_) { /* optional native module */ }

const until = async (check, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('condition never met');
};

describe('public discovery', () => {
  test('titles are what gets listed, not individual files', () => {
    assert.strictEqual(titleOf('movie:603:HD:1'), 'movie:603');
    assert.strictEqual(titleOf('tv:1399:1:2:SD:3'), 'tv:1399:1:2');
    assert.strictEqual(titleOf('movie:603'), 'movie:603');
  });

  test('unreachable and private nodes are not accepted', async () => {
    const stun = new StunServer({ port: 0, host: '127.0.0.1' });
    await stun.start();
    const node = { kind: 'stun', url: `stun:127.0.0.1:${stun.port}` };
    assert.strictEqual(await verifyNode(node), false, 'private address');
    assert.strictEqual(await verifyNode(node, { allowPrivate: true }), true);
    stun.stop();
    assert.strictEqual(await verifyNode(node, { allowPrivate: true, timeout: 500 }), false, 'gone');
  });

  test('peers meet through a tracker and learn a volunteer node', { skip: !ndc }, async () => {
    const tracker = await startTracker();
    const second = await startTracker(); // both deliver every offer
    const stun = new StunServer({ port: 0, host: '127.0.0.1' });
    await stun.start();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbb-net-'));
    fs.writeFileSync(path.join(dir, 'movie_603.mp4'), Buffer.alloc(1000, 3));
    const content = new ContentServer({ contentDir: dir });
    content.scanContent();

    const options = { trackers: [tracker.url, second.url], namespace: 'test', ice: { ice_mode: 'p2p' }, allowPrivate: true, spacing: 0 };
    const volunteerDirectory = new NodeDirectory();
    volunteerDirectory.setOwn([{ kind: 'stun', url: `stun:127.0.0.1:${stun.port}` }]);
    const volunteer = new PublicNetwork({ ...options, directory: volunteerDirectory });
    const seekerDirectory = new NodeDirectory();
    const seeker = new PublicNetwork({ ...options, directory: seekerDirectory });
    let answers = 0;
    volunteer.rendezvous.on('answered', () => answers++);
    try {
      volunteer.start();
      volunteer.update({ content, volunteer: true });
      seeker.start();
      assert.strictEqual(volunteer.rendezvous.topics.size, 3, 'providers, the title, nodes');
      await until(() => volunteer.rendezvous.connected() === 2 && seeker.rendezvous.connected() === 2);
      await new Promise(r => setTimeout(r, 200));
      await seeker.findNodes();
      await until(() => seekerDirectory.list().length === 1);
      assert.strictEqual(answers, 1, 'an offer seen on two trackers is answered once');
    } finally {
      volunteer.stop();
      seeker.stop();
      stun.stop();
      tracker.stop();
      second.stop();
      ndc.cleanup();
    }
  });
});
