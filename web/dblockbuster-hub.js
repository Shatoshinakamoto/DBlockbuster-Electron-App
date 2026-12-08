/**
 * DBlockbuster browser hub. Starting from one or more seed gateways it finds
 * the other gateways and STUN/TURN servers, collects the providers on all of
 * them, and fetches files straight from a provider over WebRTC. No
 * dependencies and no server of its own.
 *
 *   const hub = new DBlockbusterHub({ seeds: ['wss://gateway.example'] });
 *   await hub.connect();
 *   const [{ provider, item }] = await hub.find('movie:603');
 *   const session = await hub.open(provider);
 *   const blob = await session.fetch(item.key);
 */
(function (root) {
  const PUBLIC_STUN = ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.nextcloud.com:443'];
  const MAX_GATEWAYS = 20;

  const withTimeout = (promise, ms, what) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out: ${what}`)), ms);
    promise.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });

  class Gateway {
    constructor(url) {
      this.url = url;
      this.waiting = new Map();
      this.signalHandlers = new Map();
    }

    connect(timeout) {
      return withTimeout(new Promise((resolve, reject) => {
        const ws = (this.ws = new WebSocket(this.url));
        ws.onopen = () => ws.send(JSON.stringify({ type: 'register', role: 'viewer' }));
        ws.onerror = () => reject(new Error(`Cannot reach ${this.url}`));
        ws.onmessage = event => {
          const msg = JSON.parse(event.data);
          if (msg.type === 'registered') return resolve(this);
          if (msg.type === 'signal') {
            const handler = this.signalHandlers.get(msg.from);
            if (handler) handler(msg.payload || {});
            return;
          }
          const queue = this.waiting.get(msg.type);
          if (queue && queue.length) queue.shift()(msg);
        };
      }), timeout, this.url);
    }

    request(type, replyType, timeout) {
      return withTimeout(new Promise(resolve => {
        if (!this.waiting.has(replyType)) this.waiting.set(replyType, []);
        this.waiting.get(replyType).push(resolve);
        this.ws.send(JSON.stringify({ type }));
      }), timeout, `${type} on ${this.url}`);
    }

    signal(to, payload) {
      this.ws.send(JSON.stringify({ type: 'signal', to, payload }));
    }

    close() {
      if (this.ws) this.ws.close();
    }
  }

  class Session {
    constructor(pc, channel, cleanup) {
      this.pc = pc;
      this.channel = channel;
      this.cleanup = cleanup;
      this.transfers = new Map();
      this.listWaiters = [];
      this.nextId = 0;
      this.chunk = null;
      channel.binaryType = 'arraybuffer';
      // Messages are handled in order: each binary frame follows its description.
      let queue = Promise.resolve();
      channel.onmessage = event => { queue = queue.then(() => this._onMessage(event.data)).catch(() => {}); };
      channel.onclose = () => {
        for (const t of this.transfers.values()) t.reject(new Error('Connection closed'));
        this.transfers.clear();
      };
    }

    list(timeout = 10000) {
      return withTimeout(new Promise(resolve => {
        this.listWaiters.push(resolve);
        this.channel.send(JSON.stringify({ type: 'list' }));
      }), timeout, 'content list');
    }

    fetch(contentKey, onProgress) {
      return this.readRange(contentKey, undefined, undefined, onProgress).then(r => r.blob);
    }

    /**
     * Reads bytes start..end (inclusive; omit both for the whole file).
     * Resolves {blob, size, start, end} where size is the full file size.
     * onData(arrayBuffer) fires per verified piece so callers can stream.
     */
    readRange(contentKey, start, end, onProgress, onData) {
      const requestId = String(++this.nextId);
      return new Promise((resolve, reject) => {
        this.transfers.set(requestId, { resolve, reject, parts: [], received: 0, size: 0, total: 0, range: null, onProgress, onData });
        const request = { type: 'request', requestId, contentKey };
        if (start !== undefined) { request.start = start; if (end !== undefined) request.end = end; }
        this.channel.send(JSON.stringify(request));
      });
    }

    cancel(requestId) {
      this.channel.send(JSON.stringify({ type: 'cancel', requestId }));
    }

    async _onMessage(data) {
      if (typeof data !== 'string') {
        const chunk = this.chunk;
        const transfer = chunk && this.transfers.get(chunk.requestId);
        this.chunk = null;
        if (!transfer) return;
        if (root.crypto && root.crypto.subtle) {
          const digest = new Uint8Array(await root.crypto.subtle.digest('SHA-256', data));
          const hex = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
          if (hex !== chunk.hash) {
            this.transfers.delete(chunk.requestId);
            return transfer.reject(new Error('A piece of the file failed its integrity check'));
          }
        }
        transfer.parts.push(data);
        transfer.received += data.byteLength;
        if (transfer.onData) transfer.onData(data);
        if (transfer.onProgress) transfer.onProgress(transfer.received, transfer.total || transfer.size);
        return;
      }
      const msg = JSON.parse(data);
      if (msg.type === 'list') {
        const waiter = this.listWaiters.shift();
        if (waiter) waiter(msg.content);
        return;
      }
      const transfer = this.transfers.get(msg.requestId);
      if (!transfer) return;
      if (msg.type === 'meta') {
        transfer.size = msg.size;
        transfer.range = msg.start === undefined ? null : { start: msg.start, end: msg.end };
        transfer.total = msg.start === undefined ? msg.size : msg.end - msg.start + 1;
      }
      if (msg.type === 'chunk') this.chunk = msg;
      if (msg.type === 'error') {
        this.transfers.delete(msg.requestId);
        transfer.reject(new Error(msg.error));
      }
      if (msg.type === 'end') {
        this.transfers.delete(msg.requestId);
        if (transfer.received !== (transfer.total || transfer.size)) return transfer.reject(new Error('File arrived incomplete'));
        transfer.resolve({
          blob: new Blob(transfer.parts),
          size: transfer.size,
          start: transfer.range ? transfer.range.start : 0,
          end: transfer.range ? transfer.range.end : transfer.size - 1
        });
      }
    }

    close() {
      this.channel.close();
      this.pc.close();
      this.cleanup();
    }
  }

  class DBlockbusterHub {
    constructor(options = {}) {
      this.seeds = options.seeds || [];
      this.extraIceServers = options.iceServers || null;
      this.timeout = options.timeout || 10000;
      this.relayOnly = !!options.relayOnly;
      this.gateways = new Map();
      this.nodes = new Map();
    }

    /** Connects to the seeds, then to every further gateway they list. */
    async connect() {
      const tried = new Set();
      let frontier = [...this.seeds];
      while (frontier.length && tried.size < MAX_GATEWAYS) {
        const batch = [...new Set(frontier)].filter(u => !tried.has(u)).slice(0, MAX_GATEWAYS - tried.size);
        frontier = [];
        await Promise.all(batch.map(async url => {
          tried.add(url);
          const gateway = new Gateway(url);
          try {
            await gateway.connect(this.timeout);
            this.gateways.set(url, gateway);
            const reply = await gateway.request('list-nodes', 'nodes', this.timeout);
            for (const node of reply.nodes) {
              this.nodes.set(`${node.kind} ${node.url}`, node);
              if (node.kind === 'gateway') frontier.push(node.url);
            }
          } catch (_) {
            gateway.close();
          }
        }));
      }
      if (!this.gateways.size) throw new Error('No gateway could be reached');
      return { gateways: [...this.gateways.keys()], nodes: [...this.nodes.values()] };
    }

    /** Public STUN plus every STUN and TURN server found on the network. */
    iceServers() {
      if (this.extraIceServers) return this.extraIceServers;
      const found = [...this.nodes.values()].filter(n => n.kind !== 'gateway').slice(0, 6);
      return [
        { urls: PUBLIC_STUN },
        ...found.map(n => n.kind === 'turn' ? { urls: n.url, username: n.username, credential: n.credential } : { urls: n.url })
      ];
    }

    /** Providers on all connected gateways, each listed once. */
    async providers() {
      const seen = new Map();
      await Promise.all([...this.gateways.values()].map(async gateway => {
        try {
          const reply = await gateway.request('list-providers', 'providers', this.timeout);
          for (const p of reply.providers) {
            if (!seen.has(p.peerId)) seen.set(p.peerId, { peerId: p.peerId, meta: p.meta || {}, gateway: gateway.url });
          }
        } catch (_) { /* a silent gateway is skipped */ }
      }));
      return [...seen.values()];
    }

    /** Opens a WebRTC connection to one provider. */
    async open(provider) {
      const gateway = this.gateways.get(provider.gateway);
      const pc = new RTCPeerConnection({ iceServers: this.iceServers(), iceTransportPolicy: this.relayOnly ? 'relay' : 'all' });
      const channel = pc.createDataChannel('dblockbuster');
      const pending = [];
      const cleanup = () => gateway.signalHandlers.delete(provider.peerId);
      const opened = new Promise((resolve, reject) => {
        gateway.signalHandlers.set(provider.peerId, async payload => {
          try {
            if (payload.type === 'answer') {
              await pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp });
              for (const c of pending.splice(0)) await pc.addIceCandidate(c);
            } else if (payload.type === 'candidate') {
              const candidate = { candidate: payload.candidate, sdpMid: payload.sdpMid || '0' };
              if (pc.remoteDescription) await pc.addIceCandidate(candidate);
              else pending.push(candidate);
            } else if (payload.type === 'error') {
              reject(new Error(payload.error));
            }
          } catch (err) {
            reject(err);
          }
        });
        channel.onopen = resolve;
      });
      pc.onicecandidate = e => {
        if (e.candidate) gateway.signal(provider.peerId, { type: 'candidate', candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid });
      };
      const session = new Session(pc, channel, cleanup);
      try {
        await pc.setLocalDescription(await pc.createOffer());
        gateway.signal(provider.peerId, { type: 'offer', sdp: pc.localDescription.sdp });
        await withTimeout(opened, this.timeout * 2, 'connecting to the provider');
      } catch (err) {
        session.close();
        throw err;
      }
      return session;
    }

    /** Asks every provider what it has; returns the ones offering the title. */
    async find(contentKey) {
      const matches = await Promise.all((await this.providers()).map(async provider => {
        let session;
        try {
          session = await this.open(provider);
          const content = await session.list();
          return content
            .filter(item => item.key === contentKey || item.key.startsWith(`${contentKey}:`))
            .map(item => ({ provider, item }));
        } catch (_) {
          return [];
        } finally {
          if (session) session.close();
        }
      }));
      return matches.flat();
    }

    close() {
      for (const gateway of this.gateways.values()) gateway.close();
      this.gateways.clear();
      this.nodes.clear();
    }
  }

  root.DBlockbusterHub = DBlockbusterHub;
})(typeof window !== 'undefined' ? window : globalThis);
