/**
 * Finds this machine's public address, and checks that a node learned from the
 * network really answers before it is used or passed on. Nodes that sit behind
 * a closed router fail the check and are ignored.
 */
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const net = require('node:net');
const dns = require('node:dns').promises;
const WebSocket = require('ws');
const { parseMessage, buildMessage, readXorAddress, isPrivateAddress, METHOD, CLASS, ATTR } = require('./turn-server');

function stunBinding(address, port, timeout = 3000) {
  return new Promise(resolve => {
    const socket = dgram.createSocket('udp4');
    const txId = crypto.randomBytes(12);
    const done = result => { clearTimeout(timer); try { socket.close(); } catch (_) { /* closed */ } resolve(result); };
    const timer = setTimeout(() => done(null), timeout);
    socket.on('error', () => done(null));
    socket.on('message', raw => {
      const msg = parseMessage(raw);
      if (!msg || !msg.txId.equals(txId) || msg.cls !== CLASS.SUCCESS) return;
      done(readXorAddress(msg.attrs.get(ATTR.XOR_MAPPED_ADDRESS)) || {});
    });
    socket.send(buildMessage(METHOD.BINDING, CLASS.REQUEST, txId, []), port, address, err => { if (err) done(null); });
  });
}

function splitUrl(url) {
  const match = /^(?:stuns?|turns?):([^:?]+)(?::(\d+))?/.exec(url);
  return match ? { host: match[1], port: Number(match[2] || 3478) } : null;
}

async function detectPublicAddress(stunServers) {
  for (const url of stunServers.slice(0, 4)) {
    const target = splitUrl(url);
    if (!target) continue;
    const mapped = await stunBinding(target.host, target.port);
    if (mapped && mapped.address && !isPrivateAddress(mapped.address)) return mapped.address;
  }
  return '';
}

async function resolvesPublic(host) {
  if (net.isIP(host)) return !isPrivateAddress(host);
  try {
    return !isPrivateAddress((await dns.lookup(host, { family: 4 })).address);
  } catch (_) {
    return false;
  }
}

async function verifyNode(node, { allowPrivate = false, timeout = 4000 } = {}) {
  // Gateways and WebTorrent-style trackers are WebSocket endpoints; verify by handshake.
  if (node.kind === 'gateway' || node.kind === 'tracker') {
    let host;
    try { host = new URL(node.url).hostname; } catch (_) { return false; }
    if (!allowPrivate && !(await resolvesPublic(host))) return false;
    return new Promise(resolve => {
      const ws = new WebSocket(node.url, { handshakeTimeout: timeout });
      ws.on('open', () => { ws.terminate(); resolve(true); });
      ws.on('error', () => resolve(false));
    });
  }
  const target = splitUrl(node.url);
  if (!target) return false;
  if (!allowPrivate && !(await resolvesPublic(target.host))) return false;
  return !!(await stunBinding(target.host, target.port, timeout));
}

module.exports = { stunBinding, detectPublicAddress, verifyNode };
