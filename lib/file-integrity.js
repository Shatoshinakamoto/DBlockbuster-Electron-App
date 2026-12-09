const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const KNOWN_VIDEO_EXTENSIONS = new Set([
  'mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'ts', 'm4v', 'mpg', 'mpeg', '3gp', 'ogv'
]);

const CONTAINER_SIGNATURES = {
  mp4:  [Buffer.from([0x66, 0x74, 0x79, 0x70])],           // ftyp (at offset 4)
  mkv:  [Buffer.from([0x1A, 0x45, 0xDF, 0xA3])],           // EBML header
  webm: [Buffer.from([0x1A, 0x45, 0xDF, 0xA3])],           // same as MKV
  avi:  [Buffer.from('RIFF'), Buffer.from('AVI ')],
  mov:  [Buffer.from([0x66, 0x74, 0x79, 0x70])],           // ftyp
  flv:  [Buffer.from('FLV')],
  wmv:  [Buffer.from([0x30, 0x26, 0xB2, 0x75])],           // ASF header
  ts:   [Buffer.from([0x47])],                              // MPEG-TS sync byte
  mpg:  [Buffer.from([0x00, 0x00, 0x01, 0xBA])],           // MPEG-PS
  mpeg: [Buffer.from([0x00, 0x00, 0x01, 0xBA])],
  ogv:  [Buffer.from('OggS')],
};

const MIN_FILE_SIZE = 1024;
const MAX_HEADER_READ = 64;

class FileIntegrityScanner {
  constructor({ db, auditLog, onRemoved, scanIntervalMs = 30 * 60 * 1000 }) {
    this._db = db;
    this._auditLog = auditLog;
    this._onRemoved = onRemoved || (() => {});
    this._scanIntervalMs = scanIntervalMs;
    this._timer = null;
    this._scanning = false;
    this._lastScan = null;
    this._stats = { scanned: 0, removed: 0, lastRun: null, errors: [] };
  }

  start() {
    if (this._timer) return;
    this._runScan();
    this._timer = setInterval(() => this._runScan(), this._scanIntervalMs);
    if (this._timer.unref) this._timer.unref();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  stats() {
    return { ...this._stats };
  }

  async scanSingleFile(filePath, ext) {
    const result = { path: filePath, valid: true, reasons: [] };

    if (!fs.existsSync(filePath)) {
      result.valid = false;
      result.reasons.push('file_missing');
      return result;
    }

    let stat;
    try { stat = fs.statSync(filePath); } catch (e) {
      result.valid = false;
      result.reasons.push('stat_error');
      return result;
    }

    if (!stat.isFile()) {
      result.valid = false;
      result.reasons.push('not_a_file');
      return result;
    }

    if (stat.size < MIN_FILE_SIZE) {
      result.valid = false;
      result.reasons.push('too_small');
      return result;
    }

    const extension = (ext || path.extname(filePath).slice(1)).toLowerCase();
    if (!KNOWN_VIDEO_EXTENSIONS.has(extension)) {
      result.valid = false;
      result.reasons.push('unknown_extension');
      return result;
    }

    const headerCheck = this._checkContainerHeader(filePath, extension);
    if (!headerCheck.valid) {
      result.valid = false;
      result.reasons.push('bad_container_header');
    }

    if (stat.size > 0 && stat.size < 10 * 1024) {
      const content = fs.readFileSync(filePath, 'utf8').slice(0, 500).toLowerCase();
      if (content.includes('<html') || content.includes('<!doctype') || content.includes('404') ||
          content.includes('not found') || content.includes('access denied')) {
        result.valid = false;
        result.reasons.push('html_error_page');
      }
    }

    return result;
  }

  _checkContainerHeader(filePath, ext) {
    try {
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(MAX_HEADER_READ);
      const bytesRead = fs.readSync(fd, buf, 0, MAX_HEADER_READ, 0);
      fs.closeSync(fd);

      if (bytesRead < 4) return { valid: false };

      const sigs = CONTAINER_SIGNATURES[ext];
      if (!sigs) return { valid: true };

      if (ext === 'mp4' || ext === 'mov' || ext === 'm4v' || ext === '3gp') {
        const ftyp = buf.slice(4, 8);
        return { valid: sigs.some(s => ftyp.equals(s.slice(0, ftyp.length))) };
      }

      if (ext === 'avi') {
        const riff = buf.slice(0, 4);
        const avi = buf.slice(8, 12);
        return { valid: riff.equals(sigs[0]) && avi.equals(sigs[1]) };
      }

      return { valid: sigs.some(s => buf.slice(0, s.length).equals(s)) };
    } catch (_) {
      return { valid: false };
    }
  }

  async _runScan() {
    if (this._scanning) return;
    this._scanning = true;
    const errors = [];
    let scanned = 0;
    let removed = 0;

    try {
      const movies = this._db.prepare('SELECT Id, FilePath, FileIndex, Quality FROM Movies').all();
      const shows = this._db.prepare('SELECT Id, Season, Episode, FilePath, FileIndex, Quality FROM TVShows').all();

      for (const row of movies) {
        const filePath = String(row.FilePath || '').replace(/^"(.*)"$/, '$1');
        if (!filePath) continue;
        scanned++;
        const ext = path.extname(filePath).slice(1);
        const result = await this.scanSingleFile(filePath, ext);
        if (!result.valid) {
          this._removeMovie(row, result.reasons);
          removed++;
        }
        await this._yield();
      }

      for (const row of shows) {
        const filePath = String(row.FilePath || '').replace(/^"(.*)"$/, '$1');
        if (!filePath) continue;
        scanned++;
        const ext = path.extname(filePath).slice(1);
        const result = await this.scanSingleFile(filePath, ext);
        if (!result.valid) {
          this._removeTVShow(row, result.reasons);
          removed++;
        }
        await this._yield();
      }
    } catch (e) {
      errors.push(e.message);
    }

    this._stats = { scanned, removed, lastRun: new Date().toISOString(), errors };
    this._scanning = false;
    this._lastScan = Date.now();
  }

  _removeMovie(row, reasons) {
    try {
      const filePath = String(row.FilePath || '').replace(/^"(.*)"$/, '$1');
      this._db.prepare('DELETE FROM Movies WHERE Id = ? AND FilePath = ?').run(row.Id, row.FilePath);
      this._db.prepare('DELETE FROM Providable WHERE Id = ? AND Type = ?').run(row.Id, 'movie');
      this._log('malformed_file_removed', {
        type: 'movie', tmdbId: row.Id, path: filePath, reasons
      });
      this._onRemoved({ type: 'movie', tmdbId: row.Id, path: filePath, reasons });
    } catch (e) {
      this._stats.errors.push(`remove movie ${row.Id}: ${e.message}`);
    }
  }

  _removeTVShow(row, reasons) {
    try {
      const filePath = String(row.FilePath || '').replace(/^"(.*)"$/, '$1');
      this._db.prepare(
        'DELETE FROM TVShows WHERE Id = ? AND Season = ? AND Episode = ? AND FilePath = ?'
      ).run(row.Id, row.Season, row.Episode, row.FilePath);
      const remaining = this._db.prepare(
        'SELECT COUNT(*) as cnt FROM TVShows WHERE Id = ? AND Season = ? AND Episode = ?'
      ).get(row.Id, row.Season, row.Episode);
      if (!remaining || remaining.cnt === 0) {
        this._db.prepare(
          'DELETE FROM Providable WHERE Id = ? AND Season = ? AND Episode = ? AND Type = ?'
        ).run(row.Id, row.Season, row.Episode, 'tv');
      }
      this._log('malformed_file_removed', {
        type: 'tv', tmdbId: row.Id, season: row.Season, episode: row.Episode,
        path: filePath, reasons
      });
      this._onRemoved({
        type: 'tv', tmdbId: row.Id, season: row.Season, episode: row.Episode,
        path: filePath, reasons
      });
    } catch (e) {
      this._stats.errors.push(`remove tv ${row.Id} S${row.Season}E${row.Episode}: ${e.message}`);
    }
  }

  _log(action, details) {
    if (this._auditLog) {
      try { this._auditLog.log(action, details); } catch (_) {}
    }
  }

  _yield() {
    return new Promise(resolve => setImmediate(resolve));
  }
}

module.exports = { FileIntegrityScanner, KNOWN_VIDEO_EXTENSIONS, CONTAINER_SIGNATURES, MIN_FILE_SIZE };
