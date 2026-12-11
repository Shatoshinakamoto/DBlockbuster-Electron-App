/**
 * A media file generator for tests that must produce a real, playable file.
 *
 * Order of attempts:
 *   1. ffmpeg on PATH (real H.264 MP4),
 *   2. a small known-good MP4 from the web (Bunny, MIT-style public-domain
 *      test asset), downloaded to cache,
 *   3. a generated WAV file (still a real, decodable media stream).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { execFileSync } = require('node:child_process');

const BUNNY_URL = 'https://download.samplelib.com/mp4/sample-5s.mp4';
const FALLBACK_URL = 'https://www.w3schools.com/html/mov_bbb.mp4';

class MediaEngine {
  /**
   * makeSample(outPath) -> Promise<string> the path written.
   * Writes a playable media file at outPath and returns it.
   */
  async makeSample(outPath) {
    const dir = path.dirname(outPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    const ffmpeg = tryFfmpeg(outPath);
    if (ffmpeg) return outPath;

    const cached = await tryDownload(outPath);
    if (cached) return outPath;

    writeWavSample(outPath);
    return outPath;
  }
}

function tryFfmpeg(outPath) {
  try {
    execFileSync('ffmpeg', [
      '-f', 'lavfi', '-i', 'testsrc=duration=1:size=128x72:rate=8',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=8000:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-shortest', '-loglevel', 'error', '-y', outPath
    ], { stdio: 'pipe', timeout: 30000 });
    return fs.existsSync(outPath) && fs.statSync(outPath).size > 1000;
  } catch (_) {
    return false;
  }
}

function tryDownload(outPath) {
  const cache = path.join(os.tmpdir(), 'dbb-media-cache', 'sample.mp4');
  const fetchOne = url => new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'dblockbuster-test' }, timeout: 20000 }, res => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        res.resume();
        return resolve(fetchOne(res.headers.location));
      }
      if (res.statusCode !== 200) return res.resume(), reject(new Error('http ' + res.statusCode));
      const f = fs.createWriteStream(cache);
      res.pipe(f);
      f.on('close', () => resolve());
      f.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
  return (async () => {
    if (fs.existsSync(cache) && fs.statSync(cache).size > 1000) {
      fs.copyFileSync(cache, outPath);
      return true;
    }
    let ok = false;
    try { await fetchOne(BUNNY_URL); ok = true; } catch (_) {}
    if (!ok) { try { await fetchOne(FALLBACK_URL); ok = true; } catch (_) {} }
    if (ok && fs.statSync(cache).size > 1000) {
      fs.copyFileSync(cache, outPath);
      return true;
    }
    return false;
  })();
}

function writeWavSample(outPath) {
  // 8-bit mono 8 kHz, 1 second of a sine wave -> a real, decodable media file.
  const sampleRate = 8000;
  const n = sampleRate;
  const data = Buffer.alloc(n);
  for (let i = 0; i < n; i++) data[i] = 128 + Math.round(64 * Math.sin(2 * Math.PI * 440 * i / sampleRate));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(outPath, Buffer.concat([header, data]));
}

module.exports = { MediaEngine };
