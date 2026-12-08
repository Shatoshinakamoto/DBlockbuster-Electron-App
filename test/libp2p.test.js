const { describe, it } = require('node:test');
const assert = require('node:assert');
const { Libp2pNetwork, SIGNAL_PROTOCOL, readMessage, writeMessage } = require('../lib/libp2p-network');

describe('libp2p route', () => {
  it('carries an offer and answer through a relay to a provider with no open port', async () => {
    const [{ createLibp2p }, { webSockets }, { circuitRelayServer, circuitRelayTransport }, { identify }, { noise }, { yamux }] =
      await Promise.all(['libp2p', '@libp2p/websockets', '@libp2p/circuit-relay-v2', '@libp2p/identify', '@libp2p/noise', '@libp2p/yamux'].map(m => import(m)));
    const common = () => ({ connectionEncrypters: [noise()], streamMuxers: [yamux()], connectionGater: { denyDialMultiaddr: () => false } });

    const relay = await createLibp2p({
      ...common(),
      addresses: { listen: ['/ip4/127.0.0.1/tcp/0/ws'] },
      transports: [webSockets()],
      services: { identify: identify(), relay: circuitRelayServer() }
    });
    const offers = [];
    const webrtc = { answerComplete: async (peer, offer) => { offers.push(offer.sdp); return 'the-answer'; } };
    const provider = new Libp2pNetwork(webrtc, {
      instanceId: 'provider-1', bootstrap: [], allowPrivate: true,
      listen: [`${relay.getMultiaddrs()[0]}/p2p-circuit`]
    });
    let viewer;
    try {
      await provider.start();
      const address = provider.node.getMultiaddrs().find(a => a.toString().includes('p2p-circuit'));
      assert.ok(address, 'the provider has an address through the relay');

      viewer = await createLibp2p({ ...common(), transports: [webSockets(), circuitRelayTransport()], services: { identify: identify() } });
      const stream = await viewer.dialProtocol(address, SIGNAL_PROTOCOL, { runOnLimitedConnection: true });
      writeMessage(stream, { offer: { type: 'offer', sdp: 'the-offer' } });
      assert.deepStrictEqual(await readMessage(stream), { id: 'provider-1', answer: { type: 'answer', sdp: 'the-answer' } });
      assert.deepStrictEqual(offers, ['the-offer']);
    } finally {
      if (viewer) await viewer.stop();
      await provider.stop();
      await relay.stop();
    }
  });
});
