/**
 * Browser side of the libp2p route. Built into web/dblockbuster-libp2p.js with
 * `npm run build:web`; DBlockbusterHub uses it when that file is loaded.
 */
import { createLibp2p } from 'libp2p';
import { webSockets } from '@libp2p/websockets';
import { webTransport } from '@libp2p/webtransport';
import { circuitRelayTransport } from '@libp2p/circuit-relay-v2';
import { identify } from '@libp2p/identify';
import { ping } from '@libp2p/ping';
import { noise } from '@libp2p/noise';
import { yamux } from '@libp2p/yamux';
import { kadDHT, removePrivateAddressesMapper } from '@libp2p/kad-dht';
import { bootstrap } from '@libp2p/bootstrap';
import { CID } from 'multiformats/cid';
import { sha256 } from 'multiformats/hashes/sha2';
import network from '../../lib/libp2p-network.js';

const { SIGNAL_PROTOCOL, BOOTSTRAP, readMessage, writeMessage } = network;

async function create({ namespace = 'dblockbuster:v1', maxProviders = 5 } = {}) {
  const node = await createLibp2p({
    transports: [webSockets(), webTransport(), circuitRelayTransport()],
    connectionEncrypters: [noise()],
    streamMuxers: [yamux()],
    peerDiscovery: [bootstrap({ list: BOOTSTRAP })],
    services: {
      identify: identify(),
      ping: ping(),
      dht: kadDHT({ protocol: '/ipfs/kad/1.0.0', clientMode: true, peerInfoMapper: removePrivateAddressesMapper })
    }
  });

  return {
    node,
    /** Peers that list a title. */
    async find(topic, timeout = 30000) {
      for (let i = 0; i < 10 && node.getPeers().length < 3; i++) await new Promise(r => setTimeout(r, 500));
      const cid = CID.createV1(0x55, await sha256.digest(new TextEncoder().encode(`${namespace}:${topic}`)));
      const found = [];
      const stop = new AbortController();
      const deadline = setTimeout(() => stop.abort(), timeout);
      let settle;
      try {
        for await (const provider of node.contentRouting.findProviders(cid, { signal: stop.signal })) {
          found.push(provider);
          if (found.length >= maxProviders) break;
          // After the first, only wait a moment for more.
          settle = settle || setTimeout(() => stop.abort(), 4000);
        }
      } catch (err) {
        if (!stop.signal.aborted) throw err;
      }
      clearTimeout(deadline);
      clearTimeout(settle);
      return found;
    },
    /** Sends a WebRTC offer to a peer through a relay and returns its answer. */
    async exchange(provider, offer) {
      const signal = AbortSignal.timeout(20000);
      if (provider.multiaddrs.length) await node.peerStore.merge(provider.id, { multiaddrs: provider.multiaddrs });
      const stream = await node.dialProtocol(provider.id, SIGNAL_PROTOCOL, { runOnLimitedConnection: true, signal });
      writeMessage(stream, { offer });
      const reply = await readMessage(stream);
      stream.close().catch(() => {});
      return reply;
    },
    stop: () => node.stop()
  };
}

globalThis.DBlockbusterLibp2p = { create };
