const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class ContentServer extends EventEmitter {
  constructor(config = {}) {
    super();
    this.contentDir = config.contentDir || path.join(process.cwd(), 'content');
    this.chunkSize = config.chunkSize || 64 * 1024;
    this.activeStreams = new Map();
    this.contentIndex = new Map();
    this.maxConcurrentStreams = config.maxConcurrentStreams || 10;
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

  hasContent(contentKey) {
    return this.contentIndex.has(contentKey);
  }

  getContentList() {
    const list = [];
    for (const [key, info] of this.contentIndex) {
      list.push({
        key,
        tmdbId: info.tmdbId,
        type: info.type,
        season: info.season,
        episode: info.episode,
        size: info.size,
        format: info.format
      });
    }
    return list;
  }

  startStream(streamId, contentKey, sendFn) {
    if (this.activeStreams.size >= this.maxConcurrentStreams) {
      this.emit('stream-rejected', { streamId, reason: 'max-concurrent' });
      return false;
    }

    const content = this.contentIndex.get(contentKey);
    if (!content) {
      this.emit('stream-rejected', { streamId, reason: 'not-found' });
      return false;
    }

    const stream = {
      id: streamId,
      contentKey,
      filePath: content.path,
      fileSize: content.size,
      bytesSent: 0,
      chunksTotal: Math.ceil(content.size / this.chunkSize),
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
        const bytesRead = fs.readSync(fd, buffer, 0, toRead, stream.bytesSent);

        if (bytesRead === 0) break;

        const chunk = buffer.subarray(0, bytesRead);
        const hash = crypto.createHash('sha256').update(chunk).digest('hex');

        try {
          stream.sendFn(chunk, {
            chunkIndex: stream.chunksSent,
            totalChunks: stream.chunksTotal,
            hash,
            offset: stream.bytesSent,
            size: bytesRead
          });
        } catch (err) {
          this.emit('stream-error', { streamId, error: err.message });
          break;
        }

        stream.bytesSent += bytesRead;
        stream.chunksSent++;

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
      this.emit('stream-complete', { streamId, bytesSent: stream.bytesSent });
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

  destroy() {
    for (const streamId of this.activeStreams.keys()) {
      this.stopStream(streamId);
    }
  }
}

module.exports = { ContentServer };
