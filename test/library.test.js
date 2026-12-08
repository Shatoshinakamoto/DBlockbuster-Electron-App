const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { libraryEntries } = require('../lib/library.js');
const { ContentServer } = require('../lib/content-server.js');

const fakeDb = (movies, shows = []) => ({
  prepare: sql => ({ all: () => (sql.includes('FROM Movies') ? movies : shows) })
});

describe('files added in the app', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbb-lib-'));
  const file = (name, size) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, Buffer.alloc(size, 1));
    return p;
  };
  const movies = [
    { Id: 603, FilePath: file('low.mp4', 10), FileIndex: 1, Quality: 'SD' },
    { Id: 603, FilePath: `"${file('The Matrix.mkv', 20)}"`, FileIndex: 1, Quality: 'HD' },
    { Id: 7, FilePath: path.join(dir, 'gone.mp4'), FileIndex: 1, Quality: 'HD' }
  ];
  const shows = [{ Id: 1399, Season: 1, Episode: 2, FilePath: file('got.mp4', 30), FileIndex: 1, Quality: 'HD' }];
  const cs = new ContentServer({
    contentDir: path.join(dir, 'content'),
    library: () => libraryEntries(fakeDb(movies, shows))
  });

  it('lists each existing file without exposing its path', () => {
    const list = cs.getContentList();
    assert.deepStrictEqual(list.map(c => c.key).sort(), ['movie:603:HD:1', 'movie:603:SD:1', 'tv:1399:1:2:HD:1']);
    assert.ok(list.every(c => !('path' in c)));
  });

  it('resolves a short key to the best quality', () => {
    assert.strictEqual(cs.getContent('movie:603').size, 20);
    assert.strictEqual(cs.getContent('movie:603:SD:1').size, 10);
    assert.strictEqual(cs.getContent('tv:1399:1:2').size, 30);
    assert.strictEqual(cs.hasContent('movie:7'), false);
  });

  it('sees files added after it was created', () => {
    movies.push({ Id: 11, FilePath: file('new.mp4', 5), FileIndex: 1, Quality: 'HD' });
    assert.strictEqual(cs.hasContent('movie:11'), true);
  });
});
