const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { ContentServer } = require('../lib/content-server');

describe('ranged streaming', () => {
  const file = path.join(os.tmpdir(), `range-${process.pid}-${Date.now()}.mp4`);
  const data = crypto.randomBytes(200000);

  const read = (server, range) => new Promise(resolve => {
    const parts = [];
    const offsets = [];
    server.once('stream-complete', () => resolve({ body: Buffer.concat(parts), offsets }));
    server.startStream(`s${Math.random()}`, 'movie:1', (chunk, meta) => {
      parts.push(Buffer.from(chunk));
      offsets.push(meta.offset);
    }, range);
  });

  it('sends only the part asked for, with offsets into the whole file', async () => {
    fs.writeFileSync(file, data);
    const server = new ContentServer({ chunkSize: 64 * 1024 });
    server.contentIndex.set('movie:1', { path: file, size: data.length, format: 'mp4' });
    try {
      const middle = await read(server, { offset: 1000, length: 100000 });
      assert.ok(middle.body.equals(data.subarray(1000, 101000)));
      assert.deepStrictEqual(middle.offsets, [1000, 1000 + 64 * 1024]);

      const tail = await read(server, { offset: 199000, length: 5000 });
      assert.ok(tail.body.equals(data.subarray(199000)), 'a length past the end stops at the end');

      const whole = await read(server);
      assert.ok(whole.body.equals(data), 'no range still sends the whole file');
    } finally {
      fs.rmSync(file, { force: true });
    }
  });
});
