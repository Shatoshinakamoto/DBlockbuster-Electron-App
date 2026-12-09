'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');
const Database = require('better-sqlite3');

const { ContentAnnouncer } = require(path.join(__dirname, '..', 'lib', 'content-announcer.js'));

function createTestDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE Movies (Id TEXT, FilePath TEXT, FileIndex INTEGER, Quality TEXT, FileType TEXT);
    CREATE TABLE TVShows (Id TEXT, Season INTEGER, Episode INTEGER, FilePath TEXT, FileIndex INTEGER, Quality TEXT, FileType TEXT);
    CREATE TABLE Providable (Id TEXT, Type TEXT, Name TEXT, Date TEXT, Season INTEGER, Episode INTEGER, AmountOfFiles INTEGER, Quality TEXT);
  `);
  return db;
}

function insertMovie(db, id, fp, quality) {
  db.prepare('INSERT INTO Movies (Id, FilePath, FileIndex, Quality, FileType) VALUES (?, ?, 0, ?, ?)').run(id, fp, quality, 'mp4');
  db.prepare("INSERT OR IGNORE INTO Providable (Id, Type, Name, Quality) VALUES (?, 'movie', ?, ?)").run(id, 'Test Movie ' + id, quality);
}

function insertTV(db, id, season, episode, fp, quality) {
  db.prepare('INSERT INTO TVShows (Id, Season, Episode, FilePath, FileIndex, Quality, FileType) VALUES (?, ?, ?, ?, 0, ?, ?)').run(id, season, episode, fp, quality, 'mp4');
  db.prepare("INSERT OR IGNORE INTO Providable (Id, Type, Name, Season, Episode, Quality) VALUES (?, 'tv', ?, ?, ?, ?)").run(id, 'Test Show ' + id, season, episode, quality);
}

function createMockWs(messages) {
  return {
    readyState: 1,
    send(data) { messages.push(JSON.parse(data)); }
  };
}

describe('ContentAnnouncer', () => {
  let db;
  let tmpDir;

  beforeEach(() => {
    db = createTestDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-test-'));
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('builds an empty manifest', () => {
    const ca = new ContentAnnouncer({ db });
    const manifest = ca.buildManifest();
    assert.equal(manifest.entries.length, 0);
    assert.ok(manifest.builtAt > 0);
  });

  it('builds manifest with movies and shows', () => {
    const fp1 = path.join(tmpDir, 'movie.mp4');
    const fp2 = path.join(tmpDir, 'show.mp4');
    fs.writeFileSync(fp1, Buffer.alloc(5000));
    fs.writeFileSync(fp2, Buffer.alloc(3000));
    insertMovie(db, '100', fp1, '1080p');
    insertTV(db, '200', 1, 1, fp2, '720p');

    const ca = new ContentAnnouncer({ db });
    const manifest = ca.buildManifest();
    assert.equal(manifest.entries.length, 2);

    const movie = manifest.entries.find(e => e.type === 'movie');
    assert.equal(movie.tmdbId, '100');
    assert.equal(movie.quality, '1080p');
    assert.equal(movie.size, 5000);

    const tv = manifest.entries.find(e => e.type === 'tv');
    assert.equal(tv.tmdbId, '200');
    assert.equal(tv.season, 1);
    assert.equal(tv.episode, 1);
  });

  it('announces manifest to gateway', () => {
    const fp = path.join(tmpDir, 'movie.mp4');
    fs.writeFileSync(fp, Buffer.alloc(2000));
    insertMovie(db, '300', fp, '4K');

    const messages = [];
    const ws = createMockWs(messages);
    const ca = new ContentAnnouncer({ db });
    const result = ca.announceToGateway(ws);

    assert.ok(result);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].messageType, 'content:announce');
    assert.equal(messages[0].manifest.length, 1);
    assert.equal(messages[0].total, 1);
    assert.equal(ca.stats().announced, 1);
  });

  it('returns false when ws is null or closed', () => {
    const ca = new ContentAnnouncer({ db });
    assert.equal(ca.announceToGateway(null), false);
    assert.equal(ca.announceToGateway({ readyState: 3 }), false);
  });

  it('sends incremental update on file removed', () => {
    const messages = [];
    const ws = createMockWs(messages);
    const ca = new ContentAnnouncer({ db });
    ca.setGateway(ws);
    messages.length = 0;

    ca.onFileRemoved({ type: 'movie', tmdbId: '500' });
    const update = messages.find(m => m.messageType === 'content:update');
    assert.ok(update);
    assert.equal(update.action, 'removed');
    assert.equal(update.entry.tmdbId, '500');
    assert.equal(ca.stats().updates, 1);
  });

  it('sends incremental update on file added', () => {
    const messages = [];
    const ws = createMockWs(messages);
    const ca = new ContentAnnouncer({ db });
    ca.setGateway(ws);
    messages.length = 0;

    ca.onFileAdded({ type: 'tv', tmdbId: '600', season: 2, episode: 3, quality: '1080p' });
    const update = messages.find(m => m.messageType === 'content:update');
    assert.ok(update);
    assert.equal(update.action, 'added');
    assert.equal(update.entry.season, 2);
    assert.equal(update.entry.episode, 3);
  });

  it('setGateway announces immediately', () => {
    insertMovie(db, '700', '/nonexistent.mp4', '720p');
    const messages = [];
    const ws = createMockWs(messages);
    const ca = new ContentAnnouncer({ db });
    ca.setGateway(ws);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].messageType, 'content:announce');
  });

  it('getManifest caches and rebuilds after removal', () => {
    insertMovie(db, '800', '/nonexistent.mp4', '720p');
    const ca = new ContentAnnouncer({ db });
    const m1 = ca.getManifest();
    const m2 = ca.getManifest();
    assert.strictEqual(m1, m2);

    ca.onFileRemoved({ type: 'movie', tmdbId: '800' });
    const m3 = ca.getManifest();
    assert.notStrictEqual(m1, m3);
  });

  it('tracks error count on send failure', () => {
    const ca = new ContentAnnouncer({ db });
    const badWs = { readyState: 1, send() { throw new Error('fail'); } };
    const result = ca.announceToGateway(badWs);
    assert.equal(result, false);
    assert.equal(ca.stats().errors, 1);
  });

  it('scheduleAnnounce and stopSchedule', async () => {
    const messages = [];
    const ws = createMockWs(messages);
    const ca = new ContentAnnouncer({ db, announceIntervalMs: 50 });
    ca.setGateway(ws);
    messages.length = 0;

    ca.scheduleAnnounce(50);
    await new Promise(r => setTimeout(r, 120));
    ca.stopSchedule();
    assert.ok(messages.length >= 1);
  });

  it('stop clears everything', () => {
    const ca = new ContentAnnouncer({ db });
    const messages = [];
    ca.setGateway(createMockWs(messages));
    ca.scheduleAnnounce(100);
    ca.stop();
    assert.equal(ca._ws, null);
    assert.equal(ca._timer, null);
  });

  it('emits announced event', () => {
    insertMovie(db, '900', '/nonexistent.mp4', '720p');
    const messages = [];
    const ws = createMockWs(messages);
    const ca = new ContentAnnouncer({ db });
    let emitted = null;
    ca.on('announced', (data) => { emitted = data; });
    ca.announceToGateway(ws);
    assert.ok(emitted);
    assert.equal(emitted.total, 1);
  });
});
