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
 *   const blob = await session.fetch(item.key);          // the whole file
 *
 * To watch while it downloads, serve dblockbuster-sw.js from your site and:
 *
 *   const playback = await hub.play(videoElement, provider, item);
 *   playback.stop();
 */
(function (root) {
  // Must match lib/public-ice-servers.json (a test checks this). Pass options.publicIce to override.
  const PUBLIC_ICE = {
    stun: [
      "stun:stun.l.google.com:19302",
      "stun:stun1.l.google.com:19302",
      "stun:stun2.l.google.com:19302",
      "stun:stun3.l.google.com:19302",
      "stun:stun4.l.google.com:19302",
      "stun:stun.cloudflare.com:3478",
      "stun:stun.voip.blackberry.com:3478",
      "stun:stun.nextcloud.com:443"
],
    turn: []
  };
  const MAX_GATEWAYS = 20;
  const TRACKERS = ['wss://tracker.openwebtorrent.com', 'wss://tracker.webtorrent.dev'];
  const PIECE = 512 * 1024;
  const TYPES = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mkv: 'video/x-matroska' };
  const players = new Map(); // stream id -> reads a part of the file for the service worker
  let workerReady = null;

  /** Registers the service worker and answers its requests for file parts. */
  function useWorker(url) {
    if (workerReady) return workerReady;
    const sw = root.navigator && root.navigator.serviceWorker;
    if (!sw) return Promise.reject(new Error('Streaming needs a service worker: serve the page over https or from localhost'));
    sw.addEventListener('message', async event => {
      const msg = event.data || {};
      const read = msg.type === 'dblockbuster-range' && players.get(msg.id);
      const port = event.ports[0];
      if (!port) return;
      if (!read) return port.postMessage({ error: 'unknown stream' });
      try {
        const part = await read(msg.start, PIECE);
        port.postMessage(part, [part.data]);
      } catch (err) {
        port.postMessage({ error: err.message });
      }
    });
    sw.startMessages();
    workerReady = (async () => {
      await sw.register(url);
      await sw.ready;
      if (!sw.controller) {
        await withTimeout(new Promise(resolve => {
          sw.addEventListener('controllerchange', resolve, { once: true });
          sw.ready.then(reg => reg.active.postMessage({ type: 'dblockbuster-claim' }));
        }), 10000, 'starting the player; reload the page and try again');
      }
    })();
    workerReady.catch(() => { workerReady = null; });
    return workerReady;
  }

  const binary = bytes => String.fromCharCode(...new Uint8Array(bytes));
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), b => b.toString(16).padStart(2, '0')).join('');
  const gathered = (pc, ms) => new Promise(resolve => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const timer = setTimeout(resolve, ms);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); }
    });
  });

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
      this.nodeWaiters = [];
      this.modWaiters = [];
      this.reportWaiters = [];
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

    nodes(timeout = 5000) {
      return withTimeout(new Promise(resolve => {
        this.nodeWaiters.push(resolve);
        this.channel.send(JSON.stringify({ type: 'nodes' }));
      }), timeout, 'node list');
    }

    moderation(since = 0, timeout = 5000) {
      return withTimeout(new Promise(resolve => {
        this.modWaiters.push(resolve);
        this.channel.send(JSON.stringify({ type: 'mod-sync', since }));
      }), timeout, 'moderation records');
    }

    report(reportObj, timeout = 5000) {
      return withTimeout(new Promise(resolve => {
        this.reportWaiters.push(resolve);
        this.channel.send(JSON.stringify({ type: 'report', report: reportObj }));
      }), timeout, 'report delivery');
    }

    fetch(contentKey, onProgress) {
      return this._transfer({ contentKey }, onProgress).then(t => new Blob(t.parts));
    }

    /** One part of a file: { data: ArrayBuffer, offset, size: of the whole file }. */
    async range(contentKey, offset, length, timeout = 30000) {
      const t = await withTimeout(this._transfer({ contentKey, offset, length }), timeout, 'part of the file');
      if (t.offset !== offset) throw new Error('This provider cannot stream; update its app');
      return { data: await new Blob(t.parts).arrayBuffer(), offset, size: t.size };
    }

    _transfer(request, onProgress) {
      const requestId = String(++this.nextId);
      return new Promise((resolve, reject) => {
        if (this.channel.readyState !== 'open') return reject(new Error('Connection closed'));
        this.transfers.set(requestId, { resolve, reject, parts: [], received: 0, size: 0, offset: 0, length: 0, onProgress });
        this.channel.send(JSON.stringify({ type: 'request', requestId, ...request }));
      });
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
        if (transfer.onProgress) transfer.onProgress(transfer.received, transfer.size);
        return;
      }
      const msg = JSON.parse(data);
      if (msg.type === 'nodes') {
        const waiter = this.nodeWaiters.shift();
        if (waiter && Array.isArray(msg.nodes)) waiter(msg.nodes);
        return;
      }
      if (msg.type === 'mod-records') {
        const waiter = this.modWaiters.shift();
        if (waiter && Array.isArray(msg.records)) waiter(msg.records);
        return;
      }
      if (msg.type === 'report-ack') {
        const waiter = this.reportWaiters.shift();
        if (waiter) waiter({ ok: !!msg.ok, id: msg.id || null });
        return;
      }
      if (msg.type === 'list') {
        const waiter = this.listWaiters.shift();
        if (waiter) waiter(msg.content);
        return;
      }
      const transfer = this.transfers.get(msg.requestId);
      if (!transfer) return;
      if (msg.type === 'meta') {
        transfer.size = msg.size;
        transfer.offset = msg.offset || 0;
        transfer.length = msg.length === undefined ? msg.size : msg.length;
      }
      if (msg.type === 'chunk') this.chunk = msg;
      if (msg.type === 'error') {
        this.transfers.delete(msg.requestId);
        transfer.reject(new Error(msg.error));
      }
      if (msg.type === 'end') {
        this.transfers.delete(msg.requestId);
        if (transfer.received !== transfer.length) return transfer.reject(new Error('File arrived incomplete'));
        transfer.resolve(transfer);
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
      this.publicIce = options.publicIce || PUBLIC_ICE;
      this.timeout = options.timeout || 10000;
      this.relayOnly = !!options.relayOnly;
      this.gateways = new Map();
      this.nodes = new Map();
      this.trackerUrls = options.trackers || TRACKERS;
      this.namespace = options.namespace || 'dblockbuster:v1';
      this.trackers = [];
      this.peers = new Map(); // providers met through trackers, with their open sessions
      this.offers = new Map();
      this.peerId = newId();
      // The libp2p route is used when dblockbuster-libp2p.js is loaded too.
      this.useLibp2p = options.libp2p !== false;
      this.libp2p = null;
      this.blockedNodes = options.blockedNodes || null;
      this.onNodesChanged = typeof options.onNodesChanged === 'function' ? options.onNodesChanged : null;
    }

    _isNodeBlocked(url) {
      if (!url || !this.blockedNodes) return false;
      if (typeof this.blockedNodes === 'function') return !!this.blockedNodes(url);
      if (this.blockedNodes instanceof Set) return this.blockedNodes.has(url);
      if (Array.isArray(this.blockedNodes)) return this.blockedNodes.includes(url);
      return false;
    }

    _recordNode(node) {
      if (!node || !node.kind || !node.url || this._isNodeBlocked(node.url)) return false;
      const key = `${node.kind} ${node.url}`;
      const isNew = !this.nodes.has(key);
      this.nodes.set(key, node);
      if (isNew && this.onNodesChanged) {
        try { this.onNodesChanged([...this.nodes.values()]); } catch (_) {}
      }
      return isNew;
    }

    _connectTrackers() {
      return Promise.all(this.trackerUrls.map(url => withTimeout(new Promise((resolve, reject) => {
        const ws = new WebSocket(url);
        ws.onopen = () => { this.trackers.push(ws); resolve(); };
        ws.onerror = () => reject(new Error(url));
        ws.onmessage = event => {
          const msg = JSON.parse(event.data);
          const waiting = msg.answer && this.offers.get(msg.offer_id);
          if (waiting) {
            this.offers.delete(msg.offer_id);
            waiting(msg);
          }
        };
      }), this.timeout, url).catch(() => {})));
    }

    /** Makes one offer, hands it to a route to be answered, and returns the open session. */
    async _connectVia(exchange) {
      const pc = new RTCPeerConnection({ iceServers: this.iceServers(), iceTransportPolicy: this.relayOnly ? 'relay' : 'all' });
      const channel = pc.createDataChannel('dblockbuster');
      const session = new Session(pc, channel, () => {});
      const open = new Promise(resolve => { channel.onopen = resolve; });
      try {
        await pc.setLocalDescription(await pc.createOffer());
        await gathered(pc, 4000);
        const { id, answer } = await exchange({ type: 'offer', sdp: pc.localDescription.sdp });
        await pc.setRemoteDescription(answer);
        await withTimeout(open, this.timeout, 'connecting to a provider');
        return { session, remote: String(id) };
      } catch (err) {
        session.close();
        throw err;
      }
    }

    /** Providers found on the public libp2p network. */
    async _meetLibp2p(topic) {
      if (!this.libp2p) return [];
      const met = [];
      try {
        const route = await this.libp2p;
        const peers = await route.find(topic);
        await Promise.all(peers.map(async peer => {
          try {
            const result = await this._connectVia(offer => route.exchange(peer, offer));
            const entry = await this._keep(result);
            if (!met.some(p => p.peerId === entry.peerId)) met.push(entry);
          } catch (_) { /* unreachable from a browser, or gone */ }
        }));
      } catch (_) { /* the trackers and gateways still work */ }
      return met;
    }

    /** Remembers an open session with a provider, once per provider. */
    async _keep(result) {
      const peerId = `rv-${result.remote}`;
      const known = this.peers.get(peerId);
      if (known && known.channel.readyState === 'open') result.session.close();
      else this.peers.set(peerId, result.session);
      try {
        for (const node of await this.peers.get(peerId).nodes()) this._recordNode(node);
      } catch (_) { /* a peer that lists no nodes is still a provider */ }
      return { peerId, meta: {}, gateway: null };
    }

    /** Offers connections to whoever is listed for a topic and returns those that opened. */
    async _meet(topic, count = 5) {
      if (!this.trackers.length) return [];
      const hash = binary(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`${this.namespace}:${topic}`)));
      const attempts = await Promise.all(Array.from({ length: count }, async () => {
        const pc = new RTCPeerConnection({ iceServers: this.iceServers(), iceTransportPolicy: this.relayOnly ? 'relay' : 'all' });
        const channel = pc.createDataChannel('dblockbuster');
        const session = new Session(pc, channel, () => {});
        const open = new Promise(resolve => { channel.onopen = () => resolve(true); });
        await pc.setLocalDescription(await pc.createOffer());
        await gathered(pc, 4000);
        return { id: newId(), pc, session, open };
      }));
      // Wait for a first answer, then give stragglers a few more seconds: most
      // offers go unused when only one or two providers are listed.
      const unanswered = new Set();
      let straggling = null;
      const stopWaiting = () => { for (const give of unanswered) give(); };
      const results = attempts.map(attempt => new Promise(resolve => {
        const give = () => { unanswered.delete(give); resolve(null); };
        unanswered.add(give);
        this.offers.set(attempt.id, async msg => {
          unanswered.delete(give);
          if (!straggling) straggling = setTimeout(stopWaiting, 3000);
          try {
            await attempt.pc.setRemoteDescription(msg.answer);
            await withTimeout(attempt.open, this.timeout, 'connecting to a provider');
            resolve({ session: attempt.session, remote: msg.peer_id });
          } catch (_) {
            resolve(null);
          }
        });
      }));
      const deadline = setTimeout(stopWaiting, this.timeout);
      const offers = attempts.map(a => ({ offer_id: a.id, offer: { type: 'offer', sdp: a.pc.localDescription.sdp } }));
      for (const ws of this.trackers) {
        ws.send(JSON.stringify({ action: 'announce', info_hash: hash, peer_id: this.peerId, numwant: count, uploaded: 0, downloaded: 0, offers }));
      }
      const opened = await Promise.all(results);
      clearTimeout(deadline);
      clearTimeout(straggling);
      attempts.forEach((a, i) => {
        this.offers.delete(a.id);
        if (!opened[i]) a.session.close();
      });
      const met = [];
      for (const result of opened.filter(Boolean)) {
        const entry = await this._keep(result);
        if (!met.some(p => p.peerId === entry.peerId)) met.push(entry);
      }
      return met;
    }

    /** Connects to trackers, libp2p, and any optional volunteer seed gateways. */
    async connect() {
      if (this.useLibp2p && root.DBlockbusterLibp2p && !this.libp2p) {
        // Starts in the background so it does not delay the trackers.
        this.libp2p = root.DBlockbusterLibp2p.create({ namespace: this.namespace });
        this.libp2p.catch(() => {});
      }
      await this._connectTrackers();
      const tried = new Set();
      let frontier = [...this.seeds].filter(u => u && !this._isNodeBlocked(u));
      while (frontier.length && tried.size < MAX_GATEWAYS) {
        const batch = [...new Set(frontier)].filter(u => !tried.has(u) && !this._isNodeBlocked(u)).slice(0, MAX_GATEWAYS - tried.size);
        frontier = [];
        await Promise.all(batch.map(async url => {
          tried.add(url);
          const gateway = new Gateway(url);
          try {
            await gateway.connect(this.timeout);
            this.gateways.set(url, gateway);
            const reply = await gateway.request('list-nodes', 'nodes', this.timeout);
            for (const node of reply.nodes) {
              this._recordNode(node);
              if (node.kind === 'gateway' && !this._isNodeBlocked(node.url)) frontier.push(node.url);
            }
          } catch (_) {
            gateway.close();
          }
        }));
      }
      if (!this.gateways.size && !this.trackers.length && !this.libp2p) throw new Error('No tracker, libp2p route, or volunteer gateway could be reached');
      return { gateways: [...this.gateways.keys()], nodes: [...this.nodes.values()] };
    }

    /** Public STUN plus every STUN and TURN server found on the network. */
    iceServers() {
      if (this.extraIceServers) return this.extraIceServers;
      const found = [...this.nodes.values()]
        .filter(n => n.kind !== 'gateway' && !this._isNodeBlocked(n.url))
        .slice(0, 6);
      return [
        { urls: this.publicIce.stun.filter(u => !this._isNodeBlocked(u)) },
        ...this.publicIce.turn.filter(t => !this._isNodeBlocked(t.urls || t.url)),
        ...found.map(n => n.kind === 'turn' ? { urls: n.url, username: n.username, credential: n.credential } : { urls: n.url })
      ];
    }

    /** Providers met through trackers and on all connected gateways. */
    async providers(topic = 'providers') {
      const seen = new Map();
      const viaLibp2p = this._meetLibp2p(topic);
      for (const p of await this._meet(topic)) seen.set(p.peerId, p);
      // libp2p is slower, so it is only waited for when the trackers found nobody.
      if (!seen.size) for (const p of await viaLibp2p) seen.set(p.peerId, p);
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
      if (!provider.gateway) {
        const held = this.peers.get(provider.peerId);
        if (!held || held.channel.readyState !== 'open') throw new Error('That provider is no longer connected');
        // The connection stays open until hub.close(), so closing a borrowed handle does nothing.
        return {
          list: () => held.list(),
          fetch: (key, progress) => held.fetch(key, progress),
          range: (key, offset, length) => held.range(key, offset, length),
          close() {}
        };
      }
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

    /**
     * Plays a file in a <video> element while it downloads, including seeking.
     * The browser must be able to decode the format (MP4 with H.264, or WebM).
     */
    async play(video, provider, item, options = {}) {
      await useWorker(options.worker || './dblockbuster-sw.js');
      const session = await this.open(provider);
      const id = newId();
      players.set(id, (start, length) => session.range(item.key, start, length));
      const type = TYPES[item.format] || 'video/mp4';
      video.src = new URL(`dblockbuster-stream/${id}?type=${encodeURIComponent(type)}`, root.location.href).href;
      return {
        stop() {
          if (!players.delete(id)) return;
          video.removeAttribute('src');
          video.load();
          session.close();
        }
      };
    }

    /** Discovers nodes of a given role from all connected gateways via REST API. */
    async discoverNodes(role, limit = 10) {
      const results = [];
      for (const [url] of this.gateways) {
        const httpBase = url.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
        try {
          const r = await withTimeout(
            fetch(`${httpBase}/api/v1/nodes/discover?role=${encodeURIComponent(role)}&limit=${limit}`, { mode: 'cors' }),
            5000, `discover ${role} nodes`
          );
          if (r.ok) {
            const data = await r.json();
            const nodes = Array.isArray(data) ? data : (data.nodes || []);
            nodes.forEach(n => { if (!results.some(x => x.nodeId === n.nodeId)) results.push(n); });
          }
        } catch (_) {}
      }
      return results;
    }

    /** Finds providers that have a specific content key via gateway REST API. */
    async findProvidersForContent(contentKey) {
      const providers = [];
      for (const [url] of this.gateways) {
        const httpBase = url.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
        try {
          const r = await withTimeout(
            fetch(`${httpBase}/api/v1/content/search?q=${encodeURIComponent(contentKey)}`, { mode: 'cors' }),
            5000, 'content search'
          );
          if (r.ok) {
            const data = await r.json();
            const items = Array.isArray(data) ? data : (data.results || data.content || []);
            items.forEach(item => {
              if (item.provider && !providers.some(p => p.peerId === item.provider.peerId)) {
                providers.push({ peerId: item.provider.peerId, meta: item.provider.meta || {}, gateway: url, item });
              }
            });
          }
        } catch (_) {}
      }
      return providers;
    }

    /** Asks every provider what it has; returns the ones offering the title. */
    async find(contentKey) {
      const matches = await Promise.all((await this.providers(contentKey)).map(async provider => {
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

    /** Broadcasts a user/peer report over open WebRTC peer channels and connected volunteer gateways. */
    async sendReport(reportObj) {
      const via = [];
      let delivered = 0;
      const tasks = [];

      for (const [peerId, session] of this.peers) {
        if (!session || !session.channel || session.channel.readyState !== 'open') continue;
        tasks.push(
          session.report(reportObj, 4000)
            .then(ack => { if (ack && ack.ok) { delivered++; via.push(`webrtc:${peerId}`); } })
            .catch(() => {})
        );
      }

      for (const [url, gateway] of this.gateways) {
        if (!gateway.ws || gateway.ws.readyState !== WebSocket.OPEN) continue;
        tasks.push(
          withTimeout(new Promise(resolve => {
            if (!gateway.waiting.has('report-ack')) gateway.waiting.set('report-ack', []);
            gateway.waiting.get('report-ack').push(resolve);
            gateway.ws.send(JSON.stringify({ type: 'report', report: reportObj }));
          }), 4000, `report on ${url}`)
            .then(ack => { if (ack && ack.ok) { delivered++; via.push(`gateway:${url}`); } })
            .catch(() => {})
        );
      }

      await Promise.allSettled(tasks);
      return { delivered, via };
    }

    /** Pulls signed decentralized moderation records from open WebRTC peers and volunteer gateways. */
    async syncModeration(since = 0) {
      const byId = new Map();
      const tasks = [];

      for (const session of this.peers.values()) {
        if (!session || !session.channel || session.channel.readyState !== 'open') continue;
        tasks.push(
          session.moderation(since, 4000)
            .then(records => {
              if (Array.isArray(records)) records.forEach(r => { if (r && r.id) byId.set(r.id, r); });
            })
            .catch(() => {})
        );
      }

      for (const [url, gateway] of this.gateways) {
        if (!gateway.ws || gateway.ws.readyState !== WebSocket.OPEN) continue;
        tasks.push(
          withTimeout(new Promise(resolve => {
            if (!gateway.waiting.has('mod-records')) gateway.waiting.set('mod-records', []);
            gateway.waiting.get('mod-records').push(resolve);
            gateway.ws.send(JSON.stringify({ type: 'list-mod', since }));
          }), 4000, `list-mod on ${url}`)
            .then(msg => {
              if (msg && Array.isArray(msg.records)) msg.records.forEach(r => { if (r && r.id) byId.set(r.id, r); });
            })
            .catch(() => {})
        );
      }

      await Promise.allSettled(tasks);
      return [...byId.values()];
    }

    /** Live decentralized network statistics without requiring any central gateway server. */
    getNetworkStats() {
      const nodes = [...this.nodes.values()];
      const stunNodes = nodes.filter(n => n.kind === 'stun').length;
      const turnNodes = nodes.filter(n => n.kind === 'turn').length;
      const gatewayNodes = nodes.filter(n => n.kind === 'gateway').length;
      const openPeers = [...this.peers.values()].filter(s => s && s.channel && s.channel.readyState === 'open').length;
      return {
        connected: this.trackers.length > 0 || this.gateways.size > 0 || !!this.libp2p,
        trackers: this.trackers.length,
        gateways: this.gateways.size,
        libp2p: !!this.libp2p,
        peers: openPeers,
        nodes: nodes.length,
        stunNodes,
        turnNodes,
        gatewayNodes,
        discoveredNodes: nodes
      };
    }

    close() {
      if (this.libp2p) this.libp2p.then(route => route.stop()).catch(() => {});
      this.libp2p = null;
      for (const session of this.peers.values()) session.close();
      this.peers.clear();
      for (const ws of this.trackers.splice(0)) ws.close();
      for (const gateway of this.gateways.values()) gateway.close();
      this.gateways.clear();
      this.nodes.clear();
    }
  }

  DBlockbusterHub.PUBLIC_ICE = PUBLIC_ICE;
  root.DBlockbusterHub = DBlockbusterHub;
})(typeof window !== 'undefined' ? window : globalThis);
