/**
 * Asks the home router to open ports, using UPnP (Internet Gateway Device), so
 * nobody has to set up port forwarding by hand. Only used when the user turns
 * it on. Mappings carry a lease, are renewed while running and removed on stop.
 */
const dgram = require('node:dgram');
const http = require('node:http');
const { EventEmitter } = require('node:events');

const SEARCH_TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:2'
];
const PRIVATE_V4 = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const CARRIER_NAT = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const escapeXml = value => String(value).replace(/[<>&'"]/g, c => `&#${c.charCodeAt(0)};`);
const tag = (xml, name) => (new RegExp(`<(?:\\w+:)?${name}>([^<]*)</`).exec(xml) || [])[1];

function request(url, { method = 'GET', headers = {}, body, timeout = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers, timeout }, res => {
      const { localAddress } = res.socket; // gone by the time the reply ends
      let text = '';
      res.on('data', chunk => {
        text += chunk;
        if (text.length > 512 * 1024) req.destroy(new Error('Router reply too large'));
      });
      res.on('end', () => resolve({ status: res.statusCode, text, localAddress }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Router did not answer')));
    req.on('error', reject);
    req.end(body);
  });
}

class PortMapper extends EventEmitter {
  constructor(options = {}) {
    super();
    this.lease = options.lease || 3600;
    this.timeout = options.timeout || 4000;
    this.searchAddress = options.searchAddress || '239.255.255.250';
    this.searchPort = options.searchPort || 1900;
    this.router = null;
    this.active = new Map(); // "UDP 3478" -> { protocol, port }
    this.queue = Promise.resolve();
  }

  /** Finds the router. Only addresses on the local network are accepted. */
  async discover() {
    if (this.router) return this.router;
    const locations = await this._search();
    for (const location of locations) {
      try {
        const description = await request(location, { timeout: this.timeout });
        for (const block of description.text.split('<service>').slice(1)) {
          const type = tag(block, 'serviceType') || '';
          const control = tag(block, 'controlURL');
          if (!/:service:WAN(IP|PPP)Connection:\d$/.test(type) || !control) continue;
          const controlUrl = new URL(control, location);
          if (controlUrl.host !== new URL(location).host) continue;
          this.router = { type, controlUrl: controlUrl.href, localAddress: description.localAddress };
          return this.router;
        }
      } catch (_) { /* try the next device that answered */ }
    }
    throw new Error('No router with UPnP was found (it may be switched off in the router)');
  }

  _search() {
    return new Promise(resolve => {
      const socket = dgram.createSocket('udp4');
      const found = new Set();
      const finish = () => {
        clearTimeout(timer);
        socket.close();
        resolve([...found]);
      };
      const timer = setTimeout(finish, this.timeout);
      socket.on('error', finish);
      socket.on('message', (message, from) => {
        const location = (/^location:\s*(\S+)/im.exec(message.toString()) || [])[1];
        try {
          const url = new URL(location);
          // A reply may only point back at the local device that sent it.
          if (url.protocol === 'http:' && url.hostname === from.address && PRIVATE_V4.test(from.address)) found.add(url.href);
        } catch (_) { /* not a usable reply */ }
      });
      socket.bind(0, () => {
        for (const target of SEARCH_TARGETS) {
          const search = `M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${target}\r\n\r\n`;
          socket.send(search, this.searchPort, this.searchAddress, () => {});
        }
      });
    });
  }

  async _call(action, args = {}) {
    const router = await this.discover();
    const fields = Object.entries(args).map(([k, v]) => `<${k}>${escapeXml(v)}</${k}>`).join('');
    const body = '<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
      's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>' +
      `<u:${action} xmlns:u="${router.type}">${fields}</u:${action}></s:Body></s:Envelope>`;
    const reply = await request(router.controlUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset="utf-8"',
        'Content-Length': Buffer.byteLength(body),
        SOAPAction: `"${router.type}#${action}"`
      },
      body,
      timeout: this.timeout
    });
    if (reply.status !== 200) {
      throw new Error(`Router refused ${action}: ${tag(reply.text, 'errorDescription') || reply.status}`);
    }
    return reply.text;
  }

  /** The router's address on the internet side, and whether that is truly public. */
  async externalAddress() {
    const address = tag(await this._call('GetExternalIPAddress'), 'NewExternalIPAddress') || '';
    return { address, public: !!address && !PRIVATE_V4.test(address) && !CARRIER_NAT.test(address) };
  }

  /** Makes the open ports match the list of { protocol: 'UDP'|'TCP', port }. */
  set(wanted) {
    this.queue = this.queue.then(() => this._reconcile(wanted)).catch(err => this.emit('mapping-error', err.message));
    return this.queue;
  }

  async _reconcile(wanted) {
    clearInterval(this.renewal);
    const next = new Map(wanted.map(m => [`${m.protocol} ${m.port}`, m]));
    for (const [key, mapping] of this.active) {
      if (next.has(key)) continue;
      await this._remove(mapping);
      this.active.delete(key);
    }
    for (const [key, mapping] of next) {
      try {
        await this._add(mapping);
        this.active.set(key, mapping);
        this.emit('mapped', mapping);
      } catch (err) {
        this.emit('mapping-error', `${key}: ${err.message}`);
      }
    }
    if (this.active.size) {
      this.renewal = setInterval(() => this.set([...this.active.values()]), this.lease * 500);
      if (this.renewal.unref) this.renewal.unref();
    }
  }

  async _add({ protocol, port }) {
    const router = await this.discover();
    await this._call('AddPortMapping', {
      NewRemoteHost: '',
      NewExternalPort: port,
      NewProtocol: protocol,
      NewInternalPort: port,
      NewInternalClient: router.localAddress,
      NewEnabled: 1,
      NewPortMappingDescription: 'DBlockbuster',
      NewLeaseDuration: this.lease
    });
  }

  async _remove({ protocol, port }) {
    try {
      await this._call('DeletePortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: protocol });
    } catch (err) {
      this.emit('mapping-error', err.message); // the lease expires on its own
    }
  }

  getStatus() {
    return [...this.active.keys()];
  }

  /** Closes every port this opened. */
  stop() {
    return this.set([]);
  }
}

module.exports = { PortMapper };
