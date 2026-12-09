const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { FileIntegrityScanner, KNOWN_VIDEO_EXTENSIONS, CONTAINER_SIGNATURES, MIN_FILE_SIZE } = require('../lib/file-integrity');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dbb-integrity-'));
}

function makeDb(dir) {
  let Database;
  try {
    Database = require(path.join(path.dirname(process.execPath), 'resources', 'app.asar', 'node_modules', 'better-sqlite3'));
  } catch (_) {
    Database = require('better-sqlite3');
  }
  const dbPath = path.join(dir, 'test.sqlite3');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS Movies (Id INTEGER, FileType TEXT, FilePath TEXT, FileIndex INTEGER, Quality TEXT DEFAULT 'HD');
    CREATE TABLE IF NOT EXISTS TVShows (Id INTEGER, Season INTEGER, Episode INTEGER, FileType TEXT, FilePath TEXT, FileIndex INTEGER, Quality TEXT DEFAULT 'HD');
    CREATE TABLE IF NOT EXISTS Providable (Id INTEGER, Type TEXT, Name TEXT, Info TEXT, Date TEXT, BackgroundImageUrl TEXT, Season INTEGER, Episode INTEGER, AmountOfFiles INTEGER, Quality TEXT DEFAULT 'HD');
  `);
  return db;
}

function insertMovie(db, id, filePath, fileIndex, quality) {
  db.prepare(`INSERT INTO Movies VALUES (?, 'mp4', ?, ?, ?)`).run(id, filePath, fileIndex || 1, quality || 'HD');
}

function insertTV(db, id, season, episode, ext, filePath, fileIndex, quality) {
  db.prepare(`INSERT INTO TVShows VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, season, episode, ext, filePath, fileIndex || 1, quality || 'HD');
}

function insertProvidableMovie(db, id, name) {
  db.prepare(`INSERT INTO Providable VALUES (?, 'movie', ?, '', '', '', NULL, NULL, 1, 'HD')`).run(id, name || 'Test');
}

function insertProvidableTV(db, id, name, season, episode) {
  db.prepare(`INSERT INTO Providable VALUES (?, 'tv', ?, '', '', '', ?, ?, 1, 'HD')`).run(id, name || 'Show', season, episode);
}

function writeFakeVideo(dir, name, ext) {
  const filePath = path.join(dir, `${name}.${ext}`);
  const buf = Buffer.alloc(2048, 0);
  const sigs = CONTAINER_SIGNATURES[ext];
  if (sigs) {
    if (ext === 'mp4' || ext === 'mov' || ext === 'm4v' || ext === '3gp') {
      buf.writeUInt32BE(32, 0);
      sigs[0].copy(buf, 4);
    } else if (ext === 'avi') {
      sigs[0].copy(buf, 0);
      buf.writeUInt32LE(2048, 4);
      sigs[1].copy(buf, 8);
    } else {
      sigs[0].copy(buf, 0);
    }
  }
  fs.writeFileSync(filePath, buf);
  return filePath;
}

describe('FileIntegrityScanner', () => {
  let dir, db;

  beforeEach(() => {
    dir = tmpDir();
    db = makeDb(dir);
  });

  afterEach(() => {
    try { db.close(); } catch (_) {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('detects missing files', async () => {
    insertMovie(db, 1, '/nonexistent/movie.mp4');
    insertProvidableMovie(db, 1);

    const scanner = new FileIntegrityScanner({ db });
    const result = await scanner.scanSingleFile('/nonexistent/movie.mp4', 'mp4');
    assert.equal(result.valid, false);
    assert.ok(result.reasons.includes('file_missing'));
  });

  it('detects files too small', async () => {
    const fp = path.join(dir, 'tiny.mp4');
    fs.writeFileSync(fp, Buffer.alloc(100));

    const result = await new FileIntegrityScanner({ db }).scanSingleFile(fp, 'mp4');
    assert.equal(result.valid, false);
    assert.ok(result.reasons.includes('too_small'));
  });

  it('detects unknown extensions', async () => {
    const fp = path.join(dir, 'file.xyz');
    fs.writeFileSync(fp, Buffer.alloc(2048));

    const result = await new FileIntegrityScanner({ db }).scanSingleFile(fp, 'xyz');
    assert.equal(result.valid, false);
    assert.ok(result.reasons.includes('unknown_extension'));
  });

  it('detects HTML error pages disguised as video', async () => {
    const fp = path.join(dir, 'fake.mp4');
    const html = '<!DOCTYPE html><html><body>404 Not Found</body></html>';
    const padded = html + '\0'.repeat(2048 - html.length);
    fs.writeFileSync(fp, padded);

    const result = await new FileIntegrityScanner({ db }).scanSingleFile(fp, 'mp4');
    assert.equal(result.valid, false);
    assert.ok(result.reasons.includes('html_error_page'));
  });

  it('detects bad container header for mp4', async () => {
    const fp = path.join(dir, 'bad.mp4');
    fs.writeFileSync(fp, Buffer.alloc(2048, 0xFF));

    const result = await new FileIntegrityScanner({ db }).scanSingleFile(fp, 'mp4');
    assert.equal(result.valid, false);
    assert.ok(result.reasons.includes('bad_container_header'));
  });

  it('accepts valid mp4 header', async () => {
    const fp = writeFakeVideo(dir, 'good', 'mp4');
    const result = await new FileIntegrityScanner({ db }).scanSingleFile(fp, 'mp4');
    assert.equal(result.valid, true);
  });

  it('accepts valid mkv header', async () => {
    const fp = writeFakeVideo(dir, 'good', 'mkv');
    const result = await new FileIntegrityScanner({ db }).scanSingleFile(fp, 'mkv');
    assert.equal(result.valid, true);
  });

  it('accepts valid avi header', async () => {
    const fp = writeFakeVideo(dir, 'good', 'avi');
    const result = await new FileIntegrityScanner({ db }).scanSingleFile(fp, 'avi');
    assert.equal(result.valid, true);
  });

  it('removes malformed movies from database on scan', async () => {
    const goodPath = writeFakeVideo(dir, 'good', 'mp4');
    const badPath = path.join(dir, 'bad.mp4');
    fs.writeFileSync(badPath, Buffer.alloc(2048, 0xFF));

    insertMovie(db, 1, goodPath);
    insertMovie(db, 2, badPath);
    insertProvidableMovie(db, 1, 'Good');
    insertProvidableMovie(db, 2, 'Bad');

    const removed = [];
    const scanner = new FileIntegrityScanner({
      db,
      onRemoved: (info) => removed.push(info)
    });
    await scanner._runScan();

    assert.equal(removed.length, 1);
    assert.equal(removed[0].tmdbId, 2);
    assert.ok(removed[0].reasons.includes('bad_container_header'));

    const movies = db.prepare('SELECT * FROM Movies').all();
    assert.equal(movies.length, 1);
    assert.equal(movies[0].Id, 1);

    const providable = db.prepare('SELECT * FROM Providable').all();
    assert.equal(providable.length, 1);
  });

  it('removes malformed TV shows from database', async () => {
    const badPath = path.join(dir, 'bad.mkv');
    fs.writeFileSync(badPath, Buffer.alloc(2048, 0x00));

    insertTV(db, 100, 1, 1, 'mkv', badPath);
    insertProvidableTV(db, 100, 'Show', 1, 1);

    const scanner = new FileIntegrityScanner({ db });
    await scanner._runScan();

    assert.equal(db.prepare('SELECT * FROM TVShows').all().length, 0);
    assert.equal(db.prepare('SELECT * FROM Providable WHERE Id=100').all().length, 0);
  });

  it('keeps valid files untouched', async () => {
    const fp = writeFakeVideo(dir, 'valid', 'mp4');
    insertMovie(db, 1, fp);
    insertProvidableMovie(db, 1, 'Valid');

    const scanner = new FileIntegrityScanner({ db });
    await scanner._runScan();

    assert.equal(db.prepare('SELECT * FROM Movies').all().length, 1);
    assert.equal(scanner.stats().removed, 0);
  });

  it('reports stats correctly', async () => {
    const fp1 = writeFakeVideo(dir, 'good', 'mp4');
    const fp2 = path.join(dir, 'bad.mp4');
    const html = '<!doctype html><html>Not Found</html>';
    fs.writeFileSync(fp2, html + '\0'.repeat(2048 - html.length));

    insertMovie(db, 1, fp1);
    insertMovie(db, 2, fp2);

    const scanner = new FileIntegrityScanner({ db });
    await scanner._runScan();
    const stats = scanner.stats();

    assert.equal(stats.scanned, 2);
    assert.equal(stats.removed, 1);
    assert.ok(stats.lastRun);
  });

  it('logs to audit logger when available', async () => {
    const logged = [];
    const mockAudit = { log: (action, details) => logged.push({ action, details }) };

    insertMovie(db, 1, '/missing.mp4');
    insertProvidableMovie(db, 1, 'X');

    const scanner = new FileIntegrityScanner({ db, auditLog: mockAudit });
    await scanner._runScan();

    assert.equal(logged.length, 1);
    assert.equal(logged[0].action, 'malformed_file_removed');
  });

  it('start and stop timer', () => {
    const scanner = new FileIntegrityScanner({ db, scanIntervalMs: 60000 });
    scanner.start();
    assert.notEqual(scanner._timer, null);
    scanner.stop();
    assert.equal(scanner._timer, null);
  });

  it('KNOWN_VIDEO_EXTENSIONS includes common formats', () => {
    for (const ext of ['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'ts']) {
      assert.ok(KNOWN_VIDEO_EXTENSIONS.has(ext));
    }
  });

  it('handles missing file on scan without crashing', async () => {
    insertMovie(db, 1, '/does/not/exist.mp4');
    insertProvidableMovie(db, 1, 'Gone');

    const scanner = new FileIntegrityScanner({ db });
    await scanner._runScan();

    assert.equal(scanner.stats().removed, 1);
    assert.equal(db.prepare('SELECT * FROM Movies').all().length, 0);
  });
});
