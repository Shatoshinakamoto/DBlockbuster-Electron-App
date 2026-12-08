// A local stand-in for a public WebTorrent tracker: relays offers and answers.
const { WebSocketServer } = require('ws');

function startTracker() {
  return new Promise(resolve => {
    const swarms = new Map();
    const peers = new Map();
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    wss.on('connection', ws => ws.on('message', raw => {
      const m = JSON.parse(raw);
      peers.set(m.peer_id, ws);
      if (m.answer) {
        const to = peers.get(m.to_peer_id);
        if (to) to.send(JSON.stringify({ action: 'announce', info_hash: m.info_hash, peer_id: m.peer_id, offer_id: m.offer_id, answer: m.answer }));
        return;
      }
      if (!swarms.has(m.info_hash)) swarms.set(m.info_hash, new Set());
      const swarm = swarms.get(m.info_hash);
      if (m.offers) {
        const others = [...swarm].filter(id => id !== m.peer_id && peers.get(id).readyState === 1);
        m.offers.slice(0, others.length).forEach((o, i) => {
          peers.get(others[i]).send(JSON.stringify({ action: 'announce', info_hash: m.info_hash, peer_id: m.peer_id, offer_id: o.offer_id, offer: o.offer }));
        });
      } else {
        swarm.add(m.peer_id);
      }
    }));
    wss.on('listening', () => resolve({
      url: `ws://127.0.0.1:${wss.address().port}`,
      stop: () => { for (const c of wss.clients) c.terminate(); wss.close(); }
    }));
  });
}

module.exports = { startTracker };
