'use strict';

const fs = require('fs');
const EventEmitter = require('events');

class ContentAnnouncer extends EventEmitter {
  constructor({ db, announceIntervalMs = 5 * 60 * 1000 }) {
    super();
    this._db = db;
    this._announceIntervalMs = announceIntervalMs;
    this._timer = null;
    this._ws = null;
    this._manifest = null;
    this._stats = { announced: 0, updates: 0, lastAnnounce: null, errors: 0 };
  }

  buildManifest() {
    const movies = this._db.prepare(
      "SELECT m.Id, m.FilePath, m.FileIndex, m.Quality, m.FileType, p.Name " +
      "FROM Movies m LEFT JOIN Providable p ON m.Id = p.Id AND p.Type = 'movie'"
    ).all();

    const shows = this._db.prepare(
      "SELECT t.Id, t.Season, t.Episode, t.FilePath, t.FileIndex, t.Quality, t.FileType, p.Name " +
      "FROM TVShows t LEFT JOIN Providable p ON t.Id = p.Id AND p.Type = 'tv' AND p.Season = t.Season AND p.Episode = t.Episode"
    ).all();

    const entries = [];
    for (const m of movies) {
      const fp = String(m.FilePath || '').replace(/^"(.*)"$/, '$1');
      let size = 0;
      try { size = fs.statSync(fp).size; } catch (_) {}
      entries.push({
        type: 'movie',
        tmdbId: m.Id,
        name: m.Name || null,
        quality: m.Quality,
        fileIndex: m.FileIndex,
        size
      });
    }
    for (const t of shows) {
      const fp = String(t.FilePath || '').replace(/^"(.*)"$/, '$1');
      let size = 0;
      try { size = fs.statSync(fp).size; } catch (_) {}
      entries.push({
        type: 'tv',
        tmdbId: t.Id,
        season: t.Season,
        episode: t.Episode,
        name: t.Name || null,
        quality: t.Quality,
        fileIndex: t.FileIndex,
        size
      });
    }

    this._manifest = { entries, builtAt: Date.now() };
    return this._manifest;
  }

  getManifest() {
    if (!this._manifest) this.buildManifest();
    return this._manifest;
  }

  announceToGateway(ws) {
    if (!ws || ws.readyState !== 1) return false;
    const manifest = this.buildManifest();
    try {
      ws.send(JSON.stringify({
        connectionType: 'electron-node',
        messageType: 'content:announce',
        manifest: manifest.entries,
        total: manifest.entries.length,
        timestamp: manifest.builtAt
      }));
      this._stats.announced++;
      this._stats.lastAnnounce = new Date().toISOString();
      this.emit('announced', { total: manifest.entries.length });
      return true;
    } catch (e) {
      this._stats.errors++;
      return false;
    }
  }

  announceUpdate(ws, change) {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify({
        connectionType: 'electron-node',
        messageType: 'content:update',
        action: change.action,
        entry: change.entry,
        timestamp: Date.now()
      }));
      this._stats.updates++;
      this._manifest = null;
      this.emit('update-sent', change);
      return true;
    } catch (e) {
      this._stats.errors++;
      return false;
    }
  }

  setGateway(ws) {
    this._ws = ws;
    if (ws && ws.readyState === 1) {
      this.announceToGateway(ws);
    }
  }

  scheduleAnnounce(intervalMs) {
    this.stopSchedule();
    const ms = intervalMs || this._announceIntervalMs;
    this._timer = setInterval(() => {
      if (this._ws) this.announceToGateway(this._ws);
    }, ms);
    if (this._timer.unref) this._timer.unref();
  }

  stopSchedule() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  onFileRemoved({ type, tmdbId, season, episode }) {
    const entry = { type, tmdbId };
    if (type === 'tv') {
      entry.season = season;
      entry.episode = episode;
    }
    this._manifest = null;
    if (this._ws) {
      this.announceUpdate(this._ws, { action: 'removed', entry });
    }
  }

  onFileAdded({ type, tmdbId, quality, season, episode, name, size }) {
    const entry = { type, tmdbId, quality };
    if (type === 'tv') {
      entry.season = season;
      entry.episode = episode;
    }
    if (name) entry.name = name;
    if (size) entry.size = size;
    this._manifest = null;
    if (this._ws) {
      this.announceUpdate(this._ws, { action: 'added', entry });
    }
  }

  stats() {
    return { ...this._stats };
  }

  stop() {
    this.stopSchedule();
    this._ws = null;
  }
}

module.exports = { ContentAnnouncer };
