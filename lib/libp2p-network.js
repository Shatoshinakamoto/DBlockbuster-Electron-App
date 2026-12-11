/**
 * A second way to be found, next to the trackers: the public libp2p network
 * (the one IPFS uses). Titles are listed on its distributed hash table, its
 * volunteer relays carry the connection offer to a provider with no open
 * ports, and the file then flows over an ordinary WebRTC connection.
 * No file data goes through libp2p relays.
 */
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const SIGNAL_PROTOCOL = '/dblockbuster/signal/1.0.0';
const MAX_MESSAGE = 64 * 1024;
const MAX_TOPICS = 100;
const BOOTSTRAP = [
  'QmNnooDu7bfjPFoTZYxMNLWUQJyrVwtbZg5gBMjTezGAJN',
  'QmQCU2EcMqAqQPR52J7oVXGHnV1sCiVUuiRd2JCBvgHREm',
  'QmbLHAnMoJPWSCR5Zhtx6BHJX9KiKNN6tpvbUcqanj75Nb',
  'QmcZf59bWwK5XFi76CZX8cbJ4BhTzzA3gU1ZjYZcYW3dwt'
].map(id => `/dnsaddr/bootstrap.libp2p.io/p2p/${id}`);

/**
 * libp2p expects browser behaviour: a failed socket nobody is listening to any
 * more stays silent. The `ws` package would crash with an uncaught error.
 */
function quietWebSocket() {
  const WebSocket = require('ws');
  return class extends WebSocket {
    constructor(...args) {
      super(...args);
      this.on('error', () => {});
    }
  };
}

/** Electron's main process lacks some web globals that libp2p expects. */
function addMissingGlobals() {
  if (typeof globalThis.CustomEvent === 'undefined') {
    globalThis.CustomEvent = class CustomEvent extends Event {
      constructor(type, options = {}) {
        super(type, options);
        this.detail = options.detail;
      }
    };
  }
  if (typeof globalThis.WebSocket === 'undefined') globalThis.WebSocket = quietWebSocket();
  if (typeof globalThis.crypto === 'undefined') globalThis.crypto = crypto.webcrypto;
}

/** Reads one newline-terminated JSON message from a stream. */
async function readMessage(stream) {
  const decoder = new TextDecoder();
  let text = '';
  for await (const part of stream) {
    text += decoder.decode(part.subarray(), { stream: true });
    if (text.length > MAX_MESSAGE) throw new Error('Message too large');
    const end = text.indexOf('\n');
    if (end !== -1) return JSON.parse(text.slice(0, end));
  }
  throw new Error('Connection closed early');
}

const writeMessage = (stream, message) => stream.send(new TextEncoder().encode(`${JSON.stringify(message)}\n`));

class Libp2pNetwork extends EventEmitter {
  /**
   * relay: the WebRTCRelay that answers offers.
   * options: { instanceId, namespace, bootstrap, listen, allowPrivate }
   */
  constructor(relay, options = {}) {
    super();
    this.relay = relay;
    this.instanceId = options.instanceId || crypto.randomBytes(10).toString('hex');
    this.namespace = options.namespace || 'dblockbuster:v1';
    this.bootstrap = options.bootstrap || BOOTSTRAP;
    // Several slots, because only some public relays can be reached from a web page.
    this.listen = options.listen || ['/p2p-circuit', '/p2p-circuit', '/p2p-circuit'];
    this.allowPrivate = !!options.allowPrivate;
    this.topics = [];
    this.node = null;
    this.stopped = false;
  }

  async start() {
    addMissingGlobals();
    const [{ createLibp2p }, { webSockets }, { circuitRelayTransport }, { identify }, { ping },
      { noise }, { yamux }, { kadDHT, removePrivateAddressesMapper }, { bootstrap }] = await Promise.all([
      import('libp2p'), import('@libp2p/websockets'), import('@libp2p/circuit-relay-v2'),
      import('@libp2p/identify'), import('@libp2p/ping'), import('@libp2p/noise'), import('@libp2p/yamux'),
      import('@libp2p/kad-dht'), import('@libp2p/bootstrap')
    ]);
    const services = { identify: identify(), ping: ping() };
    if (this.bootstrap.length) {
      services.dht = kadDHT({ protocol: '/ipfs/kad/1.0.0', clientMode: true, peerInfoMapper: removePrivateAddressesMapper });
    }
    const node = await createLibp2p({
      addresses: { listen: this.listen },
      // WebSockets only: relays reached this way are ones a web page can reach too.
      transports: [webSockets(), circuitRelayTransport()],
      connectionEncrypters: [noise()],
      streamMuxers: [yamux()],
      peerDiscovery: this.bootstrap.length ? [bootstrap({ list: this.bootstrap })] : [],
      services,
      ...(this.allowPrivate && { connectionGater: { denyDialMultiaddr: () => false } })
    });
    if (this.stopped) return node.stop();
    this.node = node;
    await node.handle(SIGNAL_PROTOCOL, stream => this._answer(stream), { runOnLimitedConnection: true });
    // List again once a relay slot gives this machine an address others can use.
    node.addEventListener('self:peer:update', () => this._provideSoon());
    this.repeat = setInterval(() => this._provide(), 10 * 60 * 1000);
    if (this.repeat.unref) this.repeat.unref();
    this._provideSoon();
    this.emit('started', { peerId: node.peerId.toString() });
  }

  async _answer(stream) {
    try {
      const message = await readMessage(stream);
      if (!message.offer || typeof message.offer.sdp !== 'string') throw new Error('No offer');
      const peer = `p2p-${crypto.randomBytes(10).toString('hex')}`;
      const sdp = await this.relay.answerComplete(peer, message.offer);
      writeMessage(stream, { id: this.instanceId, answer: { type: 'answer', sdp } });
      this.emit('answered', { peer });
      await stream.close();
    } catch (err) {
      this.emit('peer-error', { error: err.message });
      stream.abort(err);
    }
  }

  async cid(topic) {
    const [{ CID }, { sha256 }] = await Promise.all([import('multiformats/cid'), import('multiformats/hashes/sha2')]);
    return CID.createV1(0x55, await sha256.digest(new TextEncoder().encode(`${this.namespace}:${topic}`)));
  }

  setTopics(topics) {
    const next = [...new Set(topics)].slice(0, MAX_TOPICS);
    const changed = next.join() !== this.topics.join();
    this.topics = next;
    if (changed) this._provideSoon();
  }

  _provideSoon() {
    clearTimeout(this.soon);
    this.soon = setTimeout(() => this._provide(), 3000);
    if (this.soon.unref) this.soon.unref();
  }

  /** Addresses through which others can reach this machine. */
  addresses() {
    return this.node ? this.node.getMultiaddrs().map(String) : [];
  }

  async _provide() {
    if (!this.node || !this.node.services.dht || this.providing || !this.addresses().length) return;
    this.providing = true;
    let listed = 0;
    for (const topic of this.topics) {
      if (this.stopped) break;
      try {
        await this.node.contentRouting.provide(await this.cid(topic), { signal: AbortSignal.timeout(60000) });
        listed++;
      } catch (err) {
        this.emit('peer-error', { error: `Could not list ${topic}: ${err.message}` });
      }
    }
    this.providing = false;
    if (listed) this.emit('listed', { topics: listed });
  }

  getStatus() {
    return { running: !!this.node, relayAddresses: this.addresses().filter(a => a.includes('p2p-circuit')).length };
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.soon);
    clearInterval(this.repeat);
    const node = this.node;
    this.node = null;
    if (node) await node.stop();
  }
}

module.exports = { Libp2pNetwork, SIGNAL_PROTOCOL, BOOTSTRAP, readMessage, writeMessage };
