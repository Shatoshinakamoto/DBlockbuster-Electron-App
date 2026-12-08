const { describe, it } = require('node:test');
const assert = require('node:assert');
const dgram = require('node:dgram');
const http = require('node:http');
const { PortMapper } = require('../lib/port-mapper');

/** A stand-in router: answers the UPnP search and keeps a table of open ports. */
async function fakeRouter({ externalAddress = '203.0.113.7' } = {}) {
  const open = new Map();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      if (req.url === '/desc.xml') {
        return res.end('<root><device><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType>' +
          '<controlURL>/ctl</controlURL></service></device></root>');
      }
      const action = /#(\w+)"/.exec(req.headers.soapaction)[1];
      const field = name => (new RegExp(`<${name}>([^<]*)<`).exec(body) || [])[1];
      const key = `${field('NewProtocol')} ${field('NewExternalPort')}`;
      if (action === 'AddPortMapping') open.set(key, field('NewInternalClient'));
      if (action === 'DeletePortMapping') open.delete(key);
      res.end(`<NewExternalIPAddress>${externalAddress}</NewExternalIPAddress>`);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const search = dgram.createSocket('udp4');
  search.on('message', (_, from) => {
    search.send(`HTTP/1.1 200 OK\r\nLOCATION: http://127.0.0.1:${server.address().port}/desc.xml\r\n\r\n`, from.port, from.address);
  });
  await new Promise(r => search.bind(0, '127.0.0.1', r));
  return {
    open,
    options: { searchAddress: '127.0.0.1', searchPort: search.address().port, timeout: 500 },
    stop() { server.close(); search.close(); }
  };
}

describe('automatic port opening', () => {
  it('opens the wanted ports, closes the rest, and closes all on stop', async () => {
    const router = await fakeRouter();
    const mapper = new PortMapper(router.options);
    try {
      await mapper.set([{ protocol: 'UDP', port: 3478 }, { protocol: 'TCP', port: 8787 }]);
      assert.deepStrictEqual([...router.open.keys()].sort(), ['TCP 8787', 'UDP 3478']);
      assert.strictEqual(router.open.get('UDP 3478'), '127.0.0.1');

      await mapper.set([{ protocol: 'UDP', port: 3478 }]);
      assert.deepStrictEqual([...router.open.keys()], ['UDP 3478']);

      await mapper.stop();
      assert.strictEqual(router.open.size, 0);
    } finally {
      await mapper.stop();
      router.stop();
    }
  });

  it('says when the router itself is behind another NAT', async () => {
    const router = await fakeRouter({ externalAddress: '100.72.1.2' });
    try {
      assert.strictEqual((await new PortMapper(router.options).externalAddress()).public, false);
    } finally {
      router.stop();
    }
  });

  it('reports when no router answers', async () => {
    const mapper = new PortMapper({ searchAddress: '127.0.0.1', searchPort: 9, timeout: 200 });
    await assert.rejects(mapper.discover(), /No router with UPnP/);
  });
});
