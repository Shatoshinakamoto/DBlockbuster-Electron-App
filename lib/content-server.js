const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function describe(key, info) {
  const out = {
    key,
    tmdbId: info.tmdbId,
    type: info.type,
    season: info.season,
    episode: info.episode,
    size: info.size,
    format: info.format
  };
  if (info.quality) Object.assign(out, { quality: info.quality, fileIndex: info.fileIndex });
  return out;
}

class ContentServer extends EventEmitter {
  constructor(config = {}) {
    super();
    this.contentDir = config.contentDir || path.join(process.cwd(), 'content');
    this.chunkSize = config.chunkSize || 64 * 1024;
    this.activeStreams = new Map();
    this.contentIndex = new Map();
    // Optional () => entries read on demand, for files tracked outside contentDir.
    this.library = config.library || null;
    this.maxConcurrentStreams = config.maxConcurrentStreams || 10;
    this.watcher = null;
    this.watchDebounce = null;
    this.bandwidthLimit = config.bandwidthLimit || 0;
    this.tokenBucket = { tokens: 0, lastRefill: Date.now(), rate: this.bandwidthLimit };
    this.streamStats = { totalBytesSent: 0, totalStreamsCompleted: 0, totalStreamsFailed: 0 };
  }

  scanContent() {
    this.contentIndex.clear();
    if (!fs.existsSync(this.contentDir)) {
      fs.mkdirSync(this.contentDir, { recursive: true });
      return 0;
    }

    const files = fs.readdirSync(this.contentDir);
    for (const file of files) {
      const filePath = path.join(this.contentDir, file);
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) continue;

      const ext = path.extname(file).toLowerCase();
      if (!['.mp4', '.webm', '.mkv', '.avi'].includes(ext)) continue;

      const parsed = this._parseFilename(file);
      if (parsed) {
        this.contentIndex.set(parsed.key, {
          path: filePath,
          size: stat.size,
          format: ext.slice(1),
          tmdbId: parsed.tmdbId,
          type: parsed.type,
          season: parsed.season,
          episode: parsed.episode
        });
      }
    }

    this.emit('content-scanned', { count: this.contentIndex.size });
    return this.contentIndex.size;
  }

  watchContent() {
    if (this.watcher) return;
    if (!fs.existsSync(this.contentDir)) {
      fs.mkdirSync(this.contentDir, { recursive: true });
    }
    this.watcher = fs.watch(this.contentDir, (eventType, filename) => {
      if (!filename) return;
      clearTimeout(this.watchDebounce);
      this.watchDebounce = setTimeout(() => {
        const ext = path.extname(filename).toLowerCase();
        if (!['.mp4', '.webm', '.mkv', '.avi'].includes(ext)) return;
        const filePath = path.join(this.contentDir, filename);
        if (eventType === 'rename') {
          if (fs.existsSync(filePath)) {
            const parsed = this._parseFilename(filename);
            if (parsed) {
              const stat = fs.statSync(filePath);
              this.contentIndex.set(parsed.key, {
                path: filePath, size: stat.size, format: ext.slice(1),
                tmdbId: parsed.tmdbId, type: parsed.type,
                season: parsed.season, episode: parsed.episode
              });
              this.emit('content-added', { key: parsed.key, filename });
            }
          } else {
            for (const [key, info] of this.contentIndex) {
              if (info.path === filePath) {
                this.contentIndex.delete(key);
                this.emit('content-removed', { key, filename });
                break;
              }
            }
          }
        }
      }, 500);
    });
    this.emit('watch-started', { dir: this.contentDir });
  }

  unwatchContent() {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
      this.emit('watch-stopped');
    }
  }

  setBandwidthLimit(bytesPerSecond) {
    this.bandwidthLimit = bytesPerSecond;
    this.tokenBucket.rate = bytesPerSecond;
  }

  async _consumeTokens(bytes) {
    if (this.bandwidthLimit <= 0) return;
    const now = Date.now();
    const elapsed = (now - this.tokenBucket.lastRefill) / 1000;
    this.tokenBucket.tokens = Math.min(this.bandwidthLimit, this.tokenBucket.tokens + elapsed * this.tokenBucket.rate);
    this.tokenBucket.lastRefill = now;
    while (this.tokenBucket.tokens < bytes) {
      const waitMs = Math.ceil(((bytes - this.tokenBucket.tokens) / this.tokenBucket.rate) * 1000);
      await new Promise(resolve => setTimeout(resolve, Math.min(waitMs, 100)));
      const now2 = Date.now();
      const elapsed2 = (now2 - this.tokenBucket.lastRefill) / 1000;
      this.tokenBucket.tokens = Math.min(this.bandwidthLimit, this.tokenBucket.tokens + elapsed2 * this.tokenBucket.rate);
      this.tokenBucket.lastRefill = now2;
    }
    this.tokenBucket.tokens -= bytes;
  }

  _parseFilename(filename) {
    const name = path.basename(filename, path.extname(filename));
    const movieMatch = name.match(/^movie[_-](\d+)$/i);
    if (movieMatch) {
      return { key: 'movie:' + movieMatch[1], tmdbId: movieMatch[1], type: 'movie' };
    }
    const tvMatch = name.match(/^tv[_-](\d+)[_-]s(\d+)[_-]e(\d+)$/i);
    if (tvMatch) {
      return {
        key: 'tv:' + tvMatch[1] + ':' + tvMatch[2] + ':' + tvMatch[3],
        tmdbId: tvMatch[1], type: 'tv',
        season: parseInt(tvMatch[2]), episode: parseInt(tvMatch[3])
      };
    }
    return null;
  }

  _libraryEntries() {
    if (!this.library) return [];
    try {
      return this.library();
    } catch (err) {
      this.emit('library-error', { error: err.message });
      return [];
    }
  }

  _lookup(contentKey) {
    if (this.contentIndex.has(contentKey)) return this.contentIndex.get(contentKey);
    const entries = this._libraryEntries();
    return entries.find(e => e.key === contentKey) || entries.find(e => e.alias === contentKey);
  }

  hasContent(contentKey) {
    return !!this._lookup(contentKey);
  }

  /** Public description of one item, or null. Never includes the file path. */
  getContent(contentKey) {
    const info = this._lookup(contentKey);
    return info ? describe(contentKey, info) : null;
  }

  getContentList() {
    const list = [];
    for (const [key, info] of this.contentIndex) list.push(describe(key, info));
    for (const info of this._libraryEntries()) list.push(describe(info.key, info));
    return list;
  }

  /**
   * Streams a file (or a byte range of it) through sendFn. `range` is {start, end}
   * with an inclusive end, like an HTTP Range header; offsets in chunk meta are absolute.
   */
  startStream(streamId, contentKey, sendFn, range) {
    if (this.activeStreams.size >= this.maxConcurrentStreams) {
      this.emit('stream-rejected', { streamId, reason: 'max-concurrent' });
      return false;
    }

    const content = this._lookup(contentKey);
    if (!content) {
      this.emit('stream-rejected', { streamId, reason: 'not-found' });
      return false;
    }

    let start = 0;
    let limit = content.size;
    if (range) {
      start = Number(range.start);
      limit = range.end === undefined || range.end === null ? content.size : Number(range.end) + 1;
      if (!Number.isInteger(start) || !Number.isInteger(limit) || start < 0 || start >= content.size || limit <= start) {
        this.emit('stream-rejected', { streamId, reason: 'bad-range' });
        return false;
      }
      limit = Math.min(limit, content.size);
    }

    const stream = {
      id: streamId,
      contentKey,
      filePath: content.path,
      fileSize: limit - start,
      pos: start,
      bytesSent: 0,
      chunksTotal: Math.ceil((limit - start) / this.chunkSize),
      chunksSent: 0,
      startedAt: Date.now(),
      paused: false,
      aborted: false,
      sendFn
    };

    this.activeStreams.set(streamId, stream);
    this.emit('stream-started', { streamId, contentKey, size: content.size });
    this._streamContent(streamId);
    return true;
  }

  async _streamContent(streamId) {
    const stream = this.activeStreams.get(streamId);
    if (!stream) return;

    const fd = fs.openSync(stream.filePath, 'r');
    const buffer = Buffer.alloc(this.chunkSize);

    try {
      while (stream.bytesSent < stream.fileSize && !stream.aborted) {
        if (stream.paused) {
          await new Promise(resolve => setTimeout(resolve, 100));
          continue;
        }

        const remaining = stream.fileSize - stream.bytesSent;
        const toRead = Math.min(this.chunkSize, remaining);
        const bytesRead = fs.readSync(fd, buffer, 0, toRead, stream.pos);

        if (bytesRead === 0) break;

        const chunk = buffer.subarray(0, bytesRead);
        const hash = crypto.createHash('sha256').update(chunk).digest('hex');

        try {
          stream.sendFn(chunk, {
            chunkIndex: stream.chunksSent,
            totalChunks: stream.chunksTotal,
            hash,
            offset: stream.pos,
            size: bytesRead
          });
        } catch (err) {
          this.emit('stream-error', { streamId, error: err.message });
          break;
        }

        await this._consumeTokens(bytesRead);

        stream.bytesSent += bytesRead;
        stream.pos += bytesRead;
        stream.chunksSent++;
        this.streamStats.totalBytesSent += bytesRead;

        if (stream.chunksSent % 10 === 0) {
          this.emit('stream-progress', {
            streamId,
            bytesSent: stream.bytesSent,
            totalBytes: stream.fileSize,
            percent: Math.round((stream.bytesSent / stream.fileSize) * 100)
          });
        }

        await new Promise(resolve => setTimeout(resolve, 1));
      }
    } finally {
      fs.closeSync(fd);
    }

    if (!stream.aborted) {
      this.streamStats.totalStreamsCompleted++;
      this.emit('stream-complete', { streamId, bytesSent: stream.bytesSent });
    } else {
      this.streamStats.totalStreamsFailed++;
    }
    this.activeStreams.delete(streamId);
  }

  stopStream(streamId) {
    const stream = this.activeStreams.get(streamId);
    if (stream) {
      stream.aborted = true;
      this.emit('stream-stopped', { streamId });
    }
  }

  pauseStream(streamId) {
    const stream = this.activeStreams.get(streamId);
    if (stream) stream.paused = true;
  }

  resumeStream(streamId) {
    const stream = this.activeStreams.get(streamId);
    if (stream) stream.paused = false;
  }

  getActiveStreams() {
    const streams = [];
    for (const [id, stream] of this.activeStreams) {
      streams.push({
        id,
        contentKey: stream.contentKey,
        bytesSent: stream.bytesSent,
        totalBytes: stream.fileSize,
        percent: Math.round((stream.bytesSent / stream.fileSize) * 100),
        startedAt: stream.startedAt
      });
    }
    return streams;
  }

  getStats() {
    return {
      contentCount: this.contentIndex.size,
      activeStreams: this.activeStreams.size,
      maxConcurrentStreams: this.maxConcurrentStreams,
      bandwidthLimit: this.bandwidthLimit,
      watching: !!this.watcher,
      ...this.streamStats
    };
  }

  destroy() {
    this.unwatchContent();
    for (const streamId of this.activeStreams.keys()) {
      this.stopStream(streamId);
    }
  }
}

module.exports = { ContentServer };
