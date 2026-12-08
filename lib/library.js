/**
 * Files added in the app (the Movies and TVShows tables), in the shape
 * ContentServer serves over WebRTC. One entry per file:
 *   movie:<tmdbId>:<QUALITY>:<fileIndex>
 *   tv:<tmdbId>:<season>:<episode>:<QUALITY>:<fileIndex>
 * `alias` is the short key (movie:<tmdbId> / tv:<tmdbId>:<season>:<episode>).
 */
const fs = require('node:fs');
const path = require('node:path');

const QUALITY_ORDER = ['HD', 'SD', 'CAM'];

function rank(quality) {
  const i = QUALITY_ORDER.indexOf(quality);
  return i === -1 ? QUALITY_ORDER.length : i;
}

function toEntry(row, type) {
  const filePath = String(row.FilePath || '').replace(/^"(.*)"$/, '$1');
  let stat;
  try { stat = fs.statSync(filePath); } catch (_) { return null; }
  if (!stat.isFile()) return null;
  const alias = type === 'movie' ? `movie:${row.Id}` : `tv:${row.Id}:${row.Season}:${row.Episode}`;
  const quality = String(row.Quality || 'HD').toUpperCase();
  return {
    key: `${alias}:${quality}:${row.FileIndex}`,
    alias,
    path: filePath,
    size: stat.size,
    format: path.extname(filePath).slice(1).toLowerCase(),
    tmdbId: String(row.Id),
    type,
    season: type === 'tv' ? row.Season : undefined,
    episode: type === 'tv' ? row.Episode : undefined,
    quality,
    fileIndex: row.FileIndex
  };
}

/** Best quality first, then lowest file index, so the first match of an alias is the one to serve. */
function libraryEntries(db) {
  const movies = db.prepare('SELECT Id, FilePath, FileIndex, Quality FROM Movies').all();
  const shows = db.prepare('SELECT Id, Season, Episode, FilePath, FileIndex, Quality FROM TVShows').all();
  return [...movies.map(r => toEntry(r, 'movie')), ...shows.map(r => toEntry(r, 'tv'))]
    .filter(Boolean)
    .sort((a, b) => rank(a.quality) - rank(b.quality) || a.fileIndex - b.fileIndex);
}

module.exports = { libraryEntries };
